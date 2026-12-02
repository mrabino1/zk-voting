//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Poseidon over BN254 (width 4) as a Plonky2 Merkle-tree hasher, for the last proof before
//! the Groth16 wrap: a BN254 circuit verifies BN254 hashes cheaply. This is a line-for-line
//! port of gnark-plonky2-verifier's `poseidon/bn254.go` (MIT, Succinct Labs), so the Go
//! verifier recomputes the same Merkle roots:
//! - three Goldilocks elements are packed little-endian into one BN254 lane;
//! - `hash_no_pad` absorbs nine elements per permutation into lanes 1..3 (overwrite mode);
//! - `two_to_one(l, r)` permutes [0, 0, l, r]; the output is lane 0;
//! - a hash is observed by the challenger as five 56-bit chunks of its 254 bits.
//! The challenger itself still uses the Goldilocks Poseidon sponge, as the Go verifier does.

use std::fmt;
use std::str::FromStr;
use std::sync::OnceLock;

use ark_bn254::Fr;
use ark_ff::{BigInteger, Field as _, PrimeField};
use plonky2::field::extension::quadratic::QuadraticExtension;
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::hash::poseidon::{PoseidonHash, PoseidonPermutation};
use plonky2::plonk::config::{GenericConfig, GenericHashOut, Hasher};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::bn254_constants as k;

type F = GoldilocksField;
const WIDTH: usize = 4;
const FULL: usize = 8;
const PARTIAL: usize = 56;

struct Constants {
    c: Vec<Fr>,
    s: Vec<Fr>,
    m: [[Fr; 4]; 4],
    p: [[Fr; 4]; 4],
}

fn constants() -> &'static Constants {
    static K: OnceLock<Constants> = OnceLock::new();
    K.get_or_init(|| {
        let parse = |s: &str| Fr::from_str(s).unwrap_or_else(|_| panic!("bad constant"));
        Constants {
            c: k::C.iter().map(|s| parse(s)).collect(),
            s: k::S.iter().map(|s| parse(s)).collect(),
            m: k::M.map(|r| r.map(parse)),
            p: k::P.map(|r| r.map(parse)),
        }
    })
}

fn exp5(x: Fr) -> Fr {
    let x2 = x.square();
    x2.square() * x
}

fn ark(state: [Fr; WIDTH], at: usize) -> [Fr; WIDTH] {
    let c = &constants().c;
    std::array::from_fn(|i| state[i] + c[at + i])
}

fn mix(state: [Fr; WIDTH], m: &[[Fr; 4]; 4]) -> [Fr; WIDTH] {
    std::array::from_fn(|i| (0..WIDTH).map(|j| m[j][i] * state[j]).sum())
}

fn full_rounds(mut state: [Fr; WIDTH], first: bool) -> [Fr; WIDTH] {
    let k = constants();
    for i in 0..FULL / 2 - 1 {
        state = state.map(exp5);
        state = if first {
            ark(state, (i + 1) * WIDTH)
        } else {
            ark(state, (FULL / 2 + 1) * WIDTH + PARTIAL + i * WIDTH)
        };
        state = mix(state, &k.m);
    }
    state = state.map(exp5);
    if first {
        state = ark(state, (FULL / 2) * WIDTH);
        mix(state, &k.p)
    } else {
        mix(state, &k.m)
    }
}

fn partial_rounds(mut state: [Fr; WIDTH]) -> [Fr; WIDTH] {
    let k = constants();
    for i in 0..PARTIAL {
        state[0] = exp5(state[0]) + k.c[(FULL / 2 + 1) * WIDTH + i];
        let base = (WIDTH * 2 - 1) * i;
        let new0: Fr = (0..WIDTH).map(|j| k.s[base + j] * state[j]).sum();
        for x in 1..WIDTH {
            state[x] += state[0] * k.s[base + WIDTH + x - 1];
        }
        state[0] = new0;
    }
    state
}

pub fn permute(state: [Fr; WIDTH]) -> [Fr; WIDTH] {
    let state = ark(state, 0);
    let state = full_rounds(state, true);
    let state = partial_rounds(state);
    full_rounds(state, false)
}

/// Three Goldilocks elements packed little-endian into one BN254 element.
fn pack(elements: &[F]) -> Fr {
    let mut acc = Fr::from(0u64);
    let mut weight = Fr::from(1u64);
    let shift = Fr::from(1u128 << 64);
    for e in elements {
        acc += weight * Fr::from(e.to_canonical_u64());
        weight *= shift;
    }
    acc
}

#[derive(Copy, Clone, PartialEq, Eq)]
pub struct Bn254Hash(pub Fr);

impl fmt::Debug for Bn254Hash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl Bn254Hash {
    pub fn decimal(&self) -> String {
        self.0.into_bigint().to_string()
    }
}

impl Serialize for Bn254Hash {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.decimal())
    }
}

impl<'de> Deserialize<'de> for Bn254Hash {
    fn deserialize<De: Deserializer<'de>>(d: De) -> Result<Self, De::Error> {
        let s = String::deserialize(d)?;
        Fr::from_str(&s).map(Bn254Hash).map_err(|_| serde::de::Error::custom("bad BN254 element"))
    }
}

impl GenericHashOut<F> for Bn254Hash {
    fn to_bytes(&self) -> Vec<u8> {
        let mut b = self.0.into_bigint().to_bytes_le();
        b.resize(32, 0);
        b
    }

    fn from_bytes(bytes: &[u8]) -> Self {
        Bn254Hash(Fr::from_le_bytes_mod_order(bytes))
    }

    /// Five 56-bit chunks of the 254-bit value, as the Go challenger observes it.
    fn to_vec(&self) -> Vec<F> {
        let bits = self.0.into_bigint().to_bits_le();
        bits[..254]
            .chunks(56)
            .map(|chunk| {
                let v = chunk.iter().enumerate().fold(0u64, |acc, (i, &b)| acc | ((b as u64) << i));
                F::from_canonical_u64(v)
            })
            .collect()
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct PoseidonBn254Hash;

impl Hasher<F> for PoseidonBn254Hash {
    const HASH_SIZE: usize = 32;
    type Hash = Bn254Hash;
    type Permutation = PoseidonPermutation<F>;

    fn hash_no_pad(input: &[F]) -> Self::Hash {
        let mut state = [Fr::from(0u64); WIDTH];
        for chunk in input.chunks(9) {
            for (lane, triple) in chunk.chunks(3).enumerate() {
                state[lane + 1] = pack(triple);
            }
            state = permute(state);
        }
        Bn254Hash(state[0])
    }

    /// At most three elements are packed directly (as the Go verifier does); more are hashed.
    fn hash_or_noop(inputs: &[F]) -> Self::Hash {
        if inputs.len() <= 3 {
            Bn254Hash(pack(inputs))
        } else {
            Self::hash_no_pad(inputs)
        }
    }

    fn two_to_one(left: Self::Hash, right: Self::Hash) -> Self::Hash {
        let zero = Fr::from(0u64);
        Bn254Hash(permute([zero, zero, left.0, right.0])[0])
    }
}

/// Goldilocks Plonky2 with BN254 Poseidon Merkle trees: the configuration of the proof the
/// Groth16 wrapper verifies.
#[derive(Debug, Copy, Clone, Eq, PartialEq)]
pub struct PoseidonBn254GoldilocksConfig;

impl GenericConfig<2> for PoseidonBn254GoldilocksConfig {
    type F = F;
    type FE = QuadraticExtension<F>;
    type Hasher = PoseidonBn254Hash;
    type InnerHasher = PoseidonHash;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// iden3's Poseidon test vector for 3 inputs (t = 4): poseidon([1, 2, 3]) where the
    /// optimized permutation takes [0, 1, 2, 3].
    #[test]
    fn matches_the_iden3_test_vector() {
        let out = permute([Fr::from(0u64), Fr::from(1u64), Fr::from(2u64), Fr::from(3u64)]);
        assert_eq!(
            out[0].into_bigint().to_string(),
            "6542985608222806190361240322586112750744169038454362455181422643027100751666"
        );
    }

    #[test]
    fn to_vec_has_five_chunks_below_2_56() {
        let h = PoseidonBn254Hash::two_to_one(Bn254Hash(Fr::from(5u64)), Bn254Hash(Fr::from(7u64)));
        let v = h.to_vec();
        assert_eq!(v.len(), 5);
        assert!(v.iter().all(|e| e.to_canonical_u64() < 1 << 56));
    }
}
