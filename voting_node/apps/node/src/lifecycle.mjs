// NOT FOR PROFIT — civic public good, not a commercial product.
// Lifecycle notices. Elections and polls open and close by the clock, so a
// periodic scan turns "it is now past the start time" into one event, once.
// Every event goes on the bus (src/events.mjs); the subscribers here turn
// events into notices for the people who need them:
//
//   voters on the roll      civic vote opened, closing soon, closed, results
//   clerks / staff          closed, results, guardian reminders (escalating)
//   registrars / clerks     pending registration requests (one digest a day)
//   guardians               key ceremony open, decryption shares needed
//   super admin, tally ops  ERC-20 poll scheduled … tallied, tally due, tally failed
//
// A ledger (store.data.notifyState.ledger) records which event already went
// out, so a restart, a second scan or a second tick never repeats one. The
// first scan on a node only records what is already true, so upgrading a node
// does not mail everyone about last year's elections.

import { voteResultsSealed } from './electionType.mjs';
import { EVENTS } from './events.mjs';
import {
  electionAdmins,
  electionVoterIds,
  formatWhen,
  jurisdictionOfficers,
  superAdmins,
  tallyOperators,
} from './notify.mjs';
import { pollPhase } from './polls.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
/** Reminder stages after a duty first comes due: now, +24 h, +72 h. Stage 2 is urgent. */
export const REMINDER_STAGES = Object.freeze([0, DAY, 3 * DAY]);
/** Which text (`notify.<key>Title` and `Body`) tells of which duty. */
const DUTY_TEXT = Object.freeze({ commit: 'guardianCommit', decrypt: 'guardianDecrypt', deal: 'guardianDeal', sign: 'guardianSign', open: 'guardianDecrypt' });
const LEDGER_TTL_SECONDS = 180 * DAY;
const STALE_SECONDS = 14 * DAY;

export function createLifecycle({ store, config = {}, events, notifier, nowFn = () => Math.floor(Date.now() / 1000) }) {
  const closingSoonSeconds = Math.max(HOUR, Number(config.notifyClosingSoonHours ?? 24) * HOUR);
  const registrationDigestSeconds = Math.max(HOUR, Number(config.notifyRegistrationDigestHours ?? 24) * HOUR);
  let quiet = false;
  let dirty = false;

  function ledger() {
    if (!store.data.notifyState || typeof store.data.notifyState !== 'object') store.data.notifyState = {};
    const s = store.data.notifyState;
    if (!s.ledger || typeof s.ledger !== 'object') s.ledger = {};
    return s.ledger;
  }

  /** True the first time `key` is seen; records it. */
  function once(key, now = nowFn()) {
    const l = ledger();
    if (l[key]) return false;
    l[key] = now;
    dirty = true;
    return true;
  }

  function firstSeen(key, now) {
    const l = ledger();
    if (!l[key]) {
      l[key] = now;
      dirty = true;
    }
    return Number(l[key]);
  }

  function writable() {
    return store.writerActive !== false;
  }

  async function send(args) {
    if (quiet) return null;
    return notifier.notify(args);
  }

  // --------------------------------------------------------- civic elections

  function electionLive(election) {
    if (!election || election.is_deleted) return false;
    // A rollup vote is live only once it is on L1.
    if (election.rollup && !election.rollup.electionId) return false;
    return Number.isFinite(Number(election.startTime)) && Number.isFinite(Number(election.cutoffTime));
  }

  async function electionEvent(type, election, extra = {}) {
    const vars = { title: election.title, cutoff: formatWhen(election.cutoffTime), start: formatWhen(election.startTime), ...extra };
    const link = election.shortCode ? `/e/${election.shortCode}` : '/';
    const voters = electionVoterIds(store, election.id);
    const admins = electionAdmins(store, election).map((u) => u.id);
    const base = { vars, electionId: election.id };
    if (type === EVENTS.ELECTION_OPENED) {
      await send({ ...base, userIds: voters, key: 'electionOpened', category: 'voting', link });
    } else if (type === EVENTS.ELECTION_CLOSING_SOON) {
      await send({ ...base, userIds: voters, key: 'electionClosingSoon', category: 'voting', link });
    } else if (type === EVENTS.ELECTION_CLOSED) {
      await send({ ...base, userIds: voters, key: 'electionClosed', category: 'voting', link });
      await send({ ...base, userIds: admins, key: 'electionClosed', category: 'duties', link: '/back-office#tally' });
    } else if (type === EVENTS.ELECTION_RESULTS) {
      await send({ ...base, userIds: [...new Set([...voters, ...admins])], key: 'electionResults', category: 'voting', link });
    }
  }

  async function scanElections(now) {
    for (const election of store.listElections()) {
      if (!electionLive(election)) continue;
      const start = Number(election.startTime);
      const cutoff = Number(election.cutoffTime);
      const id = election.id;
      if (now - cutoff > STALE_SECONDS) {
        // Long over: record silently so nothing old is announced later.
        for (const k of ['opened', 'closing', 'closed']) once(`e:${id}:${k}`, now);
        if (election.tally) once(`e:${id}:results`, now);
        continue;
      }
      if (now >= start && now < cutoff && once(`e:${id}:opened`, now)) {
        await events.emit(EVENTS.ELECTION_OPENED, { electionId: id });
      }
      if (now >= start && now < cutoff && cutoff - now <= closingSoonSeconds && once(`e:${id}:closing`, now)) {
        await events.emit(EVENTS.ELECTION_CLOSING_SOON, { electionId: id });
      }
      if (now >= cutoff) {
        // Never announce "opened" after the close.
        once(`e:${id}:opened`, now);
        once(`e:${id}:closing`, now);
        if (once(`e:${id}:closed`, now)) await events.emit(EVENTS.ELECTION_CLOSED, { electionId: id });
      }
      if (election.tally && !voteResultsSealed(election, now) && once(`e:${id}:results`, now)) {
        await events.emit(EVENTS.ELECTION_RESULTS, { electionId: id });
      }
    }
  }

  async function scanRegistrationRequests(now) {
    const byElection = new Map();
    for (const req of store.data.registrationRequests || []) {
      if (!req || req.is_deleted || req.status !== 'pending') continue;
      const id = String(req.electionId);
      if (!byElection.has(id)) byElection.set(id, []);
      byElection.get(id).push(req);
    }
    const l = ledger();
    for (const [electionId, pending] of byElection) {
      const election = store.getElection(electionId);
      if (!election || election.is_deleted) continue;
      const key = `reg:${electionId}`;
      const last = Number(l[key] || 0);
      if (now - last < registrationDigestSeconds) continue;
      // Only when something arrived since the last digest.
      const newest = Math.max(...pending.map((r) => Math.floor(Date.parse(r.requestedAt || 0) / 1000) || 0));
      if (last && newest <= last) continue;
      l[key] = now;
      await events.emit(EVENTS.REGISTRATION_PENDING, { electionId, count: pending.length });
    }
  }

  // ---------------------------------------------------------------- polls

  function pollPeople(poll) {
    return [...new Set([...superAdmins(store), ...tallyOperators(store, poll.jurisdictionId)].map((u) => u.id))];
  }

  async function pollEvent(type, poll, extra = {}) {
    const vars = { title: poll.title, cutoff: formatWhen(poll.cutoffTime), start: formatWhen(poll.startTime), ...extra };
    const key = {
      [EVENTS.POLL_SCHEDULED]: 'pollScheduled',
      [EVENTS.POLL_OPENED]: 'pollOpened',
      [EVENTS.POLL_CLOSING_SOON]: 'pollClosingSoon',
      [EVENTS.POLL_CLOSED]: 'pollClosed',
      [EVENTS.POLL_TALLY_DUE]: 'pollTallyDue',
      [EVENTS.POLL_TALLIED]: 'pollTallied',
      [EVENTS.POLL_TALLY_FAILED]: 'pollTallyFailed',
    }[type];
    if (!key) return;
    await send({
      userIds: pollPeople(poll),
      key,
      vars,
      category: 'duties',
      link: '/admin',
      urgent: Boolean(extra.urgent),
      titleKey: extra.titleKey || null,
    });
  }

  async function scanPolls(now) {
    for (const poll of store.listPolls()) {
      if (!poll || poll.is_deleted) continue;
      const phase = pollPhase(poll, now);
      const id = poll.id;
      if (phase === 'DRAFT') continue;
      if (phase === 'TALLIED') {
        for (const k of ['scheduled', 'opened', 'closing', 'closed']) once(`p:${id}:${k}`, now);
        if (once(`p:${id}:tallied`, now)) await events.emit(EVENTS.POLL_TALLIED, { pollId: id });
        continue;
      }
      if (now - Number(poll.cutoffTime) > STALE_SECONDS && phase === 'CLOSED') {
        for (const k of ['scheduled', 'opened', 'closing', 'closed']) once(`p:${id}:${k}`, now);
      }
      if (phase === 'SCHEDULED' && once(`p:${id}:scheduled`, now)) await events.emit(EVENTS.POLL_SCHEDULED, { pollId: id });
      if (phase === 'OPEN') {
        once(`p:${id}:scheduled`, now);
        if (once(`p:${id}:opened`, now)) await events.emit(EVENTS.POLL_OPENED, { pollId: id });
        if (Number(poll.cutoffTime) - now <= closingSoonSeconds && once(`p:${id}:closing`, now)) {
          await events.emit(EVENTS.POLL_CLOSING_SOON, { pollId: id });
        }
      }
      if (phase === 'CLOSED' || phase === 'TALLYING') {
        for (const k of ['scheduled', 'opened', 'closing']) once(`p:${id}:${k}`, now);
        if (once(`p:${id}:closed`, now)) await events.emit(EVENTS.POLL_CLOSED, { pollId: id });
        const due = firstSeen(`p:${id}:due`, now);
        for (let stage = 0; stage < REMINDER_STAGES.length; stage += 1) {
          if (now - due >= REMINDER_STAGES[stage] && once(`p:${id}:due:${stage}`, now)) {
            await events.emit(EVENTS.POLL_TALLY_DUE, { pollId: id, stage });
          }
        }
      }
    }
  }

  // ------------------------------------------------------------- guardians

  function guardianContacts(election, only) {
    const userIds = [];
    const emails = [];
    for (const g of election.rollup?.guardians || []) {
      if (only && !only.includes(g.index)) continue;
      if (g.userId) userIds.push(g.userId);
      else if (g.contactEmail || g.email) emails.push(g.contactEmail || g.email);
    }
    return { userIds, emails };
  }

  /**
   * Escalating reminders for a guardian duty: stage 0 to the guardians, stage 1 adds
   * the election's clerks and staff, stage 2 adds the super admin and is urgent.
   * `only`: the seats that have not done it yet. `round` is another one when the same duty
   * comes again, because the office has changed the vote.
   */
  async function guardianDuty(election, duty, now, { only = null, round = '', ...extra } = {}) {
    const name = `g:${election.id}:${duty}${round ? `:${round}` : ''}`;
    const due = firstSeen(name, now);
    for (let stage = 0; stage < REMINDER_STAGES.length; stage += 1) {
      if (now - due < REMINDER_STAGES[stage]) break;
      if (!once(`${name}:${stage}`, now)) continue;
      const { userIds, emails } = guardianContacts(election, only);
      const officers = [];
      if (stage >= 1) officers.push(...electionAdmins(store, election).map((u) => u.id));
      if (stage >= 2) officers.push(...superAdmins(store).map((u) => u.id));
      const about = {
        key: DUTY_TEXT[duty],
        vars: { title: election.title, ...extra },
        category: 'duties',
        electionId: election.id,
        urgent: stage >= 2,
        titleKey: stage === 0 ? null : stage === 1 ? 'notify.reminderTitle' : 'notify.urgentTitle',
      };
      await send({ ...about, userIds, emails, link: `/guardian/${encodeURIComponent(election.id)}` });
      const others = officers.filter((id) => !userIds.includes(id));
      if (others.length) await send({ ...about, userIds: others, link: '/back-office#tally' });
    }
  }

  // ------------------------------------------------------------ subscribers

  events.on(EVENTS.ELECTION_OPENED, ({ electionId }) => withElection(electionId, (e) => electionEvent(EVENTS.ELECTION_OPENED, e)));
  events.on(EVENTS.ELECTION_CLOSING_SOON, ({ electionId }) =>
    withElection(electionId, (e) => electionEvent(EVENTS.ELECTION_CLOSING_SOON, e)),
  );
  events.on(EVENTS.ELECTION_CLOSED, ({ electionId }) => withElection(electionId, (e) => electionEvent(EVENTS.ELECTION_CLOSED, e)));
  events.on(EVENTS.ELECTION_RESULTS, ({ electionId }) => withElection(electionId, (e) => electionEvent(EVENTS.ELECTION_RESULTS, e)));
  events.on(EVENTS.REGISTRATION_PENDING, ({ electionId, count }) =>
    withElection(electionId, (election) =>
      send({
        userIds: jurisdictionOfficers(store, election.jurisdictionId, ['registrar', 'clerk']).map((u) => u.id),
        key: 'registrationDigest',
        vars: { title: election.title, count },
        category: 'duties',
        electionId: election.id,
        link: '/back-office#registrar',
      }),
    ),
  );
  for (const type of [
    EVENTS.POLL_SCHEDULED,
    EVENTS.POLL_OPENED,
    EVENTS.POLL_CLOSING_SOON,
    EVENTS.POLL_CLOSED,
    EVENTS.POLL_TALLIED,
  ]) {
    events.on(type, ({ pollId }) => withPoll(pollId, (poll) => pollEvent(type, poll)));
  }
  events.on(EVENTS.POLL_TALLY_DUE, ({ pollId, stage = 0 }) =>
    withPoll(pollId, (poll) =>
      pollEvent(EVENTS.POLL_TALLY_DUE, poll, {
        urgent: stage >= 2,
        titleKey: stage === 0 ? null : stage === 1 ? 'notify.reminderTitle' : 'notify.urgentTitle',
      }),
    ),
  );
  // A failed tally attempt. Routine refusals (not closed yet, close block not final,
  // not allowed) are not failures; anything else is, at most once an hour per poll.
  events.on(EVENTS.POLL_TALLY_FAILED, ({ pollId, error }) => {
    const code = String(error?.extra?.code || error?.code || '');
    const status = Number(error?.status || error?.statusCode || 500);
    if (['CLOSE_NOT_FINAL', 'FORBIDDEN', 'NOT_FOUND', 'POLL_NOT_OPEN'].includes(code) || status === 401 || status === 403 || status === 404) {
      return null;
    }
    const now = nowFn();
    if (!once(`p:${pollId}:failed:${Math.floor(now / HOUR)}`, now)) return null;
    const reason = String(error?.message || 'error').slice(0, 200);
    return withPoll(pollId, (poll) => pollEvent(EVENTS.POLL_TALLY_FAILED, poll, { reason, urgent: true }));
  });
  // The rollup tick reads each published vote's L1 status every few seconds.
  events.on(EVENTS.ROLLUP_OBSERVED, ({ electionId, info }) =>
    withElection(electionId, async (election) => {
      const now = nowFn();
      if (info?.status === 'keygen') await guardianDuty(election, 'commit', now);
      if (info?.status === 'finalized' && once(`e:${election.id}:results`, now)) {
        await events.emit(EVENTS.ELECTION_RESULTS, { electionId: election.id });
      }
      await persistIfDirty();
    }),
  );
  events.on(EVENTS.GUARDIAN_DUTY, ({ electionId, duty, waiting, done, needed }) =>
    withElection(electionId, async (election) => {
      const round = duty === 'open' ? '' : String(election.rollup?.ceremony || '').slice(2, 10);
      await guardianDuty(election, duty, nowFn(), { only: waiting, round, posted: done, done, threshold: needed, needed, count: needed });
      await persistIfDirty();
    }),
  );
  events.on(EVENTS.ROLLUP_THRESHOLD_NOT_MET, ({ electionId, posted, threshold }) =>
    withElection(electionId, async (election) => {
      await guardianDuty(election, 'decrypt', nowFn(), { posted: posted ?? '?', threshold: threshold ?? '?' });
      await persistIfDirty();
    }),
  );

  /** The tick runs every few seconds: write only when the ledger changed. */
  async function persistIfDirty() {
    if (!dirty || !writable()) return;
    dirty = false;
    await store.persist();
  }

  async function withElection(id, fn) {
    const election = store.getElection(id);
    if (!election || election.is_deleted) return null;
    return fn(election);
  }

  async function withPoll(id, fn) {
    const poll = store.getPoll ? store.getPoll(id) : null;
    if (!poll) return null;
    return fn(poll);
  }

  function pruneLedger(now) {
    const l = ledger();
    for (const [key, at] of Object.entries(l)) if (now - Number(at) > LEDGER_TTL_SECONDS) delete l[key];
  }

  /** One pass over elections, registration requests and polls. */
  async function scan(now = nowFn()) {
    if (!writable()) return;
    const state = store.data.notifyState || (store.data.notifyState = {});
    // First scan on this node: record what is already true without notifying.
    quiet = !state.lifecycleStartedAt;
    try {
      await scanElections(now);
      await scanRegistrationRequests(now);
      await scanPolls(now);
    } finally {
      quiet = false;
    }
    state.lifecycleStartedAt = state.lifecycleStartedAt || now;
    pruneLedger(now);
    dirty = false;
    await store.persist();
  }

  return { scan, once, ledger, guardianDuty };
}

