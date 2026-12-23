/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * A poll ballot that proves it is well formed ("AP" envelope). Shared by the browser, the
 * node and the auditor.
 *
 * One exponential-ElGamal ciphertext (P-256) per option of every question, encrypting 1 for a
 * selected option and 0 for the rest, with proofs that
 *   - each ciphertext encrypts 0 or 1, and
 *   - each question's options add up to at most what the question allows (1, or maxSelections).
 * So one ballot can never add more than one vote to an option, take votes away, or pick more
 * options than the question allows. A question left blank encrypts all zeros and counts for
 * nobody. The proofs reveal neither the choice nor how many options were picked.
 *
 * The proofs are bound to the poll, its tally key, its layout, this ballot's ciphertexts and
 * its nullifier. A copied ballot does not verify under another nullifier, so nobody can repeat
 * someone else's ballot to learn from the totals how that person voted.
 *
 * Layout (bytes):
 *   "AP" || tag (32) || n (uint8) || n * (C1 || C2) || proofs
 *   proofs: per option, then per question: (e_j || z_j) for j = 0..max
 *   Points are uncompressed P-256 (65 bytes). `tag` binds a sealed ranking (aggregateTag) and
 *   is zero for other polls. The ballot hash is keccak256 of the whole envelope.
 */

import { keccak256 } from "./keccak.js";
import { AGGREGATE_MAGIC_PROVEN, aggregateTag, hexToBytes, provenBallotHash } from "./aggregate-ballot.js";
import { P256_G, P256_N, p256Add, p256Mul, p256MulAdd, p256Negate, pointFromRaw, pointToRaw, randomScalar } from "./p256-math.js";

/** Options over all questions of one poll. */
export const MAX_POLL_SLOTS = 64;
const DOMAIN = new TextEncoder().encode("zk-voting.poll-ballot.v1");
const HEADER = 2 + 32 + 1;
const POINT = 65;
const KIND_OPTION = 0;
const KIND_QUESTION = 1;

const G = P256_G;
/** Raw point bytes; the identity (never a valid ciphertext point) is all zeros. */
const raw = (p) => (p ? pointToRaw(p) : new Uint8Array(POINT));

const mod = (v) => ((v % P256_N) + P256_N) % P256_N;

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const toBig = (b) => BigInt(`0x${bytesToHex(b) || "0"}`);
const word = (v) => hexToBytes(BigInt(v).toString(16).padStart(64, "0"));
const uint16 = (v) => Uint8Array.of((v >> 8) & 0xff, v & 0xff);

function lengthPrefixed(text) {
  const bytes = new TextEncoder().encode(String(text));
  return concat([uint16(bytes.length), bytes]);
}

/** `[{ size, max }]` per question: its options, and how many of them one voter may select. */
export function pollLayout(questions) {
  if (!Array.isArray(questions) || !questions.length) throw new Error("the poll has no questions");
  const layout = questions.map((q) => {
    const size = Array.isArray(q?.options) ? q.options.length : 0;
    if (size < 1) throw new Error("a question needs options");
    const multi = String(q.type || "").toUpperCase() === "MULTI_CHOICE";
    const max = multi ? Math.min(Math.max(1, Math.floor(Number(q.maxSelections) || 1)), size) : 1;
    return { size, max };
  });
  const slots = layout.reduce((n, q) => n + q.size, 0);
  if (slots > MAX_POLL_SLOTS) throw new Error(`a poll has at most ${MAX_POLL_SLOTS} options over all its questions`);
  return layout;
}

export const slotCount = (layout) => layout.reduce((n, q) => n + q.size, 0);

/** Exact envelope size for a layout, so length says nothing about a ballot. */
export function pollEnvelopeBytes(layout) {
  const n = slotCount(layout);
  const branches = 2 * n + layout.reduce((sum, q) => sum + q.max + 1, 0);
  return HEADER + n * 2 * POINT + branches * 64;
}

/**
 * Selected option positions per question, in question order. Answers match questions by
 * `questionId`, or by position when they carry none. A blank question gives `[]`; an unknown
 * option or too many selections throws instead of being dropped.
 */
export function pollSelections(answers, questions) {
  const list = Array.isArray(answers) ? answers : [];
  const layout = pollLayout(questions);
  return questions.map((q, qi) => {
    const a = list.find((row) => row?.questionId != null && String(row.questionId) === String(q.id)) ||
      (list[qi]?.questionId == null ? list[qi] : null) || {};
    // The option vector of a ranked question holds the first choice; the full ranking is sealed apart.
    const picked = Array.isArray(a.ranking)
      ? a.ranking.slice(0, 1)
      : Array.isArray(a.optionIds)
        ? a.optionIds
        : [a.optionId ?? a.choice];
    const positions = [];
    for (const value of picked) {
      if (value == null || value === "") continue;
      const at = q.options.findIndex((o) => String(o?.id ?? o) === String(value));
      if (at < 0) throw new Error(`"${value}" is not an option of question ${qi + 1}`);
      if (!positions.includes(at)) positions.push(at);
    }
    if (positions.length > layout[qi].max) {
      throw new Error(`Question ${qi + 1} takes at most ${layout[qi].max} selection${layout[qi].max === 1 ? "" : "s"}.`);
    }
    return positions;
  });
}

/** Everything the proofs are bound to, hashed once. `body` is the header and the ciphertexts. */
function transcript({ electionId, nullifier, layout, jointRaw, body }) {
  return keccak256(
    concat([
      DOMAIN,
      lengthPrefixed(electionId),
      word(BigInt(nullifier)),
      Uint8Array.of(layout.length),
      ...layout.map((q) => Uint8Array.of(q.size, q.max)),
      jointRaw,
      body,
    ]),
  );
}

function challenge(base, kind, index, commitments) {
  return toBig(keccak256(concat([base, Uint8Array.of(kind), uint16(index), ...commitments.map(raw)]))) % P256_N;
}

/** C2 − j·G: what C2 is when the ciphertext encrypts j. */
const shifted = (c2, j) => (j === 0 ? c2 : p256Add(c2, p256Negate(p256Mul(BigInt(j), G))));

/** (C1, C2) = (r·G, m·G + r·Y) with m in {0..max}: a one-of-many Chaum-Pedersen proof. */
function proveRange({ base, kind, index, Y, c1, c2, m, r, max }) {
  const es = [];
  const zs = [];
  const commitments = [];
  let w = 0n;
  let others = 0n;
  for (let j = 0; j <= max; j += 1) {
    if (j === m) {
      w = randomScalar();
      commitments.push(p256Mul(w, G), p256Mul(w, Y));
      es.push(0n);
      zs.push(0n);
      continue;
    }
    const e = randomScalar();
    const z = randomScalar();
    others = mod(others + e);
    commitments.push(p256MulAdd(z, G, mod(-e), c1), p256MulAdd(z, Y, mod(-e), shifted(c2, j)));
    es.push(e);
    zs.push(z);
  }
  es[m] = mod(challenge(base, kind, index, commitments) - others);
  zs[m] = mod(w + es[m] * r);
  return concat(es.flatMap((e, j) => [word(e), word(zs[j])]));
}

function verifyRange({ base, kind, index, Y, c1, c2, max, proof }) {
  const commitments = [];
  let sum = 0n;
  for (let j = 0; j <= max; j += 1) {
    const e = toBig(proof.subarray(j * 64, j * 64 + 32));
    const z = toBig(proof.subarray(j * 64 + 32, j * 64 + 64));
    if (e >= P256_N || z >= P256_N) return false;
    sum = mod(sum + e);
    commitments.push(p256MulAdd(z, G, mod(-e), c1), p256MulAdd(z, Y, mod(-e), shifted(c2, j)));
  }
  return sum === challenge(base, kind, index, commitments);
}

/**
 * Encrypt and prove one ballot.
 * @param {object} opts
 * @param {string} opts.jointPublicKey the poll's tally key, uncompressed hex
 * @param {string} opts.electionId the poll's public id
 * @param {string|bigint} opts.nullifier this ballot's nullifier; the proofs are bound to it
 * @param {object[]} opts.questions the poll's questions, as published
 * @param {object[]} opts.answers one answer per question (see `pollSelections`)
 * @param {{ index: number, randomness: bigint|string, bindHash: string }} [opts.ranking] ties a sealed ranking to this ballot
 * @returns {{ encryptedBallot: string, ballotHash: string }}
 */
export function encryptPollBallot({ jointPublicKey, electionId, nullifier, questions, answers, ranking }) {
  if (!jointPublicKey) {
    // Never invent a key: a ballot under a key nobody holds could not be counted.
    throw Object.assign(new Error("This poll has no tally key yet, so a ballot could not be counted."), { code: "NO_TALLY_KEY" });
  }
  const layout = pollLayout(questions);
  const selections = pollSelections(answers, questions);
  const n = slotCount(layout);
  const jointRaw = hexToBytes(jointPublicKey);
  const Y = pointFromRaw(jointRaw);
  const tag = ranking ? hexToBytes(aggregateTag(ranking.index, ranking.randomness, ranking.bindHash).hex) : new Uint8Array(32);

  const slots = [];
  layout.forEach((q, qi) => {
    for (let o = 0; o < q.size; o += 1) {
      const m = selections[qi].includes(o) ? 1 : 0;
      const r = randomScalar();
      slots.push({ m, r, c1: p256Mul(r, G), c2: p256MulAdd(r, Y, BigInt(m), G) });
    }
  });
  const body = concat([AGGREGATE_MAGIC_PROVEN, tag, Uint8Array.of(n), ...slots.flatMap((s) => [raw(s.c1), raw(s.c2)])]);
  const base = transcript({ electionId, nullifier, layout, jointRaw, body });

  const proofs = slots.map((s, i) => proveRange({ base, kind: KIND_OPTION, index: i, Y, c1: s.c1, c2: s.c2, m: s.m, r: s.r, max: 1 }));
  let at = 0;
  layout.forEach((q, qi) => {
    const mine = slots.slice(at, at + q.size);
    at += q.size;
    proofs.push(
      proveRange({
        base,
        kind: KIND_QUESTION,
        index: qi,
        Y,
        c1: mine.reduce((acc, s) => p256Add(acc, s.c1), null),
        c2: mine.reduce((acc, s) => p256Add(acc, s.c2), null),
        m: mine.reduce((sum, s) => sum + s.m, 0),
        r: mine.reduce((sum, s) => mod(sum + s.r), 0n),
        max: q.max,
      }),
    );
  });
  const bytes = concat([body, ...proofs]);
  return { encryptedBallot: `0x${bytesToHex(bytes)}`, ballotHash: provenBallotHash(bytes) };
}

/** Check a ballot against its poll. Returns null when it is valid, or a short reason. */
export function pollBallotProblem({ encryptedBallot, jointPublicKey, electionId, nullifier, questions }) {
  try {
    const layout = pollLayout(questions);
    const n = slotCount(layout);
    const bytes = hexToBytes(encryptedBallot);
    if (bytes.length !== pollEnvelopeBytes(layout)) return "the ballot does not have this poll's size";
    if (bytes[0] !== AGGREGATE_MAGIC_PROVEN[0] || bytes[1] !== AGGREGATE_MAGIC_PROVEN[1]) return "not a proven poll ballot";
    if (bytes[34] !== n) return "the ballot does not have this poll's options";
    const jointRaw = hexToBytes(jointPublicKey);
    const Y = pointFromRaw(jointRaw);
    const bodyEnd = HEADER + n * 2 * POINT;
    const base = transcript({ electionId, nullifier, layout, jointRaw, body: bytes.subarray(0, bodyEnd) });
    const slots = [];
    for (let i = 0; i < n; i += 1) {
      const o = HEADER + i * 2 * POINT;
      slots.push({ c1: pointFromRaw(bytes.subarray(o, o + POINT)), c2: pointFromRaw(bytes.subarray(o + POINT, o + 2 * POINT)) });
    }
    let p = bodyEnd;
    const take = (max) => {
      const proof = bytes.subarray(p, p + (max + 1) * 64);
      p += (max + 1) * 64;
      return proof;
    };
    for (let i = 0; i < n; i += 1) {
      if (!verifyRange({ base, kind: KIND_OPTION, index: i, Y, c1: slots[i].c1, c2: slots[i].c2, max: 1, proof: take(1) })) {
        return "an option does not encrypt 0 or 1";
      }
    }
    let at = 0;
    for (let qi = 0; qi < layout.length; qi += 1) {
      const mine = slots.slice(at, at + layout[qi].size);
      at += layout[qi].size;
      const c1 = mine.reduce((acc, s) => p256Add(acc, s.c1), null);
      const c2 = mine.reduce((acc, s) => p256Add(acc, s.c2), null);
      if (!verifyRange({ base, kind: KIND_QUESTION, index: qi, Y, c1, c2, max: layout[qi].max, proof: take(layout[qi].max) })) {
        return "a question has more selections than it allows";
      }
    }
    return null;
  } catch (err) {
    return `malformed ballot: ${err?.message || err}`;
  }
}
