/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Check a poll's published counts without trusting the node. Shared by the results page, the
 * node and the offline auditor (tools/auditor).
 *
 * The proof holds the encrypted sum of the counted ballots, one (C1, C2) per option, and the
 * decryption shares of enough guardians (or of the site, for a site-held key), each with a
 * Chaum-Pedersen proof against that guardian's published key. This checks that
 *   1. the guardians' keys combine to the poll's tally key, the one ballots were encrypted under,
 *   2. every share is that guardian's share of this very sum, and
 *   3. the sum opens to exactly the published counts.
 *
 * What it cannot show from public data alone: that the sum is made of the disclosed ballots.
 * `ballotSetHash` commits to them, and an auditor given the ballots checks each one's validity
 * proof and adds them up again (`verifyPollBallots` in tools/auditor/verify.mjs).
 */

import { P256_G, P256_N, p256Add, p256Equal, p256Mul, p256MulAdd, p256Negate, pointFromRaw, pointToRaw } from "./p256-math.js";

const DOMAIN = "zk-voting.guardian.chaum-pedersen.v1";

const hexToBytes = (hex) => {
  const h = String(hex || "").replace(/^0x/i, "");
  if (h.length % 2 || !/^[0-9a-f]*$/i.test(h)) throw new Error("bad hex");
  return Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
};
const toHex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
const point = (hex) => pointFromRaw(hexToBytes(hex));
const mod = (v) => ((v % P256_N) + P256_N) % P256_N;

async function sha256(chunks) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", all));
}

/** The guardians' challenge, as fiatShamirChallenge in src/guardians/threshold.mjs. */
async function shareChallenge({ electionId, tag, index, joint, R, Y, P, A, B }) {
  const utf8 = new TextEncoder();
  const chunks = [utf8.encode(DOMAIN)];
  for (const part of [electionId, tag.toLowerCase(), String(index), joint, R, Y, P, A, B]) {
    chunks.push(Uint8Array.of(0), typeof part === "string" ? utf8.encode(part) : pointToRaw(part));
  }
  const e = mod(BigInt(`0x${toHex(await sha256(chunks))}`));
  return e === 0n ? 1n : e;
}

/** Lagrange coefficient at zero for `index` within `indexes`, mod the curve order. */
function lambda(index, indexes) {
  let num = 1n;
  let den = 1n;
  for (const other of indexes) {
    if (other === index) continue;
    num = mod(num * BigInt(other));
    den = mod(den * BigInt(other - index));
  }
  let inv = 1n;
  let base = den;
  for (let e = P256_N - 2n; e > 0n; e >>= 1n) {
    if (e & 1n) inv = mod(inv * base);
    base = mod(base * base);
  }
  return mod(num * inv);
}

const combine = (rows, indexes) => rows.reduce((acc, { index, p }) => p256Add(acc, p256Mul(lambda(index, indexes), p)), null);

/** SHA-256 of the counted ballots' hashes, sorted, one per line. */
export async function ballotSetHash(hashes) {
  const lines = hashes.map((h) => String(h).toLowerCase()).sort().join("\n");
  return `0x${toHex(await sha256([new TextEncoder().encode(lines)]))}`;
}

/**
 * @param {{ electionId: string, tallyPubKey: string, counts: number[], proof: object }} tally
 * @returns {Promise<{ ok: boolean, error: string|null }>}
 */
export async function verifyTallyProof({ electionId, tallyPubKey, counts, proof }) {
  const fail = (error) => ({ ok: false, error });
  try {
    if (!proof || !Array.isArray(proof.sum)) return fail("the tally carries no proof");
    if (!Array.isArray(counts) || counts.length !== proof.sum.length) return fail("the proof covers another number of options");
    if (!tallyPubKey || String(proof.tallyPubKey).toLowerCase() !== String(tallyPubKey).toLowerCase()) {
      return fail("the proof is for another tally key");
    }
    if (Number(proof.ballots) === 0) {
      return counts.every((n) => Number(n) === 0) ? { ok: true, error: null } : fail("votes were counted but no ballot was cast");
    }
    const joint = point(tallyPubKey);
    const threshold = Number(proof.threshold);
    const groups = (proof.shares || []).slice().sort((a, b) => a.index - b.index).slice(0, threshold);
    const indexes = groups.map((g) => Number(g.index));
    if (!Number.isInteger(threshold) || threshold < 1 || groups.length < threshold) return fail("too few decryption shares");
    if (new Set(indexes).size !== indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 1)) return fail("bad share index");
    const keys = new Map(indexes.map((i) => [i, point(proof.verificationKeys?.[String(i)])]));
    if (!p256Equal(combine(indexes.map((index) => ({ index, p: keys.get(index) })), indexes), joint)) {
      return fail("the share keys do not combine to the tally key");
    }
    for (let j = 0; j < proof.sum.length; j += 1) {
      const R = point(proof.sum[j].c1);
      const C2 = point(proof.sum[j].c2);
      const tag = `aggregate:${j}`;
      const rows = [];
      for (const group of groups) {
        const share = (group.partials || []).find((row) => row.ballotHash === tag);
        if (!share) return fail(`share ${group.index} does not cover option ${j + 1}`);
        const index = Number(group.index);
        const Y = keys.get(index);
        const P = point(share.point);
        const A = point(share.proof?.A);
        const B = point(share.proof?.B);
        const z = BigInt(share.proof?.z);
        if (z <= 0n || z >= P256_N) return fail("bad share proof");
        const e = await shareChallenge({ electionId: String(electionId), tag, index, joint, R, Y, P, A, B });
        // z·G = A + e·Y and z·R = B + e·P
        if (!p256Equal(p256MulAdd(z, P256_G, mod(-e), Y), A) || !p256Equal(p256MulAdd(z, R, mod(-e), P), B)) {
          return fail(`the proof of share ${index} for option ${j + 1} is wrong`);
        }
        rows.push({ index, p: P });
      }
      const count = Number(counts[j]);
      if (!Number.isInteger(count) || count < 0 || count > Number(proof.ballots)) return fail(`option ${j + 1} has an impossible count`);
      const opened = p256Add(C2, p256Negate(combine(rows, indexes)));
      if (!p256Equal(opened, p256Mul(BigInt(count), P256_G))) return fail(`the count of option ${j + 1} is not what the ballots add up to`);
    }
    return { ok: true, error: null };
  } catch (err) {
    return fail(`the tally proof is malformed: ${err?.message || err}`);
  }
}
