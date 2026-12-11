// NOT FOR PROFIT — civic public good, not a commercial product.
// What a tally operator sees while a token poll runs: ballot count, last ballot
// time, TOKEN_RPC health and agreement, finality lag, time to close, and the
// tally job. Counts and block numbers only; never RPC URLs or choices.

import { HttpError } from './http.mjs';
import { jobView } from './pollTally.mjs';
import { canTally, pollPhase } from './polls.mjs';

async function rpcHealth(deps, chainId, { timeoutMs = 5000 } = {}) {
  const registry = deps.tokenRegistry;
  if (!registry || chainId == null) return { status: 'unconfigured', agreement: 'unconfigured', endpoints: [] };
  if (typeof registry.health !== 'function') return { status: 'unknown', agreement: 'unknown', endpoints: [] };
  try {
    return await registry.health(chainId, { timeoutMs });
  } catch (err) {
    return {
      status: 'unreachable',
      agreement: 'unknown',
      endpoints: [],
      error: String(err?.extra?.code || 'RPC_UNAVAILABLE').slice(0, 64),
    };
  }
}

/** Poll section of /health and the super-admin diagnostics. Null when polls are off. */
export async function pollsHealth(deps, { timeoutMs = 3000 } = {}) {
  const config = deps.config;
  if (!config.pollsEnabled) return null;
  const chainId = config.votingToken?.chainId ?? null;
  const rpc = config.votingToken?.configured
    ? await rpcHealth(deps, chainId, { timeoutMs })
    : { status: 'unconfigured', agreement: 'unconfigured', endpoints: [] };
  const now = config.nowFn();
  let open = 0;
  let closedUntallied = 0;
  for (const poll of deps.store?.listPolls?.() || []) {
    const phase = pollPhase(poll, now);
    if (phase === 'OPEN') open += 1;
    if (phase === 'CLOSED' || phase === 'TALLYING') closedUntallied += 1;
  }
  return {
    ready: Boolean(config.pollsReady),
    chainId,
    rpc: {
      status: rpc.status,
      agreement: rpc.agreement,
      checkedAt: rpc.checkedAt || null,
      endpoints: (rpc.endpoints || []).map((e) => ({
        name: e.name,
        ok: e.ok,
        latestBlock: e.latestBlock,
        finalizedBlock: e.finalizedBlock,
        lagBlocks: e.lagBlocks,
        error: e.error,
      })),
    },
    openPolls: open,
    closedAwaitingTally: closedUntallied,
    tallyJobs: deps.pollTally?.summary?.() || null,
  };
}

/** Operator monitoring panel for one poll. Tally operators and platform admins only. */
export async function pollMonitorView(deps, id, user) {
  const poll = deps.store.getPoll(id);
  if (!poll) throw new HttpError(404, 'poll not found', { code: 'NOT_FOUND' });
  if (!canTally(user, poll, deps.store)) throw new HttpError(403, 'tally_operator required', { code: 'FORBIDDEN' });
  const now = deps.config.nowFn();
  const ballots = deps.store.listPollBallots(poll.id);
  let last = null;
  for (const b of ballots) if (last == null || Number(b.acceptedAt) > last) last = Number(b.acceptedAt);
  const rpc = await rpcHealth(deps, poll.tokenChainId);
  const job = deps.pollTally?.status?.(poll.id) || poll.tallyJob || null;
  const phase = pollPhase(poll, now);
  return {
    nfp: true,
    binding: false,
    pollId: poll.id,
    title: poll.title,
    state: phase,
    now,
    startTime: poll.startTime,
    cutoffTime: poll.cutoffTime,
    secondsToClose: phase === 'OPEN' || phase === 'SCHEDULED' ? Math.max(0, Number(poll.cutoffTime) - now) : 0,
    ballots: {
      count: ballots.length,
      lastBallotAt: last,
    },
    rpc,
    closeBlock: poll.closeBlock ?? null,
    autoTally: deps.pollTally?.options?.autoTally ?? false,
    tally: jobView(job, { full: true }),
  };
}
