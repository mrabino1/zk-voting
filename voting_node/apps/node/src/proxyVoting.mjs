// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Proxy voting for member elections with a hand-kept roll (co-ops, HOAs, unions, clubs).
// A member on the roll appoints another member on the same roll as their proxy. The proxy
// accepts, then takes the member's ONE vote pass "on behalf of" them and casts the ballot.
//
// The ballot itself is the normal blind, cookie-less ballot. What is NOT secret:
//   - the proxy marks the ballot, so the proxy knows the member's vote;
//   - the appointment (member -> proxy) is public by default ("officers" keeps names to the
//     election's clerk and registrars), and so is the fact that the proxy used it.
//
// Rules (see docs/research/vote-delegation.md):
//   1. Off by default. The clerk turns it on per election before the roll is frozen; the
//      settings are bound into ballotSpecHash.
//   2. Node-counted elections only. A civic vote that settles on the rollup refuses it: there
//      the ballot nullifier comes from the voter's own passkey secret, which a proxy cannot
//      produce (a protocol change, not a setting).
//   3. With proxy voting on, the vote pass is the roll gate: one pass per member on the roll,
//      signed in, eligible (not disqualified). The ballot must carry a pass.
//   4. Grantor and proxy are both on this election's roll and eligible. A member cannot
//      appoint themselves.
//   5. No chains: a member who appointed a proxy (pending or accepted) cannot hold or be
//      offered proxies, and a member who holds or is offered proxies cannot appoint one.
//   6. A proxy holds at most maxPerProxy appointments (pending, accepted or used count).
//   7. Appointments, acceptances and declines close at the deadline (default: the start).
//   8. The grantor may revoke any time before the proxy takes the pass. Officers (clerk,
//      registrar) may revoke with a reason. A used appointment cannot be revoked.
//   9. One pass per member: if the grantor took their own pass the proxy cannot, and once
//      the proxy took it the grantor cannot. A grantor who takes their own pass first
//      revokes the appointment automatically (a direct vote overrides the proxy).

import { createHash, randomUUID } from 'node:crypto';

import { HttpError } from './http.mjs';
import { ELECTION_TYPE_VOTE, electionTypeOf } from './electionType.mjs';
import { votePassIssueKey } from './votePass.mjs';

export const PROXY_MAX_PER_PROXY_LIMIT = 10;
export const PROXY_DISCLOSURES = ['public', 'officers'];
const ACTIVE = new Set(['pending', 'accepted']);
const HOLDING = new Set(['pending', 'accepted', 'used']);
const MAX_REASON = 500;

export const PROXY_NOT_SECRET_NOTICE =
  'Proxy voting is not a secret ballot between you and your proxy: the proxy marks your ballot and knows your vote. ' +
  'The appointment and its use are on the record.';

/** The rollup-settled civic vote refuses proxies, and says why. */
export function proxyRollupError() {
  return new HttpError(
    409,
    'proxy voting is not available on a civic vote settled on the rollup: its ballot nullifier comes from the voter’s own passkey secret, so a proxy cannot cast it without a protocol change',
    { code: 'PROXY_NOT_SUPPORTED' },
  );
}

function unixOrNull(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new HttpError(400, 'proxyVoting.deadline is not a time', { code: 'PROXY_SETTINGS_BAD' });
  return Math.floor(ms / 1000);
}

/**
 * Clerk input -> stored settings, or null when off. Accepts `true` or
 * { enabled, maxPerProxy, deadline, disclosure }. Deadline null means "at the start".
 */
export function normalizeProxyVoting(raw, { cutoffTime } = {}) {
  if (raw == null || raw === false || raw === '') return null;
  const input = raw === true ? { enabled: true } : raw;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'proxyVoting must be an object', { code: 'PROXY_SETTINGS_BAD' });
  }
  if (input.enabled !== true && input.enabled !== 'true') return null;
  const max = input.maxPerProxy == null || input.maxPerProxy === '' ? 1 : Number(input.maxPerProxy);
  if (!Number.isInteger(max) || max < 1 || max > PROXY_MAX_PER_PROXY_LIMIT) {
    throw new HttpError(400, `proxyVoting.maxPerProxy must be 1..${PROXY_MAX_PER_PROXY_LIMIT}`, { code: 'PROXY_SETTINGS_BAD' });
  }
  const deadline = unixOrNull(input.deadline);
  if (deadline != null && Number.isFinite(Number(cutoffTime)) && deadline > Number(cutoffTime)) {
    throw new HttpError(400, 'proxyVoting.deadline must be before the election closes', { code: 'PROXY_SETTINGS_BAD' });
  }
  const disclosure = input.disclosure == null || input.disclosure === '' ? 'public' : String(input.disclosure);
  if (!PROXY_DISCLOSURES.includes(disclosure)) {
    throw new HttpError(400, 'proxyVoting.disclosure must be public or officers', { code: 'PROXY_SETTINGS_BAD' });
  }
  return { enabled: true, maxPerProxy: max, deadline, disclosure };
}

/** The part bound into ballotSpecHash. Absent when off, so existing hashes do not change. */
export function proxySpecFields(settings) {
  if (!settings?.enabled) return null;
  return {
    secretFromProxy: false,
    maxPerProxy: settings.maxPerProxy,
    deadline: settings.deadline ?? 'start',
    disclosure: settings.disclosure,
  };
}

export function proxyVotingEnabled(election) {
  return election?.proxyVoting?.enabled === true;
}

export function proxyDeadline(election) {
  const s = election?.proxyVoting;
  if (!s) return null;
  return s.deadline != null ? Number(s.deadline) : Number(election.startTime);
}

/** Public settings on the election DTO (null when off). */
export function publicProxySettings(election) {
  if (!proxyVotingEnabled(election)) return null;
  const s = election.proxyVoting;
  return {
    enabled: true,
    maxPerProxy: s.maxPerProxy,
    deadline: proxyDeadline(election),
    disclosure: s.disclosure,
    secretFromProxy: false,
    notice: PROXY_NOT_SECRET_NOTICE,
  };
}

/** A civic vote that settles (or will settle) on the rollup cannot take proxies. */
export function assertProxyAllowed(election, { rollupEnabled = false } = {}) {
  if (!proxyVotingEnabled(election)) return;
  if (electionTypeOf(election) === ELECTION_TYPE_VOTE && (rollupEnabled || election.rollup)) throw proxyRollupError();
}

export const proxyPassSubject = (userId) => `u:${userId}`;

function reasonHash(reason) {
  return reason ? `0x${createHash('sha256').update(String(reason), 'utf8').digest('hex')}` : null;
}

export function createProxyService({ store, explorer, config }) {
  const now = () => (config?.nowFn ? config.nowFn() : Math.floor(Date.now() / 1000));

  function rows() {
    if (!Array.isArray(store.data.proxyAppointments)) store.data.proxyAppointments = [];
    return store.data.proxyAppointments;
  }

  function list(electionId) {
    return rows().filter((a) => String(a.electionId) === String(electionId));
  }

  function get(electionId, appointmentId) {
    const row = list(electionId).find((a) => a.id === String(appointmentId || ''));
    if (!row) throw new HttpError(404, 'proxy appointment not found', { code: 'PROXY_NOT_FOUND' });
    return row;
  }

  const activeAsGrantor = (electionId, userId) =>
    list(electionId).find((a) => a.grantorUserId === userId && ACTIVE.has(a.status)) || null;
  const heldAsProxy = (electionId, userId) => list(electionId).filter((a) => a.proxyUserId === userId && HOLDING.has(a.status));

  function handleOf(userId, fallback) {
    return store.getUser(userId)?.handle || fallback || '';
  }

  function requireEnabled(election) {
    if (!proxyVotingEnabled(election)) {
      throw new HttpError(409, 'proxy voting is off for this election', { code: 'PROXY_VOTING_OFF' });
    }
    assertProxyAllowed(election);
    if (election.cancelled) throw new HttpError(409, 'election cancelled', { code: 'ELECTION_CANCELLED' });
    if (election.tally) throw new HttpError(409, 'election already tallied', { code: 'TALLIED' });
  }

  function requireBeforeDeadline(election) {
    const deadline = proxyDeadline(election);
    if (Number.isFinite(deadline) && now() >= deadline) {
      throw new HttpError(409, 'proxy appointments are closed for this election', { code: 'PROXY_DEADLINE_PASSED', deadline });
    }
  }

  /** The member's roll entry, or a 403 naming why they cannot take part. */
  function eligibleMember(election, userId, who) {
    const link = store.findLink(election.id, userId);
    if (!link) {
      throw new HttpError(403, `${who} is not on the roll for this election`, {
        code: who === 'proxy' ? 'PROXY_NOT_ON_ROLL' : 'NOT_ON_ROLL',
      });
    }
    if (store.isDisqualified(election.id, link.identityCommitment)) {
      throw new HttpError(403, `${who} is disqualified in this election`, {
        code: who === 'proxy' ? 'PROXY_DISQUALIFIED' : 'DISQUALIFIED',
      });
    }
    return link;
  }

  function passTaken(election, userId) {
    return Boolean(store.votePassIssued(election.id, votePassIssueKey(election.id, proxyPassSubject(userId))));
  }

  function resolveProxyUser(ref) {
    const text = String(ref || '').trim();
    if (!text) throw new HttpError(400, 'proxy (handle or email) required', { code: 'PROXY_REQUIRED' });
    const user = text.includes('@') ? store.findUserByEmail(text) || store.getUserByHandle(text) : store.getUserByHandle(text);
    if (!user) throw new HttpError(404, 'no member with that handle or email', { code: 'PROXY_NOT_ON_ROLL' });
    return user;
  }

  async function log(type, election, row, extra = {}) {
    const isPublic = election.proxyVoting?.disclosure !== 'officers';
    await explorer?.append?.(type, {
      electionId: String(election.id),
      appointmentId: row.id,
      ...(isPublic ? { grantorCommitment: row.grantorCommitment, proxyCommitment: row.proxyCommitment } : {}),
      ...extra,
    });
  }

  async function notify(userId, election, type, title, body) {
    await store.addNotification({ userId, type, title, body, electionId: election.id, persist: false });
  }

  async function appoint(election, grantor, proxyRef) {
    requireEnabled(election);
    requireBeforeDeadline(election);
    if (!grantor || grantor.role === 'observer') throw new HttpError(403, 'observers are read-only');
    const grantorLink = eligibleMember(election, grantor.id, 'you');
    const proxyUser = resolveProxyUser(proxyRef);
    if (proxyUser.id === grantor.id) throw new HttpError(400, 'you cannot appoint yourself', { code: 'PROXY_SELF' });
    const proxyLink = eligibleMember(election, proxyUser.id, 'proxy');
    if (passTaken(election, grantor.id)) {
      throw new HttpError(409, 'you already took your vote pass in this election', { code: 'VOTE_PASS_ALREADY_ISSUED' });
    }
    if (activeAsGrantor(election.id, grantor.id)) {
      throw new HttpError(409, 'you already have a proxy for this election; revoke it first', { code: 'PROXY_ALREADY_APPOINTED' });
    }
    if (list(election.id).some((a) => a.grantorUserId === grantor.id && a.status === 'used')) {
      throw new HttpError(409, 'your proxy already took your vote pass', { code: 'PROXY_PASS_TAKEN' });
    }
    if (heldAsProxy(election.id, grantor.id).length) {
      throw new HttpError(409, 'a member who holds proxies cannot appoint one (no chains)', { code: 'PROXY_CHAIN' });
    }
    if (activeAsGrantor(election.id, proxyUser.id)) {
      throw new HttpError(409, 'that member has appointed a proxy themselves and cannot hold one (no chains)', {
        code: 'PROXY_CHAIN',
      });
    }
    const max = election.proxyVoting.maxPerProxy;
    if (heldAsProxy(election.id, proxyUser.id).length >= max) {
      throw new HttpError(409, `that member already holds the most proxies allowed (${max})`, { code: 'PROXY_LIMIT', maxPerProxy: max });
    }
    const row = {
      id: randomUUID(),
      electionId: String(election.id),
      grantorUserId: grantor.id,
      proxyUserId: proxyUser.id,
      grantorHandle: grantor.handle,
      proxyHandle: proxyUser.handle,
      grantorCommitment: grantorLink.identityCommitment,
      proxyCommitment: proxyLink.identityCommitment,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    rows().push(row);
    await notify(
      proxyUser.id,
      election,
      'proxy_requested',
      'You were asked to be a proxy',
      `${grantor.handle} asked you to vote on their behalf in ${election.title}. Accept or decline on the register page. A proxy sees the vote they cast.`,
    );
    await store.persist();
    await log('proxy_appointed', election, row);
    return row;
  }

  async function respond(election, user, appointmentId, accept) {
    requireEnabled(election);
    requireBeforeDeadline(election);
    const row = get(election.id, appointmentId);
    if (row.proxyUserId !== user?.id) throw new HttpError(403, 'only the named proxy can answer', { code: 'PROXY_NOT_YOURS' });
    if (row.status !== 'pending') throw new HttpError(409, `appointment is ${row.status}`, { code: 'PROXY_NOT_PENDING' });
    if (accept) {
      eligibleMember(election, user.id, 'proxy');
      eligibleMember(election, row.grantorUserId, 'grantor');
      if (activeAsGrantor(election.id, user.id)) {
        throw new HttpError(409, 'you appointed a proxy yourself and cannot hold one (no chains)', { code: 'PROXY_CHAIN' });
      }
      if (passTaken(election, row.grantorUserId)) {
        throw new HttpError(409, 'the member already took their own vote pass', { code: 'VOTE_PASS_ALREADY_ISSUED' });
      }
    }
    row.status = accept ? 'accepted' : 'declined';
    row[accept ? 'acceptedAt' : 'declinedAt'] = new Date().toISOString();
    await notify(
      row.grantorUserId,
      election,
      accept ? 'proxy_accepted' : 'proxy_declined',
      accept ? 'Your proxy accepted' : 'Your proxy declined',
      accept
        ? `${user.handle} will vote on your behalf in ${election.title}. You can revoke this until they take your vote pass.`
        : `${user.handle} declined to be your proxy in ${election.title}. You can vote yourself or appoint someone else.`,
    );
    await store.persist();
    await log(accept ? 'proxy_accepted' : 'proxy_declined', election, row);
    return row;
  }

  async function revoke(election, actor, appointmentId, { officer = false, reason = '' } = {}) {
    if (!proxyVotingEnabled(election)) throw new HttpError(409, 'proxy voting is off for this election', { code: 'PROXY_VOTING_OFF' });
    const row = get(election.id, appointmentId);
    const why = String(reason || '').trim().slice(0, MAX_REASON);
    if (officer) {
      if (!why) throw new HttpError(400, 'a reason is required', { code: 'REASON_REQUIRED' });
    } else if (row.grantorUserId !== actor?.id) {
      throw new HttpError(403, 'only the member who appointed this proxy can revoke it', { code: 'PROXY_NOT_YOURS' });
    }
    if (row.status === 'used') {
      throw new HttpError(409, 'the proxy already took the vote pass; it cannot be revoked', { code: 'PROXY_PASS_TAKEN' });
    }
    if (!ACTIVE.has(row.status)) throw new HttpError(409, `appointment is ${row.status}`, { code: 'PROXY_NOT_ACTIVE' });
    row.status = 'revoked';
    row.revokedAt = new Date().toISOString();
    row.revokedBy = officer ? 'officer' : 'grantor';
    row.revokedByHandle = actor?.handle || '';
    if (why) row.revokeReason = why;
    const notice = officer
      ? `An election officer revoked the proxy appointment (${row.grantorHandle} -> ${row.proxyHandle}) in ${election.title}. Reason: ${why}`
      : `${row.grantorHandle} revoked your proxy appointment in ${election.title}.`;
    if (officer) await notify(row.grantorUserId, election, 'proxy_revoked', 'Proxy appointment revoked', notice);
    await notify(row.proxyUserId, election, 'proxy_revoked', 'Proxy appointment revoked', notice);
    await store.persist();
    await log('proxy_revoked', election, row, { by: row.revokedBy, ...(why ? { reasonHash: reasonHash(why) } : {}) });
    return row;
  }

  /**
   * Checks for POST /vote-pass with onBehalfOf. Returns the grantor's user id and roll
   * commitment. Called again right before the pass is recorded (see beginUse).
   * `isRetry(grantorUserId)` says whether this repeats the request that took the pass.
   */
  function prepareOnBehalf(election, proxyUser, appointmentId, { isRetry = () => false } = {}) {
    requireEnabled(election);
    const row = get(election.id, appointmentId);
    if (row.proxyUserId !== proxyUser?.id) throw new HttpError(403, 'you are not this member’s proxy', { code: 'PROXY_NOT_YOURS' });
    const retry = row.status === 'used' && isRetry(row.grantorUserId);
    if (row.status === 'used' && !retry) {
      throw new HttpError(409, 'you already took this member’s vote pass', { code: 'VOTE_PASS_ALREADY_ISSUED' });
    }
    if (row.status !== 'accepted' && !retry) throw new HttpError(409, `appointment is ${row.status}`, { code: 'PROXY_NOT_ACTIVE' });
    eligibleMember(election, proxyUser.id, 'proxy');
    const grantorLink = eligibleMember(election, row.grantorUserId, 'grantor');
    if (!retry && passTaken(election, row.grantorUserId)) {
      throw new HttpError(409, 'the member already took their own vote pass', { code: 'VOTE_PASS_ALREADY_ISSUED' });
    }
    return { row, grantorUserId: row.grantorUserId, grantorCommitment: grantorLink.identityCommitment };
  }

  /**
   * Mark the appointment used before the pass is recorded (no await in between, so a
   * revoke cannot slip in). Returns an undo for when the poll book refuses the pass.
   */
  function beginUse(row) {
    if (row.status !== 'accepted') throw new HttpError(409, `appointment is ${row.status}`, { code: 'PROXY_NOT_ACTIVE' });
    row.status = 'used';
    row.usedAt = new Date().toISOString();
    return () => {
      row.status = 'accepted';
      delete row.usedAt;
    };
  }

  async function finishUse(election, row) {
    await notify(
      row.grantorUserId,
      election,
      'proxy_used',
      'Your proxy took your vote pass',
      `${handleOf(row.proxyUserId, row.proxyHandle)} took your vote pass in ${election.title} and votes on your behalf. You cannot vote yourself in this election.`,
    );
    await store.persist();
    await log('proxy_pass_issued', election, row);
  }

  /**
   * A member taking their own pass. Refused when their proxy already took it; an active
   * appointment is revoked (a direct vote overrides the proxy). Returns an undo.
   */
  function assertSelfPassOpen(election, userId) {
    if (list(election.id).some((a) => a.grantorUserId === userId && a.status === 'used')) {
      throw new HttpError(409, 'your proxy already took your vote pass in this election', { code: 'PROXY_PASS_TAKEN' });
    }
  }

  function beginSelfPass(election, userId) {
    assertSelfPassOpen(election, userId);
    const row = activeAsGrantor(election.id, userId);
    if (!row) return { row: null, undo: () => {} };
    const before = row.status;
    row.status = 'revoked';
    row.revokedAt = new Date().toISOString();
    row.revokedBy = 'grantor_voted';
    return {
      row,
      undo: () => {
        row.status = before;
        delete row.revokedAt;
        delete row.revokedBy;
      },
    };
  }

  async function finishSelfPass(election, row) {
    if (!row) return;
    await notify(
      row.proxyUserId,
      election,
      'proxy_revoked',
      'Proxy appointment ended',
      `${row.grantorHandle} took their own vote pass in ${election.title}, so your proxy appointment ended.`,
    );
    await store.persist();
    await log('proxy_revoked', election, row, { by: 'grantor_voted' });
  }

  function present(row, { officer = false } = {}) {
    const out = {
      id: row.id,
      grantor: handleOf(row.grantorUserId, row.grantorHandle),
      proxy: handleOf(row.proxyUserId, row.proxyHandle),
      status: row.status,
      createdAt: row.createdAt,
      acceptedAt: row.acceptedAt || null,
      revokedAt: row.revokedAt || null,
      revokedBy: row.revokedBy || null,
    };
    if (officer) {
      Object.assign(out, {
        declinedAt: row.declinedAt || null,
        usedAt: row.usedAt || null,
        revokedByHandle: row.revokedByHandle || null,
        revokeReason: row.revokeReason || null,
        grantorCommitment: row.grantorCommitment,
        proxyCommitment: row.proxyCommitment,
      });
    }
    return out;
  }

  function counts(electionId) {
    const out = { pending: 0, accepted: 0, used: 0, declined: 0, revoked: 0 };
    for (const row of list(electionId)) out[row.status] = (out[row.status] || 0) + 1;
    return out;
  }

  /** The signed-in member's own appointments, as grantor and as proxy. */
  function personView(election, userId) {
    if (!proxyVotingEnabled(election) || !userId) return null;
    const mine = list(election.id);
    return {
      asGrantor: mine.filter((a) => a.grantorUserId === userId).map((a) => present(a)),
      asProxy: mine.filter((a) => a.proxyUserId === userId).map((a) => present(a)),
      passTaken: passTaken(election, userId),
      open: !(Number.isFinite(proxyDeadline(election)) && now() >= proxyDeadline(election)),
    };
  }

  /** GET /proxies: settings, counts, and the list when public (or for officers). */
  function view(election, { user = null, officer = false } = {}) {
    const settings = publicProxySettings(election);
    const isPublic = election.proxyVoting?.disclosure !== 'officers';
    return {
      nfp: true,
      electionId: String(election.id),
      proxyVoting: settings,
      counts: counts(election.id),
      appointments: settings && (isPublic || officer) ? list(election.id).map((a) => present(a, { officer })) : null,
      me: user ? personView(election, user.id) : null,
      officer,
    };
  }

  return {
    list,
    appoint,
    respond,
    revoke,
    prepareOnBehalf,
    beginUse,
    finishUse,
    assertSelfPassOpen,
    beginSelfPass,
    finishSelfPass,
    personView,
    present,
    view,
    counts,
  };
}
