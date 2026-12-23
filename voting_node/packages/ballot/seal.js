/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Seals a ballot so that only its receiver can read it, for a relay in between: the relay
 * sees who sends but not what, the receiver sees what but not who.
 *
 * HPKE (RFC 9180), base mode, one message for each key: DHKEM(P-256, HKDF-SHA256),
 * HKDF-SHA256, AES-256-GCM. Only the Web Crypto API, so it runs in browsers and in Node.
 * A box is the sender's one-time public key (65 bytes), then the ciphertext and its tag (16).
 */

const text = (s) => new TextEncoder().encode(s);
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
};
const two = (n) => new Uint8Array([n >> 8, n & 255]);

const EMPTY = new Uint8Array(0);
const KEM = join(text('KEM'), two(0x0010));
const SUITE = join(text('HPKE'), two(0x0010), two(0x0001), two(0x0002));
const INFO = text('zk-voting ballot');
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const POINT = 65;
/** Bytes that a box is longer than what is in it. */
export const SEAL_BYTES = POINT + 16;

async function hmac(key, message) {
  const k = await crypto.subtle.importKey('raw', key.length ? key : new Uint8Array(32), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, message));
}
const extract = (suite, salt, label, input) => hmac(salt, join(text('HPKE-v1'), suite, text(label), input));
const expand = async (suite, key, label, info, length) =>
  (await hmac(key, join(two(length), text('HPKE-v1'), suite, text(label), info, new Uint8Array([1])))).slice(0, length);

/** The AES key and nonce that both sides get from their shared point. */
async function keyFor(ownPrivate, otherPublic, sender, receiver, info) {
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: otherPublic }, ownPrivate, 256));
  const secret = await expand(KEM, await extract(KEM, EMPTY, 'eae_prk', shared), 'shared_secret', join(sender, receiver), 32);
  const context = join(new Uint8Array([0]), await extract(SUITE, EMPTY, 'psk_id_hash', EMPTY), await extract(SUITE, EMPTY, 'info_hash', info));
  const key = await extract(SUITE, secret, 'secret', EMPTY);
  return {
    aes: await crypto.subtle.importKey('raw', await expand(SUITE, key, 'key', context, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
    iv: await expand(SUITE, key, 'base_nonce', context, 12),
  };
}

export const toHex = (b) => `0x${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
export function fromHex(s) {
  const digits = String(s).replace(/^0x/, '');
  if (digits.length % 2 || /[^0-9a-f]/i.test(digits)) throw new Error('not hex');
  return Uint8Array.from({ length: digits.length / 2 }, (_, i) => parseInt(digits.slice(2 * i, 2 * i + 2), 16));
}

const importPublic = (raw) => crypto.subtle.importKey('raw', raw, CURVE, true, []);
const rawPublic = async (key) => new Uint8Array(await crypto.subtle.exportKey('raw', key));

/** A receiver's keys: `publicKey` (hex) for everybody, `privateKey` (JSON) for its disk. */
export async function newSealKeys() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  return { publicKey: toHex(await rawPublic(publicKey)), privateKey: JSON.stringify(await crypto.subtle.exportKey('jwk', privateKey)) };
}

/** @returns {Promise<Uint8Array>} a box that only the holder of `publicKey` can open */
export async function seal(publicKey, message, info = INFO) {
  const receiver = fromHex(publicKey);
  const once = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  const sender = await rawPublic(once.publicKey);
  const { aes, iv } = await keyFor(once.privateKey, await importPublic(receiver), sender, receiver, info);
  return join(sender, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, message)));
}

/** Opens a box; throws if it is not whole or for somebody else. */
export async function open(privateKey, box, info = INFO) {
  const jwk = JSON.parse(privateKey);
  const own = await crypto.subtle.importKey('jwk', jwk, CURVE, false, ['deriveBits']);
  const receiver = await rawPublic(await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, CURVE, true, []));
  const sender = box.slice(0, POINT);
  try {
    const { aes, iv } = await keyFor(own, await importPublic(sender), sender, receiver, info);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, box.slice(POINT)));
  } catch {
    throw new Error('this box cannot be opened');
  }
}
