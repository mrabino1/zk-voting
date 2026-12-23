//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Circuit helpers shared by all circuits: Poseidon, Merkle paths, words, comparisons.

use plonky2::field::types::{Field, PrimeField64};
use plonky2::hash::hash_types::{HashOutTarget, RichField};
use plonky2::hash::hashing::PlonkyPermutation;
use plonky2::hash::poseidon::PoseidonPermutation;
use plonky2::iop::generator::{GeneratedValues, SimpleGenerator};
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartitionWitness, Witness, WitnessWrite};
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::plonk::config::{AlgebraicHasher, Hasher};
use plonky2::util::serialization::{Buffer, IoResult, Read, Write};

use crate::config::{Builder, Digest, D, F, H};

pub fn hash(inputs: &[F]) -> Digest {
    H::hash_no_pad(inputs)
}

pub fn node(left: Digest, right: Digest) -> Digest {
    H::two_to_one(left, right)
}

pub fn hash_targets(b: &mut Builder, inputs: Vec<Target>) -> HashOutTarget {
    b.hash_n_to_hash_no_pad::<H>(inputs)
}

pub fn constant_digest(b: &mut Builder, h: Digest) -> HashOutTarget {
    b.constant_hash(h)
}

/// The hash of two children, with `h` on the right when `bit` is set.
pub fn merkle_step(b: &mut Builder, h: HashOutTarget, sibling: HashOutTarget, bit: BoolTarget) -> HashOutTarget {
    let zero = b.zero();
    let mut state = PoseidonPermutation::new(core::iter::repeat(zero));
    state.set_from_slice(&h.elements, 0);
    state.set_from_slice(&sibling.elements, 4);
    let out = H::permute_swapped(state, bit, b);
    HashOutTarget { elements: out.squeeze()[..4].try_into().unwrap() }
}

/// The root over a leaf: bit i of its index picks the side at level i, from the leaf up.
pub fn root_from(b: &mut Builder, leaf: HashOutTarget, bits: &[BoolTarget], siblings: &[HashOutTarget]) -> HashOutTarget {
    bits.iter().zip(siblings).fold(leaf, |h, (bit, s)| merkle_step(b, h, *s, *bit))
}

pub fn virtual_digests(b: &mut Builder, n: usize) -> Vec<HashOutTarget> {
    b.add_virtual_hashes(n)
}

pub fn select_digest(b: &mut Builder, cond: BoolTarget, x: HashOutTarget, y: HashOutTarget) -> HashOutTarget {
    HashOutTarget { elements: std::array::from_fn(|i| b.select(cond, x.elements[i], y.elements[i])) }
}

pub fn digests_equal(b: &mut Builder, x: HashOutTarget, y: HashOutTarget) -> BoolTarget {
    (0..4).fold(b._true(), |all, i| {
        let e = b.is_equal(x.elements[i], y.elements[i]);
        b.and(all, e)
    })
}

/// x == y whenever `on` is 1.
pub fn assert_equal_if(b: &mut Builder, on: Target, x: Target, y: Target) {
    let d = b.sub(x, y);
    let m = b.mul(on, d);
    b.assert_zero(m);
}

pub fn assert_digests_equal_if(b: &mut Builder, on: Target, x: HashOutTarget, y: HashOutTarget) {
    for i in 0..4 {
        assert_equal_if(b, on, x.elements[i], y.elements[i]);
    }
}

/// x < y, for values that are known to be below 2^32.
pub fn less_than(b: &mut Builder, x: Target, y: Target) -> BoolTarget {
    // y - x - 1 + 2^32 has bit 32 set exactly then.
    let d = b.sub(y, x);
    let d = b.add_const(d, F::from_canonical_u64((1 << 32) - 1));
    b.split_le(d, 33)[32]
}

/// x as hi 2^32 + lo, with hi and lo NOT proved to be words: that is done by hashing them.
pub fn split_words(b: &mut Builder, x: Target) -> [Target; 2] {
    let [hi, lo] = [b.add_virtual_target(), b.add_virtual_target()];
    b.add_simple_generator(SplitGenerator { x, hi, lo });
    let sum = b.mul_const_add(F::from_canonical_u64(1 << 32), hi, lo);
    b.connect(sum, x);
    [hi, lo]
}

/// Of the two ways to write a small number in 64 bits, only the one below p: hi = 2^32 - 1
/// forces lo = 0.
pub fn assert_canonical(b: &mut Builder, [hi, lo]: [Target; 2]) {
    let max = b.constant(F::from_canonical_u64(u32::MAX as u64));
    let at_max = b.is_equal(hi, max);
    let bad = b.mul(at_max.target, lo);
    b.assert_zero(bad);
}

/// A digest as the eight big-endian words of its 32 bytes on L1, not yet proved to be words.
pub fn digest_words(b: &mut Builder, d: HashOutTarget) -> Vec<Target> {
    d.elements.iter().flat_map(|e| split_words(b, *e)).collect()
}

#[derive(Clone, Debug, Default)]
pub struct SplitGenerator {
    x: Target,
    hi: Target,
    lo: Target,
}

impl SimpleGenerator<F, D> for SplitGenerator {
    fn id(&self) -> String {
        "zk-voting Split".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        vec![self.x]
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> anyhow::Result<()> {
        let v = witness.get_target(self.x).to_canonical_u64();
        out.set_target(self.hi, F::from_canonical_u64(v >> 32))?;
        out.set_target(self.lo, F::from_canonical_u64(v & 0xffff_ffff))
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_target(self.x)?;
        dst.write_target(self.hi)?;
        dst.write_target(self.lo)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self { x: src.read_target()?, hi: src.read_target()?, lo: src.read_target()? })
    }
}

/// The digest of eight big-endian words, each pair one element (mod p).
pub fn digest_of_words<T: RichField>(w: &[u32]) -> [T; 4] {
    std::array::from_fn(|i| T::from_noncanonical_u64(((w[2 * i] as u64) << 32) | w[2 * i + 1] as u64))
}
