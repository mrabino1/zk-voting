//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! SHA-256 gates. With `a_i`, `e_i` the values that round i writes, round i is
//!
//!   e_i = a_{i-4} + e_{i-4} + W_i + K_i + S1(e_{i-1}) + Ch(e_{i-1}, e_{i-2}, e_{i-3})
//!   a_i = e_i - a_{i-4} + S0(a_{i-1}) + Maj(a_{i-1}, a_{i-2}, a_{i-3})      (mod 2^32)
//!
//! `ShaE` and `ShaA` do two rounds of one line each. `ShaW` adds up to four words mod 2^32,
//! proves that the sum is a 32-bit word, and gives its two message-schedule mixes; it serves
//! the message words, the schedule and the last additions of a block.
//!
//! A word is held as itself and its low 31 bits; its top bit is what is left, divided by 2^31.
//! That bit being 0 or 1 proves that the word is below 2^32.

use anyhow::Result;
use plonky2::field::types::{Field, Field64, PrimeField64};
use plonky2::iop::generator::{GeneratedValues, SimpleGenerator, WitnessGeneratorRef};
use plonky2::iop::target::Target;
use plonky2::iop::witness::{PartitionWitness, Witness, WitnessWrite};
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::util::serialization::{Buffer, IoResult, Read, Write};

use super::{Algebra, Rules, D, F};

const LOW: usize = 31;
/// 2^-31 mod p.
fn inverse_top() -> F {
    F::from_canonical_u64(1 << 31).inverse()
}

/// The 32 bits of `word`, given its low 31; emits that all are bits.
fn bits_of<A: Algebra>(a: &mut A, word: A::V, low: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) -> Vec<A::V> {
    let mut bits: Vec<A::V> = (0..LOW).map(low).collect();
    let mut rest = word;
    for (i, &b) in bits.iter().enumerate() {
        rest = a.scale_add(-F::from_canonical_u64(1 << i), b, rest);
    }
    let zero = a.constant(0);
    bits.push(a.scale_add(inverse_top(), rest, zero));
    for &b in &bits {
        let v = a.mad(F::ONE, b, b, F::NEG_ONE, b);
        emit(v);
    }
    bits
}

fn xor<A: Algebra>(a: &mut A, x: A::V, y: A::V) -> A::V {
    // x + y - 2 x y
    let s = a.add(x, y);
    a.mad(-F::TWO, x, y, F::ONE, s)
}

/// acc + rotr(x, r0) ^ rotr(x, r1) ^ (rotr or shr)(x, r2)
fn add_mix<A: Algebra>(a: &mut A, x: &[A::V], [r0, r1, r2]: [usize; 3], shift: bool, mut acc: A::V) -> A::V {
    for k in 0..32 {
        let mut v = xor(a, x[(k + r0) % 32], x[(k + r1) % 32]);
        if !shift || k + r2 < 32 {
            v = xor(a, v, x[(k + r2) % 32]);
        }
        acc = a.scale_add(F::from_canonical_u64(1 << k), v, acc);
    }
    acc
}

const SIGMA1: [usize; 3] = [6, 11, 25];
const SIGMA0: [usize; 3] = [2, 13, 22];
const SMALL0: [usize; 3] = [7, 18, 3];
const SMALL1: [usize; 3] = [17, 19, 10];

/// c is one of low..=high (as small integers).
fn one_of<A: Algebra>(a: &mut A, c: A::V, low: i64, high: i64) -> A::V {
    let mut p = None;
    for k in low..=high {
        let neg_k = a.constant(F::from_noncanonical_i64(-k).to_canonical_u64());
        let d = a.add(c, neg_k);
        p = Some(match p {
            None => d,
            Some(p) => a.mul(p, d),
        });
    }
    p.unwrap()
}

/// Layout of `ShaE` and `ShaA`: x_{i-3}, x_{i-2}, x_{i-1}, x_i, x_{i+1}, the two sums of the
/// round's other terms, the two carries, then the low bits of the first four words.
pub mod rounds {
    pub const WORDS: usize = 0;
    pub const OUT: usize = 3;
    pub const SUMS: usize = 5;
    pub const CARRIES: usize = 7;
    pub const BITS: usize = 9;
    pub const WIRES: usize = BITS + 4 * super::LOW;
}

fn round_constraints<A: Algebra>(
    a: &mut A,
    c: &dyn Fn(usize) -> A::V,
    w: &dyn Fn(usize) -> A::V,
    emit: &mut dyn FnMut(A::V),
    is_e: bool,
) {
    let bits: Vec<Vec<A::V>> = (0..4)
        .map(|i| bits_of(a, w(rounds::WORDS + i), &|k| w(rounds::BITS + LOW * i + k), emit))
        .collect();
    for r in 0..2 {
        let (x, y, z) = (&bits[r + 2], &bits[r + 1], &bits[r]);
        let mut sum = w(rounds::SUMS + r);
        if is_e {
            sum = a.add(sum, c(r));
            sum = add_mix(a, x, SIGMA1, false, sum);
        } else {
            sum = add_mix(a, x, SIGMA0, false, sum);
        }
        for k in 0..32 {
            let v = if is_e {
                // Ch: z + x (y - z)
                let d = a.sub(y[k], z[k]);
                a.mul_add(x[k], d, z[k])
            } else {
                // Maj: x y + z (x ^ y)
                let e = xor(a, x[k], y[k]);
                let xy = a.mul(x[k], y[k]);
                a.mul_add(z[k], e, xy)
            };
            sum = a.scale_add(F::from_canonical_u64(1 << k), v, sum);
        }
        let carry = w(rounds::CARRIES + r);
        let sum = a.scale_add(-F::from_canonical_u64(1 << 32), carry, sum);
        let v = a.sub(sum, w(rounds::OUT + r));
        emit(v);
        // e: six words are added. a: e_i - a_{i-4} may be negative.
        let v = if is_e { one_of(a, carry, 0, 5) } else { one_of(a, carry, -1, 2) };
        emit(v);
    }
}

#[derive(Clone, Debug, Default)]
pub struct ShaE;
#[derive(Clone, Debug, Default)]
pub struct ShaA;

impl Rules for ShaE {
    const NAME: &'static str = "ShaE";
    const WIRES: usize = rounds::WIRES;
    const CONSTANTS: usize = 2;
    const DEGREE: usize = 6;
    const CONSTRAINTS: usize = 4 * 32 + 4;

    fn constraints<A: Algebra>(a: &mut A, c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        round_constraints(a, c, w, emit, true)
    }

    fn generators(row: usize, constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        let k = [constants[0].to_canonical_u64(), constants[1].to_canonical_u64()];
        (0..2).map(|r| WitnessGeneratorRef::new(RoundGenerator { row, r, is_e: true, k: k[r] }.adapter())).collect()
    }
}

impl Rules for ShaA {
    const NAME: &'static str = "ShaA";
    const WIRES: usize = rounds::WIRES;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 4;
    const CONSTRAINTS: usize = 4 * 32 + 4;

    fn constraints<A: Algebra>(a: &mut A, c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        round_constraints(a, c, w, emit, false)
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        (0..2).map(|r| WitnessGeneratorRef::new(RoundGenerator { row, r, is_e: false, k: 0 }.adapter())).collect()
    }
}

/// Writes x_{i+r}, its carry, and the bits of the words that this half of the row holds.
#[derive(Clone, Debug, Default)]
pub struct RoundGenerator {
    row: usize,
    r: usize,
    is_e: bool,
    k: u64,
}

fn set_bits(out: &mut GeneratedValues<F>, row: usize, at: usize, word: u32) -> Result<()> {
    for k in 0..LOW {
        out.set_target(Target::wire(row, at + k), F::from_canonical_u32((word >> k) & 1))?;
    }
    Ok(())
}

impl SimpleGenerator<F, D> for RoundGenerator {
    fn id(&self) -> String {
        "zk-voting Sha round".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        let words = (rounds::WORDS + self.r)..(rounds::WORDS + self.r + 3);
        words.chain([rounds::SUMS + self.r]).map(|c| Target::wire(self.row, c)).collect()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let get = |c: usize| witness.get_target(Target::wire(self.row, c)).to_canonical_u64();
        let [z, y, x] = std::array::from_fn(|i| get(rounds::WORDS + self.r + i) as u32);
        // The sum of the other terms, as a small signed number (e_i - a_{i-4} may be negative).
        let sum = get(rounds::SUMS + self.r);
        let sum = if sum > F::ORDER / 2 { -((F::ORDER - sum) as i128) } else { sum as i128 };
        let mix = |r: [usize; 3]| r.iter().fold(0u32, |v, &n| v ^ x.rotate_right(n as u32));
        let total = sum
            + if self.is_e {
                self.k as i128 + mix(SIGMA1) as i128 + ((x & y) ^ (!x & z)) as i128
            } else {
                mix(SIGMA0) as i128 + ((x & y) ^ (x & z) ^ (y & z)) as i128
            };
        let word = total.rem_euclid(1 << 32) as u32;
        let carry = total.div_euclid(1 << 32) as i64;
        out.set_target(Target::wire(self.row, rounds::OUT + self.r), F::from_canonical_u32(word))?;
        out.set_target(Target::wire(self.row, rounds::CARRIES + self.r), F::from_noncanonical_i64(carry))?;
        if self.r == 0 {
            for (i, v) in [z, y, x, word].into_iter().enumerate() {
                set_bits(out, self.row, rounds::BITS + LOW * i, v)?;
            }
        }
        Ok(())
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_usize(self.row)?;
        dst.write_usize(self.r)?;
        dst.write_bool(self.is_e)?;
        dst.write_field(F::from_canonical_u64(self.k))
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self {
            row: src.read_usize()?,
            r: src.read_usize()?,
            is_e: src.read_bool()?,
            k: src.read_field::<F>()?.to_canonical_u64(),
        })
    }
}

/// w = t0 + t1 + t2 + t3 mod 2^32 with its mixes s0(w) and s1(w); three a row.
#[derive(Clone, Debug, Default)]
pub struct ShaW;

impl ShaW {
    pub const OPS: usize = 3;
    /// Routed, per operation: four terms, w, s0(w), s1(w).
    pub fn terms(op: usize) -> usize {
        7 * op
    }
    pub fn word(op: usize) -> usize {
        7 * op + 4
    }
    fn carry(op: usize) -> usize {
        7 * Self::OPS + (1 + LOW) * op
    }
    fn bits(op: usize) -> usize {
        Self::carry(op) + 1
    }
}

impl Rules for ShaW {
    const NAME: &'static str = "ShaW";
    const WIRES: usize = (7 + 1 + LOW) * ShaW::OPS;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 4;
    const CONSTRAINTS: usize = (32 + 4) * ShaW::OPS;
    const OPS: usize = ShaW::OPS;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let zero = a.constant(0);
        for op in 0..Self::OPS {
            let t = Self::terms(op);
            let word = w(Self::word(op));
            let bits = bits_of(a, word, &|k| w(Self::bits(op) + k), emit);
            let mut sum = a.sub(w(t), word);
            for i in 1..4 {
                sum = a.add(sum, w(t + i));
            }
            let carry = w(Self::carry(op));
            let v = a.scale_add(-F::from_canonical_u64(1 << 32), carry, sum);
            emit(v);
            let v = one_of(a, carry, 0, 3);
            emit(v);
            for (i, r) in [SMALL0, SMALL1].into_iter().enumerate() {
                let mix = add_mix(a, &bits, r, true, zero);
                let v = a.sub(mix, w(Self::word(op) + 1 + i));
                emit(v);
            }
        }
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        (0..Self::OPS).map(|op| WitnessGeneratorRef::new(ShaWGenerator { row, op }.adapter())).collect()
    }
}

#[derive(Clone, Debug, Default)]
pub struct ShaWGenerator {
    row: usize,
    op: usize,
}

impl SimpleGenerator<F, D> for ShaWGenerator {
    fn id(&self) -> String {
        "zk-voting ShaW".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        let t = ShaW::terms(self.op);
        (t..t + 4).map(|c| Target::wire(self.row, c)).collect()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let sum: u128 = self.dependencies().iter().map(|t| witness.get_target(*t).to_canonical_u64() as u128).sum();
        let word = sum as u32;
        let mix = |[a, b, c]: [usize; 3]| word.rotate_right(a as u32) ^ word.rotate_right(b as u32) ^ (word >> c);
        let at = ShaW::word(self.op);
        for (c, v) in [(at, word), (at + 1, mix(SMALL0)), (at + 2, mix(SMALL1))] {
            out.set_target(Target::wire(self.row, c), F::from_canonical_u32(v))?;
        }
        out.set_target(Target::wire(self.row, ShaW::carry(self.op)), F::from_noncanonical_u128(sum >> 32))?;
        set_bits(out, self.row, ShaW::bits(self.op), word)
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_usize(self.row)?;
        dst.write_usize(self.op)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self { row: src.read_usize()?, op: src.read_usize()? })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gates::testing::{broken, check_gate};
    use crate::sha::K;

    #[test]
    fn the_rules_are_consistent() {
        check_gate::<ShaE>();
        check_gate::<ShaA>();
        check_gate::<ShaW>();
    }

    fn f(v: i128) -> F {
        F::from_noncanonical_u128(v.rem_euclid(F::ORDER as i128) as u128)
    }

    fn put_bits(w: &mut [F], at: usize, word: u32) {
        for k in 0..LOW {
            w[at + k] = F::from_canonical_u32((word >> k) & 1);
        }
    }

    /// Rows of both round gates that follow the FIPS formulas are accepted, and changing any
    /// one wire, or an output by a multiple of 2^32, is not.
    #[test]
    fn a_wrong_round_is_refused() {
        let s = [0x6a09e667u32, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0xffff_ffff];
        for is_e in [true, false] {
            let consts = [F::from_canonical_u32(K[10]), F::from_canonical_u32(K[11])];
            let mut w = vec![F::ZERO; rounds::WIRES];
            let mut words = vec![s[0], s[1], s[2]];
            for r in 0..2 {
                let (z, y, x) = (words[r], words[r + 1], words[r + 2]);
                let sum: i128 = if is_e { s[5] as i128 + s[6] as i128 + s[7] as i128 } else { s[3] as i128 - s[7 - r] as i128 };
                let rot = |a, b, c| (x.rotate_right(a) ^ x.rotate_right(b) ^ x.rotate_right(c)) as i128;
                let total = sum
                    + if is_e {
                        K[10 + r] as i128 + rot(6, 11, 25) + ((x & y) ^ (!x & z)) as i128
                    } else {
                        rot(2, 13, 22) + ((x & y) ^ (x & z) ^ (y & z)) as i128
                    };
                words.push(total.rem_euclid(1 << 32) as u32);
                w[rounds::SUMS + r] = f(sum);
                w[rounds::CARRIES + r] = f(total.div_euclid(1 << 32));
            }
            for (i, v) in words.iter().enumerate() {
                w[rounds::WORDS + i] = F::from_canonical_u32(*v);
                if i < 4 {
                    put_bits(&mut w, rounds::BITS + LOW * i, *v);
                }
            }
            let check = |w: &[F]| if is_e { broken::<ShaE>(&consts, w) } else { broken::<ShaA>(&[], w) };
            assert!(check(&w).is_empty(), "e: {is_e}");
            for i in 0..rounds::WIRES {
                let mut bad = w.clone();
                bad[i] += F::ONE;
                assert!(!check(&bad).is_empty(), "e: {is_e}, wire {i}");
            }
            // x_i too large by 2^32, with the carry to match: its top bit is no bit.
            let mut bad = w.clone();
            bad[rounds::OUT] += f(1 << 32);
            bad[rounds::CARRIES] -= F::ONE;
            assert!(!check(&bad).is_empty());
        }
    }

    #[test]
    fn a_wrong_sum_is_refused() {
        let mut w = vec![F::ZERO; ShaW::WIRES];
        for op in 0..ShaW::OPS {
            let terms = [0xffff_ffffu32, 0xffff_fff0, 0x8000_0001, op as u32];
            let sum: u64 = terms.iter().map(|&t| t as u64).sum();
            let word = sum as u32;
            for (i, t) in terms.into_iter().enumerate() {
                w[ShaW::terms(op) + i] = F::from_canonical_u32(t);
            }
            let at = ShaW::word(op);
            w[at] = F::from_canonical_u32(word);
            w[at + 1] = F::from_canonical_u32(word.rotate_right(7) ^ word.rotate_right(18) ^ (word >> 3));
            w[at + 2] = F::from_canonical_u32(word.rotate_right(17) ^ word.rotate_right(19) ^ (word >> 10));
            w[ShaW::carry(op)] = F::from_canonical_u64(sum >> 32);
            put_bits(&mut w, ShaW::bits(op), word);
        }
        assert!(broken::<ShaW>(&[], &w).is_empty());
        for i in 0..ShaW::WIRES {
            let mut bad = w.clone();
            bad[i] += F::ONE;
            assert!(!broken::<ShaW>(&[], &bad).is_empty(), "wire {i}");
        }
    }
}
