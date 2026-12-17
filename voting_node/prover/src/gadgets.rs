//! NOT FOR PROFIT - civic public good, not a commercial product.
//! Circuit helpers shared by the ballot chunk and the priority circuit.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::WitnessWrite;
use plonky2::plonk::circuit_builder::CircuitBuilder;

use crate::ecgfp5_gadget::{self as ec, PointTarget};
use crate::state::{ElectionLeaf, F, NULLIFIER_LIMBS};
use crate::voter::MAX_OPTIONS;

pub type Builder = CircuitBuilder<F, 2>;

pub fn hash_targets(b: &mut Builder, inputs: Vec<Target>) -> HashOutTarget {
    b.hash_n_to_hash_no_pad::<PoseidonHash>(inputs)
}

pub fn hash_slice(pi: &[Target], at: usize) -> HashOutTarget {
    HashOutTarget { elements: [pi[at], pi[at + 1], pi[at + 2], pi[at + 3]] }
}

pub fn constant_hash(b: &mut Builder, h: crate::state::Digest) -> HashOutTarget {
    HashOutTarget { elements: std::array::from_fn(|i| b.constant(h.elements[i])) }
}

pub fn select_hash(b: &mut Builder, cond: BoolTarget, x: HashOutTarget, y: HashOutTarget) -> HashOutTarget {
    let elements = std::array::from_fn(|i| b.select(cond, x.elements[i], y.elements[i]));
    HashOutTarget { elements }
}

/// x == y whenever cond is set.
pub fn assert_eq_if(b: &mut Builder, cond: BoolTarget, x: Target, y: Target) {
    let d = b.sub(x, y);
    let m = b.mul(cond.target, d);
    b.assert_zero(m);
}

pub fn assert_hash_eq_if(b: &mut Builder, cond: BoolTarget, x: HashOutTarget, y: HashOutTarget) {
    for i in 0..4 {
        assert_eq_if(b, cond, x.elements[i], y.elements[i]);
    }
}

pub fn hashes_equal(b: &mut Builder, x: HashOutTarget, y: HashOutTarget) -> BoolTarget {
    let mut all = b._true();
    for i in 0..4 {
        let e = b.is_equal(x.elements[i], y.elements[i]);
        all = b.and(all, e);
    }
    all
}

pub fn is_zero_hash(b: &mut Builder, h: HashOutTarget) -> BoolTarget {
    let zero = b.zero();
    let mut all = b._true();
    for e in h.elements {
        let z = b.is_equal(e, zero);
        all = b.and(all, z);
    }
    all
}

/// Root of a sparse tree from a leaf: bit i picks the side at level i, from the leaves.
pub fn root_from(b: &mut Builder, leaf: HashOutTarget, bits: &[BoolTarget], siblings: &[HashOutTarget]) -> HashOutTarget {
    let mut h = leaf;
    for (bit, sib) in bits.iter().zip(siblings) {
        let mut v: Vec<Target> = (0..4).map(|i| b.select(*bit, sib.elements[i], h.elements[i])).collect();
        v.extend((0..4).map(|i| b.select(*bit, h.elements[i], sib.elements[i])));
        h = hash_targets(b, v);
    }
    h
}

/// Canonical 32-bit limbs of a digest (lo, hi per element), as `voter::nullifier_limbs`.
pub fn canonical_limbs(b: &mut Builder, h: HashOutTarget) -> Vec<Target> {
    let max_hi = b.constant(F::from_canonical_u64(u32::MAX as u64));
    let mut out = Vec::with_capacity(NULLIFIER_LIMBS);
    for e in h.elements {
        let (lo, hi) = b.split_low_high(e, 32, 64);
        // A value of p or more is not canonical: hi == 2^32 - 1 forces lo == 0.
        let at_max = b.is_equal(hi, max_hi);
        let bad = b.mul(at_max.target, lo);
        b.assert_zero(bad);
        out.push(lo);
        out.push(hi);
    }
    out
}

/// 256 key bits from eight 32-bit limbs.
pub fn limb_bits(b: &mut Builder, limbs: &[Target]) -> Vec<BoolTarget> {
    limbs.iter().flat_map(|&l| b.split_le(l, 32)).collect()
}

/// a < b for values below 2^32.
pub fn less_than_32(b: &mut Builder, x: Target, y: Target) -> BoolTarget {
    let shift = b.constant(F::from_canonical_u64(1 << 32));
    let d = b.add(x, shift);
    let d = b.sub(d, y);
    let bits = b.split_le(d, 33);
    b.not(bits[32])
}

#[derive(Clone, Copy)]
pub struct LeafTargets {
    pub config: HashOutTarget,
    pub election_key: HashOutTarget,
    pub eligible_root: HashOutTarget,
    pub members_root: HashOutTarget,
    pub nullifier_root: HashOutTarget,
    pub accumulator: HashOutTarget,
    pub roll_size: Target,
    pub ballot_count: Target,
    pub status: Target,
    pub start_time: Target,
    pub cutoff_time: Target,
}

impl LeafTargets {
    pub fn new(b: &mut Builder) -> Self {
        Self {
            config: b.add_virtual_hash(),
            election_key: b.add_virtual_hash(),
            eligible_root: b.add_virtual_hash(),
            members_root: b.add_virtual_hash(),
            nullifier_root: b.add_virtual_hash(),
            accumulator: b.add_virtual_hash(),
            roll_size: b.add_virtual_target(),
            ballot_count: b.add_virtual_target(),
            status: b.add_virtual_target(),
            start_time: b.add_virtual_target(),
            cutoff_time: b.add_virtual_target(),
        }
    }

    /// The leaf hash, as `ElectionLeaf::hash`.
    pub fn hash(&self, b: &mut Builder) -> HashOutTarget {
        let mut v = Vec::with_capacity(29);
        for d in [
            self.config,
            self.election_key,
            self.eligible_root,
            self.members_root,
            self.nullifier_root,
            self.accumulator,
        ] {
            v.extend_from_slice(&d.elements);
        }
        v.extend([self.roll_size, self.ballot_count, self.status, self.start_time, self.cutoff_time]);
        hash_targets(b, v)
    }

    pub fn set(&self, pw: &mut impl WitnessWrite<F>, l: &ElectionLeaf) -> Result<()> {
        pw.set_hash_target(self.config, l.config)?;
        pw.set_hash_target(self.election_key, l.election_key)?;
        pw.set_hash_target(self.eligible_root, l.eligible_root)?;
        pw.set_hash_target(self.members_root, l.members_root)?;
        pw.set_hash_target(self.nullifier_root, l.nullifier_root)?;
        pw.set_hash_target(self.accumulator, l.accumulator)?;
        pw.set_target(self.roll_size, F::from_canonical_u64(l.roll_size))?;
        pw.set_target(self.ballot_count, F::from_canonical_u64(l.ballot_count))?;
        pw.set_target(self.status, F::from_canonical_u64(l.status))?;
        pw.set_target(self.start_time, F::from_canonical_u64(l.start_time))?;
        pw.set_target(self.cutoff_time, F::from_canonical_u64(l.cutoff_time))
    }
}

pub type CiphertextTargets = Vec<(PointTarget, PointTarget)>;

pub fn virtual_ciphertexts(b: &mut Builder) -> CiphertextTargets {
    (0..MAX_OPTIONS).map(|_| (ec::add_virtual_point(b), ec::add_virtual_point(b))).collect()
}

pub fn set_ciphertexts(pw: &mut impl WitnessWrite<F>, t: &CiphertextTargets, v: &[crate::voter::Ciphertext]) -> Result<()> {
    for ((t1, t2), (v1, v2)) in t.iter().zip(v) {
        ec::set_point(pw, t1, *v1)?;
        ec::set_point(pw, t2, *v2)?;
    }
    Ok(())
}

/// Poseidon(count, each used option's c1 and c2 limbs, zeros past the count): the voter
/// proof's ballot commitment.
pub fn commitment_of(b: &mut Builder, count: Target, options: &[BoolTarget], cts: &CiphertextTargets) -> HashOutTarget {
    let zero = b.zero();
    let mut words = vec![count];
    for (on, (c1, c2)) in options.iter().zip(cts) {
        for w in c1.limbs().into_iter().chain(c2.limbs()) {
            words.push(b.select(*on, w, zero));
        }
    }
    hash_targets(b, words)
}

pub fn accumulator_of(b: &mut Builder, acc: &CiphertextTargets) -> HashOutTarget {
    let words = acc.iter().flat_map(|(a1, a2)| a1.limbs().into_iter().chain(a2.limbs())).collect();
    hash_targets(b, words)
}

/// Option flags as a prefix of length `count` (no range check on count beyond the prefix).
pub fn option_prefix(b: &mut Builder, count: Target) -> Vec<BoolTarget> {
    let options: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
    let mut used = b.zero();
    for i in 0..MAX_OPTIONS {
        if i + 1 < MAX_OPTIONS {
            let not_prev = b.not(options[i]);
            let gap = b.mul(options[i + 1].target, not_prev.target);
            b.assert_zero(gap);
        }
        used = b.add(used, options[i].target);
    }
    b.connect(used, count);
    options
}

/// Poseidon(joint key, option count, question starts), as `voter::election_key`.
pub fn election_key_of(b: &mut Builder, joint_key: PointTarget, count: Target, question_starts: Target) -> HashOutTarget {
    let mut words = joint_key.limbs().to_vec();
    words.push(count);
    words.push(question_starts);
    hash_targets(b, words)
}

/// The ballot layout over the active options `options` (a prefix, from `option_prefix`):
/// witnessed bits, bit i set when option i opens a question, constrained to a valid layout
/// (option 0 opens a question, only active options open one, every question has at least
/// two options). Returns the layout as one value (`question starts`, as `BallotLayout`) and
/// its bits.
pub fn question_starts(b: &mut Builder, options: &[BoolTarget]) -> (Target, Vec<BoolTarget>) {
    let bits: Vec<BoolTarget> = (0..MAX_OPTIONS).map(|_| b.add_virtual_bool_target_safe()).collect();
    let one = b.one();
    b.connect(bits[0].target, one);
    for i in 0..MAX_OPTIONS {
        let inactive = b.not(options[i]);
        let stray = b.mul(bits[i].target, inactive.target);
        b.assert_zero(stray);
        if i + 1 < MAX_OPTIONS {
            // A question that opens at i continues at i + 1: active there, and not a new start.
            let gone = b.sub(one, options[i + 1].target);
            let boundary = b.add(gone, bits[i + 1].target);
            let short = b.mul(bits[i].target, boundary);
            b.assert_zero(short);
        } else {
            b.assert_zero(bits[i].target);
        }
    }
    let value = b.le_sum(bits.iter());
    (value, bits)
}
