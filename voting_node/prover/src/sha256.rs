//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! SHA-256 in-circuit over bits, for the commitment L1 recomputes with its precompile.
//! A word is 32 BoolTargets, index 0 the least significant bit. Messages have a length fixed
//! when the circuit is built, so padding is constant.

use plonky2::field::types::Field;
use plonky2::iop::target::{BoolTarget, Target};

use crate::gadgets::Builder;
use crate::state::F;

pub type Word = [BoolTarget; 32];

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
    0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
    0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
];
const H0: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

fn xor(b: &mut Builder, x: BoolTarget, y: BoolTarget) -> BoolTarget {
    let xy = b.mul(x.target, y.target);
    let s = b.add(x.target, y.target);
    let one = b.one();
    // -2 xy + s
    BoolTarget::new_unsafe(b.arithmetic(F::NEG_ONE + F::NEG_ONE, F::ONE, xy, one, s))
}

fn xor3(b: &mut Builder, x: BoolTarget, y: BoolTarget, z: BoolTarget) -> BoolTarget {
    let t = xor(b, x, y);
    xor(b, t, z)
}

fn const_word(b: &mut Builder, v: u32) -> Word {
    std::array::from_fn(|i| b.constant_bool((v >> i) & 1 == 1))
}

fn rotr(w: &Word, n: usize) -> Word {
    std::array::from_fn(|i| w[(i + n) % 32])
}

fn shr(b: &mut Builder, w: &Word, n: usize) -> Word {
    std::array::from_fn(|i| if i + n < 32 { w[i + n] } else { b._false() })
}

fn xor3_words(b: &mut Builder, x: &Word, y: &Word, z: &Word) -> Word {
    std::array::from_fn(|i| xor3(b, x[i], y[i], z[i]))
}

fn value(b: &mut Builder, w: &Word) -> Target {
    b.le_sum(w.iter())
}

/// Sum of words mod 2^32.
fn add_words(b: &mut Builder, words: &[&Word], constant: u32) -> Word {
    let mut acc = b.constant(F::from_canonical_u32(constant));
    for w in words {
        let v = value(b, w);
        acc = b.add(acc, v);
    }
    let extra = (usize::BITS - (words.len() + 1).leading_zeros()) as usize;
    let bits = b.split_le(acc, 32 + extra);
    std::array::from_fn(|i| bits[i])
}

/// One compression of a 512-bit block (16 words) into the state.
pub fn compress(b: &mut Builder, state: &[Word; 8], block: &[Word; 16]) -> [Word; 8] {
    let mut w: Vec<Word> = block.to_vec();
    for t in 16..64 {
        let s0 = {
            let (r7, r18, s3) = (rotr(&w[t - 15], 7), rotr(&w[t - 15], 18), shr(b, &w[t - 15], 3));
            xor3_words(b, &r7, &r18, &s3)
        };
        let s1 = {
            let (r17, r19, s10) = (rotr(&w[t - 2], 17), rotr(&w[t - 2], 19), shr(b, &w[t - 2], 10));
            xor3_words(b, &r17, &r19, &s10)
        };
        let next = add_words(b, &[&w[t - 16], &s0, &w[t - 7], &s1], 0);
        w.push(next);
    }
    let [mut a, mut bb, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for t in 0..64 {
        let big_s1 = xor3_words(b, &rotr(&e, 6), &rotr(&e, 11), &rotr(&e, 25));
        // ch = g + e (f - g)
        let ch: Word = std::array::from_fn(|i| {
            let d_fg = b.sub(f[i].target, g[i].target);
            BoolTarget::new_unsafe(b.mul_add(e[i].target, d_fg, g[i].target))
        });
        let big_s0 = xor3_words(b, &rotr(&a, 2), &rotr(&a, 13), &rotr(&a, 22));
        // maj = bc + a (b xor c)
        let maj: Word = std::array::from_fn(|i| {
            let bc = b.mul(bb[i].target, c[i].target);
            let x = xor(b, bb[i], c[i]);
            BoolTarget::new_unsafe(b.mul_add(a[i].target, x.target, bc))
        });
        let new_e = add_words(b, &[&d, &h, &big_s1, &ch, &w[t]], K[t]);
        let new_a = add_words(b, &[&h, &big_s1, &ch, &w[t], &big_s0, &maj], K[t]);
        h = g;
        g = f;
        f = e;
        e = new_e;
        d = c;
        c = bb;
        bb = a;
        a = new_a;
    }
    let out = [a, bb, c, d, e, f, g, h];
    std::array::from_fn(|i| add_words(b, &[&state[i], &out[i]], 0))
}

/// SHA-256 of a message given as big-endian bits (a multiple of 8, fixed length).
pub fn sha256(b: &mut Builder, message: &[BoolTarget]) -> [Word; 8] {
    assert_eq!(message.len() % 8, 0);
    let len = message.len() as u64;
    let mut bits = message.to_vec();
    bits.push(b._true());
    while bits.len() % 512 != 448 {
        bits.push(b._false());
    }
    for i in (0..64).rev() {
        bits.push(b.constant_bool((len >> i) & 1 == 1));
    }
    let mut state: [Word; 8] = std::array::from_fn(|i| const_word(b, H0[i]));
    for chunk in bits.chunks(512) {
        // Big-endian bits to words with index 0 = least significant bit.
        let block: [Word; 16] = std::array::from_fn(|j| std::array::from_fn(|i| chunk[32 * j + 31 - i]));
        state = compress(b, &state, &block);
    }
    state
}

/// Big-endian bits of a digest.
pub fn digest_bits(d: &[Word; 8]) -> Vec<BoolTarget> {
    d.iter().flat_map(|w| (0..32).rev().map(move |i| w[i])).collect()
}

/// Each word's value (big-endian word order), for public inputs.
pub fn digest_words(b: &mut Builder, d: &[Word; 8]) -> [Target; 8] {
    std::array::from_fn(|i| value(b, &d[i]))
}

/// Big-endian bits of the low `n` bits of `t` (t must be below 2^n; this range-checks it).
pub fn be_bits(b: &mut Builder, t: Target, n: usize) -> Vec<BoolTarget> {
    let mut bits = b.split_le(t, n);
    bits.reverse();
    bits
}

/// Big-endian bits of a canonical Goldilocks element as 8 bytes.
pub fn element_bits(b: &mut Builder, t: Target) -> Vec<BoolTarget> {
    let (lo, hi) = b.split_low_high(t, 32, 64);
    let max_hi = b.constant(F::from_canonical_u64(u32::MAX as u64));
    let at_max = b.is_equal(hi, max_hi);
    let bad = b.mul(at_max.target, lo);
    b.assert_zero(bad);
    let mut out = be_bits(b, hi, 32);
    out.extend(be_bits(b, lo, 32));
    out
}

/// Bits of a constant byte string.
pub fn const_bytes(b: &mut Builder, bytes: &[u8]) -> Vec<BoolTarget> {
    bytes.iter().flat_map(|&x| (0..8).rev().map(move |i| (x >> i) & 1 == 1)).map(|v| b.constant_bool(v)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use plonky2::iop::witness::{PartialWitness, WitnessWrite};
    use plonky2::plonk::circuit_data::CircuitConfig;
    use plonky2::plonk::config::PoseidonGoldilocksConfig;
    use plonky2::field::types::PrimeField64;
    use sha2::{Digest, Sha256};

    #[test]
    fn matches_sha2_for_several_lengths() {
        for len in [0usize, 3, 55, 56, 64, 101, 140] {
            let mut b = Builder::new(CircuitConfig::standard_recursion_config());
            let msg: Vec<BoolTarget> = (0..len * 8).map(|_| b.add_virtual_bool_target_safe()).collect();
            let d = sha256(&mut b, &msg);
            let words = digest_words(&mut b, &d);
            b.register_public_inputs(&words);
            let data = b.build::<PoseidonGoldilocksConfig>();
            if len == 64 {
                println!("sha256 of 64 bytes (2 blocks): 2^{} rows", data.common.degree_bits());
            }
            let bytes: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            let mut pw = PartialWitness::new();
            for (i, t) in msg.iter().enumerate() {
                pw.set_bool_target(*t, (bytes[i / 8] >> (7 - i % 8)) & 1 == 1).unwrap();
            }
            let proof = data.prove(pw).unwrap();
            let expected = Sha256::digest(&bytes);
            let got: Vec<u8> = proof.public_inputs.iter().flat_map(|w| (w.to_canonical_u64() as u32).to_be_bytes()).collect();
            assert_eq!(got, expected.to_vec(), "length {len}");
        }
    }
}

/// The ops chain carried between proofs as eight 32-bit words (big-endian word order).
pub type OpsWords = [Target; 8];

pub fn words_from_values(b: &mut Builder, w: &OpsWords) -> [Word; 8] {
    std::array::from_fn(|i| {
        let bits = b.split_le(w[i], 32);
        std::array::from_fn(|k| bits[k])
    })
}

pub fn select_words(b: &mut Builder, cond: BoolTarget, x: &[Word; 8], y: &[Word; 8]) -> [Word; 8] {
    std::array::from_fn(|i| std::array::from_fn(|k| BoolTarget::new_unsafe(b.select(cond, x[i][k].target, y[i][k].target))))
}

/// ops' = sha256(ops || record).
pub fn append_record(b: &mut Builder, ops: &[Word; 8], record: &[BoolTarget]) -> [Word; 8] {
    let mut msg = digest_bits(ops);
    msg.extend_from_slice(record);
    sha256(b, &msg)
}

pub fn const_byte_bits(b: &mut Builder, byte: u8) -> Vec<BoolTarget> {
    const_bytes(b, &[byte])
}

pub fn falses(b: &mut Builder, n: usize) -> Vec<BoolTarget> {
    (0..n).map(|_| b._false()).collect()
}

pub fn ops_from_bytes(ops: &crate::state::OpsHash) -> [F; 8] {
    std::array::from_fn(|i| F::from_canonical_u32(u32::from_be_bytes(ops[4 * i..4 * i + 4].try_into().unwrap())))
}

pub fn ops_to_bytes(words: &[F]) -> crate::state::OpsHash {
    use plonky2::field::types::PrimeField64;
    let mut out = [0u8; 32];
    for (i, w) in words.iter().take(8).enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&(w.to_canonical_u64() as u32).to_be_bytes());
    }
    out
}
