//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The voter proof, made by the voter (browser) for each civic ballot. It is zero-knowledge:
//! the operator learns neither the roll entry nor the choice.
//!
//! Public inputs (25):
//!   [0..4)   domain          Poseidon of (chain id, rollup), fixed per deployment
//!   [4]      election id
//!   [5..9)   eligible root   the election's roll (Goldilocks Poseidon, depth 20)
//!   [9..17)  nullifier       eight 32-bit limbs
//!   [17..21) ballot commitment
//!   [21..25) election key    Poseidon(joint key (10), option count, question starts)
//!
//! The options form consecutive questions (the ballot layout): bit i of `question starts` is
//! set when option i opens a question (`smart-contracts/src/libraries/BallotLayout.sol`).
//!
//! It proves:
//!   1. leaf = Poseidon(trapdoor(4), secret(4)) is in the roll at some index.
//!   2. nullifier = canonical 32-bit limbs of Poseidon(secret(4), election id, domain(4)).
//!   3. For each option i < option count (2..8): c1 = r_i G, c2 = m_i G + r_i PK on ecGFp5,
//!      with m one-hot within every question (exactly one 1 per question). The layout is
//!      valid (option 0 opens a question, every question has at least two options) and the
//!      joint key PK is on the curve.
//!   4. commitment = Poseidon(option count, then each option's c1 and c2 limbs, zero past the
//!      option count).

use anyhow::{ensure, Result};
use num::bigint::BigUint;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};

use crate::circuit::{Proof, C, D};
use crate::ecgfp5::{generator, scalar_bits, Point, SCALAR_BITS};
use crate::ecgfp5_gadget as ec;
use crate::state::{hash, Digest, SparseTree, F, NULLIFIER_LIMBS};

pub const ROLL_DEPTH: usize = 20;
pub const MAX_OPTIONS: usize = 8;
/// Every question has at least two options, so at most `MAX_OPTIONS / 2` questions.
pub const MAX_QUESTIONS: usize = MAX_OPTIONS / 2;
pub const PUBLIC_INPUTS: usize = 25;

pub type Ciphertext = (Point, Point);

type Builder = CircuitBuilder<F, D>;

// ------------------------------------------------------------------ native helpers

pub fn identity_commitment(trapdoor: [F; 4], secret: [F; 4]) -> Digest {
    let mut v = trapdoor.to_vec();
    v.extend_from_slice(&secret);
    hash(&v)
}

pub fn nullifier_digest(secret: [F; 4], election_id: u32, domain: Digest) -> Digest {
    let mut v = secret.to_vec();
    v.push(F::from_canonical_u32(election_id));
    v.extend_from_slice(&domain.elements);
    hash(&v)
}

pub fn nullifier_limbs(d: Digest) -> [u32; NULLIFIER_LIMBS] {
    let mut out = [0u32; NULLIFIER_LIMBS];
    for (i, e) in d.elements.iter().enumerate() {
        let v = e.to_canonical_u64();
        out[2 * i] = v as u32;
        out[2 * i + 1] = (v >> 32) as u32;
    }
    out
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

/// Options per question from `(option count, question starts)`, as `BallotLayout.sizes`.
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

/// The flat one-hot vector of a ballot: `choices[q]` is the option chosen in question q,
/// counted from the question's first option.
pub fn chosen_vector(question_sizes: &[usize], choices: &[usize]) -> Result<Vec<bool>> {
    ensure!(choices.len() == question_sizes.len(), "one choice per question");
    let mut v = Vec::new();
    for (&size, &choice) in question_sizes.iter().zip(choices) {
        ensure!(choice < size, "choice out of range");
        v.extend((0..size).map(|i| i == choice));
    }
    Ok(v)
}

/// Poseidon(joint key, option count, question starts): binds a voter proof to the election's
/// key and its ballot layout. `ZkVotingRollupV2.createElection` computes the same.
pub fn election_key(joint_key: Point, option_count: usize, question_starts: u8) -> Digest {
    let mut v = joint_key.limbs().to_vec();
    v.push(F::from_canonical_usize(option_count));
    v.push(F::from_canonical_u8(question_starts));
    hash(&v)
}

/// ElGamal encryptions of the flat vector `chosen` (1 where true), one per randomness.
pub fn encrypt(joint_key: Point, chosen: &[bool], randomness: &[BigUint]) -> Vec<Ciphertext> {
    randomness
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let c1 = generator().mul(r);
            let shared = joint_key.mul(r);
            (c1, if chosen[i] { shared.add(generator()) } else { shared })
        })
        .collect()
}

pub fn ballot_commitment(ciphertexts: &[Ciphertext]) -> Digest {
    let mut v = vec![F::from_canonical_usize(ciphertexts.len())];
    for i in 0..MAX_OPTIONS {
        match ciphertexts.get(i) {
            Some((c1, c2)) => {
                v.extend_from_slice(&c1.limbs());
                v.extend_from_slice(&c2.limbs());
            }
            None => v.extend([F::ZERO; 20]),
        }
    }
    hash(&v)
}

/// What the voter knows.
#[derive(Clone)]
pub struct VoterSecret {
    pub trapdoor: [F; 4],
    pub secret: [F; 4],
    pub roll_index: u32,
    pub roll_siblings: Vec<Digest>,
}

/// What the voter proves about (all public except the ciphertexts, which go to the operator).
#[derive(Clone)]
pub struct VoterStatement {
    pub domain: Digest,
    pub election_id: u32,
    pub eligible_root: Digest,
    pub joint_key: Point,
    /// Options per question, in ballot order.
    pub question_sizes: Vec<usize>,
    /// One choice per question, counted from the question's first option.
    pub choices: Vec<usize>,
    pub randomness: Vec<BigUint>,
}

impl VoterStatement {
    pub fn option_count(&self) -> usize {
        self.question_sizes.iter().sum()
    }
}

/// A ballot as the operator receives it.
#[derive(Clone)]
pub struct SignedBallot {
    pub election_id: u32,
    pub nullifier: [u32; NULLIFIER_LIMBS],
    pub ciphertexts: Vec<Ciphertext>,
    pub commitment: Digest,
    pub proof: Proof,
}

pub fn roll_bits(index: u32) -> Vec<bool> {
    (0..ROLL_DEPTH).map(|i| (index >> i) & 1 == 1).collect()
}

/// A roll tree with the given identity commitments in order (index = position).
pub fn roll_tree(commitments: &[Digest]) -> SparseTree {
    let mut t = SparseTree::new(ROLL_DEPTH);
    for (i, c) in commitments.iter().enumerate() {
        t.set(&roll_bits(i as u32), *c);
    }
    t
}

// ------------------------------------------------------------------------ circuit

pub struct VoterCircuit {
    pub data: CircuitData<F, C, D>,
    domain: HashOutTarget,
    election_id: Target,
    eligible_root: HashOutTarget,
    trapdoor: [Target; 4],
    secret: [Target; 4],
    roll_index: Target,
    roll_siblings: Vec<HashOutTarget>,
    joint_key: ec::PointTarget,
    option_count: Target,
    active: Vec<BoolTarget>,
    starts: Vec<BoolTarget>,
    chosen: Vec<BoolTarget>,
    randomness: Vec<Vec<BoolTarget>>,
}

fn hash_t(b: &mut Builder, v: Vec<Target>) -> HashOutTarget {
    b.hash_n_to_hash_no_pad::<PoseidonHash>(v)
}

fn root_from(b: &mut Builder, leaf: HashOutTarget, bits: &[BoolTarget], sibs: &[HashOutTarget]) -> HashOutTarget {
    let mut h = leaf;
    for (bit, sib) in bits.iter().zip(sibs) {
        let mut v: Vec<Target> = (0..4).map(|i| b.select(*bit, sib.elements[i], h.elements[i])).collect();
        v.extend((0..4).map(|i| b.select(*bit, h.elements[i], sib.elements[i])));
        h = hash_t(b, v);
    }
    h
}

impl VoterCircuit {
    pub fn build() -> Self {
        let config = CircuitConfig { zero_knowledge: true, ..CircuitConfig::standard_recursion_config() };
        let mut b = Builder::new(config);
        let domain = b.add_virtual_hash();
        let election_id = b.add_virtual_target();
        let eligible_root = b.add_virtual_hash();

        // 1. Roll membership.
        let trapdoor: [Target; 4] = std::array::from_fn(|_| b.add_virtual_target());
        let secret: [Target; 4] = std::array::from_fn(|_| b.add_virtual_target());
        let roll_index = b.add_virtual_target();
        let roll_siblings: Vec<_> = (0..ROLL_DEPTH).map(|_| b.add_virtual_hash()).collect();
        let mut leaf_words = trapdoor.to_vec();
        leaf_words.extend_from_slice(&secret);
        let leaf = hash_t(&mut b, leaf_words);
        let index_bits = b.split_le(roll_index, ROLL_DEPTH);
        let root = root_from(&mut b, leaf, &index_bits, &roll_siblings);
        b.connect_hashes(root, eligible_root);

        // 2. Nullifier as canonical 32-bit limbs.
        let mut n_words = secret.to_vec();
        n_words.push(election_id);
        n_words.extend_from_slice(&domain.elements);
        let n_digest = hash_t(&mut b, n_words);
        let max_hi = b.constant(F::from_canonical_u64(u32::MAX as u64));
        let mut nullifier = Vec::with_capacity(NULLIFIER_LIMBS);
        for e in n_digest.elements {
            let (lo, hi) = b.split_low_high(e, 32, 64);
            // A value of p or more is not canonical: hi == 2^32 - 1 forces lo == 0.
            let at_max = b.is_equal(hi, max_hi);
            let bad = b.mul(at_max.target, lo);
            b.assert_zero(bad);
            nullifier.push(lo);
            nullifier.push(hi);
        }

        // 3. ElGamal under the joint key, one-hot within every question.
        let joint_key = ec::add_virtual_point(&mut b);
        ec::assert_on_curve(&mut b, joint_key);
        let option_count = b.add_virtual_target();
        let active: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let chosen: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let one = b.one();
        b.connect(active[0].target, one);
        b.connect(active[1].target, one);
        let mut active_sum = b.zero();
        for i in 0..MAX_OPTIONS {
            if i + 1 < MAX_OPTIONS {
                // Active options are a prefix: active[i+1] implies active[i].
                let not_prev = b.not(active[i]);
                let gap = b.mul(active[i + 1].target, not_prev.target);
                b.assert_zero(gap);
            }
            let inactive = b.not(active[i]);
            let stray = b.mul(chosen[i].target, inactive.target);
            b.assert_zero(stray);
            active_sum = b.add(active_sum, active[i].target);
        }
        b.connect(active_sum, option_count);
        let (question_starts, starts) = crate::gadgets::question_starts(&mut b, &active);
        // Votes in the current question, reset where a question opens. Where a question ends
        // (an active option followed by an inactive one or by the next question's first),
        // the count must be exactly one.
        let zero = b.zero();
        let mut run = zero;
        for i in 0..MAX_OPTIONS {
            let kept = b.select(starts[i], zero, run);
            run = b.add(kept, chosen[i].target);
            let ends = if i + 1 < MAX_OPTIONS {
                // 1 - active[i+1] + starts[i+1] is a bit: a start is always active.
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

        let g = ec::generator_target(&mut b);
        let mut c_words = vec![option_count];
        let mut randomness = Vec::with_capacity(MAX_OPTIONS);
        for i in 0..MAX_OPTIONS {
            let bits: Vec<BoolTarget> = (0..SCALAR_BITS).map(|_| b.add_virtual_bool_target_safe()).collect();
            let c1 = ec::generator_mul(&mut b, &bits);
            let shared = ec::scalar_mul_windowed(&mut b, joint_key, &bits);
            let plus_g = ec::point_add(&mut b, shared, g);
            let c2 = ec::point_select(&mut b, chosen[i], plus_g, shared);
            for w in c1.limbs().into_iter().chain(c2.limbs()) {
                c_words.push(b.select(active[i], w, zero));
            }
            randomness.push(bits);
        }
        let commitment = hash_t(&mut b, c_words);

        let key = crate::gadgets::election_key_of(&mut b, joint_key, option_count, question_starts);

        b.register_public_inputs(&domain.elements);
        b.register_public_input(election_id);
        b.register_public_inputs(&eligible_root.elements);
        b.register_public_inputs(&nullifier);
        b.register_public_inputs(&commitment.elements);
        b.register_public_inputs(&key.elements);
        let data = b.build::<C>();
        Self {
            data,
            domain,
            election_id,
            eligible_root,
            trapdoor,
            secret,
            roll_index,
            roll_siblings,
            joint_key,
            option_count,
            active,
            starts,
            chosen,
            randomness,
        }
    }

    /// Encrypt and prove a ballot: one choice per question.
    pub fn prove(&self, who: &VoterSecret, what: &VoterStatement) -> Result<SignedBallot> {
        layout(&what.question_sizes)?;
        let mut chosen = chosen_vector(&what.question_sizes, &what.choices)?;
        chosen.resize(MAX_OPTIONS, false);
        self.prove_with(who, what, &chosen)
    }

    /// Prove with an explicit choice vector (`MAX_OPTIONS` entries), unchecked (tests use it
    /// to attempt invalid votes). The layout still comes from `what.question_sizes`, which
    /// tests may also make invalid.
    pub fn prove_with(&self, who: &VoterSecret, what: &VoterStatement, chosen: &[bool]) -> Result<SignedBallot> {
        let option_count = what.option_count();
        ensure!(what.randomness.len() == option_count, "one randomness per option");
        let mut starts = vec![false; MAX_OPTIONS];
        let mut at = 0;
        for &size in &what.question_sizes {
            if at < MAX_OPTIONS {
                starts[at] = true;
            }
            at += size;
        }
        let ciphertexts = what
            .randomness
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let c1 = generator().mul(r);
                let shared = what.joint_key.mul(r);
                (c1, if chosen[i] { shared.add(generator()) } else { shared })
            })
            .collect();
        let mut pw = PartialWitness::new();
        pw.set_hash_target(self.domain, what.domain)?;
        pw.set_target(self.election_id, F::from_canonical_u32(what.election_id))?;
        pw.set_hash_target(self.eligible_root, what.eligible_root)?;
        for i in 0..4 {
            pw.set_target(self.trapdoor[i], who.trapdoor[i])?;
            pw.set_target(self.secret[i], who.secret[i])?;
        }
        pw.set_target(self.roll_index, F::from_canonical_u32(who.roll_index))?;
        for (t, v) in self.roll_siblings.iter().zip(&who.roll_siblings) {
            pw.set_hash_target(*t, *v)?;
        }
        ec::set_point(&mut pw, &self.joint_key, what.joint_key)?;
        pw.set_target(self.option_count, F::from_canonical_usize(option_count))?;
        // Unused options still need a scalar; any fixed one will do (they are masked out).
        let filler = BigUint::from(1u32);
        for i in 0..MAX_OPTIONS {
            pw.set_bool_target(self.active[i], i < option_count)?;
            pw.set_bool_target(self.starts[i], starts[i])?;
            pw.set_bool_target(self.chosen[i], chosen[i])?;
            let r = what.randomness.get(i).unwrap_or(&filler);
            for (t, bit) in self.randomness[i].iter().zip(scalar_bits(r)) {
                pw.set_bool_target(*t, bit)?;
            }
        }
        let proof = self.data.prove(pw)?;
        let claim = VoterClaim::of(&proof.public_inputs);
        Ok(SignedBallot {
            election_id: what.election_id,
            nullifier: claim.nullifier,
            commitment: claim.commitment,
            ciphertexts,
            proof,
        })
    }
}

/// Public inputs of a voter proof.
#[derive(Clone, Debug, PartialEq)]
pub struct VoterClaim {
    pub domain: Digest,
    pub election_id: u32,
    pub eligible_root: Digest,
    pub nullifier: [u32; NULLIFIER_LIMBS],
    pub commitment: Digest,
    pub election_key: Digest,
}

impl VoterClaim {
    pub fn of(pi: &[F]) -> Self {
        let d = |i: usize| Digest { elements: [pi[i], pi[i + 1], pi[i + 2], pi[i + 3]] };
        Self {
            domain: d(0),
            election_id: pi[4].to_canonical_u64() as u32,
            eligible_root: d(5),
            nullifier: std::array::from_fn(|k| pi[9 + k].to_canonical_u64() as u32),
            commitment: d(17),
            election_key: d(21),
        }
    }
}
