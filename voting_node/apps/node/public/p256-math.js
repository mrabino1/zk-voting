/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Affine P-256 (secp256r1) used by the in-browser aggregate ballot.
 * Same curve as @noble/curves p256. Uncompressed points are 0x04 || x || y.
 */

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

export const P256_P = P;
export const P256_N = N;
export const P256_G = Object.freeze({ x: GX, y: GY });

function mod(value, modulus = P) {
  const r = BigInt(value) % modulus;
  return r >= 0n ? r : r + modulus;
}

function inv(value, modulus = P) {
  let a = mod(value, modulus);
  if (a === 0n) throw new Error("inverse of zero");
  let result = 1n;
  let e = modulus - 2n;
  while (e > 0n) {
    if (e & 1n) result = mod(result * a, modulus);
    a = mod(a * a, modulus);
    e >>= 1n;
  }
  return result;
}

/** @param {{x: bigint, y: bigint}|null} p */
export function p256Add(p, q) {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x) {
    if ((p.y + q.y) % P === 0n) return null;
    const slope = mod((3n * p.x * p.x + (P - 3n)) * inv(mod(2n * p.y)));
    const x = mod(slope * slope - 2n * p.x);
    const y = mod(slope * (p.x - x) - p.y);
    return { x, y };
  }
  const slope = mod((q.y - p.y) * inv(mod(q.x - p.x)));
  const x = mod(slope * slope - p.x - q.x);
  const y = mod(slope * (p.x - x) - p.y);
  return { x, y };
}

export function p256Negate(point) {
  if (!point) return null;
  return { x: point.x, y: point.y === 0n ? 0n : P - point.y };
}

// Jacobian coordinates {X, Y, Z} with x = X/Z², y = Y/Z³ (Z = 0 is the identity), so a scalar
// multiplication costs one inversion instead of one per step. a = -3 formulas (EFD dbl-2001-b,
// add-2007-bl / madd). Not constant time: BigInt is not either.
function jDouble(p) {
  if (!p || p.Z === 0n || p.Y === 0n) return null;
  const delta = (p.Z * p.Z) % P;
  const gamma = (p.Y * p.Y) % P;
  const beta = (p.X * gamma) % P;
  const alpha = (3n * mod(p.X - delta) * (p.X + delta)) % P;
  const X = mod(alpha * alpha - 8n * beta);
  const Z = mod((p.Y + p.Z) * (p.Y + p.Z) - gamma - delta);
  const Y = mod(alpha * mod(4n * beta - X) - 8n * gamma * gamma);
  return { X, Y, Z };
}

/** p (Jacobian) + q (affine). */
function jAddAffine(p, q) {
  if (!q) return p;
  if (!p || p.Z === 0n) return { X: q.x, Y: q.y, Z: 1n };
  const zz = (p.Z * p.Z) % P;
  const u2 = (q.x * zz) % P;
  const s2 = (((q.y * p.Z) % P) * zz) % P;
  const h = mod(u2 - p.X);
  const r = mod(s2 - p.Y);
  if (h === 0n) return r === 0n ? jDouble(p) : null;
  const hh = (h * h) % P;
  const hhh = (h * hh) % P;
  const v = (p.X * hh) % P;
  const X = mod(r * r - hhh - 2n * v);
  const Y = mod(r * mod(v - X) - p.Y * hhh);
  return { X, Y, Z: (p.Z * h) % P };
}

function jToAffine(p) {
  if (!p || p.Z === 0n) return null;
  const zi = inv(p.Z);
  const zi2 = (zi * zi) % P;
  return { x: (p.X * zi2) % P, y: (((p.Y * zi2) % P) * zi) % P };
}

export function p256Mul(scalar, point) {
  return p256MulAdd(scalar, point, 0n, null);
}

/** a·A + b·B in one pass (Shamir's trick). Null points and zero scalars are the identity. */
export function p256MulAdd(a, A, b, B) {
  const ka = A ? mod(a, N) : 0n;
  const kb = B ? mod(b, N) : 0n;
  const both = ka && kb ? p256Add(A, B) : null;
  let acc = null;
  for (let i = BigInt(Math.max(ka.toString(2).length, kb.toString(2).length)) - 1n; i >= 0n; i -= 1n) {
    acc = jDouble(acc);
    const bitA = (ka >> i) & 1n;
    const bitB = (kb >> i) & 1n;
    if (bitA && bitB) acc = jAddAffine(acc, both);
    else if (bitA) acc = jAddAffine(acc, A);
    else if (bitB) acc = jAddAffine(acc, B);
  }
  return jToAffine(acc);
}

export function p256Equal(p, q) {
  if (!p || !q) return !p && !q;
  return p.x === q.x && p.y === q.y;
}

function hex32(value) {
  return mod(value).toString(16).padStart(64, "0");
}

export function pointToRaw(point) {
  if (!point) throw new Error("identity point");
  const hex = `04${hex32(point.x)}${hex32(point.y)}`;
  const out = new Uint8Array(65);
  for (let i = 0; i < 65; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function pointFromRaw(bytes) {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("P-256 point must be uncompressed");
  let x = 0n;
  let y = 0n;
  for (let i = 0; i < 32; i++) x = (x << 8n) + BigInt(raw[1 + i]);
  for (let i = 0; i < 32; i++) y = (y << 8n) + BigInt(raw[33 + i]);
  if (x >= P || y >= P) throw new Error("P-256 coordinate out of range");
  const yy = mod(y * y);
  const rhs = mod(mod(x * x) * x + (P - 3n) * x + 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn);
  if (yy !== rhs) throw new Error("P-256 point is not on the curve");
  return { x, y };
}

export function randomScalar() {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.getRandomValues) throw new Error("crypto.getRandomValues is required");
  for (;;) {
    const bytes = cryptoObj.getRandomValues(new Uint8Array(32));
    let scalar = 0n;
    for (const b of bytes) scalar = (scalar << 8n) + BigInt(b);
    scalar %= N;
    if (scalar > 0n) return scalar;
  }
}
