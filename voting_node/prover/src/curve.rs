//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! ecGFp5 in circuits (`gates/ec.rs`). Points here are always group elements: sums of the
//! generator and of keys that were checked, so additions always have exactly one answer.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::iop::target::Target;
use plonky2::iop::witness::WitnessWrite;

use crate::config::{Builder, F};
use crate::ecgfp5::{Point, SCALAR_BITS};
use crate::gates::ec::{EcAdd, EcSelect};
use crate::gates::RuleGate;

/// x then u, as `Point::limbs`.
#[derive(Clone, Copy, Debug)]
pub struct PointTarget(pub [Target; 10]);

/// Two bits, the lower first.
pub type Window = [Target; 2];

pub fn virtual_point(b: &mut Builder) -> PointTarget {
    PointTarget(std::array::from_fn(|_| b.add_virtual_target()))
}

pub fn constant_point(b: &mut Builder, p: Point) -> PointTarget {
    PointTarget(p.limbs().map(|l| b.constant(l)))
}

pub fn neutral(b: &mut Builder) -> PointTarget {
    PointTarget([b.zero(); 10])
}

pub fn set_point(pw: &mut impl WitnessWrite<F>, t: &PointTarget, p: Point) -> Result<()> {
    pw.set_target_arr(&t.0, &p.limbs())
}

pub fn connect_points(b: &mut Builder, p: &PointTarget, q: &PointTarget) {
    for (x, y) in p.0.iter().zip(&q.0) {
        b.connect(*x, *y);
    }
}

/// p when `on` is 1, the neutral element when it is 0.
pub fn keep_if(b: &mut Builder, on: Target, p: &PointTarget) -> PointTarget {
    PointTarget(p.0.map(|l| b.mul(on, l)))
}

pub fn negate(b: &mut Builder, p: &PointTarget) -> PointTarget {
    PointTarget(std::array::from_fn(|i| if i < 5 { p.0[i] } else { b.neg(p.0[i]) }))
}

pub fn add(b: &mut Builder, p: &PointTarget, q: &PointTarget) -> PointTarget {
    let (row, op) = b.find_slot(RuleGate::<EcAdd>::new(), &[], &[]);
    let at = EcAdd::routed(op);
    for (i, t) in p.0.iter().chain(&q.0).enumerate() {
        b.connect(Target::wire(row, at + i), *t);
    }
    PointTarget(std::array::from_fn(|i| Target::wire(row, at + 20 + i)))
}

pub fn sum(b: &mut Builder, points: &[PointTarget]) -> PointTarget {
    let (first, rest) = points.split_first().expect("something to add");
    rest.iter().fold(*first, |acc, p| add(b, &acc, p))
}

/// P, 2P and 3P: what one window of two bits chooses from.
pub type Table = [PointTarget; 3];

/// The tables of P, 4P, 16P, ... for `windows` windows.
pub fn power_tables(b: &mut Builder, p: &PointTarget, windows: usize) -> Vec<Table> {
    let mut base = *p;
    (0..windows)
        .map(|w| {
            let two = add(b, &base, &base);
            let table = [base, two, add(b, &two, &base)];
            if w + 1 < windows {
                base = add(b, &two, &two);
            }
            table
        })
        .collect()
}

/// For each window: the neutral element, T1, T2 or T3. The gate proves that its bits are bits.
pub fn select(b: &mut Builder, table: &Table, windows: &[Window]) -> Vec<PointTarget> {
    let mut out = Vec::with_capacity(windows.len());
    for four in windows.chunks(EcSelect::PICKS) {
        let row = b.add_gate(RuleGate::<EcSelect>::new(), vec![]);
        for (i, t) in table.iter().flat_map(|p| p.0).enumerate() {
            b.connect(Target::wire(row, EcSelect::TABLE + i), t);
        }
        for i in 0..EcSelect::PICKS {
            let at = EcSelect::pick(i);
            let bits = four.get(i).copied().unwrap_or_else(|| [b.zero(); 2]);
            b.connect(Target::wire(row, at), bits[0]);
            b.connect(Target::wire(row, at + 1), bits[1]);
            if i < four.len() {
                out.push(PointTarget(std::array::from_fn(|l| Target::wire(row, at + 2 + l))));
            }
        }
    }
    out
}

/// A scalar as `SCALAR_BITS / 2` windows, lowest first. Its bits are proved by `select`.
pub fn virtual_scalar(b: &mut Builder) -> Vec<Window> {
    (0..SCALAR_BITS / 2).map(|_| [b.add_virtual_target(), b.add_virtual_target()]).collect()
}

pub fn set_scalar(pw: &mut impl WitnessWrite<F>, t: &[Window], bits: &[bool]) -> Result<()> {
    for (w, two) in t.iter().zip(bits.chunks(2)) {
        for (t, bit) in w.iter().zip(two) {
            pw.set_target(*t, F::from_bool(*bit))?;
        }
    }
    Ok(())
}

/// k P for several scalars k (all of the same length) and one point P, given P's tables.
pub fn mul_many(b: &mut Builder, tables: &[Table], scalars: &[&[Window]]) -> Vec<PointTarget> {
    let mut sums: Vec<Option<PointTarget>> = vec![None; scalars.len()];
    for (w, table) in tables.iter().enumerate() {
        let digits: Vec<Window> = scalars.iter().map(|s| s[w]).collect();
        for (acc, p) in sums.iter_mut().zip(select(b, table, &digits)) {
            *acc = Some(match acc {
                None => p,
                Some(a) => add(b, a, &p),
            });
        }
    }
    sums.into_iter().map(|s| s.expect("at least one window")).collect()
}

/// P, 2P, 3P.
pub fn table(b: &mut Builder, p: &PointTarget) -> Table {
    let two = add(b, p, p);
    [*p, two, add(b, &two, p)]
}

/// The sum of k P over `terms`, each scalar as windows, lowest first. Doublings are shared.
pub fn sum_of_products(b: &mut Builder, terms: &[(Table, &[Window])]) -> PointTarget {
    let picks: Vec<Vec<PointTarget>> = terms.iter().map(|(t, k)| select(b, t, k)).collect();
    let longest = picks.iter().map(Vec::len).max().expect("something to add");
    let mut acc: Option<PointTarget> = None;
    for w in (0..longest).rev() {
        for _ in 0..2 {
            acc = acc.map(|a| add(b, &a, &a));
        }
        for p in picks.iter().filter_map(|p| p.get(w)) {
            acc = Some(match acc {
                None => *p,
                Some(a) => add(b, &a, p),
            });
        }
    }
    acc.expect("at least one window")
}

type Limbs = [Target; 5];

/// c x y + z in GF(p)[t] / (t^5 - 3).
fn mul_add5(b: &mut Builder, c: u64, x: &Limbs, y: &Limbs, z: &Limbs) -> Limbs {
    std::array::from_fn(|k| {
        (0..5).fold(z[k], |acc, i| {
            let j = (k + 5 - i) % 5;
            let c = if i + j < 5 { c } else { 3 * c };
            b.arithmetic(F::from_canonical_u64(c), F::ONE, x[i], y[j], acc)
        })
    })
}

/// A witnessed point is an element of the group. Points that do not come from a checked key or
/// from sums of such points must pass this before they are added to anything.
pub struct InGroup {
    /// A square root of 7 x: 7 is not a square, so x is not one either.
    root: Limbs,
}

impl InGroup {
    pub fn assert(b: &mut Builder, p: &PointTarget) -> Self {
        let zero = [b.zero(); 5];
        let x: Limbs = p.0[..5].try_into().unwrap();
        let u: Limbs = p.0[5..].try_into().unwrap();
        // x = u^2 (x^2 + 2 x + 263 t)
        let two_x = x.map(|l| b.mul_const(F::TWO, l));
        let mut rest = mul_add5(b, 1, &x, &x, &two_x);
        rest[1] = b.add_const(rest[1], F::from_canonical_u64(crate::ecgfp5::B1));
        let u2 = mul_add5(b, 1, &u, &u, &zero);
        let same = mul_add5(b, 1, &u2, &rest, &zero);
        let root: Limbs = b.add_virtual_target_arr();
        let square = mul_add5(b, 1, &root, &root, &zero);
        for i in 0..5 {
            b.connect(same[i], x[i]);
            let seven_x = b.mul_const(F::from_canonical_u64(7), x[i]);
            b.connect(square[i], seven_x);
        }
        Self { root }
    }

    pub fn set(&self, pw: &mut impl WitnessWrite<F>, p: Point) -> Result<()> {
        let seven = crate::ecgfp5::fq5([7, 0, 0, 0, 0]);
        let root = crate::ecgfp5::sqrt(p.x * seven).ok_or_else(|| anyhow::anyhow!("not an element of the group"))?;
        pw.set_target_arr(&self.root, &root.0)
    }
}
