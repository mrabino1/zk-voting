// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic votes on ZkVotingRollupV2: the site's side of docs/proposals/ROLLUP-V2.md.
//
//   draft      guardians are invited; each one's browser makes their key
//   dealing    the office has fixed the questions and times: every guardian deals
//   signing    every guardian has dealt: each one checks it all, and signs the election
//   creating   the site puts the election on L1, by itself, once all have signed
//   scheduled  people register; shortly before the start the roll goes to L1, all at once
//   voting     ballots go from the voters' devices to the operator, or to a relay before it
//   closing    the operator brings the end to L1
//   opening    as many guardians as it takes open the result
//   counted, withheld, cancelled, unopened
//
// What this site holds of all that is papers that anybody may read (packages/ballot/ceremony.js),
// and the roll. It never gets a ballot to see that says whose it is, nor anything that opens one.

import * as ceremony from '../../../../packages/ballot/ceremony.js';
import { checksumAddress, electionDigest, signerOf } from '../../../../packages/ballot/ethereum.js';
import { redactL1RpcAuth } from '../../../../l2/l1RpcAuth.js';
import { questionsToSign } from '../../public/ballot-v2.js';
import { rollupBallotProblems } from '../../public/rollup-vote.js';
import { ROLL_CLOSE_WARNING_SECONDS, rollCloseTime, rollFinalTime } from '../civicRoll.mjs';
import { ELECTION_TYPE_VOTE, electionTypeOf } from '../electionType.mjs';
import { EVENTS } from '../events.mjs';
import { HttpError } from '../http.mjs';
import { mapLimit } from '../mapLimit.mjs';
import { assertExternalClearance } from '../voteGate.mjs';
import { RollupError } from './client.mjs';
import { countsOf } from './clientV2.mjs';
import { audit, remindGuardians } from './guardianInvites.mjs';
import { Purse } from './purse.mjs';
import { actorOf, GuardianRoster } from './roster.mjs';

export const isV2 = (election) => election?.rollup?.version === 2;

/** The names that pages already have for these stages, from votes on the first rollup. */
const STATUS = {
  draft: 'draft',
  dealing: 'keygen',
  signing: 'keygen',
  creating: 'keygen',
  scheduled: 'scheduled',
  voting: 'scheduled',
  closing: 'closing',
  opening: 'closed',
  counted: 'finalized',
  withheld: 'withheld',
  cancelled: 'halted',
  unopened: 'halted',
};
export const OVER = ['counted', 'withheld', 'cancelled', 'unopened'];
/** What L1 and the operator have said is good for so long. */
const FRESH_SECONDS = 10;
/** A guardian's dealing for 16 others is some 20 KB. */
const MAX_PAPER = 64 * 1024;

function asHttp(err) {
  if (!(err instanceof RollupError)) throw err;
  throw new HttpError(err.status, err.message, { code: err.code, ...(err.reason ? { reason: err.reason } : {}), ...(err.code === 'L2_DEGRADED' ? { mode: 'degraded' } : {}) });
}

let client = null;
/** The guardians' arithmetic, to check what comes in. Loaded with the first ceremony. */
export const arithmetic = () => (client ??= import('../../../../packages/ballot/node.js').then((m) => m.nodeClient()));

export class CivicVotes extends GuardianRoster {
  /**
   * @param {{ store, client, config, nowFn?: () => number, log?: Function }} deps
   *        `client` is createRollupClientV2(); null turns new civic votes off.
   */
  constructor({ store, client: l1, config, nowFn, log = () => {} }) {
    super({ store, nowFn });
    this.client = l1;
    this.config = config;
    this.log = log;
    /** election id → what L1 and the operator said of it last. */
    this.seen = new Map();
    this.turns = new Map();
    this.elsewhere = new Set();
    this.awaited = [];
    /** election id → the election that the papers make, with their ceremony id. */
    this.made = new Map();
    this.purse = l1 ? new Purse({ client: l1, nowFn: () => this.now(), log }) : null;
  }

  /** Votes can be made here: a contract, an L2 of this site on it, and an account to pay with. */
  get enabled() {
    return Boolean(this.client?.l2Id && this.client.account);
  }

  requireEnabled() {
    if (this.enabled) return;
    throw new HttpError(503, 'this site has no L2 for civic votes yet; finish that step on /setup', { code: 'ROLLUP_DISABLED' });
  }

  /** So long before the start the roll closes: it must reach L1, and a batch, in time. */
  get rollLead() {
    return this.config?.rollup?.rollLeadSeconds ?? (this.client?.chainId === 31337 ? 120 : 3600);
  }

  /** Steps of the background job and of people, one after the other for each election. */
  _inTurn(electionId, step) {
    const mine = (this.turns.get(electionId) ?? Promise.resolve()).then(step);
    const over = mine.catch(() => {});
    this.turns.set(electionId, over);
    over.then(() => this.turns.get(electionId) === over && this.turns.delete(electionId));
    return mine;
  }

  // ------------------------------------------------------------------- draft

  /** What this site keeps of a vote. */
  recordOf(election) {
    const r = (election.rollup ??= {});
    if (r.version !== 2) {
      Object.assign(r, {
        version: 2,
        // The guardians' keys are made for this room, before the times and questions are fixed.
        room: ceremony.newRoom(),
        guardians: (r.guardians || []).map(({ identityKey: _old, receivedAt: _at, disputesOpened: _n, ...slot }) => slot),
        threshold: r.threshold ?? null,
        minBallots: Math.max(ceremony.LEAST_BALLOTS, Number(r.minBallots) || ceremony.LEAST_BALLOTS),
        synced: { commitments: [], disqualified: [] },
        rollLead: this.rollLead,
      });
      delete r.mailbox;
      delete r.receipts;
    }
    return r;
  }

  async prepare(electionId, { threshold, minBallots } = {}) {
    const election = this.store.requireElection(electionId);
    if (electionTypeOf(election) !== ELECTION_TYPE_VOTE) {
      throw new HttpError(409, 'only civic votes run on the rollup; polls stay on this node', { code: 'NOT_A_VOTE' });
    }
    const r = this.recordOf(election);
    this._open(r);
    this._checkShape(election);
    const k = threshold === undefined ? r.threshold : Number(threshold) || null;
    if (k != null && !(Number.isInteger(k) && k >= 2 && k <= ceremony.MAX_THRESHOLD)) {
      throw new HttpError(400, `2 to ${ceremony.MAX_THRESHOLD} guardians open a result`, { code: 'BAD_THRESHOLD' });
    }
    const least = minBallots === undefined ? r.minBallots : Number(minBallots);
    if (!Number.isSafeInteger(least) || least < ceremony.LEAST_BALLOTS || least > 0xffffffff) {
      throw new HttpError(400, `minBallots must be at least ${ceremony.LEAST_BALLOTS}`, { code: 'BAD_MIN_BALLOTS' });
    }
    Object.assign(r, { threshold: k, minBallots: least });
    await this.store.persist();
    return r;
  }

  _checkShape(election) {
    const problems = rollupBallotProblems(election.questions || []);
    if (problems.length) {
      throw new HttpError(400, `this ballot cannot run on the rollup: ${problems.join(' ')}`, { code: 'BAD_BALLOT_SHAPE', problems });
    }
  }

  _open(r) {
    if (r.electionId) throw new HttpError(409, 'this vote is on L1: nothing about it can change any more', { code: 'ALREADY_PUBLISHED' });
    if (r.plan) throw new HttpError(409, 'the guardians are signing this vote; stop that first to change something', { code: 'ROSTER_CLOSED' });
  }

  // ------------------------------------------------------------- the guardians' seats

  hasKey = (slot) => Boolean(slot.account);
  publicKeyOf = (slot) => ({ account: slot.account ?? null, receiver: slot.receiver ?? null });
  clearKey(slot) {
    for (const k of ['account', 'receiver', 'signature', 'joinedAt']) delete slot[k];
  }

  async openRoster(electionId) {
    const r = this.recordOf(this.store.requireElection(electionId));
    this._open(r);
    return r;
  }

  /** A guardian's key, checked: their account has signed it for this room. */
  _checkedKey(r, body, except = null) {
    const { address, receiver, signature } = body || {};
    let account;
    try {
      account = checksumAddress(address);
    } catch {
      throw new HttpError(400, 'the key has no account', { code: 'BAD_KEY' });
    }
    if (!/^0x[0-9a-f]{160}$/.test(String(receiver)) || ceremony.joinedBy(r.room, { receiver, signature }) !== account) {
      throw new HttpError(400, 'this key was not signed for this vote', { code: 'BAD_KEY' });
    }
    if (r.guardians.some((g) => g !== except && (g.account === account || g.receiver === receiver))) {
      throw new HttpError(409, 'this key is already a guardian', { code: 'DUPLICATE_GUARDIAN' });
    }
    return { account, receiver, signature };
  }

  /** A guardian who works in a terminal (`desk join <room>`) and gives the office the result. */
  async enrollGuardian(electionId, { label, key }, user = null) {
    const r = await this.openRoster(electionId);
    const checked = this._checkedKey(r, key);
    const slot = Object.assign(this._newSlot(r, label), checked, { joinedAt: this.now() });
    audit(r, 'guardian_enrolled', actorOf(user), { index: slot.index, label: slot.label });
    await this.store.persist();
    return { index: slot.index, label: slot.label };
  }

  /** The guardian's browser has made their key. */
  async registerGuardianKey(electionId, index, key, user) {
    const r = await this.openRoster(electionId);
    const slot = this._slot(r, index);
    const checked = this._checkedKey(r, key, slot);
    const replaced = this.hasKey(slot);
    Object.assign(slot, checked, { joinedAt: this.now() });
    audit(r, replaced ? 'guardian_key_replaced' : 'guardian_key_registered', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { index: slot.index, label: slot.label, ...this.publicKeyOf(slot) };
  }

  async replaceGuardian(electionId, index, { label, key, email, reason } = {}, user = null) {
    const r = await this.openRoster(electionId);
    const slot = this._slot(r, index);
    let token = null;
    if (key != null) {
      const checked = this._checkedKey(r, key, slot);
      this.clearKey(slot);
      Object.assign(slot, checked, { joinedAt: this.now() });
      delete slot.email;
      delete slot.invite;
    } else if (email != null) {
      token = await this._replaceByEmail(r, slot, email);
    } else {
      throw new HttpError(400, 'give the new key or email', { code: 'BAD_REPLACEMENT' });
    }
    await this._replaced(r, slot, { label, by: key != null ? 'key' : 'invite', reason }, user);
    return { slot, token };
  }

  // ------------------------------------------------------------- plan, deal, sign

  /** Seats in the order that the contract wants: by account. */
  _ordered = (r) => (r.order || []).map((index) => r.guardians.find((g) => g.index === index));

  /** The papers of this vote as they go around (packages/ballot/ceremony.js). */
  papersOf(r) {
    const seats = this._ordered(r);
    return {
      plan: r.plan,
      manifest: r.manifest,
      joins: seats.map(({ receiver, signature }) => ({ receiver, signature })),
      deals: seats.map((g) => r.deals?.[g.index] ?? null),
      signs: seats.map((g) => r.signs?.[g.index] ?? null),
    };
  }

  /** For guardians and for anybody who wants to check them. Nothing in it is secret. */
  papers(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r?.plan) throw new HttpError(409, 'the questions and times are not fixed yet', { code: 'NOT_FIXED' });
    return { ...this.papersOf(r), ceremony: r.ceremony, names: this._ordered(r).map((g) => g.label), election: r.electionId ?? null };
  }

  /**
   * Fixes the questions, the times and the guardians, and starts the ceremony. From here on
   * nothing changes unless it is stopped: it is what the guardians sign.
   */
  async publish(electionId, _body = {}, user = null) {
    this.requireEnabled();
    const election = this.store.requireElection(electionId);
    if (electionTypeOf(election) !== ELECTION_TYPE_VOTE) throw new HttpError(409, 'only civic votes run on the rollup', { code: 'NOT_A_VOTE' });
    const r = this.recordOf(election);
    this._open(r);
    this._checkShape(election);
    const n = r.guardians.length;
    if (n < 2) throw new HttpError(409, 'invite at least two guardians first: nobody may open a result alone', { code: 'NO_GUARDIANS' });
    if (r.guardians.some((g) => !this.hasKey(g))) {
      throw new HttpError(409, 'every invited guardian must make their key first (or be removed)', { code: 'GUARDIAN_KEY_MISSING' });
    }
    const threshold = r.threshold || Math.min(ceremony.MAX_THRESHOLD, Math.max(2, Math.floor(n / 2) + 1));
    if (threshold > n) throw new HttpError(409, `${threshold} guardians are to open the result, but there are ${n}`, { code: 'BAD_THRESHOLD' });
    r.rollLead = this.rollLead;
    const [start, end, now] = [Number(election.startTime), Number(election.cutoffTime), await this.client.now().catch(asHttp)];
    if (start <= now) throw new HttpError(409, 'the start time has passed; move it later first', { code: 'START_PASSED' });
    if (start - r.rollLead <= Math.max(now, this.now())) {
      throw new HttpError(409, `the roll closes ${Math.ceil(r.rollLead / 60)} minutes before the start, and that has passed; move the start later`, { code: 'START_PASSED' });
    }
    const status = await this.client.l2Status().catch(asHttp);
    if (!status?.sealKey) throw new HttpError(503, 'the L2 operator is still starting; try again in a minute', { code: 'L2_DEGRADED', mode: 'degraded' });

    const seats = [...r.guardians].sort((a, b) => (BigInt(a.account) < BigInt(b.account) ? -1 : 1));
    const manifest = JSON.stringify(
      {
        title: election.title,
        questions: questionsToSign(election),
        guardians: seats.map((g) => ({ name: g.label, account: g.account })),
        site: { url: this.config?.publicBaseUrl || null, vote: String(election.id) },
        sealKey: status.sealKey,
      },
      null,
      1,
    );
    const plan = JSON.stringify(
      { ...this.client.place, room: r.room, start, end, leastBallots: r.minBallots, threshold, guardians: seats.map((g) => g.account) },
      null,
      1,
    );
    try {
      ceremony.checkManifest(manifest);
      ceremony.checkPlan(plan);
    } catch (err) {
      throw new HttpError(409, err.message, { code: 'BAD_PLAN' });
    }
    Object.assign(r, {
      threshold,
      plan,
      manifest,
      order: seats.map((g) => g.index),
      ceremony: await ceremony.ceremonyOf({ plan, manifest }),
      plannedAt: this.now(),
      deals: {},
      signs: {},
      problem: null,
    });
    audit(r, 'vote_fixed', actorOf(user), { ceremony: r.ceremony });
    await this.store.persist();
    await this._remindOf(election);
    return this.view(electionId);
  }

  /** Stops the ceremony, to change something. The guardians keep their keys and start again. */
  async reopen(electionId, { reason } = {}, user = null) {
    const election = this.store.requireElection(electionId);
    return this._inTurn(electionId, async () => {
      const r = election.rollup;
      if (!r?.plan) throw new HttpError(409, 'nothing is fixed yet', { code: 'NOT_FIXED' });
      if (r.electionId) throw new HttpError(409, 'this vote is on L1: nothing about it can change any more', { code: 'ALREADY_PUBLISHED' });
      for (const k of ['plan', 'manifest', 'order', 'ceremony', 'plannedAt', 'deals', 'signs', 'problem']) delete r[k];
      this.made.delete(election.id);
      audit(r, 'vote_reopened', actorOf(user), { reason: String(reason || '').slice(0, 300) || null });
      await this.store.persist();
    }).then(() => this.view(electionId));
  }

  _ceremonyRunning(electionId, body) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r?.plan) throw new HttpError(409, 'the questions and times are not fixed yet', { code: 'NOT_FIXED' });
    if (r.electionId) throw new HttpError(409, 'this vote is on L1 already', { code: 'ALREADY_PUBLISHED' });
    // A page that was open while the office changed something.
    if (body?.ceremony !== r.ceremony) throw new HttpError(409, 'the vote was changed in the meantime; load the page again', { code: 'PLAN_CHANGED' });
    if (JSON.stringify(body).length > MAX_PAPER) throw new HttpError(413, 'too large', { code: 'TOO_LARGE' });
    return { election, r };
  }

  /** The election that the papers make. Every dealing is checked for it. */
  async _made(election) {
    const r = election.rollup;
    const known = this.made.get(election.id);
    if (known?.ceremony === r.ceremony) return known;
    const { plan, election: e } = await ceremony.electionOf(await arithmetic(), this.papersOf(r));
    const made = { ceremony: r.ceremony, plan, election: e, digest: electionDigest(plan, e) };
    this.made.set(election.id, made);
    return made;
  }

  async addDealing(electionId, index, body, user) {
    const { election, r } = this._ceremonyRunning(electionId, body);
    const slot = this._slot(r, index);
    if (!body.dealing || typeof body.dealing !== 'object') throw new HttpError(400, 'the dealing is missing', { code: 'BAD_DEALING' });
    if (Object.keys(r.signs || {}).length) throw new HttpError(409, 'other guardians have signed with your part already', { code: 'ALREADY_SIGNED' });
    r.deals = { ...r.deals, [slot.index]: { dealing: body.dealing } };
    this.made.delete(election.id);
    if (r.guardians.every((g) => r.deals[g.index])) {
      // Now it can be checked. What a dealing says about others only they can check, when they sign.
      try {
        await this._made(election);
        r.problem = null;
      } catch (err) {
        const number = Number(/guardian (\d+)/.exec(err.message)?.[1]);
        const wrong = this._ordered(r)[number - 1] ?? slot;
        delete r.deals[wrong.index];
        r.problem = { at: this.now(), index: wrong.index, text: err.message };
        await this.store.persist();
        throw new HttpError(400, `the part of guardian ${wrong.index} (${wrong.label}) is not right: ${err.message}`, { code: 'BAD_DEALING' });
      }
    }
    audit(r, 'guardian_dealt', actorOf(user), { index: slot.index });
    await this.store.persist();
    if (this._stage(election) === 'signing') await this._remindOf(election);
    return this.view(electionId);
  }

  async addSignature(electionId, index, body, user) {
    const { election, r } = this._ceremonyRunning(electionId, body);
    const slot = this._slot(r, index);
    if (this._stage(election) === 'dealing') throw new HttpError(409, 'not every guardian has done their first part yet', { code: 'NOT_DEALT' });
    const { digest, election: e } = await this._made(election);
    if (signerOf(digest, body.signature) !== slot.account) throw new HttpError(400, 'this is not your signature of this vote', { code: 'BAD_SIGNATURE' });
    r.signs = { ...r.signs, [slot.index]: { election: e, signature: body.signature } };
    audit(r, 'guardian_signed', actorOf(user), { index: slot.index });
    await this.store.persist();
    // The last one does not have to wait for the background job.
    if (this._stage(election) === 'creating') await this._inTurn(election.id, () => this._create(election)).catch((err) => this.log(`civic vote ${election.id}: ${this._text(err)}`));
    return this.view(electionId);
  }

  /** A guardian could not go on: something that another one has sent them does not fit. */
  async reportProblem(electionId, index, body, user) {
    const { r } = this._ceremonyRunning(electionId, body);
    const slot = this._slot(r, index);
    r.problem = { at: this.now(), index: slot.index, text: String(body.problem || '').slice(0, 300) };
    audit(r, 'guardian_problem', actorOf(user), { index: slot.index, reason: r.problem.text });
    await this.store.persist();
    return this.view(electionId);
  }

  /** Puts the election on L1. */
  async _create(election) {
    const r = election.rollup;
    if (r.electionId) return;
    const { plan, election: e } = await this._made(election);
    if (plan.start <= (await this.client.now().catch(asHttp))) return;
    const { signs } = this.papersOf(r);
    // After a restart in the middle of this it can be there already. Twice would be two elections.
    const there = await this.client.findElection(e.configHash).catch(asHttp);
    const id = there ?? (await this.client.createElection(e, signs.map((s) => s.signature)).catch(asHttp));
    // On a practice contract nobody checks a proof; the page of the result must not say that somebody did.
    Object.assign(r, { electionId: id, configHash: e.configHash, publishedAt: this.now(), believed: await this.client.isMock().catch(() => null) });
    audit(r, 'vote_on_l1', null, { l1ElectionId: id });
    await this.store.persist();
    this.log(`civic vote ${election.id} is election ${id} of L2 ${this.client.l2Id}`);
  }

  // -------------------------------------------------------------------- roll

  /** The entries that belong on the roll now, without those that somebody has objected to. */
  async _entries(election) {
    const list = this.store.listEligibleRegistrations(election.id).map((reg) => reg.identityCommitment);
    if (!this.store.listActiveExternalParties?.(election.id).length) return { entries: list, refused: [] };
    const refused = [];
    const cleared = await mapLimit(list, 8, async (entry) => {
      try {
        await assertExternalClearance(this.store, election.id, entry, { now: this.now() });
        return entry;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        refused.push({ identityCommitment: entry, code: err.extra?.code || 'REFUSED', party: err.extra?.partyName || null });
        return null;
      }
    });
    return { entries: cleared.filter(Boolean), refused };
  }

  /**
   * Writes the roll, once registration has closed. Not before: L1 would show when each person
   * was put on it. If somebody is disqualified after that, the roll is written again.
   */
  async syncRoll(electionId) {
    const { election } = this._published(electionId);
    return this._inTurn(electionId, () => this._sendRoll(election));
  }

  async _sendRoll(election) {
    const r = election.rollup;
    const nothing = { registered: 0, disqualified: 0 };
    const now = Math.max(this.now(), await this.client.now().catch(asHttp));
    const [start, closes] = [Number(election.startTime), rollCloseTime(election)];
    if (election.cancelled || now >= start) return nothing;
    if (now < closes) return { ...nothing, waitsUntil: closes };
    const before = r.roll?.entries || [];
    // A change in the last minutes would not be in a batch by the start.
    if (before.length && now > rollFinalTime(election)) return nothing;
    const { entries, refused } = await this._entries(election);
    entries.sort();
    if (!entries.length && !before.length) return nothing;
    if (entries.length === before.length && entries.every((e, i) => e === before[i])) return nothing;
    await this.client.registerVoters(r.electionId, entries, before.length).catch(asHttp);
    r.roll = { entries, refused, at: this.now() };
    r.synced = { commitments: entries.map((e) => BigInt(e).toString()), disqualified: [] };
    await this.store.persist();
    this.log(`civic vote ${election.id}: ${entries.length} voters are on the roll`);
    return { registered: entries.length, disqualified: 0 };
  }

  /** Calls a vote off on L1, before the site says so. After the start nobody can: the contract refuses it. */
  async callOff(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r?.electionId || election.cancelled || this.now() >= Number(election.startTime)) return;
    // On another chain than the one the site uses now, that number is somebody else's vote.
    const seen = await this._look(election, 0).catch((err) => (err.extra?.code === 'NOT_ON_THIS_CHAIN' ? null : Promise.reject(err)));
    if (seen?.status !== 'open') return;
    await this._inTurn(electionId, () => this.client.cancelElection(r.electionId).catch(asHttp));
    this.seen.delete(election.id);
  }

  rollSummary(election) {
    const r = election.rollup || {};
    const closesAt = rollCloseTime(election);
    const left = closesAt == null ? Infinity : closesAt - this.now();
    const approved = this.store.listEligibleRegistrations(election.id).length;
    const pendingRequests = this.store.listRegistrationRequests?.(election.id, { status: 'pending' }).length ?? 0;
    const sent = r.roll?.entries.length ?? 0;
    return {
      closesAt,
      closed: left <= 0,
      approved,
      sent,
      refused: r.roll?.refused?.length ?? 0,
      unsynced: Math.max(0, approved - sent),
      pendingRequests,
      closingSoon: left > 0 && left <= ROLL_CLOSE_WARNING_SECONDS,
      warn: left > 0 && left <= ROLL_CLOSE_WARNING_SECONDS && pendingRequests > 0,
    };
  }

  // ------------------------------------------------------------- what is going on

  _published(electionId) {
    this.requireEnabled();
    const election = this.store.requireElection(electionId);
    if (!election.rollup?.electionId) throw new HttpError(409, 'this vote is not on L1 yet', { code: 'NOT_PUBLISHED' });
    return { election, r: election.rollup };
  }

  /** What L1 and the operator say of this election, not older than a few seconds. */
  async _look(election, fresh = FRESH_SECONDS) {
    const r = election.rollup;
    const known = this.seen.get(election.id);
    if (known && (this.now() - known.at < fresh || known.last)) return known;
    const [l1, op] = await Promise.all([this.client.election(r.electionId), this.client.l2Election(r.electionId).catch(() => null)]).catch(asHttp);
    // A practice chain can be started anew, and a site can move to another contract. Then the
    // same number is another election.
    if (!l1 || l1.configHash !== r.configHash) {
      throw new HttpError(409, 'this vote is not on the chain that this site uses now', { code: 'NOT_ON_THIS_CHAIN' });
    }
    const guardians = this._ordered(r);
    const seen = {
      at: this.now(),
      status: l1.status,
      start: l1.start,
      end: l1.end,
      ballots: l1.ballots,
      counts: l1.status === 'counted' ? countsOf(l1.totals, l1.optionCount) : null,
      operator: Boolean(op),
      hasPapers: Boolean(op?.manifest && op?.keys),
      /** The end is in a batch that is final: guardians can open the result. */
      closed: op?.evidence?.status === 2,
      opened: (op?.opened || []).map((n) => guardians[n - 1]?.index).filter(Boolean),
      tx: op?.result?.tx || null,
      /** Ballots that came in time and did not get to L1 in time: this site has lost them. */
      tooLate: Math.max(Number(op?.tooLate) || 0, known?.tooLate || 0, r.tooLate || 0),
    };
    // The operator reads L1 a moment later, and only it knows the transaction of the result.
    seen.overSince = OVER.includes(seen.status) ? known?.overSince ?? seen.at : null;
    seen.last = seen.overSince != null && (Boolean(seen.tx) || seen.status === 'cancelled' || seen.at - seen.overSince > 120);
    this.seen.set(election.id, seen);
    return seen;
  }

  _stage(election, seen = this.seen.get(election.id)) {
    const r = election.rollup;
    if (!r?.plan) return 'draft';
    if (!r.electionId) {
      if (r.guardians.some((g) => !r.deals?.[g.index])) return 'dealing';
      return r.guardians.some((g) => !r.signs?.[g.index]) ? 'signing' : 'creating';
    }
    if (r.result) return r.result.status;
    if (OVER.includes(seen?.status)) return seen.status;
    const now = this.now();
    if (seen?.status === 'closing') return seen.closed ? 'opening' : 'closing';
    if (now < Number(election.startTime)) return 'scheduled';
    return now < Number(election.cutoffTime) ? 'voting' : 'closing';
  }

  /** Where this vote is, for every page that shows it. */
  async view(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    if (!r) return { enabled: this.enabled, version: 2, published: false, stage: 'draft', guardians: [] };
    const seen = r.electionId && this.client && !r.result ? await this._look(election) : null;
    const stage = this._stage(election, seen);
    const opened = new Set(seen?.opened || []);
    const plan = r.plan ? JSON.parse(r.plan) : null;
    // Where it is, or was: a site can move to another network after its votes are counted.
    const place = plan ? { chainId: plan.chainId, rollup: plan.rollup, l2Id: plan.l2Id } : null;
    const over = r.result ?? (OVER.includes(stage) ? seen : null);
    return {
      enabled: this.enabled,
      version: 2,
      stage,
      published: Boolean(r.electionId),
      practice: Number(place?.chainId ?? this.client?.chainId ?? 0) !== 1,
      believed: r.electionId ? r.believed ?? (this.client?.address === place?.rollup ? await this.client.isMock().catch(() => null) : null) : null,
      fixed: Boolean(r.plan),
      room: r.room,
      ceremony: r.ceremony ?? null,
      checkCode: r.ceremony ? ceremony.checkCode(r.ceremony) : null,
      threshold: r.threshold,
      minBallots: r.minBallots,
      guardians: r.guardians.map((g) => ({
        index: g.index,
        label: g.label,
        account: g.account ?? null,
        ...(this.hasKey(g) ? {} : { invited: Boolean(g.email), accepted: Boolean(g.userId) }),
        dealt: Boolean(r.deals?.[g.index]),
        signed: Boolean(r.signs?.[g.index]),
        committed: Boolean(r.signs?.[g.index]),
        sharesPosted: opened.has(g.index) || (over?.opened || []).includes(g.index),
      })),
      problem: r.problem ?? null,
      /** The start came before every guardian had signed: it cannot go to L1 any more. */
      late: Boolean(plan && !r.electionId && plan.start <= this.now()),
      rollSynced: r.roll?.entries.length ?? 0,
      schedule: r.schedule || {},
      roll: this.rollSummary(election),
      l1: r.electionId
        ? {
            ...place,
            electionId: r.electionId,
            status: STATUS[stage],
            startTime: plan.start,
            cutoffTime: plan.end,
            threshold: r.threshold,
            minBallots: r.minBallots,
            // Known to nobody but the operator while people vote, and not told before the result.
            ballotCount: over?.ballots ?? 0,
            questionSizes: JSON.parse(r.manifest).questions.map((q) => q.options.length),
          }
        : r.plan
          ? { ...place, electionId: null, status: 'keygen', startTime: plan.start, cutoffTime: plan.end, threshold: r.threshold }
          : null,
      result: over?.counts ? { counts: over.counts, resultHash: over.tx || null, tx: over.tx || null } : null,
      tooLate: r.tooLate ?? 0,
    };
  }

  /**
   * All that a voter's device needs to vote by itself. It asks Ethereum whether it is true, and
   * from then on talks to the operator, or to a relay in between, and not to this site's account
   * system: no cookie goes with a ballot.
   */
  async booth(electionId) {
    const { election, r } = this._published(electionId);
    const cfg = this.config?.rollup || {};
    return {
      version: 2,
      place: this.client.place,
      election: r.electionId,
      rpc: cfg.browserRpcs?.length ? cfg.browserRpcs : ['/l1'],
      operator: '/l2',
      relay: cfg.relay || null,
      ceremony: r.ceremony,
      startTime: Number(election.startTime),
      cutoffTime: Number(election.cutoffTime),
      stage: this._stage(election, await this._look(election)),
    };
  }

  // -------------------------------------------------------------- automation

  /** L2 /health. Never throws. */
  async l2Health() {
    return this.client ? this.client.l2Health() : { status: 'unconfigured', reason: null };
  }

  /** What keeps the operator from its work, in its own words; empty when nothing does. */
  async l2Troubles() {
    const said = await this.client?.l2Status().catch(() => null);
    return Object.entries(said?.troubles || {}).map(([what, why]) => this._text({ message: `${what}: ${why}` }));
  }

  /** Votes on L1 in which people vote, or soon will, or whose result is still to come. */
  _going() {
    return this.store.listElections().filter((e) => isV2(e) && e.rollup.electionId && !e.rollup.result && !e.cancelled && Number(e.startTime) - this.now() < 3600).length;
  }

  _text(err) {
    return redactL1RpcAuth(err.message, this.config?.rollup?.authToken || this.config?.l1RpcAuthToken || '');
  }

  /** Tells guardians that it is their turn, each time once. */
  async _remindOf(election) {
    const r = election.rollup;
    const stage = this._stage(election);
    const duty = { dealing: 'deal', signing: 'sign', opening: 'open' }[stage];
    if (!duty) return;
    const done = { deal: r.deals, sign: r.signs, open: Object.fromEntries((this.seen.get(election.id)?.opened || []).map((i) => [i, true])) }[duty] || {};
    const waiting = r.guardians.filter((g) => !done[g.index]).map((g) => g.index);
    await this.events?.emit(EVENTS.GUARDIAN_DUTY, { electionId: election.id, duty, waiting, done: r.guardians.length - waiting.length, needed: duty === 'open' ? r.threshold : r.guardians.length });
  }

  /** The background job, every few seconds. */
  async tick() {
    if (!this.enabled) return;
    await this.client.keepTime(this.awaited).catch((err) => this.log(`the test chain's clock: ${this._text(err)}`));
    await this.purse.share({ going: this._going() }).catch((err) => this.log(`the operator's account: ${this._text(err)}`));
    await this.remindGuardians().catch((err) => this.log(`guardian reminders: ${err.message}`));
    const awaited = [];
    for (const election of this.store.listElections()) {
      if (!isV2(election) || !election.rollup.plan || election.rollup.result) continue;
      try {
        await this._inTurn(election.id, () => this._step(election));
        if (!election.rollup.result) awaited.push(Number(election.startTime), Number(election.cutoffTime));
        await this.events?.emit(EVENTS.ROLLUP_TICK_OK, { electionId: election.id });
      } catch (err) {
        if (err.extra?.code === 'NOT_ON_THIS_CHAIN') {
          // Nothing will change that: say it once.
          if (!this.elsewhere.has(election.id)) this.log(`civic vote ${election.id}: ${err.message}`);
          this.elsewhere.add(election.id);
          continue;
        }
        this.log(`civic vote ${election.id}: ${this._text(err)}`);
        await this.events?.emit(EVENTS.ROLLUP_TICK_FAILED, { electionId: election.id, message: this._text(err) });
      }
    }
    this.awaited = awaited;
  }

  async _step(election) {
    const r = election.rollup;
    if (!r.electionId) {
      if (election.cancelled) return;
      if (this._stage(election) === 'creating') await this._create(election);
      else await this._remindOf(election);
      if (!r.electionId) return;
    }
    const seen = await this._look(election, 0);
    const stage = this._stage(election, seen);
    if (election.cancelled && seen.status === 'open' && seen.start > this.now()) return void (await this.client.cancelElection(r.electionId).catch(asHttp));
    // An operator that has lost its files gets the questions again, also while people vote.
    if (seen.operator && !seen.hasPapers && !OVER.includes(seen.status)) await this._handOver(election);
    if (seen.status === 'open' && seen.start > this.now()) {
      await this._sendRoll(election);
    } else if (!election.rollFrozen && seen.start <= this.now()) {
      // L1 takes no new voters now: nobody is approved here and then refused at the ballot.
      await this.store.freezeElection(election.id);
      election.rollAutoFrozenAt = election.frozenAt;
    }
    if (stage === 'opening') await this._remindOf(election);
    if (seen.tooLate > (r.tooLate ?? 0)) {
      r.tooLate = seen.tooLate;
      await this.store.persist();
      await this.events?.emit(EVENTS.BALLOTS_TOO_LATE, { electionId: election.id, count: seen.tooLate });
    }
    if (seen.last) {
      r.result = { status: stage, ballots: seen.ballots, counts: seen.counts, opened: seen.opened, tx: seen.tx, at: this.now() };
      await this.store.persist();
    }
    await this.events?.emit(EVENTS.ROLLUP_OBSERVED, { electionId: election.id, info: { status: STATUS[stage] } });
  }

  /** The operator gets the questions for the voters, and what it needs to add up the result. */
  async _handOver(election) {
    const r = election.rollup;
    const { manifest, deals } = this.papersOf(r);
    await this.client.putManifest(r.electionId, manifest).catch(asHttp);
    await this.client.putCeremony(r.electionId, { ceremony: r.ceremony, dealings: deals.map((d) => d.dealing) }).catch(asHttp);
  }

  /** Deadlines that the office has set. */
  remindGuardians(options = {}) {
    const phases = async (election) => {
      const stage = this._stage(election);
      const r = election.rollup;
      const opened = this.seen.get(election.id)?.opened || [];
      return (slot) => {
        if (stage === 'draft') return this.hasKey(slot) ? null : 'register';
        if (stage === 'dealing') return r.deals?.[slot.index] ? null : 'commit';
        if (stage === 'signing') return r.signs?.[slot.index] ? null : 'receive';
        if (stage === 'opening') return opened.includes(slot.index) ? null : 'decrypt';
        return null;
      };
    };
    return remindGuardians({ store: this.store, now: this.now(), only: isV2, phases, ...options });
  }

  // ---------------------------------------------------------------- the past

  /**
   * Drafts from before this site was on ZkVotingRollupV2. Their guardians make new keys. Their
   * voters are known and approved, but what stands on the new roll only their own device can
   * make: they confirm their registration once more, and need no officer for it.
   */
  async adoptDrafts() {
    if (!this.enabled) return [];
    const adopted = [];
    for (const election of this.store.listElections()) {
      if (electionTypeOf(election) !== ELECTION_TYPE_VOTE || isV2(election)) continue;
      if (election.rollup?.electionId || election.tally || election.cancelled || Number(election.cutoffTime) <= this.now()) continue;
      this.recordOf(election);
      const people = await this.store.askToRegisterAgain(election.id);
      adopted.push({ id: election.id, people });
      this.log(`civic vote ${election.id} is now for the new rollup; ${people} people are asked to register again`);
    }
    if (adopted.length) await this.store.persist();
    return adopted;
  }
}
