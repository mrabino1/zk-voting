/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Session-less vote pass (RSA blind signature, RSA-FDH). The browser picks a
 * random token, blinds it, and asks the Node to sign the blinded value on a
 * signed-in request (session + vote PIN + any external-party clearance). It
 * unblinds locally and casts the ballot WITHOUT cookies, presenting
 * { token, signature }. The Node cannot link the pass it verifies to the
 * request that issued it. The FDH must match src/votePass.mjs (tested).
 *
 * Every election has its own signing key, and its fingerprint is on the public election
 * record. A node that gave each voter a different key could tell their ballots apart later, so
 * the key is fetched without cookies and refused unless it is the published one.
 */

import { t } from "./i18n.js";

export const VOTE_PASS_DOMAIN = "zk-voting.vote-pass.v1";

function hexToBigInt(h) {
  const s = String(h || "").replace(/^0x/i, "");
  return s ? BigInt(`0x${s}`) : 0n;
}

function bigIntToHex(n) {
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  return h;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function byteLen(n) {
  return Math.ceil(n.toString(2).length / 8);
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function modInverse(a, m) {
  let oldR = ((a % m) + m) % m;
  let r = m;
  let oldS = 1n;
  let s = 0n;
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n) throw new Error("blind factor not invertible");
  return ((oldS % m) + m) % m;
}

function randomBytes(len) {
  const out = new Uint8Array(len);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export async function fdh(nHex, electionId, tokenHex) {
  const n = hexToBigInt(nHex);
  const need = byteLen(n);
  const enc = new TextEncoder();
  const parts = [];
  let total = 0;
  for (let i = 0; total < need; i += 1) {
    const msg = enc.encode(`${VOTE_PASS_DOMAIN}\u0000${String(electionId)}\u0000${String(tokenHex).toLowerCase()}\u0000${i}`);
    const h = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", msg));
    parts.push(h);
    total += h.length;
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.length;
  }
  return hexToBigInt(bytesToHex(buf.subarray(0, need))) % n;
}

/** Fingerprint of a pass key, as votePassKeyHash in src/votePass.mjs. */
export async function votePassKeyHash(key) {
  const msg = new TextEncoder().encode(`${VOTE_PASS_DOMAIN}:key:${key.n}:${key.e}`);
  return bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", msg)));
}

/** Refuse a key that is not the one on the public record, or that is too weak to blind under. */
export async function assertPublishedKey(key, publishedHash) {
  const n = hexToBigInt(key?.n);
  if (n.toString(2).length < 2048 || hexToBigInt(key?.e) !== 65537n) {
    throw Object.assign(new Error(t("votePass.fixed.weakKey", "The key of this poll is not strong enough. Do not vote; tell the election office.")), { code: "VOTE_PASS_KEY_MISMATCH" });
  }
  const hash = await votePassKeyHash(key);
  if (!publishedHash || hash !== String(publishedHash).toLowerCase()) {
    throw Object.assign(
      new Error(t("votePass.fixed.otherKey", "The key of this poll is not the one on the public record. Do not vote until the election office explains why.")),
      { code: "VOTE_PASS_KEY_MISMATCH" }
    );
  }
  return hash;
}

/**
 * The cast in progress, kept in this browser until a receipt exists: the blinded token, and
 * once the ballot is on its way, its receipt. A node signs one blinded value per voter, so
 * without this a lost answer or a reload would cost the vote. Asking again with the same value
 * gives the same single pass. One slot per account, so a shared browser never mixes voters.
 */
export async function castSlot(electionId, voter, { storage = globalThis.localStorage } = {}) {
  const msg = new TextEncoder().encode(`${VOTE_PASS_DOMAIN}:slot:${electionId}\u0000${voter}`);
  const name = `zkv.cast.${bytesToHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", msg))).slice(0, 32)}`;
  // Storage can be off (private windows). The cast then works as long as the page stays open.
  let memory = {};
  const read = () => {
    try {
      return JSON.parse(storage.getItem(name) || "null") || memory;
    } catch {
      return memory;
    }
  };
  return {
    read,
    update(patch) {
      memory = { ...read(), ...patch };
      try {
        storage.setItem(name, JSON.stringify(memory));
      } catch {
        /* memory only */
      }
    },
    clear() {
      memory = {};
      try {
        storage.removeItem(name);
      } catch {
        /* memory only */
      }
    },
  };
}

/** Blind a fresh random token for this election. Keep the result in this browser only. */
export async function blindVotePass(key, electionId) {
  const n = hexToBigInt(key.n);
  const e = hexToBigInt(key.e);
  const token = bytesToHex(randomBytes(32));
  let r = 0n;
  while (r < 2n) r = hexToBigInt(bytesToHex(randomBytes(byteLen(n)))) % n;
  const m = await fdh(key.n, electionId, token);
  const blinded = (m * modPow(r, e, n)) % n;
  return { token, r: bigIntToHex(r), blinded: bigIntToHex(blinded) };
}

/** Unblind the Node's signature and check it before use. */
export async function unblindVotePass(key, electionId, pending, blindSignatureHex) {
  const n = hexToBigInt(key.n);
  const e = hexToBigInt(key.e);
  const s = (hexToBigInt(blindSignatureHex) * modInverse(hexToBigInt(pending.r), n)) % n;
  const m = await fdh(key.n, electionId, pending.token);
  if (modPow(s, e, n) !== m) throw new Error(t("votePass.fixed.badSignature", "The site’s signature on your voting pass is wrong. Do not vote; tell the election office."));
  return { token: pending.token, signature: bigIntToHex(s) };
}

/**
 * Full flow. `api` is the SPA fetch helper. The issuance request carries the
 * session (and PIN token / identity commitment); the returned pass does not.
 * The key and the record it is checked against are read without cookies, as anyone sees them.
 * `slot` (castSlot) makes the request repeatable.
 */
export async function obtainVotePass(api, electionId, { pinToken, identityCommitment, onBehalfOf, slot } = {}) {
  const url = `/api/elections/${encodeURIComponent(electionId)}`;
  const key = await api(`${url}/vote-pass`, { credentials: "omit" });
  const record = await api(url, { credentials: "omit" });
  const keyHash = await assertPublishedKey(key, (record?.election || record)?.votePassKeyHash);
  const saved = slot?.read().blinding;
  const pending = saved?.keyHash === keyHash ? saved : { ...(await blindVotePass(key, electionId)), keyHash };
  slot?.update({ blinding: pending });
  const res = await api(`${url}/vote-pass`, {
    method: "POST",
    body: {
      blinded: pending.blinded,
      ...(pinToken ? { pinToken } : {}),
      ...(identityCommitment != null && identityCommitment !== "" ? { identityCommitment: String(identityCommitment) } : {}),
      // Proxy voting: take the represented member's pass (the appointment id).
      ...(onBehalfOf ? { onBehalfOf: String(onBehalfOf) } : {}),
    },
  });
  return { ...(await unblindVotePass(key, electionId, pending, res.blindSignature)), keyHash };
}
