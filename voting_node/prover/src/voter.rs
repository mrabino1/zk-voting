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
//!   [21..25) election key    Poseidon(joint key (10), option count)
//!
//! It proves:
//!   1. leaf = Poseidon(trapdoor(4), secret(4)) is in the roll at some index.
//!   2. nullifier = canonical 32-bit limbs of Poseidon(secret(4), election id, domain(4)).
//!   3. For each option i < option count (2..8): c1 = r_i G, c2 = m_i G + r_i PK on ecGFp5,
//!      with m one-hot. The joint key PK is on the curve.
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

pub fn election_key(joint_key: Point, option_count: usize) -> Digest {
    let mut v = joint_key.limbs().to_vec();
    v.push(F::from_canonical_usize(option_count));
    hash(&v)
}

pub fn encrypt(joint_key: Point, choice: usize, randomness: &[BigUint]) -> Vec<Ciphertext> {
    randomness
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let c1 = generator().mul(r);
            let shared = joint_key.mul(r);
            (c1, if i == choice { shared.add(generator()) } else { shared })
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
    pub option_count: usize,
    pub choice: usize,
    pub randomness: Vec<BigUint>,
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

        // 3. One-hot ElGamal under the joint key.
        let joint_key = ec::add_virtual_point(&mut b);
        ec::assert_on_curve(&mut b, joint_key);
        let option_count = b.add_virtual_target();
        let active: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let chosen: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let one = b.one();
        b.connect(active[0].target, one);
        b.connect(active[1].target, one);
        let mut active_sum = b.zero();
        let mut chosen_sum = b.zero();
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
            chosen_sum = b.add(chosen_sum, chosen[i].target);
        }
        b.connect(active_sum, option_count);
        b.connect(chosen_sum, one);

        let g = ec::generator_target(&mut b);
        let zero = b.zero();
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

        let mut k_words = joint_key.limbs().to_vec();
        k_words.push(option_count);
        let key = hash_t(&mut b, k_words);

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
            chosen,
            randomness,
        }
    }

    /// Encrypt and prove a ballot.
    pub fn prove(&self, who: &VoterSecret, what: &VoterStatement) -> Result<SignedBallot> {
        ensure!((2..=MAX_OPTIONS).contains(&what.option_count), "option count out of range");
        ensure!(what.choice < what.option_count, "choice out of range");
        let chosen: Vec<bool> = (0..MAX_OPTIONS).map(|i| i == what.choice).collect();
        self.prove_with(who, what, &chosen)
    }

    /// Prove with an explicit choice vector, unchecked (tests use it to attempt invalid votes).
    pub fn prove_with(&self, who: &VoterSecret, what: &VoterStatement, chosen: &[bool]) -> Result<SignedBallot> {
        ensure!(what.randomness.len() == what.option_count, "one randomness per option");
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
        pw.set_target(self.option_count, F::from_canonical_usize(what.option_count))?;
        // Unused options still need a scalar; any fixed one will do (they are masked out).
        let filler = BigUint::from(1u32);
        for i in 0..MAX_OPTIONS {
            pw.set_bool_target(self.active[i], i < what.option_count)?;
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
