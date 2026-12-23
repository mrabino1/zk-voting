// NOT FOR PROFIT — civic public good, not a commercial product.
// A small in-process event bus. Code that changes an election, a poll or the
// node's health emits one line here; subscribers (notifications, operator
// alerts) decide who hears about it. Emitting never throws and never blocks the
// caller on a slow subscriber: a failing subscriber is logged and skipped.
//
// Payloads never carry a ballot choice, a nullifier tied to a person, or a
// secret. They name records by id.

/** Event names. Emitters may also use any `area.verb` string. */
export const EVENTS = Object.freeze({
  // Civic elections (time-based ones come from src/lifecycle.mjs).
  ELECTION_OPENED: 'election.opened',
  ELECTION_CLOSING_SOON: 'election.closing_soon',
  ELECTION_CLOSED: 'election.closed',
  ELECTION_RESULTS: 'election.results_published',
  REGISTRATION_PENDING: 'registration.pending_digest',
  // It is some guardians' turn in a civic vote: { electionId, duty: deal | sign | open, waiting }.
  GUARDIAN_DUTY: 'guardian.duty',
  // Civic votes on the rollup (emitted by the services in src/rollup).
  ROLLUP_OBSERVED: 'rollup.observed',
  ROLLUP_THRESHOLD_NOT_MET: 'rollup.threshold_not_met',
  ROLLUP_TICK_OK: 'rollup.tick_ok',
  ROLLUP_TICK_FAILED: 'rollup.tick_failed',
  // Ballots that came in time and did not get to L1 in time: { electionId, count }.
  BALLOTS_TOO_LATE: 'rollup.ballots_too_late',
  // ERC-20 polls.
  POLL_SCHEDULED: 'poll.scheduled',
  POLL_OPENED: 'poll.opened',
  POLL_CLOSING_SOON: 'poll.closing_soon',
  POLL_CLOSED: 'poll.closed',
  POLL_TALLY_DUE: 'poll.tally_due',
  POLL_TALLIED: 'poll.tallied',
  POLL_TALLY_FAILED: 'poll.tally_failed',
  // Mail delivery.
  MAIL_SENT: 'mail.sent',
  MAIL_FAILED: 'mail.failed',
});

export function createEventBus({ log = () => {} } = {}) {
  const subscribers = new Map();

  function on(type, fn) {
    if (typeof fn !== 'function') throw new TypeError('subscriber must be a function');
    const key = String(type || '*');
    if (!subscribers.has(key)) subscribers.set(key, new Set());
    subscribers.get(key).add(fn);
    return () => subscribers.get(key)?.delete(fn);
  }

  /**
   * Run every subscriber for `type` (and `*`). Returns a promise that settles when all
   * have finished; callers may ignore it. It never rejects.
   */
  function emit(type, payload = {}) {
    const name = String(type || '');
    const fns = [...(subscribers.get(name) || []), ...(subscribers.get('*') || [])];
    if (!fns.length) return Promise.resolve();
    return Promise.all(
      fns.map((fn) =>
        Promise.resolve()
          .then(() => fn(payload, name))
          .catch((err) => {
            try {
              log(`event ${name}: ${err?.message || err}`);
            } catch {
              // a logger failure must not reach the emitter
            }
          }),
      ),
    ).then(() => undefined);
  }

  return { on, emit, EVENTS };
}
