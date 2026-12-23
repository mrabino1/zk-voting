//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! SHA-256 in circuits, over 32-bit words (`gates/sha.rs`), for everything that L1 hashes with
//! its precompile. Every message here is a whole number of words with a length that is fixed
//! when the circuit is built, so the padding is constant. A message word is proved to be below
//! 2^32 by being hashed.

use plonky2::field::types::{Field, PrimeField64};
use plonky2::iop::target::Target;

use crate::config::{Builder, F};
use crate::gates::sha::{rounds, ShaA, ShaE, ShaW};
use crate::gates::RuleGate;

pub const K: [u32; 64] = [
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

/// A digest as eight big-endian words.
pub type Words8 = [Target; 8];

/// (word, s0(word), s1(word)) of the sum of `terms` mod 2^32.
fn add_words(b: &mut Builder, terms: &[Target]) -> (Target, Target, Target) {
    let (row, op) = b.find_slot(RuleGate::<ShaW>::new(), &[], &[]);
    let zero = b.zero();
    for i in 0..4 {
        b.connect(Target::wire(row, ShaW::terms(op) + i), *terms.get(i).unwrap_or(&zero));
    }
    let at = ShaW::word(op);
    (Target::wire(row, at), Target::wire(row, at + 1), Target::wire(row, at + 2))
}

/// The next two values after x = [x_{i-3}, x_{i-2}, x_{i-1}], given the sums of the other terms.
fn two_rounds(b: &mut Builder, k: Option<[u32; 2]>, x: [Target; 3], sums: [Target; 2]) -> [Target; 2] {
    let row = match k {
        Some(k) => b.add_gate(RuleGate::<ShaE>::new(), k.map(F::from_canonical_u32).to_vec()),
        None => b.add_gate(RuleGate::<ShaA>::new(), vec![]),
    };
    for (i, t) in x.into_iter().enumerate() {
        b.connect(Target::wire(row, rounds::WORDS + i), t);
    }
    for (i, t) in sums.into_iter().enumerate() {
        b.connect(Target::wire(row, rounds::SUMS + i), t);
    }
    [Target::wire(row, rounds::OUT), Target::wire(row, rounds::OUT + 1)]
}

/// One block. `state` must hold 32-bit words (the initial constants, or an earlier result).
fn compress(b: &mut Builder, state: Words8, block: &[Target]) -> Words8 {
    let mut w: Vec<(Target, Target, Target)> = Vec::with_capacity(64);
    for t in 0..64 {
        let next = if t < 16 {
            let v = add_words(b, &[block[t]]);
            // The word itself, so nothing was cut off: it is below 2^32.
            b.connect(v.0, block[t]);
            v
        } else {
            add_words(b, &[w[t - 16].0, w[t - 7].0, w[t - 15].1, w[t - 2].2])
        };
        w.push(next);
    }
    // a[i + 4] is a_i, and a[0..4] are d c b a of the state; e likewise.
    let mut a: Vec<Target> = (0..4).map(|i| state[3 - i]).collect();
    let mut e: Vec<Target> = (0..4).map(|i| state[7 - i]).collect();
    for i in (0..64).step_by(2) {
        let sums = std::array::from_fn(|r| {
            let s = b.add(a[i + r], e[i + r]);
            b.add(s, w[i + r].0)
        });
        e.extend(two_rounds(b, Some([K[i], K[i + 1]]), [e[i + 1], e[i + 2], e[i + 3]], sums));
        let sums = std::array::from_fn(|r| b.sub(e[i + 4 + r], a[i + r]));
        a.extend(two_rounds(b, None, [a[i + 1], a[i + 2], a[i + 3]], sums));
    }
    std::array::from_fn(|j| {
        let last = if j < 4 { a[67 - j] } else { e[71 - j] };
        add_words(b, &[state[j], last]).0
    })
}

/// SHA-256 of a message of big-endian words.
pub fn sha256(b: &mut Builder, message: &[Target]) -> Words8 {
    let mut m = message.to_vec();
    let zero = b.zero();
    m.push(b.constant(F::from_canonical_u32(1 << 31)));
    while m.len() % 16 != 14 {
        m.push(zero);
    }
    let bits = message.len() as u64 * 32;
    m.push(b.constant(F::from_canonical_u32((bits >> 32) as u32)));
    m.push(b.constant(F::from_canonical_u32(bits as u32)));
    let mut state = H0.map(|h| b.constant(F::from_canonical_u32(h)));
    for block in m.chunks(16) {
        state = compress(b, state, block);
    }
    state
}

/// Big-endian words of bytes; the length must be a multiple of four.
pub fn words(bytes: &[u8]) -> Vec<u32> {
    assert_eq!(bytes.len() % 4, 0);
    bytes.chunks(4).map(|c| u32::from_be_bytes(c.try_into().unwrap())).collect()
}

/// A field element as the 8 bytes L1 has for it.
pub fn element_bytes(e: F) -> [u8; 8] {
    e.to_canonical_u64().to_be_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{config, C};
    use plonky2::fri::reduction_strategies::FriReductionStrategy;
    use plonky2::iop::witness::{PartialWitness, WitnessWrite};
    use plonky2::plonk::circuit_builder::CircuitBuilder;
    use sha2::{Digest, Sha256};

    #[test]
    fn it_is_sha256() {
        for len in [0usize, 4, 52, 56, 64, 68, 200] {
            let msg: Vec<u8> = (0..len).map(|i| (i * 37 + 200) as u8).collect();
            let mut b = CircuitBuilder::new(config(3, 28, FriReductionStrategy::ConstantArityBits(4, 5)));
            let t = b.add_virtual_targets(len / 4);
            let d = sha256(&mut b, &t);
            b.register_public_inputs(&d);
            let rows = b.num_gates();
            let data = b.build::<C>();
            let mut pw = PartialWitness::new();
            for (t, w) in t.iter().zip(words(&msg)) {
                pw.set_target(*t, F::from_canonical_u32(w)).unwrap();
            }
            let proof = data.prove(pw).unwrap();
            let got: Vec<u32> = proof.public_inputs.iter().map(|v| v.to_canonical_u64() as u32).collect();
            assert_eq!(got, words(&Sha256::digest(&msg)), "{len} bytes");
            println!("sha256 of {len} bytes: {rows} rows");
            data.verify(proof).unwrap();
        }
    }

    /// A message word of 2^32 or more has no proof.
    #[test]
    fn an_oversized_word_is_refused() {
        let mut b = CircuitBuilder::new(config(3, 28, FriReductionStrategy::ConstantArityBits(4, 5)));
        let t = b.add_virtual_target();
        sha256(&mut b, &[t]);
        let data = b.build::<C>();
        let mut pw = PartialWitness::new();
        pw.set_target(t, F::from_canonical_u64(1 << 32)).unwrap();
        assert!(data.prove(pw).is_err());
    }
}
