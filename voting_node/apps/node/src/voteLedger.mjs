// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Who holds how much delegated voting power, replayed from the token's own events
// (DelegateChanged, DelegateVotesChanged). The same two events exist on OpenZeppelin
// ERC20Votes tokens and on the older Compound-style ones (COMP, UNI, ENS).
//
// A replay is only right when it starts at the token's deployment and no event is missing.
// Every power event says what the power was before it, so a gap shows: the ledger refuses
// to answer rather than leave a delegate out of a poll.
//
// The whole history is read once. After that only new blocks are read, so the delegate
// directory and a new poll cost a request or two instead of a scan of the chain.

import { decodeAbiParameters, getAddress, parseAbiParameters } from 'viem';

import { HttpError } from './http.mjs';

const ZERO = '0x0000000000000000000000000000000000000000';
/** Blocks read and folded at a time on the first scan, so memory stays small. */
const SEGMENT_BLOCKS = 250_000n;
/** Recent events kept unfolded, so a poll can still ask for a block a few days back (about a week). */
const KEEP_BLOCKS = 50_000n;

function topicToAddress(topic) {
  return getAddress(`0x${String(topic).slice(-40)}`);
}

/** Decode power and delegation logs into one list, in chain order. */
export function voteEventsFrom(powerLogs, changedLogs) {
  const events = [];
  for (const log of powerLogs || []) {
    if (!log.topics?.[1] || !log.data) continue;
    const [previous, next] = decodeAbiParameters(parseAbiParameters('uint256, uint256'), log.data);
    events.push({
      kind: 'power',
      block: BigInt(log.blockNumber),
      index: Number(log.logIndex ?? log.index ?? 0),
      delegate: topicToAddress(log.topics[1]),
      next,
      previous,
    });
  }
  for (const log of changedLogs || []) {
    if (!log.topics?.[1] || !log.topics?.[3]) continue;
    events.push({
      kind: 'delegate',
      block: BigInt(log.blockNumber),
      index: Number(log.logIndex ?? log.index ?? 0),
      delegator: topicToAddress(log.topics[1]),
      to: topicToAddress(log.topics[3]),
    });
  }
  events.sort((a, b) => {
    if (a.block !== b.block) return a.block < b.block ? -1 : 1;
    return a.index - b.index;
  });
  return events;
}

export function emptyVoteState() {
  return { power: new Map(), current: new Map() };
}

/** Apply events in order. A power event that does not follow from the last one means a log is missing. */
export function applyVoteEvents(state, events) {
  for (const event of events) {
    if (event.kind === 'power') {
      const key = event.delegate.toLowerCase();
      const before = state.power.get(key)?.weight ?? 0n;
      if (before !== event.previous) {
        throw new HttpError(
          503,
          `the token's vote logs are incomplete before block ${event.block}: check VOTING_TOKEN_START_BLOCK (the token's deployment block) and the RPC`,
          { code: 'VOTE_LOGS_INCOMPLETE' },
        );
      }
      if (event.next === 0n) state.power.delete(key);
      else state.power.set(key, { address: event.delegate, weight: event.next });
      continue;
    }
    const who = event.delegator.toLowerCase();
    const to = event.to.toLowerCase();
    if (to === ZERO) state.current.delete(who);
    else state.current.set(who, to);
  }
  return state;
}

/** Delegates with power, sorted by address: [{ address, weight, delegators }]. */
export function voteRows(state) {
  const delegators = new Map();
  for (const to of state.current.values()) delegators.set(to, (delegators.get(to) || 0) + 1);
  const rows = [];
  for (const [key, row] of state.power) {
    if (row.weight <= 0n) continue;
    rows.push({ address: row.address, weight: row.weight.toString(), delegators: delegators.get(key) || 0 });
  }
  rows.sort((a, b) => {
    const x = a.address.toLowerCase();
    const y = b.address.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return rows;
}

/**
 * One token's ledger over one RPC. `fetchLogs(from, to)` answers { power, changed } raw logs
 * for a block range. Ask only for finalized blocks: what was read is not read again.
 */
export function createVoteLedger({ fetchLogs, startBlock, segmentBlocks = SEGMENT_BLOCKS, keepBlocks = KEEP_BLOCKS }) {
  const start = BigInt(startBlock);
  let base;
  let head;
  let tail;
  let queue = Promise.resolve();

  function reset() {
    base = { block: start - 1n, state: emptyVoteState() };
    head = start - 1n;
    tail = [];
  }
  reset();

  async function eventsIn(from, to) {
    const { power, changed } = await fetchLogs(from, to);
    return voteEventsFrom(power, changed);
  }

  /** Fold events that are old enough into the base state. */
  function compact() {
    const until = head - keepBlocks;
    if (until <= base.block) return;
    const cut = tail.findIndex((event) => event.block > until);
    const old = cut === -1 ? tail : tail.slice(0, cut);
    applyVoteEvents(base.state, old);
    tail = cut === -1 ? [] : tail.slice(cut);
    base = { block: until, state: base.state };
  }

  async function advance(target) {
    while (head < target) {
      const from = head + 1n;
      const to = from + segmentBlocks - 1n < target ? from + segmentBlocks - 1n : target;
      const events = await eventsIn(from, to);
      for (const event of events) tail.push(event);
      head = to;
      compact();
    }
  }

  async function rowsAt(block) {
    const target = BigInt(block);
    if (target < start) return [];
    if (target < base.block) {
      // An old block, asked for by hand. Rare enough to replay on its own.
      const state = emptyVoteState();
      for (let from = start; from <= target; from += segmentBlocks) {
        const to = from + segmentBlocks - 1n < target ? from + segmentBlocks - 1n : target;
        applyVoteEvents(state, await eventsIn(from, to));
      }
      return voteRows(state);
    }
    await advance(target);
    const state = { power: new Map(base.state.power), current: new Map(base.state.current) };
    applyVoteEvents(
      state,
      tail.filter((event) => event.block <= target),
    );
    return voteRows(state);
  }

  return {
    /** Delegates with power at the end of `block`. Requests run one after another. */
    rowsAt(block) {
      const run = queue
        .then(() => rowsAt(block))
        .catch((err) => {
          // A page may have been cut short: read everything again next time.
          if (err?.extra?.code === 'VOTE_LOGS_INCOMPLETE') reset();
          throw err;
        });
      queue = run.catch(() => {});
      return run;
    },
    get scannedTo() {
      return head;
    },
  };
}
