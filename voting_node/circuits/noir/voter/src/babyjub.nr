// NOT FOR PROFIT - civic public good, not a commercial product.
// Baby Jubjub (circomlib parameters), as ballot-crypto.js and smart-contracts/src/libraries/BabyJub.sol.
// Twisted Edwards a*x^2 + y^2 = 1 + d*x^2*y^2 over the BN254 scalar field. The addition law is
// complete for this curve (d is not a square), so no special cases.

pub global A: Field = 168700;
pub global D: Field = 168696;
/// Generator of the prime-order subgroup (ballot-crypto.js G, circomlib Base8).
pub global GX: Field = 5299619240641551281634865583518297030282874472190772894086521144482721001553;
pub global GY: Field = 16950150798460657717958625567821834550301663161624707787222815936182638968203;
/// Scalars are below the subgroup order, which is below 2^251.
pub global SCALAR_BITS: u32 = 251;

pub struct Point {
    pub x: Field,
    pub y: Field,
}

impl Eq for Point {
    fn eq(self, other: Self) -> bool {
        (self.x == other.x) & (self.y == other.y)
    }
}

pub fn generator() -> Point {
    Point { x: GX, y: GY }
}

pub fn identity() -> Point {
    Point { x: 0, y: 1 }
}

pub fn on_curve(p: Point) -> bool {
    let xx = p.x * p.x;
    let yy = p.y * p.y;
    A * xx + yy == 1 + D * xx * yy
}

pub fn add(p: Point, q: Point) -> Point {
    let t = D * p.x * q.x * p.y * q.y;
    Point { x: (p.x * q.y + p.y * q.x) / (1 + t), y: (p.y * q.y - A * p.x * q.x) / (1 - t) }
}

/// s*p by double-and-add over the low 251 bits; fails for a scalar of 2^251 or more.
pub fn mul(p: Point, s: Field) -> Point {
    let bits: [u1; SCALAR_BITS] = s.to_le_bits();
    let mut acc = identity();
    let mut base = p;
    for i in 0..SCALAR_BITS {
        let sum = add(acc, base);
        acc = if bits[i] == 1 { sum } else { acc };
        base = add(base, base);
    }
    acc
}

#[test]
fn generator_is_on_the_curve() {
    assert(on_curve(generator()));
    assert(add(generator(), identity()) == generator());
}
