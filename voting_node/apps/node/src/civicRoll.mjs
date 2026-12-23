// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic roll rules shared by the store, the routes and the rollup tick:
//   - when the roll closes (a civic vote on L1 takes new voters only until startTime),
//   - what a voter is told about their place on the roll,
//   - eligibility lists (emails or external voter ids) that pre-approve requests,
//   - cancel and archive.
// Nothing here reads or stores a ballot choice.

import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { keccak256, stringToHex } from 'viem';

import { HttpError } from './http.mjs';
import { personEmailMethods } from './identity.mjs';
import { renderMail, whenFor } from './mails/index.mjs';
import { toBytes32 } from './merkle.mjs';
import { formatWhen } from './notify.mjs';

/** Shortest public reason accepted when an election is cancelled. */
export const CANCEL_REASON_MIN = 10;
export const CANCEL_REASON_MAX = 1000;
/** Most rows one eligibility list import may hold. */
export const MAX_ELIGIBILITY_ENTRIES = 50_000;
/** Warn officers when voting opens within this many seconds and approvals are not on L1 yet. */
export const ROLL_CLOSE_WARNING_SECONDS = 24 * 3600;

export const isPublishedToL1 = (election) => Boolean(election?.rollup?.electionId);

/**
 * When new names stop reaching the roll. A vote on ZkVotingRollupV2: some time before the start,
 * so that the whole roll can go to L1 at once and be in a batch by then. A vote on the first
 * rollup: at the start, once it is on L1. Null otherwise.
 */
export function rollCloseTime(election) {
  const t = Number(election?.startTime);
  if (!Number.isFinite(t)) return null;
  if (election.rollup?.version === 2) return t - (Number(election.rollup.rollLead) || 0);
  return isPublishedToL1(election) ? t : null;
}

/**
 * Until when somebody can be taken off the roll of a civic vote, in seconds. After registration has
 * closed the roll is written to L1, and written again if it gets shorter. Shortly before the start
 * that would come too late: it has to be in a batch by then.
 */
export function rollFinalTime(election) {
  if (election?.rollup?.version !== 2 || !election.rollup.electionId) return null;
  return Number(election.startTime) - (Number(election.rollup.rollLead) || 0) / 3;
}

/** The same for whoever takes somebody off: the site needs a moment to notice. */
export function rollIsFinal(election, now) {
  const at = rollFinalTime(election);
  return at != null && now >= at - Math.min(60, (Number(election.rollup.rollLead) || 0) / 6);
}

/** True once the roll can take no new or replaced names. */
export function rollClosed(election, now) {
  if (!election) return false;
  if (election.rollFrozen) return true;
  const close = rollCloseTime(election);
  return close != null && now >= close;
}

export function cancelledError() {
  return new HttpError(409, 'this election was cancelled', { code: 'ELECTION_CANCELLED' });
}

/**
 * Refuse a new or replaced name once a civic vote on L1 has reached startTime. The node
 * could still add it locally, but L1 would never hear of it, so the voter would be told
 * "registered" and then be refused at the ballot.
 */
export function assertRollOpenOnL1(election, now) {
  if (election?.cancelled) throw cancelledError();
  const close = rollCloseTime(election);
  if (close != null && now >= close) {
    throw new HttpError(409, 'registration is closed: new names can no longer reach the roll on L1', {
      code: 'ROLL_CLOSED',
      closedAt: close,
    });
  }
}

function commitmentKey(value) {
  try {
    return BigInt(toBytes32(value)).toString();
  } catch {
    return null;
  }
}

/** True when this commitment is already in a registerVoters call on L1. */
export function syncedToL1(election, identityCommitment) {
  const key = commitmentKey(identityCommitment);
  const done = election?.rollup?.synced?.commitments || [];
  return key != null && done.some((c) => String(c) === key);
}

/**
 * What may be public of this site's own roll: nothing on ZkVotingRollupV2. There the roll is on L1, sorted, so that
 * nobody sees who was admitted when. This site's tree is in the order of admission, and whoever saw its root change and
 * knows the entries on L1 could work that order out; with few voters, from the last root alone.
 */
export function publicRoots(election) {
  const own = election.rollup?.version !== 2;
  return {
    eligibleRoot: own ? election.eligibleRoot ?? null : null,
    disqualificationRoot: own ? election.disqualificationRoot ?? null : null,
    frozenEligibleRoot: own ? election.frozenEligibleRoot || null : null,
    frozenDisqualificationRoot: own ? election.frozenDisqualificationRoot || null : null,
  };
}

/** Of an event in the public log that is about somebody's place on the roll: the entry and the roots, where they may be public. */
export function publicRollChange(election, identityCommitment) {
  if (election.rollup?.version === 2) return {};
  return { identityCommitment, eligibleRoot: election.eligibleRoot, disqualificationRoot: election.disqualificationRoot };
}

/**
 * Where a voter stands, in words the voter page can show:
 *   on_l1        — on the roll held on L1; can vote once voting opens
 *   waiting_l1   — approved here, waiting for the node to send it to L1 (before voting opens)
 *   approved     — on this node's roll (polls, and civic votes not yet on L1)
 *   pending      — waiting for a registrar or clerk
 *   too_late     — approved or requested, but voting opened before it reached L1
 *   not_admitted — requested, but registration ended before anybody approved it (ZkVotingRollupV2)
 *   closed       — no request, and the roll is closed
 *   disqualified — on the roll, then disqualified
 *   not_registered
 */
export function rollStage({ election, link, pending, disqualified = false, now }) {
  const closed = rollClosed(election, now);
  const onL1 = isPublishedToL1(election);
  const v2 = election?.rollup?.version === 2;
  if (link) {
    if (disqualified) return 'disqualified';
    if (!onL1) return 'approved';
    if (syncedToL1(election, link.identityCommitment)) return 'on_l1';
    // On ZkVotingRollupV2 registration ends some time before voting starts, and in between the whole
    // roll goes to L1.
    return closed && (!v2 || now >= Number(election.startTime)) ? 'too_late' : 'waiting_l1';
  }
  if (pending) return !closed ? 'pending' : v2 ? 'not_admitted' : 'too_late';
  if (closed || election?.cancelled) return 'closed';
  return 'not_registered';
}

// ------------------------------------------------------------ eligibility list

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VOTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,127}$/;
const HEADER_RE = /^(e-?mail(\s*address)?|voter[\s_-]*id|external[\s_-]*id|id)$/i;

/** keccak256 of an external voter id: the same hash a registrar binds as a person key. */
export function voterIdHash(value) {
  return keccak256(stringToHex(String(value).trim())).toLowerCase();
}

function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(1, Math.min(6, local.length - 1)))}@${domain}`;
}

/**
 * Parse a pasted CSV / one-per-line list. The first cell of each row is used: an email,
 * an external voter id (stored only as its keccak256 hash), or an already-hashed 0x id.
 */
export function parseEligibilityList(input) {
  const lines = Array.isArray(input)
    ? input.map((v) => String(v ?? ''))
    : String(input ?? '').split(/\r?\n/);
  const entries = [];
  const invalid = [];
  const seen = new Set();
  let duplicates = 0;
  lines.forEach((raw, index) => {
    const cell = String(raw).split(/[,;\t]/)[0].trim().replace(/^"(.*)"$/, '$1').trim();
    if (!cell) return;
    if (index === 0 && HEADER_RE.test(cell)) return;
    let entry = null;
    if (cell.includes('@')) {
      const email = cell.toLowerCase();
      if (email.length <= 254 && EMAIL_RE.test(email)) entry = { kind: 'email', value: email, display: maskEmail(email) };
      else invalid.push({ line: index + 1, reason: 'BAD_EMAIL' });
    } else if (/^0x[0-9a-fA-F]{64}$/.test(cell)) {
      entry = { kind: 'voterId', value: cell.toLowerCase(), display: `${cell.slice(0, 10)}…` };
    } else if (VOTER_ID_RE.test(cell)) {
      entry = { kind: 'voterId', value: voterIdHash(cell), display: `${cell.slice(0, 3)}…` };
    } else {
      invalid.push({ line: index + 1, reason: 'BAD_ID' });
    }
    if (!entry) return;
    const key = `${entry.kind}:${entry.value}`;
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    entries.push(entry);
  });
  if (entries.length > MAX_ELIGIBILITY_ENTRIES) {
    throw new HttpError(413, `at most ${MAX_ELIGIBILITY_ENTRIES} rows per list`, { code: 'LIST_TOO_LARGE' });
  }
  return { entries, invalid, duplicates };
}

export function emailsOf(user) {
  const out = new Set();
  if (user?.email) out.add(String(user.email).toLowerCase());
  for (const m of personEmailMethods(user)) {
    if (m.status === 'revoked') continue;
    out.add(String(m.email).toLowerCase());
  }
  return out;
}

/** The list entry that pre-approves this person, or null. */
export function listEntryForUser(election, user) {
  const entries = election?.eligibilityList?.entries || [];
  if (!user || !entries.length) return null;
  const emails = emailsOf(user);
  const keyHash = user.personKeyHash ? String(user.personKeyHash).toLowerCase() : null;
  return (
    entries.find(
      (e) =>
        (e.kind === 'email' && emails.has(e.value)) ||
        (e.kind === 'voterId' && keyHash && e.value === keyHash) ||
        // Somebody who was approved for this vote or an earlier one (store.askToRegisterAgain).
        (e.kind === 'user' && e.value === user.id),
    ) || null
  );
}

/** Counts only: never the list itself (it holds emails). */
export function publicEligibilitySummary(election) {
  const list = election?.eligibilityList;
  const entries = list?.entries || [];
  return {
    total: entries.length,
    emails: entries.filter((e) => e.kind === 'email').length,
    voterIds: entries.filter((e) => e.kind === 'voterId').length,
    people: entries.filter((e) => e.kind === 'user').length,
    invited: entries.filter((e) => e.invitedAt).length,
    imports: (list?.imports || []).map((i) => ({ at: i.at, by: i.by, added: i.added, total: i.total })),
  };
}

// ------------------------------------------------------------- lost-device code

const RECOVERY_CODE_TTL_MS = 15 * 60 * 1000;
const RECOVERY_MAX_ATTEMPTS = 5;

const hashCode = (code) => createHash('sha256').update(`zk-voting:roll-recovery:${code}`).digest();

/**
 * One-use email codes for the "I lost my device" request, kept in memory only:
 * a restart just means asking for a new code.
 */
export function createRecoveryCodes({ nowMs = () => Date.now() } = {}) {
  const codes = new Map();
  const key = (userId, electionId) => `${userId}:${electionId}`;
  return {
    issue(userId, electionId) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      codes.set(key(userId, electionId), { hash: hashCode(code), expiresAt: nowMs() + RECOVERY_CODE_TTL_MS, attempts: 0 });
      return code;
    },
    consume(userId, electionId, code) {
      const k = key(userId, electionId);
      const rec = codes.get(k);
      const bad = (msg, c) => new HttpError(403, msg, { code: c });
      if (!rec || rec.expiresAt < nowMs()) {
        codes.delete(k);
        throw bad('ask for a new email code first', 'RECOVERY_CODE_EXPIRED');
      }
      rec.attempts += 1;
      const given = hashCode(String(code ?? '').trim());
      if (!timingSafeEqual(given, rec.hash)) {
        if (rec.attempts >= RECOVERY_MAX_ATTEMPTS) codes.delete(k);
        throw bad('that email code is not right', 'RECOVERY_CODE_BAD');
      }
      codes.delete(k);
      return true;
    },
  };
}

export const recoveryCodeEmail = ({ code, electionTitle, locale }) =>
  renderMail('lostDevice', { locale, vars: { code, election: electionTitle, minutes: RECOVERY_CODE_TTL_MS / 60_000 } });

export const invitationEmail = ({ electionTitle, registerUrl, closesAt, locale }) =>
  renderMail('rollInvitation', { locale, vars: { election: electionTitle, url: registerUrl, closes: whenFor(locale, closesAt) } });

export function normalizeCancelReason(reason) {
  const text = String(reason ?? '').trim().replace(/\s+/g, ' ');
  if (text.length < CANCEL_REASON_MIN) {
    throw new HttpError(400, `give a public reason of at least ${CANCEL_REASON_MIN} characters`, {
      code: 'CANCEL_REASON_REQUIRED',
    });
  }
  return text.slice(0, CANCEL_REASON_MAX);
}

/** Public cancellation record on the election DTO. */
export function publicCancellation(election) {
  const c = election?.cancelled;
  return c ? { at: c.at, reason: c.reason } : null;
}

/** Archive is for finished elections only: past cutoff, tallied, or cancelled. */
export function assertArchivable(election, now) {
  const finished = Boolean(election.tally) || Boolean(election.cancelled) || now >= Number(election.cutoffTime);
  if (!finished) {
    throw new HttpError(409, 'only a finished or cancelled election can be archived', { code: 'NOT_FINISHED' });
  }
}

/** Evidence hash on the disqualification that retires a lost device's commitment. */
export function recoveryEvidenceHash(requestId) {
  return `0x${createHash('sha256').update(`zk-voting:roll-recovery:${requestId}`).digest('hex')}`;
}

/** Reason code on that disqualification: the person now has a newer identity on this roll. */
export const RECOVERY_REASON_CODE = 4; // DUPLICATE_IDENTITY

/**
 * What a voter is told when their commitment goes on the roll. A civic vote is only
 * votable once the node has sent the commitment to L1, so it never says "registered" alone.
 */
export function registeredNotice(election, { how = 'officer' } = {}) {
  const vars = { title: election.title, start: formatWhen(election.startTime) };
  return { key: how === 'recovery' ? 'newDevice' : 'registered', vars, link: `/vote/${encodeURIComponent(election.id)}` };
}
