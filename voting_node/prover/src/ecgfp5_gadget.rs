//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! ecGFp5 in-circuit: GF(p^5) as five Goldilocks targets, affine points that are never the
//! point at infinity. Division is a witnessed inverse with `inv * d == 1`, so an exceptional
//! case (adding a point to itself or its negation) has no witness: it can stop a proof, never
//! produce a wrong one. Scalar multiplication starts from a fixed offset point so that honest
//! inputs never hit those cases except with negligible probability.

use std::sync::OnceLock;

use anyhow::Result;
use num::bigint::BigUint;
use num::{One, Zero};
use plonky2::field::extension::quintic::QuinticExtension;
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::Field;
use plonky2::iop::generator::{GeneratedValues, SimpleGenerator};
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartitionWitness, Witness, WitnessWrite};
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::util::serialization::{Buffer, IoResult, Read, Write};

use crate::ecgfp5::{curve_a, curve_b, generator, Fq5, Point, SCALAR_BITS};

type F = GoldilocksField;
const D: usize = 2;
type Builder = CircuitBuilder<F, D>;

#[derive(Clone, Copy, Debug)]
pub struct Fq5Target(pub [Target; 5]);

#[derive(Clone, Copy, Debug)]
pub struct PointTarget {
    pub x: Fq5Target,
    pub y: Fq5Target,
}

impl PointTarget {
    pub fn limbs(&self) -> [Target; 10] {
        let mut out = [self.x.0[0]; 10];
        out[..5].copy_from_slice(&self.x.0);
        out[5..].copy_from_slice(&self.y.0);
        out
    }
}

pub fn add_virtual_fq5(b: &mut Builder) -> Fq5Target {
    Fq5Target(std::array::from_fn(|_| b.add_virtual_target()))
}

pub fn add_virtual_point(b: &mut Builder) -> PointTarget {
    PointTarget { x: add_virtual_fq5(b), y: add_virtual_fq5(b) }
}

pub fn constant_fq5(b: &mut Builder, v: Fq5) -> Fq5Target {
    Fq5Target(std::array::from_fn(|i| b.constant(v.0[i])))
}

pub fn constant_point(b: &mut Builder, p: Point) -> PointTarget {
    let (x, y) = p.xy();
    PointTarget { x: constant_fq5(b, x), y: constant_fq5(b, y) }
}

pub fn set_point(pw: &mut impl WitnessWrite<F>, t: &PointTarget, p: Point) -> Result<()> {
    for (target, v) in t.limbs().iter().zip(p.limbs()) {
        pw.set_target(*target, v)?;
    }
    Ok(())
}

pub fn fq5_add(b: &mut Builder, x: Fq5Target, y: Fq5Target) -> Fq5Target {
    Fq5Target(std::array::from_fn(|i| b.add(x.0[i], y.0[i])))
}

pub fn fq5_sub(b: &mut Builder, x: Fq5Target, y: Fq5Target) -> Fq5Target {
    Fq5Target(std::array::from_fn(|i| b.sub(x.0[i], y.0[i])))
}

pub fn fq5_scale(b: &mut Builder, c: u64, x: Fq5Target) -> Fq5Target {
    Fq5Target(std::array::from_fn(|i| b.mul_const(F::from_canonical_u64(c), x.0[i])))
}

pub fn fq5_add_const(b: &mut Builder, x: Fq5Target, c: Fq5) -> Fq5Target {
    Fq5Target(std::array::from_fn(|i| b.add_const(x.0[i], c.0[i])))
}

/// Product in GF(p)[z] / (z^5 - 3).
pub fn fq5_mul(b: &mut Builder, x: Fq5Target, y: Fq5Target) -> Fq5Target {
    let x3: [Target; 5] = std::array::from_fn(|i| b.mul_const(F::from_canonical_u64(3), x.0[i]));
    let mut out = [b.zero(); 5];
    for (i, &xi) in x.0.iter().enumerate() {
        for (j, &yj) in y.0.iter().enumerate() {
            let k = i + j;
            out[k % 5] = if k < 5 { b.mul_add(xi, yj, out[k % 5]) } else { b.mul_add(x3[i], yj, out[k % 5]) };
        }
    }
    Fq5Target(out)
}

pub fn fq5_connect(b: &mut Builder, x: Fq5Target, y: Fq5Target) {
    for i in 0..5 {
        b.connect(x.0[i], y.0[i]);
    }
}

/// Witnessed inverse with `inv * d == 1` (no witness when d == 0).
pub fn fq5_inverse(b: &mut Builder, d: Fq5Target) -> Fq5Target {
    let inv = add_virtual_fq5(b);
    b.add_simple_generator(Fq5InverseGenerator { d: d.0, inv: inv.0 });
    let prod = fq5_mul(b, inv, d);
    let one = constant_fq5(b, Fq5::ONE);
    fq5_connect(b, prod, one);
    inv
}

pub fn point_select(b: &mut Builder, cond: BoolTarget, p: PointTarget, q: PointTarget) -> PointTarget {
    PointTarget {
        x: Fq5Target(std::array::from_fn(|i| b.select(cond, p.x.0[i], q.x.0[i]))),
        y: Fq5Target(std::array::from_fn(|i| b.select(cond, p.y.0[i], q.y.0[i]))),
    }
}

pub fn point_neg(b: &mut Builder, p: PointTarget) -> PointTarget {
    PointTarget { x: p.x, y: Fq5Target(std::array::from_fn(|i| b.neg(p.y.0[i]))) }
}

/// y^2 == x (x^2 + a x + b).
pub fn assert_on_curve(b: &mut Builder, p: PointTarget) {
    let xx = fq5_mul(b, p.x, p.x);
    let ax = fq5_scale(b, 2, p.x);
    let inner = fq5_add(b, xx, ax);
    let inner = fq5_add_const(b, inner, curve_b());
    let rhs = fq5_mul(b, p.x, inner);
    let lhs = fq5_mul(b, p.y, p.y);
    fq5_connect(b, lhs, rhs);
}

fn with_slope(b: &mut Builder, l: Fq5Target, x1: Fq5Target, y1: Fq5Target, x_sum: Fq5Target) -> PointTarget {
    let ll = fq5_mul(b, l, l);
    let x3 = fq5_sub(b, ll, x_sum);
    let x3 = fq5_add_const(b, x3, -curve_a());
    let dx = fq5_sub(b, x1, x3);
    let t = fq5_mul(b, l, dx);
    let y3 = fq5_sub(b, t, y1);
    PointTarget { x: x3, y: y3 }
}

/// P + Q for P != +-Q.
pub fn point_add(b: &mut Builder, p: PointTarget, q: PointTarget) -> PointTarget {
    let dx = fq5_sub(b, q.x, p.x);
    let dy = fq5_sub(b, q.y, p.y);
    let inv = fq5_inverse(b, dx);
    let l = fq5_mul(b, dy, inv);
    let xs = fq5_add(b, p.x, q.x);
    with_slope(b, l, p.x, p.y, xs)
}

/// 2P for y != 0.
pub fn point_double(b: &mut Builder, p: PointTarget) -> PointTarget {
    let xx = fq5_mul(b, p.x, p.x);
    let num = fq5_scale(b, 3, xx);
    let ax = fq5_scale(b, 4, p.x); // 2 a x with a = 2
    let num = fq5_add(b, num, ax);
    let num = fq5_add_const(b, num, curve_b());
    let den = fq5_scale(b, 2, p.y);
    let inv = fq5_inverse(b, den);
    let l = fq5_mul(b, num, inv);
    let xs = fq5_add(b, p.x, p.x);
    with_slope(b, l, p.x, p.y, xs)
}

/// Fixed offset for scalar multiplication: 2 (x, y) for the first x = 2^32 + k on the curve.
fn offset() -> &'static (Point, Point) {
    static O: OnceLock<(Point, Point)> = OnceLock::new();
    O.get_or_init(|| {
        for k in 0u64.. {
            let x = crate::ecgfp5::fq5([(1 << 32) + k, 1, 0, 0, 0]);
            if let Some(y) = crate::ecgfp5::sqrt(x * (x * x + curve_a() * x + curve_b())) {
                let q = Point::Affine { x, y }.double();
                if q != Point::Infinity {
                    // After SCALAR_BITS doublings the offset becomes 2^SCALAR_BITS Q.
                    let shifted = q.mul(&(BigUint::one() << SCALAR_BITS));
                    return (q, shifted.neg());
                }
            }
        }
        unreachable!()
    })
}

/// k P with k given as `SCALAR_BITS` little-endian bits. P must not be the identity.
pub fn scalar_mul(b: &mut Builder, p: PointTarget, bits: &[BoolTarget]) -> PointTarget {
    assert_eq!(bits.len(), SCALAR_BITS);
    let (start, undo) = *offset();
    let mut acc = constant_point(b, start);
    for bit in bits.iter().rev() {
        acc = point_double(b, acc);
        let sum = point_add(b, acc, p);
        acc = point_select(b, *bit, sum, acc);
    }
    let undo = constant_point(b, undo);
    point_add(b, acc, undo)
}

/// Window width for the windowed scalar multiplications.
const WINDOW: usize = 4;
const WINDOWS: usize = SCALAR_BITS / WINDOW;

fn lookup(b: &mut Builder, index: Target, table: &[PointTarget]) -> PointTarget {
    let pick = |b: &mut Builder, f: &dyn Fn(&PointTarget) -> Target| b.random_access(index, table.iter().map(f).collect());
    PointTarget {
        x: Fq5Target(std::array::from_fn(|i| pick(b, &|p: &PointTarget| p.x.0[i]))),
        y: Fq5Target(std::array::from_fn(|i| pick(b, &|p: &PointTarget| p.y.0[i]))),
    }
}

/// Offsets for the windowed forms: per-window points Q_j, never small multiples of anything
/// we multiply, so no table entry is the identity.
fn window_offsets() -> &'static Vec<Point> {
    static O: OnceLock<Vec<Point>> = OnceLock::new();
    O.get_or_init(|| {
        let (q, _) = *offset();
        let mut out = Vec::with_capacity(WINDOWS);
        let mut cur = q;
        for _ in 0..WINDOWS {
            out.push(cur);
            cur = cur.add(q).double();
        }
        out
    })
}

/// Comb tables for G: T_j[w] = w 16^j G + Q_j, and the constant -(sum of Q_j).
fn generator_tables() -> &'static (Vec<Vec<Point>>, Point) {
    static T: OnceLock<(Vec<Vec<Point>>, Point)> = OnceLock::new();
    T.get_or_init(|| {
        let offs = window_offsets();
        let mut tables = Vec::with_capacity(WINDOWS);
        let mut base = generator();
        let mut total = Point::Infinity;
        for q in offs {
            let mut row = Vec::with_capacity(1 << WINDOW);
            let mut cur = *q;
            for _ in 0..(1 << WINDOW) {
                row.push(cur);
                cur = cur.add(base);
            }
            tables.push(row);
            total = total.add(*q);
            for _ in 0..WINDOW {
                base = base.double();
            }
        }
        (tables, total.neg())
    })
}

/// k G with constant comb tables: no doublings, one lookup and one addition per window.
pub fn generator_mul(b: &mut Builder, bits: &[BoolTarget]) -> PointTarget {
    assert_eq!(bits.len(), SCALAR_BITS);
    let (tables, undo) = generator_tables();
    let mut acc: Option<PointTarget> = None;
    for (j, row) in tables.iter().enumerate() {
        let index = b.le_sum(bits[j * WINDOW..(j + 1) * WINDOW].iter());
        let entries: Vec<PointTarget> = row.iter().map(|p| constant_point(b, *p)).collect();
        let picked = lookup(b, index, &entries);
        acc = Some(match acc {
            None => picked,
            Some(a) => point_add(b, a, picked),
        });
    }
    let undo = constant_point(b, *undo);
    point_add(b, acc.unwrap(), undo)
}

/// k P with a 16-entry table T[w] = w P + Q built in-circuit, then Horner over 4-bit windows.
pub fn scalar_mul_windowed(b: &mut Builder, p: PointTarget, bits: &[BoolTarget]) -> PointTarget {
    assert_eq!(bits.len(), SCALAR_BITS);
    let (q, _) = *offset();
    let mut table = vec![constant_point(b, q)];
    for w in 1..(1 << WINDOW) {
        let prev = table[w - 1];
        table.push(point_add(b, prev, p));
    }
    // acc = sum_j 16^j T[w_j] = k P + (sum_j 16^j) Q; subtract the constant part at the end.
    let mut acc: Option<PointTarget> = None;
    for j in (0..WINDOWS).rev() {
        let index = b.le_sum(bits[j * WINDOW..(j + 1) * WINDOW].iter());
        let picked = lookup(b, index, &table);
        acc = Some(match acc {
            None => picked,
            Some(mut a) => {
                for _ in 0..WINDOW {
                    a = point_double(b, a);
                }
                point_add(b, a, picked)
            }
        });
    }
    let mut weight = BigUint::zero();
    for _ in 0..WINDOWS {
        weight = (weight << WINDOW) + BigUint::one();
    }
    let undo = constant_point(b, q.mul(&weight).neg());
    point_add(b, acc.unwrap(), undo)
}

pub fn generator_target(b: &mut Builder) -> PointTarget {
    constant_point(b, generator())
}

#[derive(Debug, Default)]
pub struct Fq5InverseGenerator {
    d: [Target; 5],
    inv: [Target; 5],
}

impl SimpleGenerator<F, D> for Fq5InverseGenerator {
    fn id(&self) -> String {
        "Fq5InverseGenerator".to_string()
    }

    fn dependencies(&self) -> Vec<Target> {
        self.d.to_vec()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let d = QuinticExtension(self.d.map(|t| witness.get_target(t)));
        let inv = d.try_inverse().unwrap_or(Fq5::ZERO);
        for i in 0..5 {
            out.set_target(self.inv[i], inv.0[i])?;
        }
        Ok(())
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_target_vec(&self.d)?;
        dst.write_target_vec(&self.inv)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        let d = src.read_target_vec()?;
        let inv = src.read_target_vec()?;
        Ok(Self { d: d.try_into().unwrap(), inv: inv.try_into().unwrap() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecgfp5::scalar_bits;
    use plonky2::iop::witness::PartialWitness;
    use plonky2::plonk::circuit_data::CircuitConfig;
    use plonky2::plonk::config::PoseidonGoldilocksConfig;

    #[test]
    fn scalar_mul_matches_native() {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let p = add_virtual_point(&mut b);
        assert_on_curve(&mut b, p);
        let bits: Vec<_> = (0..SCALAR_BITS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let out = scalar_mul(&mut b, p, &bits);
        let sum = point_add(&mut b, out, p);
        b.register_public_inputs(&sum.limbs());
        let data = b.build::<PoseidonGoldilocksConfig>();
        println!("scalar mul + add: 2^{} rows", data.common.degree_bits());

        let base = generator().mul(&BigUint::from(77u32));
        let k: BigUint = "123456789012345678901234567890123456789".parse().unwrap();
        let mut pw = PartialWitness::new();
        set_point(&mut pw, &p, base).unwrap();
        for (t, v) in bits.iter().zip(scalar_bits(&k)) {
            pw.set_bool_target(*t, v).unwrap();
        }
        let proof = data.prove(pw).unwrap();
        let expected = base.mul(&k).add(base);
        assert_eq!(&proof.public_inputs[..], &expected.limbs()[..]);
        data.verify(proof).unwrap();
    }

    #[test]
    fn windowed_forms_match_native() {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let p = add_virtual_point(&mut b);
        let bits: Vec<_> = (0..SCALAR_BITS).map(|_| b.add_virtual_bool_target_safe()).collect();
        let kg = generator_mul(&mut b, &bits);
        let kp = scalar_mul_windowed(&mut b, p, &bits);
        b.register_public_inputs(&kg.limbs());
        b.register_public_inputs(&kp.limbs());
        let data = b.build::<PoseidonGoldilocksConfig>();
        println!("generator_mul + scalar_mul_windowed: 2^{} rows", data.common.degree_bits());
        let base = generator().mul(&BigUint::from(991u32));
        for k in ["1", "15", "16", "340282366920938463463374607431768211457",
                  "1067993516717146951041484916571792702745057740581727230159139685185762082554198619328292418486240"] {
            let k: BigUint = k.parse().unwrap();
            let mut pw = PartialWitness::new();
            set_point(&mut pw, &p, base).unwrap();
            for (t, v) in bits.iter().zip(scalar_bits(&k)) {
                pw.set_bool_target(*t, v).unwrap();
            }
            let proof = data.prove(pw).unwrap();
            assert_eq!(&proof.public_inputs[..10], &generator().mul(&k).limbs()[..]);
            assert_eq!(&proof.public_inputs[10..], &base.mul(&k).limbs()[..]);
        }
    }

    #[test]
    fn a_point_off_the_curve_has_no_proof() {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let p = add_virtual_point(&mut b);
        assert_on_curve(&mut b, p);
        let data = b.build::<PoseidonGoldilocksConfig>();
        let (x, y) = generator().xy();
        let bad = Point::Affine { x, y: y + Fq5::ONE };
        let mut pw = PartialWitness::new();
        set_point(&mut pw, &p, bad).unwrap();
        let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            data.prove(pw).map(|pr| data.verify(pr).is_ok()).unwrap_or(false)
        }));
        assert!(!matches!(ok, Ok(true)));
    }
}
