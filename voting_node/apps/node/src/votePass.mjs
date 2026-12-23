// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Session-less vote passes (RSA blind signatures, RSA-FDH).
//
// Eligibility checks that need to know WHO is voting (signed-in session, the roll, vote
// PIN, external-party clearance of an identity commitment) happen on a
// separate request: POST /api/elections/:id/vote-pass. The browser sends only
// a *blinded* value there. The Node signs it without ever seeing the token.
// The browser unblinds, then casts the ballot on POST /api/elections/:id/vote
// without cookies, presenting { token, signature }. The Node can check the
// signature, but it cannot tell which issuance the pass came from — the blind
// factor never leaves the browser. So the vote request carries no session, no
// user id and no identity commitment, and nothing persistent ties a user to a
// nullifier.
//
// One RSA key PER ELECTION. The signer is blind to what it signs, so it cannot see which
// election the hidden message names. With a shared key, a pass requested in one election (a
// public poll) unblinds into a valid pass for another (a civic vote the person is not on the
// roll for). With a key per election, a signature is only ever good where it was issued.
//
// The key's fingerprint (`keyHash`) goes on the public election record. A node that handed
// each voter a different key could recognise their ballots later by which key verifies them;
// the browser therefore refuses a key that is not the published one, and prints the
// fingerprint on the receipt so voters can compare.
//
// The FDH below must match public/vote-pass.js byte for byte (tested).

import { createHash, createPrivateKey, generateKeyPair, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

import { loadElectionSecret } from './electionSecrets.mjs';
import { HttpError } from './http.mjs';

export const VOTE_PASS_DOMAIN = 'zk-voting.vote-pass.v1';
const generateRsa = promisify(generateKeyPair);

function b64uToBigInt(s) {
  const hex = Buffer.from(String(s), 'base64url').toString('hex');
  return hex ? BigInt(`0x${hex}`) : 0n;
}

export function bigIntToHex(n) {
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  return h;
}

export function hexToBigInt(h) {
  const s = String(h || '').trim().replace(/^0x/i, '');
  if (!s || !/^[0-9a-f]+$/i.test(s)) throw new HttpError(400, 'bad hex value', { code: 'VOTE_PASS_BAD' });
  return BigInt(`0x${s}`);
}

export function modPow(base, exp, mod) {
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

function byteLen(n) {
  return Math.ceil(n.toString(2).length / 8);
}

/** Full-domain hash of (electionId, token) into Z_n. Mirrors public/vote-pass.js. */
export function fdh(nHex, electionId, tokenHex) {
  const n = typeof nHex === 'bigint' ? nHex : hexToBigInt(nHex);
  const need = byteLen(n);
  const chunks = [];
  let total = 0;
  for (let i = 0; total < need; i += 1) {
    const h = createHash('sha256')
      .update(`${VOTE_PASS_DOMAIN}\u0000${String(electionId)}\u0000${String(tokenHex).toLowerCase()}\u0000${i}`, 'utf8')
      .digest();
    chunks.push(h);
    total += h.length;
  }
  const buf = Buffer.concat(chunks).subarray(0, need);
  return BigInt(`0x${buf.toString('hex')}`) % n;
}

function keyFromJwk(jwk) {
  return {
    n: b64uToBigInt(jwk.n),
    e: b64uToBigInt(jwk.e),
    d: b64uToBigInt(jwk.d),
  };
}

async function mintJwk() {
  const { privateKey } = await generateRsa('rsa', { modulusLength: 2048, publicExponent: 0x10001 });
  return privateKey.export({ format: 'jwk' });
}

/** Public fingerprint of an election's pass key. Mirrors public/vote-pass.js. */
export function votePassKeyHash(nHex, eHex) {
  return createHash('sha256').update(`${VOTE_PASS_DOMAIN}:key:${nHex}:${eHex}`, 'utf8').digest('hex');
}

/** Load (or mint) one election's RSA pass key. */
export function loadVotePassJwk(config, electionId, { mint = true } = {}) {
  return loadElectionSecret(config, { kind: 'vote-pass-rsa', electionId, mint: mint ? mintJwk : null });
}

export function hashVotePassToken(tokenHex) {
  return createHash('sha256').update(`${VOTE_PASS_DOMAIN}:spent:${String(tokenHex).toLowerCase()}`, 'utf8').digest('hex');
}

/** Poll-book key: a domain-separated hash of the subject, so the store holds no raw user ids. */
export function votePassIssueKey(electionId, subject) {
  return createHash('sha256')
    .update(`${VOTE_PASS_DOMAIN}:issued:${String(electionId)}\u0000${String(subject)}`, 'utf8')
    .digest('hex');
}

/**
 * Poll-book key for "this voter, with this blinded value". Asking again with the same value
 * gives the same signature and so the same single pass; a lost answer does not cost a vote.
 * The blinded value is random and independent of the token, so keeping its hash links nothing.
 */
function votePassRetryKey(issueKey, blindedHex) {
  return createHash('sha256')
    .update(`${VOTE_PASS_DOMAIN}:retry:${issueKey}:${bigIntToHex(hexToBigInt(blindedHex))}`, 'utf8')
    .digest('hex');
}

/**
 * Vote-pass service. One pass per voter on the roll per election, signed with that
 * election's own key. With a store, issuance is a persisted poll book (who took a pass,
 * never which pass: the signature is blind), so a restart cannot issue a second
 * pass. Without one (unit tests) it is held in memory. Spent passes are stored
 * as a sorted set of hashes (no order, no timestamp) by the store.
 */
export function createVotePassService(config, { store = null } = {}) {
  const keys = new Map();
  const issued = new Set();

  function key(electionId) {
    const id = String(electionId ?? '');
    if (!id) throw new HttpError(400, 'election id required', { code: 'VOTE_PASS_BAD' });
    if (!keys.has(id)) {
      const loading = loadVotePassJwk(config, id, { mint: config.writerActive !== false }).then((jwk) => {
        if (!jwk) throw new HttpError(503, 'vote pass key not ready', { code: 'VOTE_PASS_KEY' });
        // Sanity check the key parses.
        createPrivateKey({ key: jwk, format: 'jwk' });
        return keyFromJwk(jwk);
      });
      keys.set(id, loading);
      loading.catch(() => keys.delete(id));
    }
    return keys.get(id);
  }

  /**
   * The election's public pass key. The first call publishes its fingerprint on the election
   * record; after that a different key is refused rather than quietly served.
   */
  async function publicKey(electionId) {
    const k = await key(electionId);
    const n = bigIntToHex(k.n);
    const e = bigIntToHex(k.e);
    const keyHash = votePassKeyHash(n, e);
    const published = await store?.publishVotePassKeyHash?.(electionId, keyHash);
    if (published && published !== keyHash) {
      throw new HttpError(503, 'the vote pass key is not the one on the public record', { code: 'VOTE_PASS_KEY_CHANGED' });
    }
    return { alg: 'RSA-FDH-BLIND', domain: VOTE_PASS_DOMAIN, n, e, keyHash };
  }

  function alreadyIssued() {
    return new HttpError(409, 'a vote pass was already issued for this voter in this election', {
      code: 'VOTE_PASS_ALREADY_ISSUED',
    });
  }

  /** Whether this voter already took a pass with this very blinded value. */
  function isRetry(electionId, subject, blindedHex) {
    const k = votePassIssueKey(electionId, subject);
    const r = votePassRetryKey(k, blindedHex);
    return issued.has(r) || Boolean(store?.votePassIssued?.(electionId, r));
  }

  /**
   * Refuse early when the voter already took a pass (checked again by claimIssue). Returns
   * true for a repeat of the request that took it.
   */
  function assertNotIssued(electionId, subject, blindedHex) {
    if (!subject) throw new HttpError(403, 'a vote pass is issued to one voter on the roll', { code: 'NOT_ON_ROLL' });
    if (isRetry(electionId, subject, blindedHex)) return true;
    const k = votePassIssueKey(electionId, subject);
    if (issued.has(k) || store?.votePassIssued?.(electionId, k)) throw alreadyIssued();
    return false;
  }

  async function claimIssue(electionId, subject, blindedHex) {
    if (!subject) throw new HttpError(403, 'a vote pass is issued to one voter on the roll', { code: 'NOT_ON_ROLL' });
    const k = votePassIssueKey(electionId, subject);
    const r = votePassRetryKey(k, blindedHex);
    if (store?.recordVotePassIssue) {
      if (!(await store.recordVotePassIssue(electionId, k, r))) throw alreadyIssued();
      return;
    }
    if (issued.has(k)) throw alreadyIssued();
    issued.add(k).add(r);
  }

  async function signBlinded(electionId, blindedHex) {
    const k = await key(electionId);
    const m = hexToBigInt(blindedHex);
    if (m <= 1n || m >= k.n) throw new HttpError(400, 'blinded value out of range', { code: 'VOTE_PASS_BAD' });
    return bigIntToHex(modPow(m, k.d, k.n));
  }

  async function verify(electionId, pass) {
    const token = String(pass?.token || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(token)) throw new HttpError(400, 'vote pass token malformed', { code: 'VOTE_PASS_BAD' });
    const k = await key(electionId);
    const sig = hexToBigInt(pass?.signature);
    if (sig <= 0n || sig >= k.n || modPow(sig, k.e, k.n) !== fdh(k.n, electionId, token)) {
      throw new HttpError(403, 'vote pass signature invalid', { code: 'VOTE_PASS_INVALID' });
    }
    return hashVotePassToken(token);
  }

  /** Test / CLI helper: blind, sign, unblind in one process. Never used by the shipped client. */
  async function mintForTest(electionId) {
    const k = await key(electionId);
    const token = randomBytes(32).toString('hex');
    let r;
    do {
      r = BigInt(`0x${randomBytes(byteLen(k.n)).toString('hex')}`) % k.n;
    } while (r < 2n);
    const blinded = (fdh(k.n, electionId, token) * modPow(r, k.e, k.n)) % k.n;
    const s = hexToBigInt(await signBlinded(electionId, bigIntToHex(blinded)));
    const sig = (s * modInverse(r, k.n)) % k.n;
    return { token, signature: bigIntToHex(sig) };
  }

  return { publicKey, isRetry, assertNotIssued, claimIssue, signBlinded, verify, mintForTest };
}

export function modInverse(a, m) {
  let [oldR, r] = [((a % m) + m) % m, m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n) throw new Error('not invertible');
  return ((oldS % m) + m) % m;
}
