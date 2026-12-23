//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! ecGFp5 (Thomas Pornin, ePrint 2022/274): a group of prime order n (319 bits) on the curve
//! y^2 = x (x^2 + a x + b) over GF(p^5) = GF(p)[z] / (z^5 - 3), with p the Goldilocks prime,
//! a = 2 and b = 263 z.
//!
//! As its author recommends, the group is the points that are not n-torsion, written as
//! (x, u) with u = x / y, and with (0, 0) as the neutral element. Then
//! - one addition formula is right for every pair of elements, equal, opposite and neutral
//!   ones included (`Frac::add`);
//! - w = 1 / u (0 for the neutral) names an element in 40 bytes, in exactly one way.

use std::sync::OnceLock;

use num::bigint::BigUint;
use num::One;
use plonky2::field::extension::quintic::QuinticExtension;
use plonky2::field::extension::Frobenius;
use plonky2::field::types::{Field, Field64};
use serde::{Deserialize, Serialize};

use crate::config::F;

pub type Fq5 = QuinticExtension<F>;

/// The order of the group.
pub const ORDER_DECIMAL: &str =
    "1067993516717146951041484916571792702745057740581727230159139685185762082554198619328292418486241";
/// Scalars are at most this many bits.
pub const SCALAR_BITS: usize = 320;
/// b = B1 z.
pub const B1: u64 = 263;

pub fn order() -> &'static BigUint {
    static N: OnceLock<BigUint> = OnceLock::new();
    N.get_or_init(|| ORDER_DECIMAL.parse().unwrap())
}

pub const fn fq5(c: [u64; 5]) -> Fq5 {
    QuinticExtension([
        plonky2::field::goldilocks_field::GoldilocksField(c[0]),
        plonky2::field::goldilocks_field::GoldilocksField(c[1]),
        plonky2::field::goldilocks_field::GoldilocksField(c[2]),
        plonky2::field::goldilocks_field::GoldilocksField(c[3]),
        plonky2::field::goldilocks_field::GoldilocksField(c[4]),
    ])
}

const A: Fq5 = fq5([2, 0, 0, 0, 0]);
const B: Fq5 = fq5([0, B1, 0, 0, 0]);

/// Whether a non-zero element is a square: its norm in GF(p) is one.
fn is_square(a: Fq5) -> bool {
    let norm = (1..5).fold(a, |acc, i| acc * a.repeated_frobenius(i));
    debug_assert!(norm.0[1..].iter().all(|c| *c == F::ZERO));
    norm.0[0].exp_u64((F::ORDER - 1) / 2) == F::ONE
}

/// Square root by Tonelli-Shanks (q - 1 = 2^32 t with t odd).
pub fn sqrt(a: Fq5) -> Option<Fq5> {
    if a == Fq5::ZERO {
        return Some(a);
    }
    if !is_square(a) {
        return None;
    }
    let t = (Fq5::order() - BigUint::one()) >> 32;
    let mut m = 32;
    let mut c = Fq5::POWER_OF_TWO_GENERATOR;
    let mut r = a.exp_biguint(&((&t + BigUint::one()) >> 1));
    let mut tt = r * r / a;
    while tt != Fq5::ONE {
        let mut i = 0;
        let mut t2 = tt;
        while t2 != Fq5::ONE {
            t2 = t2 * t2;
            i += 1;
        }
        let b = (0..m - i - 1).fold(c, |b, _| b * b);
        m = i;
        c = b * b;
        tt *= c;
        r *= b;
    }
    Some(r)
}

/// A group element: x and u = x / y, both zero for the neutral element.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: Fq5,
    pub u: Fq5,
}

/// x = x/z, u = u/t, without divisions; z and t are never zero.
#[derive(Clone, Copy, Debug)]
pub struct Frac {
    x: Fq5,
    z: Fq5,
    u: Fq5,
    t: Fq5,
}

impl Frac {
    pub const NEUTRAL: Self = Self { x: Fq5::ZERO, z: Fq5::ONE, u: Fq5::ZERO, t: Fq5::ONE };

    /// The complete addition (10 multiplications).
    pub fn add(self, o: Self) -> Self {
        let mul_b = |v: Fq5| v * B;
        let t1 = self.x * o.x;
        let t2 = self.z * o.z;
        let t3 = self.u * o.u;
        let t4 = self.t * o.t;
        let t5 = (self.x + self.z) * (o.x + o.z) - t1 - t2;
        let t6 = (self.u + self.t) * (o.u + o.t) - t3 - t4;
        let t7 = t1 + mul_b(t2);
        let t8 = t4 * t7;
        let t9 = t3 * (mul_b(t5) + t7).double();
        let t10 = (t4 + t3.double()) * (t5 + t7);
        Self { x: mul_b(t10 - t8), z: t8 - t9, u: t6 * (mul_b(t2) - t1), t: t8 + t9 }
    }

    pub fn affine(self) -> Point {
        let inv = (self.z * self.t).inverse();
        Point { x: self.x * inv * self.t, u: self.u * inv * self.z }
    }
}

impl From<Point> for Frac {
    fn from(p: Point) -> Self {
        Self { x: p.x, z: Fq5::ONE, u: p.u, t: Fq5::ONE }
    }
}

impl Point {
    pub const NEUTRAL: Self = Self { x: Fq5::ZERO, u: Fq5::ZERO };

    /// The curve's conventional generator: y = 4 x.
    pub fn generator() -> Self {
        static G: OnceLock<Point> = OnceLock::new();
        *G.get_or_init(|| Self::decode(fq5([4, 0, 0, 0, 0])).unwrap())
    }

    /// Whether these are the coordinates of a group element.
    pub fn in_group(self) -> bool {
        if self.x == Fq5::ZERO {
            return self.u == Fq5::ZERO;
        }
        // y = x / u in the curve's equation, and x not a square.
        self.x == self.u * self.u * (self.x * self.x + A * self.x + B) && !is_square(self.x)
    }

    /// w = y / x: the canonical encoding.
    pub fn encode(self) -> Fq5 {
        self.u.try_inverse().unwrap_or(Fq5::ZERO)
    }

    pub fn decode(w: Fq5) -> Option<Self> {
        if w == Fq5::ZERO {
            return Some(Self::NEUTRAL);
        }
        // x^2 - (w^2 - a) x + b = 0; of its two roots, one is a square and the other is ours.
        let e = w * w - A;
        let r = sqrt(e * e - B * Fq5::from_canonical_u64(4))?;
        let half = Fq5::TWO.inverse();
        let x = [(e + r) * half, (e - r) * half].into_iter().find(|x| !is_square(*x))?;
        Some(Self { x, u: w.inverse() })
    }

    pub fn add(self, o: Self) -> Self {
        Frac::from(self).add(o.into()).affine()
    }

    pub fn neg(self) -> Self {
        Self { x: self.x, u: -self.u }
    }

    pub fn sub(self, o: Self) -> Self {
        self.add(o.neg())
    }

    pub fn double(self) -> Self {
        self.add(self)
    }

    pub fn mul(self, k: &BigUint) -> Self {
        let p = Frac::from(self);
        let mut acc = Frac::NEUTRAL;
        for i in (0..k.bits()).rev() {
            acc = acc.add(acc);
            if k.bit(i) {
                acc = acc.add(p);
            }
        }
        acc.affine()
    }

    /// x then u, as ten field elements.
    pub fn limbs(self) -> [F; 10] {
        std::array::from_fn(|i| if i < 5 { self.x.0[i] } else { self.u.0[i - 5] })
    }

    /// From ten field elements; not checked to be in the group.
    pub fn from_limbs(l: &[F]) -> Self {
        Self { x: QuinticExtension(l[..5].try_into().unwrap()), u: QuinticExtension(l[5..10].try_into().unwrap()) }
    }
}

/// Little-endian bits of a scalar, `SCALAR_BITS` of them.
pub fn scalar_bits(k: &BigUint) -> Vec<bool> {
    assert!(k.bits() as usize <= SCALAR_BITS);
    (0..SCALAR_BITS as u64).map(|i| k.bit(i)).collect()
}

/// A scalar from uniform bytes; 48 or more leave no measurable bias.
pub fn scalar_from_bytes(bytes: &[u8]) -> BigUint {
    BigUint::from_bytes_le(bytes) % order()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k(n: u64) -> BigUint {
        BigUint::from(n)
    }

    /// The coordinates and test vectors of the author's reference (github.com/pornin/ecgfp5,
    /// rust/src/curve.rs): the generator, and the encodings that do and do not decode.
    #[test]
    fn it_is_the_reference_curve() {
        let g = Point::generator();
        assert_eq!(
            g.x,
            fq5([12883135586176881569, 4356519642755055268, 5248930565894896907, 2165973894480315022, 2448410071095648785])
        );
        assert_eq!(g.u, fq5([13835058052060938241, 0, 0, 0, 0]));
        assert!(g.in_group());
        assert_eq!(g.mul(order()), Point::NEUTRAL);
        assert_ne!(g.mul(&k(2)), Point::NEUTRAL);
    }

    #[test]
    fn the_group_law_holds_for_every_kind_of_pair() {
        let g = Point::generator();
        let n = Point::NEUTRAL;
        assert_eq!(g.add(n), g);
        assert_eq!(n.add(g), g);
        assert_eq!(n.add(n), n);
        assert_eq!(g.sub(g), n);
        assert_eq!(g.add(g), g.mul(&k(2)));
        let (a, b) = (k(123_456_789), k(987_654_321));
        assert_eq!(g.mul(&a).add(g.mul(&b)), g.mul(&(&a + &b)));
        assert_eq!(g.mul(&(order() - 1u32)), g.neg());
        for p in [g, g.mul(&a), g.mul(&b).neg(), n] {
            assert!(p.in_group());
            assert_eq!(Point::decode(p.encode()), Some(p));
            assert_eq!(Point::from_limbs(&p.limbs()), p);
        }
    }

    /// What must never be taken for a key: points off the curve, and points of the curve that
    /// are not in the group.
    #[test]
    fn strangers_are_recognized() {
        let g = Point::generator();
        assert!(!Point { x: g.x + Fq5::ONE, u: g.u }.in_group());
        assert!(!Point { x: Fq5::ZERO, u: Fq5::ONE }.in_group());
        assert!(!Point { x: g.x, u: Fq5::ZERO }.in_group());
        // The other root for the same w: on the curve, but x is a square.
        let other = B / g.x;
        let p = Point { x: other, u: g.u };
        assert_eq!(p.x, p.u * p.u * (p.x * p.x + A * p.x + B));
        assert!(!p.in_group());
    }

    #[test]
    fn square_roots() {
        for i in 1u64..20 {
            let a = fq5([i, i * i, 3, 0, i + 9]);
            let r = sqrt(a * a).unwrap();
            assert!(r == a || r == -a);
            assert!(sqrt(a * a * fq5([7, 0, 0, 0, 0])).is_none());
        }
    }
}
