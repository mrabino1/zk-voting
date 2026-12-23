// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic VOTEs on the rollup: the node's side of smart-contracts/docs/ROLLUP.md.
//
//   draft (node) → guardians enrolled with identity keys → publish (createElection on L1)
//   → guardians commit, dealing shares through the node mailbox → finalizeKey
//   → roll synced to L1 until startTime → ballots to the L2 → close after cutoff
//   → guardians post decryption shares → finalizeResult (the totals, checked on L1).
//
// The node stores no ciphertext and opens nothing: the totals are computed from the
// on-chain sum and the guardians' on-chain shares, and L1 checks them.

import * as bc from '../../public/ballot-crypto.js';
import { rollupBallotProblems, rollupQuestionSizes } from '../../public/rollup-vote.js';
import { ELECTION_TYPE_VOTE, electionTypeOf } from '../electionType.mjs';
import { HttpError } from '../http.mjs';
import { redactL1RpcAuth } from '../../../../l2/l1RpcAuth.js';
import { RollupError } from './client.mjs';
import { isRecastTag, recastTagMatches } from '../recast.mjs';
import { audit, newInvite, normalizeGuardianEmail, parseSchedule, remindGuardians, sha256Hex } from './guardianInvites.mjs';
import { ROLL_CLOSE_WARNING_SECONDS } from '../civicRoll.mjs';

/** L1 statuses after which closing is already done (or no longer possible). */
const PAST_VOTING = new Set(['closing', 'closed', 'finalized', 'withheld', 'halted']);
/** ZkVotingRollup.MIN_BALLOTS: totals of fewer ballots are never shown. */
export const MIN_BALLOTS = 5;
export const DEFAULT_MIN_BALLOTS = 5;
const MAX_GUARDIANS = 16;
const L1_JURISDICTION_RE = /^0x[0-9a-fA-F]{64}$/;
const actorOf = (user) => (user ? { userId: user.id, handle: user.handle || null } : null);

export const isRollupElection = (election) => electionTypeOf(election) === ELECTION_TYPE_VOTE && Boolean(election?.rollup);

function parsePoint(raw, what) {
  try {
    const p = Array.isArray(raw) ? raw.map((v) => BigInt(v)) : null;
    if (!p || p.length !== 2 || !bc.onCurve(p) || bc.eq(p, bc.IDENTITY)) throw new Error();
    return p;
  } catch {
    throw new HttpError(400, `${what} must be a Baby Jubjub point [x, y]`, { code: 'BAD_POINT' });
  }
}

function asHttp(err) {
  if (err instanceof RollupError) {
    throw new HttpError(err.status, err.message, {
      code: err.code,
      ...(err.reason ? { reason: err.reason } : {}),
      ...(err.code === 'L2_DEGRADED' ? { mode: 'degraded' } : {}),
    });
  }
  throw err;
}

export class RollupService {
  /**
   * @param {{ store, client, config, nowFn?: () => number, log?: Function }} deps
   *        `client` is createRollupClient(); null disables the rollup.
   */
  constructor({ store, client, config, nowFn = () => Math.floor(Date.now() / 1000), log = () => {} }) {
    this.store = store;
    this.client = client;
    this.config = config;
    this.now = nowFn;
    this.log = log;
    this.inFlight = new Set();
    this.turns = new Map();
    this.elsewhere = new Set();
    /** Starts and ends of the votes that are not over, for `keepTime`. */
    this.awaited = [];
  }

  /**
   * The election as L1 has it. A practice chain can be started anew, and a site can move to
   * another contract: then its earlier votes are not there, and their numbers are given out
   * again. So the configuration that L1 stored has to be the one we published, or this vote
   * would put its voters on the roll of another one.
   */
  async _onL1(r) {
    const info = await this.client.election(r.electionId);
    const same = (a, b) => !a || !b || String(a).toLowerCase() === String(b).toLowerCase();
    if (!info || !same(info.configHash, r.configHash)) {
      throw new HttpError(409, 'this vote is not on the chain that this site uses now', { code: 'NOT_ON_THIS_CHAIN' });
    }
    return info;
  }

  /**
   * Steps that both the background job and a person can take, one after the other for each
   * election. Whoever comes second finds the step done, instead of failing halfway through it.
   */
  _inTurn(electionId, step) {
    const mine = (this.turns.get(electionId) ?? Promise.resolve()).then(step);
    const over = mine.catch(() => {});
    this.turns.set(electionId, over);
    over.then(() => {
      if (this.turns.get(electionId) === over) this.turns.delete(electionId);
    });
    return mine;
  }

  get enabled() {
    return Boolean(this.client);
  }

  /** L2 /health. Never throws. `unconfigured` when this node has no rollup client. */
  async l2Health() {
    if (!this.client) return { status: 'unconfigured', reason: null };
    if (typeof this.client.l2Health !== 'function') return { status: 'unknown', reason: null };
    try {
      const body = await this.client.l2Health();
      const status = ['ok', 'degraded', 'starting', 'standby', 'unreachable', 'unconfigured', 'unknown'].includes(body?.status)
        ? body.status
        : 'unknown';
      const reason = typeof body?.reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(body.reason) ? body.reason : null;
      return { status, reason: status === 'ok' ? null : reason };
    } catch {
      return { status: 'unreachable', reason: 'unreachable' };
    }
  }

  requireEnabled() {
    if (!this.client) {
      throw new HttpError(503, 'this node is not connected to the rollup (ROLLUP_ADDRESS, L1_RPC)', {
        code: 'ROLLUP_DISABLED',
      });
    }
  }

  ctx() {
    return bc.contextOf({ chainId: this.client.chainId, rollup: this.client.address });
  }

  // ------------------------------------------------------------------- setup

  /**
   * Turn a VOTE draft into a rollup election: 1 to 4 questions, one choice each, 2 or more
   * options a question and at most 8 in all (BallotLayout.sol); guardians by key.
   */
  async prepare(electionId, { threshold, minBallots } = {}) {
    const election = this.store.requireElection(electionId);
    if (electionTypeOf(election) !== ELECTION_TYPE_VOTE) {
      throw new HttpError(409, 'only civic votes run on the rollup; polls stay on this node', { code: 'NOT_A_VOTE' });
    }
    if (election.rollup?.electionId) throw new HttpError(409, 'already published to L1', { code: 'ALREADY_PUBLISHED' });
    const problems = rollupBallotProblems(election.questions || []);
    if (problems.length) {
      throw new HttpError(400, `this ballot cannot run on the rollup: ${problems.join(' ')}`, { code: 'BAD_BALLOT_SHAPE', problems });
    }
    election.rollup = {
      ...(election.rollup || {}),
      guardians: election.rollup?.guardians || [],
      threshold: Number(threshold ?? election.rollup?.threshold ?? 0) || null,
      minBallots: Number(minBallots ?? election.rollup?.minBallots ?? DEFAULT_MIN_BALLOTS),
      mailbox: election.rollup?.mailbox || [],
      synced: election.rollup?.synced || { commitments: [], disqualified: [] },
      receipts: election.rollup?.receipts || {},
    };
    if (!Number.isInteger(election.rollup.minBallots) || election.rollup.minBallots < MIN_BALLOTS) {
      throw new HttpError(400, `minBallots must be at least ${MIN_BALLOTS}`, { code: 'BAD_MIN_BALLOTS' });
    }
    await this.store.persist();
    return election.rollup;
  }

  async enrollGuardian(electionId, { label, identityKey }, user = null) {
    const r = await this._openRoster(electionId);
    const key = this._freshKey(r, identityKey);
    if (r.guardians.length >= MAX_GUARDIANS) throw new HttpError(409, `at most ${MAX_GUARDIANS} guardians`);
    const guardian = {
      index: r.guardians.length + 1,
      label: String(label || `Guardian ${r.guardians.length + 1}`).slice(0, 120),
      identityKey: key.map(String),
    };
    r.guardians.push(guardian);
    audit(r, 'guardian_enrolled', actorOf(user), { index: guardian.index, label: guardian.label });
    await this.store.persist();
    return guardian;
  }

  // ------------------------------------------------- guardian roster before publish

  async _openRoster(electionId) {
    const election = this.store.requireElection(electionId);
    if (!election.rollup) await this.prepare(electionId);
    const r = election.rollup;
    if (r.electionId) throw new HttpError(409, 'guardians are fixed once the vote is on L1', { code: 'ROSTER_CLOSED' });
    return r;
  }

  _freshKey(r, identityKey, exceptIndex = null) {
    const key = parsePoint(identityKey, 'identityKey');
    if (r.guardians.some((g) => g.index !== exceptIndex && g.identityKey && g.identityKey[0] === String(key[0]))) {
      throw new HttpError(409, 'this identity key is already a guardian', { code: 'DUPLICATE_GUARDIAN' });
    }
    return key;
  }

  _slot(r, index) {
    const slot = r.guardians.find((g) => g.index === Number(index));
    if (!slot) throw new HttpError(404, 'no guardian with this number', { code: 'NO_GUARDIAN' });
    return slot;
  }

  /** Invite a guardian by email. The slot has no key until the guardian makes one in their browser. */
  async inviteGuardian(electionId, { label, email }, user = null) {
    const r = await this._openRoster(electionId);
    const clean = normalizeGuardianEmail(email);
    if (r.guardians.some((g) => g.email === clean)) {
      throw new HttpError(409, 'this email is already invited', { code: 'DUPLICATE_GUARDIAN' });
    }
    if (r.guardians.length >= MAX_GUARDIANS) throw new HttpError(409, `at most ${MAX_GUARDIANS} guardians`);
    const { token, invite } = newInvite(this.now());
    const slot = {
      index: r.guardians.length + 1,
      label: String(label || `Guardian ${r.guardians.length + 1}`).slice(0, 120),
      identityKey: null,
      email: clean,
      invite,
    };
    r.guardians.push(slot);
    audit(r, 'guardian_invited', actorOf(user), { index: slot.index, label: slot.label });
    await this.store.persist();
    return { slot, token };
  }

  /** Send a fresh invite link for a slot (the old link stops working). */
  async reinviteGuardian(electionId, index, user = null) {
    const r = await this._openRoster(electionId);
    const slot = this._slot(r, index);
    if (!slot.email) throw new HttpError(409, 'this guardian was not invited by email', { code: 'NO_EMAIL' });
    const { token, invite } = newInvite(this.now());
    slot.invite = invite;
    audit(r, 'guardian_reinvited', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { slot, token };
  }

  /** The signed-in guardian redeems their single-use invite and takes the slot. */
  async acceptGuardianInvite(electionId, token, user) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    const raw = String(token || '');
    const bad = () => new HttpError(403, 'that invite link is not valid, was replaced, or was already used', { code: 'INVITE_INVALID' });
    if (!r || !/^[A-Za-z0-9_-]{20,100}$/.test(raw)) throw bad();
    const digest = sha256Hex(raw);
    const slot = r.guardians.find((g) => g.invite?.tokenSha256 === digest);
    if (!slot || slot.invite.status !== 'pending') throw bad();
    if (slot.invite.expiresAt <= this.now()) {
      throw new HttpError(403, 'that invite link has expired. Ask the election admin for a new one.', { code: 'INVITE_EXPIRED' });
    }
    if (r.guardians.some((g) => g !== slot && g.userId === user.id)) {
      throw new HttpError(409, 'your account already holds another guardian seat in this vote', { code: 'ALREADY_GUARDIAN' });
    }
    slot.userId = user.id;
    slot.handle = user.handle || null;
    slot.invite = { status: 'accepted', acceptedAt: this.now() };
    audit(r, 'guardian_invite_accepted', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { index: slot.index, label: slot.label };
  }

  /** The guardian registers the public half of the key made in their browser (before publish). */
  async registerGuardianKey(electionId, index, identityKey, user) {
    const r = await this._openRoster(electionId);
    const slot = this._slot(r, index);
    const key = this._freshKey(r, identityKey, slot.index);
    const replaced = Boolean(slot.identityKey);
    slot.identityKey = key.map(String);
    audit(r, replaced ? 'guardian_key_replaced' : 'guardian_key_registered', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { index: slot.index, label: slot.label, identityKey: slot.identityKey };
  }

  /** Remove a mis-enrolled guardian before publish. Later guardians move up one number. */
  async removeGuardian(electionId, index, { reason } = {}, user = null) {
    const r = await this._openRoster(electionId);
    const slot = this._slot(r, index);
    r.guardians = r.guardians.filter((g) => g !== slot);
    r.guardians.forEach((g, i) => {
      g.index = i + 1;
    });
    if (r.threshold && r.threshold > r.guardians.length) r.threshold = r.guardians.length || null;
    audit(r, 'guardian_removed', actorOf(user), {
      index: slot.index,
      label: slot.label,
      reason: String(reason || '').slice(0, 300) || null,
    });
    await this.store.persist();
    return { removed: { index: slot.index, label: slot.label }, guardians: r.guardians.length };
  }

  /**
   * Replace who holds a slot before publish: a new identity key, or a new email invite.
   * The previous holder loses the slot and their invite link stops working.
   */
  async replaceGuardian(electionId, index, { label, identityKey, email, reason } = {}, user = null) {
    const r = await this._openRoster(electionId);
    const slot = this._slot(r, index);
    let token = null;
    if (identityKey != null) {
      slot.identityKey = this._freshKey(r, identityKey, slot.index).map(String);
      delete slot.email;
      delete slot.invite;
    } else if (email != null) {
      const clean = normalizeGuardianEmail(email);
      if (r.guardians.some((g) => g !== slot && g.email === clean)) {
        throw new HttpError(409, 'this email is already invited', { code: 'DUPLICATE_GUARDIAN' });
      }
      const fresh = newInvite(this.now());
      token = fresh.token;
      slot.identityKey = null;
      slot.email = clean;
      slot.invite = fresh.invite;
    } else {
      throw new HttpError(400, 'give the new identityKey or email', { code: 'BAD_REPLACEMENT' });
    }
    delete slot.userId;
    delete slot.handle;
    delete slot.receivedAt;
    if (label) slot.label = String(label).slice(0, 120);
    audit(r, 'guardian_replaced', actorOf(user), {
      index: slot.index,
      label: slot.label,
      by: identityKey != null ? 'key' : 'invite',
      reason: String(reason || '').slice(0, 300) || null,
    });
    await this.store.persist();
    return { slot, token };
  }

  /** Deadlines for each guardian phase; guardians see them and get reminders. */
  async setGuardianSchedule(electionId, body, user = null) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || (await this.prepare(electionId));
    r.schedule = parseSchedule(body || {}, r.schedule);
    r.reminders = {};
    audit(r, 'guardian_schedule_set', actorOf(user), { schedule: { ...r.schedule } });
    await this.store.persist();
    return r.schedule;
  }

  /** The guardian's browser reports that it read its shares (for the admin view and reminders). */
  async markSharesReceived(electionId, index, { disputes = 0 } = {}) {
    const { r } = this._published(electionId);
    const slot = this._slot(r, index);
    slot.receivedAt = this.now();
    slot.disputesOpened = Math.max(0, Number(disputes) || 0);
    await this.store.persist();
    return { index: slot.index, receivedAt: slot.receivedAt };
  }

  /** Staff view of the roster: who is invited, accepted, and the audit trail. */
  guardianRoster(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || {};
    return {
      guardians: (r.guardians || []).map((g) => ({
        index: g.index,
        label: g.label,
        hasKey: Boolean(g.identityKey),
        email: g.email || null,
        handle: g.handle || null,
        invite: g.invite ? { status: g.invite.status, expiresAt: g.invite.expiresAt || null } : null,
        accepted: Boolean(g.userId),
        receivedAt: g.receivedAt || null,
      })),
      schedule: r.schedule || {},
      audit: r.audit || [],
    };
  }

  /** The slots this signed-in user holds in this vote, with the deadlines. */
  myGuardianSlots(electionId, user) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || {};
    return {
      electionTitle: election.title || '',
      slots: (r.guardians || [])
        .filter((g) => user && g.userId === user.id)
        .map((g) => ({ index: g.index, label: g.label, identityKey: g.identityKey, receivedAt: g.receivedAt || null })),
      schedule: r.schedule || {},
    };
  }

  /** The L1 jurisdiction this vote publishes under: the local jurisdiction's mapping, or the node default. */
  l1JurisdictionFor(election) {
    const local = election?.jurisdictionId && typeof this.store.getJurisdiction === 'function' ? this.store.getJurisdiction(election.jurisdictionId) : null;
    const mapped = local?.l1JurisdictionId;
    return L1_JURISDICTION_RE.test(String(mapped || '')) ? mapped : this.client?.jurisdictionId || this.config?.rollup?.jurisdictionId || null;
  }

  /** createElection on L1. The node account must be a clerk of the L1 jurisdiction. */
  async publish(electionId, { metadataURI } = {}) {
    this.requireEnabled();
    const election = this.store.requireElection(electionId);
    const r = election.rollup || (await this.prepare(electionId));
    if (r.electionId) throw new HttpError(409, 'already published to L1', { code: 'ALREADY_PUBLISHED' });
    const n = r.guardians.length;
    const k = r.threshold || Math.floor(n / 2) + 1;
    if (n < 1 || k < 1 || k > n) {
      throw new HttpError(409, 'enroll guardians and pick a threshold first', { code: 'NO_GUARDIANS' });
    }
    // The contract asks for it too: nobody opens a result alone.
    if (k < 2) {
      throw new HttpError(409, 'at least two guardians must be needed to open a result; enroll another one', { code: 'ONE_GUARDIAN_ALONE' });
    }
    if (r.guardians.some((g) => !g.identityKey)) {
      throw new HttpError(409, 'every invited guardian must make their key first (or be removed)', { code: 'GUARDIAN_KEY_MISSING' });
    }
    const l1JurisdictionId = this.l1JurisdictionFor(election);
    if (Number(election.startTime) <= (await this.client.now())) {
      throw new HttpError(409, 'the start time has passed; move it later before publishing', { code: 'START_PASSED' });
    }
    const config = {
      jurisdictionId: l1JurisdictionId,
      startTime: BigInt(election.startTime),
      cutoffTime: BigInt(election.cutoffTime),
      questionSizes: rollupQuestionSizes(election.questions),
      minBallots: r.minBallots,
      registrar: this.client.account,
      officer: this.client.account,
      guardians: r.guardians.map((g) => g.identityKey.map(BigInt)),
      threshold: k,
      ballotSpecHash: this.client.hex32(BigInt(election.ballotSpecHash || 0)),
      metadataURI: String(metadataURI || ''),
    };
    const created = await this.client.createElection(config).catch(asHttp);
    r.electionId = created.electionId;
    r.threshold = k;
    r.configHash = created.configHash;
    r.publishedTx = created.tx;
    r.l1JurisdictionId = l1JurisdictionId;
    await this.store.persist();
    return this.view(electionId);
  }

  // ------------------------------------------------------- key ceremony relay

  /** Relay a guardian's signed commitment (from the guardian CLI). */
  async commitGuardian(electionId, index, body) {
    const { r } = this._published(electionId);
    const c = bc.fromJSONSafe(body);
    await this.client.commitGuardian(r.electionId, Number(index), c).catch(asHttp);
    return this.view(electionId);
  }

  /** Encrypted share for one recipient. The node only stores and forwards it. */
  async postShareMessage(electionId, { from, to, box }) {
    const { election, r } = this._published(electionId);
    const known = (i) => r.guardians.some((g) => g.index === Number(i));
    if (!known(from) || !known(to) || !box || typeof box !== 'object') {
      throw new HttpError(400, 'from, to and box are required', { code: 'BAD_MESSAGE' });
    }
    r.mailbox = r.mailbox.filter((m) => !(m.from === Number(from) && m.to === Number(to)));
    r.mailbox.push({ from: Number(from), to: Number(to), box, at: this.now() });
    await this.store.persist();
    return { ok: true, electionId: election.id };
  }

  inbox(electionId, index) {
    const { r } = this._published(electionId);
    return r.mailbox.filter((m) => m.to === Number(index));
  }

  async dispute(electionId, action, body) {
    const { r } = this._published(electionId);
    const b = bc.fromJSONSafe(body || {});
    const id = r.electionId;
    const call = {
      complain: () => this.client.complainShare(id, Number(b.dealer), Number(b.recipient), b.share, b.signature),
      open: () => this.client.openShareDispute(id, Number(b.dealer), Number(b.recipient), b.signature),
      reveal: () => this.client.revealShare(id, Number(b.dealer), Number(b.recipient), b.share),
      expire: () => this.client.expireShareDispute(id, Number(b.dealer), Number(b.recipient)),
    }[action];
    if (!call) throw new HttpError(404, 'unknown dispute action');
    await call().catch(asHttp);
    return this.view(electionId);
  }

  async finalizeKey(electionId) {
    const { r } = this._published(electionId);
    await this.client.finalizeKey(r.electionId).catch(asHttp);
    await this.syncRoll(electionId);
    return this.view(electionId);
  }

  // -------------------------------------------------------------------- roll

  /** Send new registrations and disqualifications to L1 (allowed until startTime). */
  async syncRoll(electionId) {
    return this._inTurn(electionId, () => this._syncRoll(electionId));
  }

  async _syncRoll(electionId) {
    const { election, r } = this._published(electionId);
    if (election.cancelled) return { registered: 0, disqualified: 0 };
    const info = await this._onL1(r);
    if (info.status !== 'scheduled' || (await this.client.now()) >= info.startTime) return { registered: 0, disqualified: 0 };
    const done = new Set(r.synced.commitments);
    const fresh = this.store
      .listEligibleRegistrations(election.id)
      .map((reg) => BigInt(reg.identityCommitment).toString())
      .filter((c) => !done.has(c));
    if (fresh.length) {
      await this.client.registerVoters(r.electionId, fresh).catch(asHttp);
      r.synced.commitments.push(...fresh);
    }
    const dqDone = new Set(r.synced.disqualified);
    const dq = this.store
      .listDisqualifications(election.id)
      .filter((d) => !d.revokedAt && !dqDone.has(BigInt(d.identityCommitment).toString()));
    for (const d of dq) {
      await this.client.disqualify(r.electionId, d.identityCommitment, d.reasonCode).catch(asHttp);
      r.synced.disqualified.push(BigInt(d.identityCommitment).toString());
    }
    if (fresh.length || dq.length) await this.store.persist();
    return { registered: fresh.length, disqualified: dq.length };
  }

  // ----------------------------------------------------------------- ballots

  /** What a voter's browser needs to encrypt and bind a ballot. */
  async ballotContext(electionId) {
    const { election, r } = this._published(electionId);
    const info = await this._onL1(r);
    return {
      electionId: r.electionId,
      chainId: this.client.chainId,
      rollup: this.client.address,
      jointKey: info.jointKey,
      optionCount: info.optionCount,
      // The layout L1 stored; the browser encrypts against it, not against the draft.
      questionSizes: info.questionSizes,
      questions: election.questions.map((q) => ({
        id: q.id,
        prompt: q.prompt ?? '',
        options: q.options.map((o) => ({ id: o.id, label: o.label ?? o.text ?? String(o.id) })),
      })),
      startTime: info.startTime,
      cutoffTime: info.cutoffTime,
      status: info.status,
    };
  }

  /**
   * Hand an encrypted ballot to the L2. The caller has already checked the voter's vote
   * pass. The node keeps only the receipt (nullifier, commitment, status), never the vector.
   */
  /**
   * Cast one ballot with one vote pass (`passHash`, from votePass.verify). The pass is the only
   * thing that keeps one voter to one ballot, so it and the nullifier are reserved before the
   * first await, and the pass is on disk as spent before the ballot leaves this node: neither
   * parallel requests nor a crash can turn one pass into two ballots.
   *
   * When the operator's answer is lost, `attempts` lets the same pass send the same nullifier
   * again (the operator keeps one ballot per nullifier) and nothing else.
   */
  async castBallot(electionId, body, { passHash } = {}) {
    const { election, r } = this._published(electionId);
    if (!passHash) throw new HttpError(403, 'a vote pass is required', { code: 'VOTE_PASS_REQUIRED' });
    const ballot = bc.fromJSONSafe(body || {});
    if (ballot.nullifier == null || !Array.isArray(ballot.ciphertexts) || !ballot.proof) {
      throw new HttpError(400, 'nullifier, ciphertexts and proof are required', { code: 'BAD_BALLOT' });
    }
    let receiptKey;
    try {
      receiptKey = String(BigInt(ballot.nullifier));
    } catch {
      throw new HttpError(400, 'nullifier must be an integer', { code: 'BAD_BALLOT' });
    }
    // One ballot per nullifier: nothing proves yet that the sender owns it, and the
    // operator would replace the earlier vector.
    const used = () => new HttpError(409, 'a ballot under this nullifier was already cast', { code: 'NULLIFIER_USED' });
    const spent = () => new HttpError(409, 'vote pass already used', { code: 'VOTE_PASS_SPENT' });
    const keys = [`${r.electionId}:${receiptKey}`, `pass:${passHash}`];
    if (this.inFlight.has(keys[1])) throw spent();
    if (this.inFlight.has(keys[0])) throw used();
    for (const k of keys) this.inFlight.add(k);
    try {
      const wasSpent = this.store.votePassSpent(election.id, passHash);
      if (wasSpent && r.attempts?.[receiptKey] !== passHash && !(await this.canRecast(election.id, ballot.nullifier, body?.recastSecret))) {
        throw spent();
      }
      if (r.receipts[receiptKey]) {
        // Only a ballot the batch rejected may be cast again under the same nullifier.
        const earlier = await this.client.receipt(r.electionId, ballot.nullifier).catch(asHttp);
        if (earlier?.status !== 'rejected') throw used();
      }
      r.attempts = { ...r.attempts, [receiptKey]: passHash };
      await this.store.spendVotePass(election.id, passHash);
      let receipt;
      try {
        receipt = await this.client.submitBallot({
          electionId: r.electionId,
          nullifier: ballot.nullifier,
          ciphertexts: ballot.ciphertexts,
          proof: ballot.proof,
          eligibility: ballot.eligibility ?? { kind: 'node-vote-pass' },
        });
        if (!receipt) throw new HttpError(409, 'the operator does not know this election yet', { code: 'L2_REJECTED' });
      } catch (err) {
        // The operator said no: the pass is free again. No clear answer: it may hold the ballot.
        if (err.status < 500 || ['L2_DEGRADED', 'NO_L2'].includes(err.code)) {
          delete r.attempts[receiptKey];
          if (!wasSpent) await this.store.unspendVotePass(election.id, passHash);
          else await this.store.persist();
        }
        asHttp(err);
      }
      delete r.attempts[receiptKey];
      r.receipts[receiptKey] = {
        commitment: receipt.commitment,
        // SHA-256 of a secret only the voter's browser keeps; see canRecast.
        ...(isRecastTag(body?.recastTag) ? { recastTag: body.recastTag.toLowerCase() } : {}),
      };
      // No time, and no trace of the order ballots came in: either could be lined up with who
      // asked for a vote pass when.
      r.receipts = Object.fromEntries(Object.entries(r.receipts).sort(([a], [b]) => (a < b ? -1 : 1)));
      await this.store.persist();
      return receipt;
    } finally {
      for (const k of keys) this.inFlight.delete(k);
    }
  }

  /**
   * True when this node relayed a ballot under `nullifier`, the batch rejected it, and the
   * caller shows the recast secret whose SHA-256 was sent with that ballot. A spent pass is
   * unlinked from its nullifier, and nullifiers are public, so without the secret anyone
   * holding any spent pass could take over another voter's rejected nullifier.
   */
  async canRecast(electionId, nullifier, recastSecret) {
    const { r } = this._published(electionId);
    let key;
    try {
      key = String(BigInt(nullifier));
    } catch {
      return false;
    }
    const stored = r.receipts?.[key];
    if (!stored || !recastTagMatches(stored.recastTag, recastSecret)) return false;
    const earlier = await this.client.receipt(r.electionId, nullifier).catch(() => null);
    return earlier?.status === 'rejected';
  }

  async receipt(electionId, nullifier) {
    const { r } = this._published(electionId);
    return this.client.receipt(r.electionId, nullifier).catch(asHttp);
  }

  // ----------------------------------------------------------------- results

  /** Idempotent: the node's tick may already have closed the vote; a second request just reads it. */
  async close(electionId) {
    const { r } = this._published(electionId);
    await this._inTurn(electionId, async () => {
      const info = await this._onL1(r);
      if (!PAST_VOTING.has(info.status)) await this.client.closeElection(r.electionId).catch(asHttp);
    });
    return this.view(electionId);
  }

  async postShares(electionId, index, shares) {
    const { r } = this._published(electionId);
    await this.client.postDecryptionShares(r.electionId, Number(index), bc.fromJSONSafe(shares)).catch(asHttp);
    return this.view(electionId);
  }

  /**
   * Compute the totals from public L1 data (the sum and the guardians' shares) and have
   * L1 check them. Needs `threshold` guardians to have posted.
   */
  async finalize(electionId) {
    await this._inTurn(electionId, () => this._finalize(electionId));
    return this.view(electionId);
  }

  async _finalize(electionId) {
    const { r } = this._published(electionId);
    const info = await this._onL1(r);
    // Idempotent like close: the tick may have finalized first.
    if (info.status === 'finalized' || info.status === 'withheld') return;
    if (info.status !== 'closed') throw new HttpError(409, `the vote is ${info.status}`, { code: 'NOT_CLOSED' });
    const posted = [];
    for (const g of r.guardians) {
      if ((await this.client.guardian(r.electionId, g.index)).sharesPosted) posted.push(g.index);
    }
    if (posted.length < info.threshold) {
      throw new HttpError(409, `${posted.length} of ${info.threshold} guardians have posted shares`, { code: 'THRESHOLD_NOT_MET' });
    }
    const subset = posted.slice(0, info.threshold);
    const accumulator = await this.client.accumulator(r.electionId);
    const sharesByIndex = {};
    for (const g of subset) sharesByIndex[g] = await this.client.decryptionShares(r.electionId, g);
    const totals = bc.openTotals({ accumulator, sharesByIndex, subset, ballotCount: info.ballotCount });
    await this.client.finalizeResult(r.electionId, totals, subset).catch(asHttp);
  }

  // ------------------------------------------------------------------- views

  async view(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r) return { enabled: this.enabled, published: false };
    const base = {
      enabled: this.enabled,
      published: Boolean(r.electionId),
      threshold: r.threshold,
      minBallots: r.minBallots,
      guardians: r.guardians.map((g) => ({
        index: g.index,
        label: g.label,
        identityKey: g.identityKey,
        ...(g.identityKey ? {} : { invited: true, accepted: Boolean(g.userId) }),
      })),
      rollSynced: r.synced.commitments.length,
      schedule: r.schedule || {},
      l1JurisdictionId: r.l1JurisdictionId || this.l1JurisdictionFor(election),
      roll: this.rollSummary(election),
    };
    if (!r.electionId || !this.client) return base;
    const info = await this._onL1(r);
    const guardians = [];
    for (const g of base.guardians) {
      const state = await this.client.guardian(r.electionId, g.index);
      const commitments = state.committed ? await this.client.guardianCommitments(r.electionId, g.index) : [];
      guardians.push({ ...g, ...state, commitments });
    }
    const committee = await this.client.committee(r.electionId);
    const result = info.status === 'finalized' ? await this.client.result(r.electionId) : null;
    const closedOrLater = ['closed', 'finalized'].includes(info.status);
    return bc.toJSONSafe({
      ...base,
      l1: { chainId: this.client.chainId, rollup: this.client.address, electionId: r.electionId, ...info },
      committee,
      // The key Ethereum holds next to the one on our roster: guardians compare the two.
      guardians: guardians.map(({ key, ...g }) => ({ ...g, ...(key ? { l1Key: key.map(String) } : {}) })),
      // The final sum, once L1 holds it. Never a running sum.
      accumulator: closedOrLater ? await this.client.accumulator(r.electionId) : null,
      result,
    });
  }

  /**
   * What officers need before voting opens: approvals not yet sent to L1, requests still
   * waiting, and whether the roll closes soon. Counts only.
   */
  rollSummary(election) {
    const r = election.rollup || {};
    const done = new Set((r.synced?.commitments || []).map(String));
    const unsynced = this.store
      .listEligibleRegistrations(election.id)
      .filter((reg) => !done.has(BigInt(reg.identityCommitment).toString())).length;
    const pendingRequests =
      typeof this.store.listRegistrationRequests === 'function'
        ? this.store.listRegistrationRequests(election.id, { status: 'pending' }).length
        : 0;
    const closesAt = Number(election.startTime);
    const left = closesAt - this.now();
    return {
      closesAt,
      closed: Boolean(r.electionId) && left <= 0,
      unsynced,
      pendingRequests,
      closingSoon: left > 0 && left <= ROLL_CLOSE_WARNING_SECONDS,
      warn: left > 0 && left <= ROLL_CLOSE_WARNING_SECONDS && (unsynced > 0 || pendingRequests > 0),
    };
  }

  // -------------------------------------------------------------- automation

  /** What an error says, without the L1 server's token. */
  _text(err) {
    return redactL1RpcAuth(err.message, this.config?.rollup?.authToken || this.config?.l1RpcAuthToken || '');
  }

  /** Background step: sync rolls, close after cutoff, finalize once shares are in. */
  async tick() {
    if (!this.client) return;
    await this.client.keepTime?.(this.awaited).catch((err) => this.log(`the test chain's clock: ${this._text(err)}`));
    const awaited = [];
    await this.remindGuardians().catch((err) => this.log(`guardian reminders: ${err.message}`));
    for (const election of this.store.listElections()) {
      if (!isRollupElection(election) || !election.rollup.electionId) continue;
      try {
        const info = await this._onL1(election.rollup);
        const now = await this.client.now();
        if (['keygen', 'scheduled', 'closing'].includes(info.status)) awaited.push(info.startTime, info.cutoffTime);
        this.events?.emit('rollup.observed', { electionId: election.id, info });
        if (info.status === 'scheduled' && now < info.startTime) await this.syncRoll(election.id);
        // L1 takes no new voters from startTime on: freeze the node roll too, so nobody is
        // approved here and then refused at the ballot.
        if (info.status === 'scheduled' && now >= info.startTime && !election.rollFrozen && typeof this.store.freezeElection === 'function') {
          await this.store.freezeElection(election.id);
          election.rollAutoFrozenAt = election.frozenAt;
          await this.store.persist();
          this.log(`rollup tick ${election.id}: roll frozen at startTime`);
        }
        if (info.status === 'scheduled' && now >= info.cutoffTime) await this.close(election.id);
        if (info.status === 'closed') await this.finalize(election.id).catch((err) => {
          if (err.extra?.code !== 'THRESHOLD_NOT_MET') throw err;
          this.events?.emit('rollup.threshold_not_met', { electionId: election.id, threshold: info.threshold, posted: Number(/^(\d+) of/.exec(err.message)?.[1]) });
        });
        this.events?.emit('rollup.tick_ok', { electionId: election.id });
      } catch (err) {
        if (err.extra?.code === 'NOT_ON_THIS_CHAIN') {
          // Nothing will change that: say it once.
          if (!this.elsewhere.has(election.id)) this.log(`rollup tick ${election.id}: ${err.message}`);
          this.elsewhere.add(election.id);
          continue;
        }
        this.log(`rollup tick ${election.id}: ${this._text(err)}`);
        this.events?.emit('rollup.tick_failed', { electionId: election.id, message: this._text(err) });
      }
    }
    this.awaited = awaited;
  }

  /** Reminder trigger (in-app by default). `notify` lets the notifications service add email. */
  remindGuardians({ notify, before } = {}) {
    return remindGuardians({ store: this.store, client: this.client, now: this.now(), notify, before });
  }

  _published(electionId) {
    this.requireEnabled();
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r?.electionId) throw new HttpError(409, 'this vote is not on L1 yet', { code: 'NOT_PUBLISHED' });
    return { election, r };
  }
}

export { recastTagMatches };
