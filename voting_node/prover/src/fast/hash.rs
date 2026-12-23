//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Plonky2's Poseidon on several states at once, and hash trees with it.

use std::simd::cmp::SimdPartialOrd;
use std::simd::num::{SimdInt, SimdUint};
use std::simd::{Select, Simd};

use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOut;
use plonky2::hash::merkle_tree::{MerkleCap, MerkleTree};
use plonky2::hash::poseidon::{Poseidon, PoseidonHash, ALL_ROUND_CONSTANTS};
use plonky2_maybe_rayon::*;

use crate::config::{Digest, F};

/// States hashed at once: what the processor this is built for has room for. 1 means that
/// Plonky2's own code is used.
pub const LANES: usize = if cfg!(target_feature = "avx512f") {
    8
} else if cfg!(target_feature = "avx2") {
    4
} else if cfg!(all(target_arch = "wasm32", target_feature = "simd128")) {
    2
} else {
    1
};

const WIDTH: usize = 12;
const RATE: usize = 8;
/// 2^64 = 2^32 - 1 mod p
const EPSILON: u64 = 0xffff_ffff;

type V<const N: usize> = Simd<u64, N>;
type State<const N: usize> = [V<N>; WIDTH];

/// a + b for any a and for b < p; the result is any number that is equal mod p.
#[inline(always)]
fn add<const N: usize>(a: V<N>, b: V<N>) -> V<N> {
    let s = a + b;
    s.simd_lt(a).select(s + V::splat(EPSILON), s)
}

/// lo + 2^64 hi
#[inline(always)]
fn reduce<const N: usize>(lo: V<N>, hi: V<N>) -> V<N> {
    let epsilon = V::splat(EPSILON);
    let thirty_two = V::splat(32);
    let (top, low) = (hi >> thirty_two, hi & epsilon);
    // 2^96 = -1
    let t = lo - top;
    let t = t.simd_gt(lo).select(t - epsilon, t);
    add(t, (low << thirty_two) - low)
}

/// Products of the lower and upper halves of a and b: ll, lh, hl, hh.
#[inline(always)]
fn halves<const N: usize>(a: V<N>, b: V<N>) -> [V<N>; 4] {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if N == 2 {
        // The compiler would multiply 64-bit numbers here, which costs three times as much.
        use std::arch::wasm32::{i32x4_shuffle, u64x2_extmul_low_u32x4, v128};
        // SAFETY: N is 2, so V<N> is a v128, and any bits are valid in both.
        let (a, b): (v128, v128) = unsafe { (std::mem::transmute_copy(&a), std::mem::transmute_copy(&b)) };
        let half = |x: v128| [i32x4_shuffle::<0, 2, 0, 2>(x, x), i32x4_shuffle::<1, 3, 1, 3>(x, x)];
        let ([al, ah], [bl, bh]) = (half(a), half(b));
        let out = [(al, bl), (al, bh), (ah, bl), (ah, bh)].map(|(x, y)| u64x2_extmul_low_u32x4(x, y));
        // SAFETY: as above.
        return unsafe { std::mem::transmute_copy(&out) };
    }
    let (mask, thirty_two) = (V::splat(EPSILON), V::splat(32));
    let (al, ah, bl, bh) = (a & mask, a >> thirty_two, b & mask, b >> thirty_two);
    [al * bl, al * bh, ah * bl, ah * bh]
}

#[inline(always)]
fn mul<const N: usize>(a: V<N>, b: V<N>) -> V<N> {
    let (mask, thirty_two) = (V::splat(EPSILON), V::splat(32));
    let [ll, lh, hl, hh] = halves(a, b);
    let mid = hl + (ll >> thirty_two);
    let mid2 = lh + (mid & mask);
    reduce((mid2 << thirty_two) | (ll & mask), hh + (mid >> thirty_two) + (mid2 >> thirty_two))
}

#[inline(always)]
fn sbox<const N: usize>(x: V<N>) -> V<N> {
    let x2 = mul(x, x);
    mul(mul(x2, x), mul(x2, x2))
}

/// The circulant part of the matrix over small numbers, as a product of polynomials mod
/// X^12 - 1 = (X^3 - 1)(X^3 + 1)(X^6 + 1) after a transform of size 4 (as `mds_multiply_freq` in
/// Plonky2, which has it from Winterfell), with the constants multiplied out.
#[inline(always)]
fn circulant<const N: usize>(s: [Simd<i64, N>; WIDTH]) -> [Simd<i64, N>; WIDTH] {
    let shl = |v: Simd<i64, N>, n: i64| v << Simd::splat(n);
    // For each of the three residues: the sums and differences of s_i, s_{i+3}, s_{i+6}, s_{i+9}.
    let split = |i: usize| {
        let (a, b) = (s[i] + s[i + 6], s[i + 3] + s[i + 9]);
        (a + b, a - b, s[i] - s[i + 6], s[i + 9] - s[i + 3])
    };
    let [(a0, c0, r0, i0), (a1, c1, r1, i1), (a2, c2, r2, i2)] = [split(0), split(1), split(2)];
    let sum = a0 + a1 + a2;
    let v = [shl(sum + a2, 4), shl(sum + a0, 4), shl(sum + a1, 4)];
    let re = [
        shl(r0, 1) + i0 + r1 + shl(i1, 4) + r2 - shl(i2, 2),
        shl(r1, 1) - shl(r0, 2) - i0 + i1 + r2 + shl(i2, 4),
        shl(r0, 4) - i0 - shl(r1, 2) - i1 + shl(r2, 1) + i2,
    ];
    let im = [
        shl(i0, 1) - r0 - shl(r1, 4) + i1 + shl(r2, 2) + i2,
        r0 - shl(i0, 2) - r1 + shl(i1, 1) - shl(r2, 4) + i2,
        r0 + shl(i0, 4) + r1 - shl(i1, 2) - r2 + shl(i2, 1),
    ];
    let w = [
        shl(c2, 3) - c0 - shl(c1, 1),
        -(shl(c0, 3) + c1 + shl(c2, 1)),
        shl(c0, 1) - shl(c1, 3) - c2,
    ];
    let mut out = [Simd::splat(0); WIDTH];
    for i in 0..3 {
        let (p, m) = (v[i] + w[i], v[i] - w[i]);
        out[i] = p + re[i];
        out[i + 6] = p - re[i];
        out[i + 3] = m - im[i];
        out[i + 9] = m + im[i];
    }
    out
}

/// The matrix, and then the next round's constants.
#[inline(always)]
fn linear<const N: usize>(s: &State<N>, constants: &[u64; WIDTH]) -> State<N> {
    let (mask, thirty_two) = (V::splat(EPSILON), V::splat(32));
    // On 32-bit halves nothing overflows: the matrix's rows sum to less than 2^9.
    let mut lo = circulant(s.map(|v| (v & mask).cast::<i64>())).map(|v| v.cast::<u64>());
    let mut hi = circulant(s.map(|v| (v >> thirty_two).cast::<i64>())).map(|v| v.cast::<u64>());
    // The matrix has 8 more in its first corner.
    let three = V::splat(3);
    lo[0] += (s[0] & mask) << three;
    hi[0] += (s[0] >> thirty_two) << three;
    std::array::from_fn(|i| {
        let l = lo[i] + V::splat(constants[i] & EPSILON);
        let h = hi[i] + V::splat(constants[i] >> 32);
        let top = h >> thirty_two;
        add(h << thirty_two, l + (top << thirty_two) - top)
    })
}

const NONE: [u64; WIDTH] = [0; WIDTH];

/// Poseidon's matrix on N states of any 64-bit numbers.
#[inline(always)]
pub fn mds<const N: usize>(s: &[Simd<u64, N>; 12]) -> [Simd<u64, N>; 12] {
    linear(s, &NONE)
}

/// What `linear` adds after round r of the 30.
fn constants_after(r: usize) -> [u64; WIDTH] {
    match r {
        3 => <F as Poseidon>::FAST_PARTIAL_FIRST_ROUND_CONSTANT,
        4..=24 | 29 => NONE,
        _ => std::array::from_fn(|i| ALL_ROUND_CONSTANTS[WIDTH * (r + 1) + i]),
    }
}

/// Poseidon on N states: lane k of the result is the permutation of lane k.
pub fn permute<const N: usize>(s: &mut State<N>) {
    for (i, v) in s.iter_mut().enumerate() {
        *v = add(*v, V::splat(ALL_ROUND_CONSTANTS[i]));
    }
    for r in 0..30 {
        if (4..26).contains(&r) {
            s[0] = sbox(s[0]);
            if r < 25 {
                s[0] = add(s[0], V::splat(<F as Poseidon>::FAST_PARTIAL_ROUND_CONSTANTS[r - 4]));
            }
        } else {
            *s = s.map(sbox);
        }
        *s = linear(s, &constants_after(r));
    }
}

/// The digests of N inputs of the same length, as `hash_no_pad`.
fn hash_n<const N: usize>(inputs: [&[F]; N]) -> [Digest; N] {
    let mut s = [V::splat(0); WIDTH];
    for at in (0..inputs[0].len()).step_by(RATE) {
        for i in 0..RATE.min(inputs[0].len() - at) {
            s[i] = V::from_array(inputs.map(|x| x[at + i].0));
        }
        permute(&mut s);
    }
    digests(&s)
}

fn digests<const N: usize>(s: &State<N>) -> [Digest; N] {
    // One value has one form.
    let p = V::splat(<F as plonky2::field::types::Field64>::ORDER);
    let words: [[u64; N]; 4] = std::array::from_fn(|i| s[i].simd_ge(p).select(s[i] - p, s[i]).to_array());
    std::array::from_fn(|k| HashOut { elements: std::array::from_fn(|i| F::from_canonical_u64(words[i][k])) })
}

/// The parents of N pairs of nodes.
fn parents_n<const N: usize>(pairs: &[Digest]) -> [Digest; N] {
    let mut s = [V::splat(0); WIDTH];
    for i in 0..4 {
        s[i] = V::from_array(std::array::from_fn(|k| pairs[2 * k].elements[i].0));
        s[i + 4] = V::from_array(std::array::from_fn(|k| pairs[2 * k + 1].elements[i].0));
    }
    permute(&mut s);
    digests(&s)
}

fn each_n<const N: usize>(out: &mut [Digest], many: impl Fn(usize) -> [Digest; N], one: impl Fn(usize) -> Digest) {
    let whole = out.len() / N * N;
    for at in (0..whole).step_by(N) {
        out[at..at + N].copy_from_slice(&many(at));
    }
    for (at, d) in out.iter_mut().enumerate().skip(whole) {
        *d = one(at);
    }
}

/// How many nodes one thread takes at a time.
const PART: usize = 256;

fn next_level(level: &[Digest]) -> Vec<Digest> {
    let mut out = vec![Digest::ZERO; level.len() / 2];
    out.par_chunks_mut(PART).enumerate().for_each(|(p, out)| {
        let level = &level[2 * PART * p..];
        each_n::<LANES>(out, |at| parents_n(&level[2 * at..]), |at| crate::gadgets::node(level[2 * at], level[2 * at + 1]));
    });
    out
}

/// The digests of some leaves of the same length.
fn hash_leaves<L: AsRef<[F]> + Sync>(leaves: &[L]) -> Vec<Digest> {
    let mut out = vec![Digest::ZERO; leaves.len()];
    out.par_chunks_mut(PART).zip(leaves.par_chunks(PART)).for_each(|(out, leaves)| {
        each_n::<LANES>(
            out,
            |at| hash_n::<LANES>(std::array::from_fn(|k| leaves[at + k].as_ref())),
            |at| crate::gadgets::hash(leaves[at].as_ref()),
        );
    });
    out
}

/// A subtree's digests in the library's order, and its root: node j of level i (counted from the
/// leaves) is at 2 ((j / 2) 2^(i + 1) + 2^i - 1) + (j mod 2).
fn subtree(mut level: Vec<Digest>) -> (Vec<Digest>, Digest) {
    let mut out = vec![Digest::ZERO; 2 * (level.len() - 1)];
    for i in 0.. {
        if level.len() == 1 {
            break;
        }
        for (j, d) in level.iter().enumerate() {
            out[2 * (((j >> 1) << (i + 1)) + (1 << i) - 1) + (j & 1)] = *d;
        }
        level = next_level(&level);
    }
    (out, level[0])
}

/// One cap entry's part of `merkle_tree`, for leaves that lie one after another in `rows`.
pub fn part(rows: &[F], width: usize) -> (Vec<Digest>, Digest) {
    let leaves: Vec<&[F]> = rows.chunks(width).collect();
    subtree(hash_leaves(&leaves))
}

/// A tree from its parts.
pub fn assemble(leaves: Vec<Vec<F>>, parts: Vec<(Vec<Digest>, Digest)>) -> MerkleTree<F, PoseidonHash> {
    let (digests, cap): (Vec<_>, Vec<_>) = parts.into_iter().unzip();
    MerkleTree { leaves, digests: digests.concat(), cap: MerkleCap(cap) }
}

/// `MerkleTree::new` with Poseidon.
pub fn merkle_tree(leaves: Vec<Vec<F>>, cap_height: usize) -> MerkleTree<F, PoseidonHash> {
    let length = leaves[0].len();
    let size = leaves.len() >> cap_height;
    // Short leaves are not hashed; the library knows the rules.
    if LANES == 1 || length <= 4 || size < 2 {
        return MerkleTree::new(leaves, cap_height);
    }
    debug_assert!(leaves.iter().all(|l| l.len() == length));
    let level = hash_leaves(&leaves);
    let parts = level.par_chunks(size).map(|l| subtree(l.to_vec())).collect();
    assemble(leaves, parts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use plonky2::field::types::{PrimeField64, Sample};

    fn same_as_the_library<const N: usize>() {
        // Also numbers that are not reduced: the vectors may hold any 64 bits.
        let special = [0u64, 1, EPSILON, 1 << 32, 0xffff_ffff_0000_0000, 0xffff_ffff_0000_0001, u64::MAX];
        for round in 0..200usize {
            let input: [[u64; WIDTH]; N] = std::array::from_fn(|k| {
                std::array::from_fn(|i| if round < 50 { special[(round * 7 + k * 5 + i * i) % 7] } else { F::rand().0 })
            });
            let mut s: State<N> = std::array::from_fn(|i| V::from_array(std::array::from_fn(|k| input[k][i])));
            permute(&mut s);
            for k in 0..N {
                let want = F::poseidon(input[k].map(F::from_noncanonical_u64)).map(|e| e.to_canonical_u64());
                let got: [u64; WIDTH] = std::array::from_fn(|i| F::from_noncanonical_u64(s[i][k]).to_canonical_u64());
                assert_eq!(got, want);
            }
        }
    }

    #[test]
    fn many_at_once_is_the_same_function() {
        same_as_the_library::<1>();
        same_as_the_library::<2>();
        same_as_the_library::<4>();
        same_as_the_library::<8>();
    }

    #[test]
    fn trees_are_the_librarys() {
        for (height, cap, length) in [(5usize, 4usize, 9usize), (9, 4, 84), (9, 0, 8), (6, 6, 20), (10, 3, 5), (4, 1, 3)] {
            let leaves: Vec<Vec<F>> = (0..1 << height).map(|_| F::rand_vec(length)).collect();
            let library = MerkleTree::new(leaves.clone(), cap);
            assert_eq!(merkle_tree(leaves.clone(), cap), library);
            if length > 4 && height > cap {
                let parts = leaves.chunks(1 << (height - cap)).map(|l| part(&l.concat(), length)).collect();
                assert_eq!(assemble(leaves, parts), library);
            }
        }
    }
}
