//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The ballot proof. The voter's own device makes it; the proof is zero-knowledge, so neither
//! the operator nor anybody else learns who voted or what they chose.
//!
//! Public inputs (19):
//!   [0..4)   domain      Poseidon(chain id, rollup address, L2 id): valid on one L2 only
//!   [4]      election id
//!   [5..9)   roll        root of the election's roll, depth 24 (16.7 million people)
//!   [9..11)  nullifier   64 bits as two words, high word first
//!   [11..15) commitment  Poseidon of the encrypted ballot (80 elements)
//!   [15..19) key         Poseidon(joint key (10), option count, question starts)
//!
//! It proves:
//!   1. The voter knows the secret of an entry of the roll: Poseidon(secret (4), 1).
//!   2. The nullifier is the first element of Poseidon(secret, Poseidon(domain, election id)).
//!      A person therefore has exactly one per election, and it says nothing about who they are.
//!   3. The ballot has exactly one choice in every question. The options are encrypted in
//!      pairs, m = v_{2j} + 2^32 v_{2j+1}, as (r G, m G + r PK) on ecGFp5.
//!   4. The commitment is the hash of those four ciphertexts.
//!
//! Two people of one election share a 64-bit nullifier with a chance of 1 in 36 million when a
//! million people vote. The second one's ballot is then refused; nobody ever gets two votes.

use anyhow::{ensure, Result};
use num::bigint::BigUint;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::fri::reduction_strategies::FriReductionStrategy;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};

use crate::config::{config, Builder, Digest, VoterConfig, VoterProof, D, F};
use crate::curve::{self, PointTarget, Window};
use crate::ecgfp5::{scalar_bits, Point, SCALAR_BITS};
use crate::fast::prove::{build, prove, Building, Proving, Tree};
use crate::gadgets::*;

pub const ROLL_DEPTH: usize = 24;
pub const MAX_OPTIONS: usize = 8;
/// Every question has at least two options.
pub const MAX_QUESTIONS: usize = MAX_OPTIONS / 2;
/// Two options are encrypted together.
pub const CIPHERTEXTS: usize = MAX_OPTIONS / 2;
/// The second option of a pair counts 2^32.
pub const PAIR_SHIFT: u32 = 32;
pub const PUBLIC_INPUTS: usize = 19;

/// (r G, m G + r PK)
pub type Ciphertext = (Point, Point);
pub type Ballot = [Ciphertext; CIPHERTEXTS];

/// Ballot proofs: narrow rows, and rate 1/32. Halving the rate again would save a batch about
/// 15% of its work and double the time and memory a ballot takes on the voter's phone.
pub fn voter_config() -> CircuitConfig {
    voter_config_with(5, 17, FriReductionStrategy::Fixed(vec![3, 3, 2, 2]))
}

pub fn voter_config_with(rate_bits: usize, queries: usize, arity: FriReductionStrategy) -> CircuitConfig {
    CircuitConfig { zero_knowledge: true, num_wires: 80, ..config(rate_bits, queries, arity) }
}

// ------------------------------------------------------------------ native helpers

/// The roll entry of a secret.
pub fn identity(secret: [F; 4]) -> Digest {
    let [a, b, c, d] = secret;
    hash(&[a, b, c, d, F::ONE])
}

pub fn nullifier(secret: [F; 4], domain: Digest, election_id: u32) -> u64 {
    let [a, b, c, d] = domain.elements;
    let context = hash(&[a, b, c, d, F::from_canonical_u32(election_id)]);
    hash(&[secret, context.elements].concat()).elements[0].to_canonical_u64()
}

/// The ballot layout `(option count, question starts)` of `question_sizes` (options per
/// question, each at least 2, at most `MAX_OPTIONS` in all): bit i of `question starts` is set
/// when option i opens a question. As `BallotLayout.encode`.
pub fn layout(question_sizes: &[usize]) -> Result<(usize, u8)> {
    ensure!(
        !question_sizes.is_empty() && question_sizes.len() <= MAX_QUESTIONS,
        "1 to {MAX_QUESTIONS} questions"
    );
    let (mut total, mut starts) = (0usize, 0u8);
    for &size in question_sizes {
        ensure!(size >= 2, "a question needs at least two options");
        starts |= 1 << total;
        total += size;
        ensure!(total <= MAX_OPTIONS, "at most {MAX_OPTIONS} options in all");
    }
    Ok((total, starts))
}

/// Options per question, from `layout`'s values.
pub fn question_sizes(option_count: usize, question_starts: u8) -> Vec<usize> {
    let mut out: Vec<usize> = Vec::new();
    for i in 0..option_count {
        if i == 0 || (question_starts >> i) & 1 == 1 {
            out.push(0);
        }
        *out.last_mut().unwrap() += 1;
    }
    out
}

/// One flag per option: `choices[q]` is the option chosen in question q, counted from the
/// question's first.
pub fn chosen(question_sizes: &[usize], choices: &[usize]) -> Result<[bool; MAX_OPTIONS]> {
    ensure!(choices.len() == question_sizes.len(), "one choice per question");
    let mut v = [false; MAX_OPTIONS];
    let mut at = 0;
    for (&size, &choice) in question_sizes.iter().zip(choices) {
        ensure!(choice < size, "choice out of range");
        v[at + choice] = true;
        at += size;
    }
    Ok(v)
}

/// Binds a ballot to the election's joint key and its layout.
pub fn election_key(joint_key: Point, option_count: usize, question_starts: u8) -> Digest {
    let mut v = joint_key.limbs().to_vec();
    v.push(F::from_canonical_usize(option_count));
    v.push(F::from_canonical_u8(question_starts));
    hash(&v)
}

/// 2^32 G: a vote for the second option of a pair.
fn second_option() -> Point {
    Point::generator().mul(&(BigUint::from(1u32) << PAIR_SHIFT))
}

pub fn encrypt(joint_key: Point, chosen: &[bool; MAX_OPTIONS], randomness: &[BigUint; CIPHERTEXTS]) -> Ballot {
    let g = Point::generator();
    std::array::from_fn(|j| {
        let r = &randomness[j];
        let mut c2 = joint_key.mul(r);
        for (on, p) in [(chosen[2 * j], g), (chosen[2 * j + 1], second_option())] {
            if on {
                c2 = c2.add(p);
            }
        }
        (g.mul(r), c2)
    })
}

pub fn ballot_limbs(ballot: &Ballot) -> Vec<F> {
    ballot.iter().flat_map(|(c1, c2)| c1.limbs().into_iter().chain(c2.limbs())).collect()
}

pub fn commitment(ballot: &Ballot) -> Digest {
    hash(&ballot_limbs(ballot))
}

/// What only the voter knows, and their place in the roll.
#[derive(Clone)]
pub struct VoterSecret {
    pub secret: [F; 4],
    pub roll_index: u32,
    pub roll_siblings: Vec<Digest>,
}

/// What the ballot is for, and the choice.
#[derive(Clone)]
pub struct Vote {
    pub domain: Digest,
    pub election_id: u32,
    pub roll: Digest,
    pub joint_key: Point,
    pub question_sizes: Vec<usize>,
    pub choices: Vec<usize>,
    /// Fresh and uniform below the group order, for every ballot.
    pub randomness: [BigUint; CIPHERTEXTS],
}

/// The public inputs of a ballot proof.
#[derive(Clone, Debug, PartialEq)]
pub struct VoterClaim {
    pub domain: Digest,
    pub election_id: u32,
    pub roll: Digest,
    pub nullifier: u64,
    pub commitment: Digest,
    pub key: Digest,
}

impl VoterClaim {
    pub fn of(pi: &[F]) -> Self {
        let d = |i: usize| Digest { elements: [pi[i], pi[i + 1], pi[i + 2], pi[i + 3]] };
        let n = |i: usize| pi[i].to_canonical_u64();
        Self {
            domain: d(0),
            election_id: n(4) as u32,
            roll: d(5),
            nullifier: (n(9) << 32) | n(10),
            commitment: d(11),
            key: d(15),
        }
    }
}

/// `VoterClaim` in a circuit that checks ballot proofs.
pub struct ClaimTargets {
    pub domain: HashOutTarget,
    pub election_id: Target,
    pub roll: HashOutTarget,
    pub nullifier: [Target; 2],
    pub commitment: HashOutTarget,
    pub key: HashOutTarget,
}

impl ClaimTargets {
    pub fn of(pi: &[Target]) -> Self {
        let d = |i: usize| HashOutTarget { elements: [pi[i], pi[i + 1], pi[i + 2], pi[i + 3]] };
        Self {
            domain: d(0),
            election_id: pi[4],
            roll: d(5),
            nullifier: [pi[9], pi[10]],
            commitment: d(11),
            key: d(15),
        }
    }
}

// ------------------------------------------------------------------------ circuit

pub struct VoterCircuit {
    pub data: CircuitData<F, VoterConfig, D>,
    inputs: Inputs,
}

/// `VoterCircuit::start_build`
pub struct VoterCircuitBuilding {
    pub building: Building<VoterConfig>,
    inputs: Inputs,
}

impl VoterCircuitBuilding {
    pub fn finish(self, hash: impl FnOnce(Vec<Vec<F>>) -> Tree) -> VoterCircuit {
        VoterCircuit { data: self.building.finish(hash), inputs: self.inputs }
    }
}

struct Inputs {
    /// Rows before the blinding rows that hide the witness.
    rows: usize,
    domain: HashOutTarget,
    election_id: Target,
    roll: HashOutTarget,
    secret: [Target; 4],
    roll_index: Target,
    roll_siblings: Vec<HashOutTarget>,
    joint_key: PointTarget,
    active: Vec<BoolTarget>,
    starts: Vec<BoolTarget>,
    chosen: Vec<BoolTarget>,
    randomness: Vec<Vec<Window>>,
}

/// The question layout over `active` (a prefix of the options): bit i says that option i opens
/// a question. Option 0 does, only active options do, and every question has at least two.
fn question_starts(b: &mut Builder, active: &[BoolTarget]) -> Vec<BoolTarget> {
    let starts: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
    let one = b.one();
    b.connect(starts[0].target, one);
    for i in 0..MAX_OPTIONS {
        let inactive = b.not(active[i]);
        let stray = b.mul(starts[i].target, inactive.target);
        b.assert_zero(stray);
        if i + 1 < MAX_OPTIONS {
            // What starts at i goes on at i + 1: active there, and no new start.
            let gone = b.sub(one, active[i + 1].target);
            let boundary = b.add(gone, starts[i + 1].target);
            let short = b.mul(starts[i].target, boundary);
            b.assert_zero(short);
        } else {
            b.assert_zero(starts[i].target);
        }
    }
    starts
}

/// Exactly one choice in every question, none outside.
fn one_choice_each(b: &mut Builder, active: &[BoolTarget], starts: &[BoolTarget], chosen: &[BoolTarget]) {
    let (zero, one) = (b.zero(), b.one());
    let mut run = zero;
    for i in 0..MAX_OPTIONS {
        let inactive = b.not(active[i]);
        let stray = b.mul(chosen[i].target, inactive.target);
        b.assert_zero(stray);
        let kept = b.select(starts[i], zero, run);
        run = b.add(kept, chosen[i].target);
        // A question ends where the next option is inactive or opens another question.
        let ends = if i + 1 < MAX_OPTIONS {
            let gone = b.sub(one, active[i + 1].target);
            let boundary = b.add(gone, starts[i + 1].target);
            b.mul(active[i].target, boundary)
        } else {
            active[i].target
        };
        let off = b.sub(run, one);
        let bad = b.mul(ends, off);
        b.assert_zero(bad);
    }
}

impl VoterCircuit {
    pub fn build() -> Self {
        Self::build_with(voter_config())
    }

    pub fn build_with(config: CircuitConfig) -> Self {
        let (data, inputs) = build::<VoterConfig, _>(config, Inputs::build);
        Self { data, inputs }
    }

    /// Building the circuit in steps, as `start`: when its rows are hashed, `finish` has it.
    pub fn start_build() -> VoterCircuitBuilding {
        let (building, inputs) = Building::new(voter_config(), Inputs::build);
        VoterCircuitBuilding { building, inputs }
    }

    /// The circuit in the library's own builder, to compare.
    pub fn build_plain(config: CircuitConfig) -> Builder {
        let mut b = Builder::new(config);
        Inputs::build(&mut b);
        b
    }

    /// Rows that the circuit needs before those that blind it.
    pub fn rows(&self) -> usize {
        self.inputs.rows
    }
}

impl Inputs {
    fn build(b: &mut Builder) -> Self {
        let domain = b.add_virtual_hash();
        let election_id = b.add_virtual_target();
        let roll = b.add_virtual_hash();
        let secret: [Target; 4] = std::array::from_fn(|_| b.add_virtual_target());
        let one = b.one();

        // 1. An entry of the roll.
        let roll_index = b.add_virtual_target();
        let roll_siblings = virtual_digests(b, ROLL_DEPTH);
        let leaf = hash_targets(b, [&secret[..], &[one]].concat());
        let index_bits = b.split_le(roll_index, ROLL_DEPTH);
        let root = root_from(b, leaf, &index_bits, &roll_siblings);
        b.connect_hashes(root, roll);

        // 2. The nullifier.
        let context = hash_targets(b, [&domain.elements[..], &[election_id]].concat());
        let n = hash_targets(b, [secret, context.elements].concat()).elements[0];
        let (low, high) = b.split_low_high(n, 32, 64);
        assert_canonical(b, [high, low]);

        // 3. One choice per question, encrypted.
        let bools = |b: &mut Builder| (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect::<Vec<_>>();
        let (active, chosen) = (bools(b), bools(b));
        let option_count = b.add_many(active.iter().map(|t| t.target));
        for i in 1..MAX_OPTIONS {
            // Active options come first.
            let gap = b.not(active[i - 1]);
            let gap = b.mul(active[i].target, gap.target);
            b.assert_zero(gap);
        }
        let starts = question_starts(b, &active);
        one_choice_each(b, &active, &starts, &chosen);

        let joint_key = curve::virtual_point(b);
        let g = curve::constant_point(b, Point::generator());
        let randomness: Vec<Vec<Window>> = (0..CIPHERTEXTS).map(|_| curve::virtual_scalar(b)).collect();
        let scalars: Vec<&[Window]> = randomness.iter().map(|r| &r[..]).collect();
        let g_tables = curve::power_tables(b, &g, SCALAR_BITS / 2);
        let key_tables = curve::power_tables(b, &joint_key, SCALAR_BITS / 2);
        let c1 = curve::mul_many(b, &g_tables, &scalars);
        let shared = curve::mul_many(b, &key_tables, &scalars);
        let second = second_option();
        let votes = [Point::generator(), second, second.add(Point::generator())].map(|p| curve::constant_point(b, p));
        let pairs: Vec<Window> = chosen.chunks(2).map(|c| [c[0].target, c[1].target]).collect();
        let m = curve::select(b, &votes, &pairs);
        let mut words = Vec::with_capacity(20 * CIPHERTEXTS);
        for j in 0..CIPHERTEXTS {
            let c2 = curve::add(b, &shared[j], &m[j]);
            words.extend(c1[j].0.into_iter().chain(c2.0));
        }

        // 4. What the batch adds to the count.
        let commitment = hash_targets(b, words);
        let starts_value = b.le_sum(starts.iter());
        let key = hash_targets(b, [&joint_key.0[..], &[option_count, starts_value]].concat());

        b.register_public_inputs(&domain.elements);
        b.register_public_input(election_id);
        b.register_public_inputs(&roll.elements);
        b.register_public_inputs(&[high, low]);
        b.register_public_inputs(&commitment.elements);
        b.register_public_inputs(&key.elements);
        let rows = b.num_gates();
        Self {
            rows,
            domain,
            election_id,
            roll,
            secret,
            roll_index,
            roll_siblings,
            joint_key,
            active,
            starts,
            chosen,
            randomness,
        }
    }
}

impl VoterCircuit {
    /// Encrypts and proves a ballot.
    pub fn prove(&self, who: &VoterSecret, what: &Vote) -> Result<(Ballot, VoterProof)> {
        layout(&what.question_sizes)?;
        self.prove_unchecked(who, what, &chosen(&what.question_sizes, &what.choices)?)
    }

    /// The same in steps, for a device that hashes in several workers: `Proving::rows` is what
    /// to hash next, and `Proving::go_on` takes the result.
    pub fn start(&self, who: &VoterSecret, what: &Vote) -> Result<(Ballot, Proving<'_, VoterConfig>)> {
        layout(&what.question_sizes)?;
        let chosen = chosen(&what.question_sizes, &what.choices)?;
        let proving = Proving::new(&self.data, self.witness(who, what, &chosen)?)?;
        Ok((encrypt(what.joint_key, &chosen, &what.randomness), proving))
    }

    /// With any choice flags and layout, right or wrong: for tests of what has no proof.
    pub fn prove_unchecked(&self, who: &VoterSecret, what: &Vote, chosen: &[bool; MAX_OPTIONS]) -> Result<(Ballot, VoterProof)> {
        let proof = prove(&self.data, self.witness(who, what, chosen)?)?;
        Ok((encrypt(what.joint_key, chosen, &what.randomness), proof))
    }

    /// The ballot as the circuit's inputs.
    fn witness(&self, who: &VoterSecret, what: &Vote, chosen: &[bool; MAX_OPTIONS]) -> Result<PartialWitness<F>> {
        let mut starts = [false; MAX_OPTIONS];
        let mut count = 0;
        for &size in &what.question_sizes {
            if count < MAX_OPTIONS {
                starts[count] = true;
            }
            count += size;
        }
        let mut pw = PartialWitness::new();
        let t = &self.inputs;
        pw.set_hash_target(t.domain, what.domain)?;
        pw.set_target(t.election_id, F::from_canonical_u32(what.election_id))?;
        pw.set_hash_target(t.roll, what.roll)?;
        pw.set_target_arr(&t.secret, &who.secret)?;
        pw.set_target(t.roll_index, F::from_canonical_u32(who.roll_index))?;
        ensure!(who.roll_siblings.len() == ROLL_DEPTH, "a roll path has {ROLL_DEPTH} steps");
        for (s, v) in t.roll_siblings.iter().zip(&who.roll_siblings) {
            pw.set_hash_target(*s, *v)?;
        }
        curve::set_point(&mut pw, &t.joint_key, what.joint_key)?;
        for i in 0..MAX_OPTIONS {
            pw.set_bool_target(t.active[i], i < count)?;
            pw.set_bool_target(t.starts[i], starts[i])?;
            pw.set_bool_target(t.chosen[i], chosen[i])?;
        }
        for (k, r) in t.randomness.iter().zip(&what.randomness) {
            curve::set_scalar(&mut pw, k, &scalar_bits(r))?;
        }
        Ok(pw)
    }
}
