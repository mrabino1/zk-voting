//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! ecGFp5 gates over affine (x, u) coordinates (`ecgfp5.rs`).
//!
//! `EcAdd`: two independent additions a row, with the curve author's complete formulas. For
//! group elements the denominators are never zero, so every sum has exactly one witness: there
//! is no pair of points (equal, opposite, neutral) for which a proof is impossible.
//!
//! `EcSelect`: four times "0, T1, T2 or T3", by two bits each, from one table.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::iop::generator::{GeneratedValues, SimpleGenerator, WitnessGeneratorRef};
use plonky2::iop::target::Target;
use plonky2::iop::witness::{PartitionWitness, Witness, WitnessWrite};
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::util::serialization::{Buffer, IoResult, Read, Write};

use super::{Algebra, Rules, D, F};
use crate::ecgfp5::{Point, B1};

pub type V5<A> = [<A as Algebra>::V; 5];

/// c0 x y + c1 z over GF(p)[t] / (t^5 - 3).
fn mul5<A: Algebra>(a: &mut A, c0: u64, x: &V5<A>, y: &V5<A>, c1: F, z: &V5<A>) -> V5<A> {
    let mut out = *z;
    let mut first = [true; 5];
    for i in 0..5 {
        for j in 0..5 {
            let k = (i + j) % 5;
            let c = F::from_canonical_u64(if i + j < 5 { c0 } else { 3 * c0 });
            out[k] = a.mad(c, x[i], y[j], if first[k] { c1 } else { F::ONE }, out[k]);
            first[k] = false;
        }
    }
    out
}

fn add5<A: Algebra>(a: &mut A, x: &V5<A>, y: &V5<A>) -> V5<A> {
    std::array::from_fn(|i| a.add(x[i], y[i]))
}

/// c b x + y, with the curve's b = B1 t.
fn mul_b<A: Algebra>(a: &mut A, c: u64, x: &V5<A>, y: &V5<A>) -> V5<A> {
    std::array::from_fn(|i| {
        let (k, from) = if i == 0 { (3 * c * B1, 4) } else { (c * B1, i - 1) };
        a.scale_add(F::from_canonical_u64(k), x[from], y[i])
    })
}

#[derive(Clone, Debug, Default)]
pub struct EcAdd;

impl EcAdd {
    pub const OPS: usize = 2;
    /// Routed: x1 u1 x2 u2 x3 u3 of operation i.
    pub fn routed(i: usize) -> usize {
        30 * i
    }
    /// Advice: x1 x2 and u1 u2 of operation i.
    fn advice(i: usize) -> usize {
        30 * Self::OPS + 10 * i
    }
}

impl Rules for EcAdd {
    const NAME: &'static str = "EcAdd";
    const WIRES: usize = 40 * EcAdd::OPS;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 3;
    const CONSTRAINTS: usize = 20 * EcAdd::OPS;
    const OPS: usize = EcAdd::OPS;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let minus = F::NEG_ONE;
        for op in 0..Self::OPS {
            let at = |o: usize| -> V5<A> { std::array::from_fn(|i| w(o + i)) };
            let r = Self::routed(op);
            let [x1, u1, x2, u2, x3, u3] = std::array::from_fn(|k| at(r + 5 * k));
            let (t1, t3) = (at(Self::advice(op)), at(Self::advice(op) + 5));
            // t1 = x1 x2, t3 = u1 u2
            mul5(a, 1, &x1, &x2, minus, &t1).into_iter().for_each(&mut *emit);
            mul5(a, 1, &u1, &u2, minus, &t3).into_iter().for_each(&mut *emit);
            // t5 = x1 + x2, t7 = t1 + b, t9 = 2 t3 (b t5 + t7)
            let zero = a.constant(0);
            let zeros = [zero; 5];
            let t5 = add5(a, &x1, &x2);
            let mut t7 = t1;
            let b1 = a.constant(B1);
            t7[1] = a.add(t7[1], b1);
            let s = mul_b(a, 1, &t5, &t7);
            let t9 = mul5(a, 2, &t3, &s, F::ONE, &zeros);
            // x3 (t7 - t9) = b (t5 + 2 t3 (t5 + t7))
            let s = add5(a, &t5, &t7);
            let q = mul5(a, 2, &t3, &s, F::ONE, &t5);
            let num = mul_b(a, 1, &q, &zeros);
            let den: V5<A> = std::array::from_fn(|i| a.sub(t7[i], t9[i]));
            mul5(a, 1, &x3, &den, minus, &num).into_iter().for_each(&mut *emit);
            // u3 (t7 + t9) = (u1 + u2)(b - t1)
            let den = add5(a, &t7, &t9);
            let sum = add5(a, &u1, &u2);
            // b - t1 = 2 b - t7
            let mut diff: V5<A> = std::array::from_fn(|i| a.scale_add(minus, t7[i], zero));
            let b2 = a.constant(2 * B1);
            diff[1] = a.add(diff[1], b2);
            let num = mul5(a, 1, &sum, &diff, F::ONE, &zeros);
            mul5(a, 1, &u3, &den, minus, &num).into_iter().for_each(&mut *emit);
        }
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        (0..Self::OPS).map(|op| WitnessGeneratorRef::new(EcAddGenerator { row, op }.adapter())).collect()
    }
}

fn point_at(witness: &PartitionWitness<F>, row: usize, at: usize) -> Point {
    let limbs: [F; 10] = std::array::from_fn(|i| witness.get_target(Target::wire(row, at + i)));
    Point::from_limbs(&limbs)
}

#[derive(Clone, Debug, Default)]
pub struct EcAddGenerator {
    row: usize,
    op: usize,
}

impl SimpleGenerator<F, D> for EcAddGenerator {
    fn id(&self) -> String {
        "zk-voting EcAdd".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        let r = EcAdd::routed(self.op);
        (r..r + 20).map(|c| Target::wire(self.row, c)).collect()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let r = EcAdd::routed(self.op);
        let (p, q) = (point_at(witness, self.row, r), point_at(witness, self.row, r + 10));
        let s = p.add(q);
        let advice = EcAdd::advice(self.op);
        for (at, v) in [(r + 20, s.x), (r + 25, s.u), (advice, p.x * q.x), (advice + 5, p.u * q.u)] {
            for (i, e) in v.0.iter().enumerate() {
                out.set_target(Target::wire(self.row, at + i), *e)?;
            }
        }
        Ok(())
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_usize(self.row)?;
        dst.write_usize(self.op)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self { row: src.read_usize()?, op: src.read_usize()? })
    }
}

#[derive(Clone, Debug, Default)]
pub struct EcSelect;

impl EcSelect {
    /// Selections in one row, all from the same table.
    pub const PICKS: usize = 4;
    pub const TABLE: usize = 0;
    /// Of selection i: bit 0, bit 1, then the ten limbs picked.
    pub fn pick(i: usize) -> usize {
        30 + 12 * i
    }
}

impl Rules for EcSelect {
    const NAME: &'static str = "EcSelect";
    const WIRES: usize = 30 + 12 * EcSelect::PICKS;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 3;
    const CONSTRAINTS: usize = 12 * EcSelect::PICKS;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let minus = F::NEG_ONE;
        for i in 0..Self::PICKS {
            let at = Self::pick(i);
            let (b0, b1) = (w(at), w(at + 1));
            for bit in [b0, b1] {
                let v = a.mad(F::ONE, bit, bit, minus, bit);
                emit(v);
            }
            // The neutral (0, 0) for 00, T1 for 01, T2 for 10, T3 for 11.
            let both = a.mul(b0, b1);
            let (only0, only1) = (a.sub(b0, both), a.sub(b1, both));
            for l in 0..10 {
                let v = a.mad(F::ONE, only0, w(l), minus, w(at + 2 + l));
                let v = a.mul_add(only1, w(10 + l), v);
                let v = a.mul_add(both, w(20 + l), v);
                emit(v);
            }
        }
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        vec![WitnessGeneratorRef::new(EcSelectGenerator { row }.adapter())]
    }
}

#[derive(Clone, Debug, Default)]
pub struct EcSelectGenerator {
    row: usize,
}

impl SimpleGenerator<F, D> for EcSelectGenerator {
    fn id(&self) -> String {
        "zk-voting EcSelect".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        let bits = (0..EcSelect::PICKS).flat_map(|i| [EcSelect::pick(i), EcSelect::pick(i) + 1]);
        (0..30).chain(bits).map(|c| Target::wire(self.row, c)).collect()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let get = |c: usize| witness.get_target(Target::wire(self.row, c));
        for i in 0..EcSelect::PICKS {
            let at = EcSelect::pick(i);
            let (b0, b1) = (get(at), get(at + 1));
            for l in 0..10 {
                let v = b0 * (F::ONE - b1) * get(l) + b1 * (F::ONE - b0) * get(10 + l) + b0 * b1 * get(20 + l);
                out.set_target(Target::wire(self.row, at + 2 + l), v)?;
            }
        }
        Ok(())
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_usize(self.row)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self { row: src.read_usize()? })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecgfp5::Fq5;
    use crate::gates::testing::{broken, check_gate};
    use num::bigint::BigUint;

    #[test]
    fn the_rules_are_consistent() {
        check_gate::<EcAdd>();
        check_gate::<EcSelect>();
    }

    fn row(pairs: [(Point, Point, Point); 2]) -> Vec<F> {
        let mut w = vec![F::ZERO; EcAdd::WIRES];
        for (op, (p, q, s)) in pairs.into_iter().enumerate() {
            let r = EcAdd::routed(op);
            w[r..r + 10].copy_from_slice(&p.limbs());
            w[r + 10..r + 20].copy_from_slice(&q.limbs());
            w[r + 20..r + 30].copy_from_slice(&s.limbs());
            let a = EcAdd::advice(op);
            w[a..a + 5].copy_from_slice(&(p.x * q.x).0);
            w[a + 5..a + 10].copy_from_slice(&(p.u * q.u).0);
        }
        w
    }

    /// Every pair of points has one sum and only that one: equal points, opposite points and
    /// the neutral included. These are the cases that used to have no proof.
    #[test]
    fn every_pair_of_points_can_be_added() {
        let g = Point::generator();
        let k = |n: u64| g.mul(&BigUint::from(n));
        let n = Point::NEUTRAL;
        let cases = [(g, g), (g, g.neg()), (n, g), (g, n), (n, n), (k(5), k(7)), (k(9), k(9)), (k(12), k(12).neg())];
        for (p, q) in cases {
            let s = p.add(q);
            assert_eq!(broken::<EcAdd>(&[], &row([(p, q, s), (q, p, s)])), Vec::<usize>::new());
            for wrong in [s.add(g), s.neg().add(k(3)), Point { x: s.x + Fq5::ONE, ..s }, Point { u: s.u + Fq5::ONE, ..s }] {
                assert!(!broken::<EcAdd>(&[], &row([(p, q, wrong), (q, p, s)])).is_empty());
                assert!(!broken::<EcAdd>(&[], &row([(p, q, s), (q, p, wrong)])).is_empty());
            }
        }
        // An unused operation (all wires zero) is neutral + neutral.
        assert!(broken::<EcAdd>(&[], &vec![F::ZERO; EcAdd::WIRES]).is_empty());
    }

    #[test]
    fn a_selection_is_the_table_entry_its_bits_name() {
        let g = Point::generator();
        let table = [g, g.double(), g.double().add(g)];
        let all = [Point::NEUTRAL, table[0], table[1], table[2]];
        let mut w = vec![F::ZERO; EcSelect::WIRES];
        for (i, p) in table.iter().enumerate() {
            w[10 * i..10 * i + 10].copy_from_slice(&p.limbs());
        }
        for (i, p) in all.iter().enumerate() {
            let at = EcSelect::pick(i);
            w[at] = F::from_canonical_usize(i & 1);
            w[at + 1] = F::from_canonical_usize(i >> 1);
            w[at + 2..at + 12].copy_from_slice(&p.limbs());
        }
        assert!(broken::<EcSelect>(&[], &w).is_empty());
        for i in 0..EcSelect::WIRES {
            let mut bad = w.clone();
            bad[i] += F::from_canonical_u64(5);
            assert!(!broken::<EcSelect>(&[], &bad).is_empty(), "wire {i}");
        }
    }
}
