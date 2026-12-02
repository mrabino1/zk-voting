//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! ecGFp5 (Pornin, ePrint 2022/274): the curve y^2 = x (x^2 + a x + b) over GF(p^5), where
//! p is the Goldilocks prime, GF(p^5) = GF(p)[z] / (z^5 - 3), a = 2 and b = 263 z.
//! The curve has order 2n with n prime (about 2^319); ballots live in the subgroup of order n.
//!
//! Native affine arithmetic, used to build witnesses and test vectors. The circuit gadget is
//! `ecgfp5_gadget.rs`. The generator is derived here, not copied: the first x = k (k = 1, 2, ...)
//! with a square right-hand side, y the root with an even first coefficient, then G = 2 (x, y).

use std::sync::OnceLock;

use num::bigint::BigUint;
use num::{Integer, One};
use plonky2::field::extension::quintic::QuinticExtension;
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::{Field, PrimeField64};

pub type Fq5 = QuinticExtension<GoldilocksField>;

/// Prime order of the ballot group (the curve order is 2n).
pub const ORDER_DECIMAL: &str =
    "1067993516717146951041484916571792702745057740581727230159139685185762082554198619328292418486241";
/// Scalars are at most this many bits.
pub const SCALAR_BITS: usize = 320;

pub fn order() -> &'static BigUint {
    static N: OnceLock<BigUint> = OnceLock::new();
    N.get_or_init(|| ORDER_DECIMAL.parse().unwrap())
}

pub fn fq5(c: [u64; 5]) -> Fq5 {
    QuinticExtension(c.map(GoldilocksField::from_canonical_u64))
}

pub fn curve_a() -> Fq5 {
    fq5([2, 0, 0, 0, 0])
}

pub fn curve_b() -> Fq5 {
    fq5([0, 263, 0, 0, 0])
}

/// Square root in GF(p^5) by Tonelli-Shanks (q - 1 = 2^32 t with t odd).
pub fn sqrt(a: Fq5) -> Option<Fq5> {
    if a == Fq5::ZERO {
        return Some(a);
    }
    let q_minus_1 = Fq5::order() - BigUint::one();
    if a.exp_biguint(&(&q_minus_1 >> 1)) != Fq5::ONE {
        return None;
    }
    let s = 32u32;
    let t = &q_minus_1 >> s;
    let mut m = s;
    let mut c = Fq5::POWER_OF_TWO_GENERATOR;
    let mut tt = a.exp_biguint(&t);
    let mut r = a.exp_biguint(&((t + BigUint::one()) >> 1));
    while tt != Fq5::ONE {
        let mut i = 0u32;
        let mut t2 = tt;
        while t2 != Fq5::ONE {
            t2 = t2 * t2;
            i += 1;
        }
        let mut b = c;
        for _ in 0..(m - i - 1) {
            b = b * b;
        }
        m = i;
        c = b * b;
        tt *= c;
        r *= b;
    }
    debug_assert_eq!(r * r, a);
    Some(r)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Point {
    Infinity,
    Affine { x: Fq5, y: Fq5 },
}

impl Point {
    pub fn xy(self) -> (Fq5, Fq5) {
        match self {
            Point::Affine { x, y } => (x, y),
            Point::Infinity => panic!("point at infinity has no affine coordinates"),
        }
    }

    pub fn on_curve(self) -> bool {
        match self {
            Point::Infinity => true,
            Point::Affine { x, y } => y * y == x * (x * x + curve_a() * x + curve_b()),
        }
    }

    pub fn neg(self) -> Self {
        match self {
            Point::Infinity => self,
            Point::Affine { x, y } => Point::Affine { x, y: -y },
        }
    }

    pub fn double(self) -> Self {
        match self {
            Point::Infinity => self,
            Point::Affine { x, y } => {
                if y == Fq5::ZERO {
                    return Point::Infinity;
                }
                let three = Fq5::from_canonical_u64(3);
                let two = Fq5::TWO;
                let l = (three * x * x + two * curve_a() * x + curve_b()) / (two * y);
                let x3 = l * l - curve_a() - two * x;
                Point::Affine { x: x3, y: l * (x - x3) - y }
            }
        }
    }

    pub fn add(self, other: Self) -> Self {
        match (self, other) {
            (Point::Infinity, q) => q,
            (p, Point::Infinity) => p,
            (Point::Affine { x: x1, y: y1 }, Point::Affine { x: x2, y: y2 }) => {
                if x1 == x2 {
                    return if y1 == y2 { self.double() } else { Point::Infinity };
                }
                let l = (y2 - y1) / (x2 - x1);
                let x3 = l * l - curve_a() - x1 - x2;
                Point::Affine { x: x3, y: l * (x1 - x3) - y1 }
            }
        }
    }

    pub fn sub(self, other: Self) -> Self {
        self.add(other.neg())
    }

    pub fn mul(self, k: &BigUint) -> Self {
        let mut acc = Point::Infinity;
        for i in (0..k.bits()).rev() {
            acc = acc.double();
            if k.bit(i) {
                acc = acc.add(self);
            }
        }
        acc
    }

    /// Coordinates as ten Goldilocks elements (x then y), for hashing.
    pub fn limbs(self) -> [GoldilocksField; 10] {
        let (x, y) = self.xy();
        let mut out = [GoldilocksField::ZERO; 10];
        out[..5].copy_from_slice(&x.0);
        out[5..].copy_from_slice(&y.0);
        out
    }
}

pub fn generator() -> Point {
    static G: OnceLock<Point> = OnceLock::new();
    *G.get_or_init(|| {
        for k in 1u64.. {
            let x = fq5([k, 0, 0, 0, 0]);
            let rhs = x * (x * x + curve_a() * x + curve_b());
            if let Some(y) = sqrt(rhs) {
                if y == Fq5::ZERO {
                    continue;
                }
                let y = if y.0[0].to_canonical_u64().is_even() { y } else { -y };
                let g = Point::Affine { x, y }.double();
                if g != Point::Infinity {
                    return g;
                }
            }
        }
        unreachable!()
    })
}

/// Scalar from bytes, reduced mod n (test vectors and native helpers).
pub fn scalar_from_bytes(bytes: &[u8]) -> BigUint {
    BigUint::from_bytes_le(bytes) % order()
}

/// Little-endian bits of a scalar, padded to `SCALAR_BITS`.
pub fn scalar_bits(k: &BigUint) -> Vec<bool> {
    assert!(k.bits() as usize <= SCALAR_BITS);
    (0..SCALAR_BITS as u64).map(|i| k.bit(i)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probably_prime(n: &BigUint) -> bool {
        let one = BigUint::one();
        let two = BigUint::from(2u32);
        let n1 = n - &one;
        let s = n1.trailing_zeros().unwrap();
        let d = &n1 >> s;
        'witness: for a in [2u32, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47] {
            let mut x = BigUint::from(a).modpow(&d, n);
            if x == one || x == n1 {
                continue;
            }
            for _ in 1..s {
                x = x.modpow(&two, n);
                if x == n1 {
                    continue 'witness;
                }
            }
            return false;
        }
        true
    }

    #[test]
    fn the_order_is_prime_and_inside_the_hasse_bound() {
        let n = order();
        assert!(probably_prime(n));
        let q = Fq5::order();
        let curve = n * 2u32;
        let diff = if q.clone() + 1u32 > curve { q.clone() + 1u32 - &curve } else { &curve - q.clone() - 1u32 };
        // |q + 1 - #E| <= 2 sqrt(q)  <=>  diff^2 <= 4 q
        assert!(&diff * &diff <= q * 4u32);
    }

    #[test]
    fn the_generator_has_order_n() {
        let g = generator();
        assert!(g.on_curve());
        assert_ne!(g, Point::Infinity);
        assert_eq!(g.mul(order()), Point::Infinity);
        // Random points, doubled into the odd subgroup, are also killed by n.
        for k in 2u64..6 {
            let x = fq5([k * 1_000_003, 7, 0, 1, 0]);
            if let Some(y) = sqrt(x * (x * x + curve_a() * x + curve_b())) {
                let p = Point::Affine { x, y }.double();
                assert_eq!(p.mul(order()), Point::Infinity);
            }
        }
    }

    #[test]
    fn group_law_is_consistent() {
        let g = generator();
        let a = BigUint::from(123_456_789u64);
        let b = BigUint::from(987_654_321u64);
        assert_eq!(g.mul(&a).add(g.mul(&b)), g.mul(&(&a + &b)));
        assert_eq!(g.mul(&a).sub(g.mul(&a)), Point::Infinity);
        assert_eq!(g.add(g), g.double());
        assert!(g.mul(&a).on_curve());
    }

    #[test]
    fn sqrt_inverts_squaring() {
        for k in 1u64..20 {
            let a = fq5([k, k * k, 3, 0, k + 9]);
            let r = sqrt(a * a).unwrap();
            assert!(r == a || r == -a);
        }
    }
}
