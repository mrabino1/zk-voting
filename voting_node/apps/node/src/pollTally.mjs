// NOT FOR PROFIT — civic public good, not a commercial product.
// Token-poll tally job. The HTTP route starts a job and returns at once; a
// background tick on the active writer tallies a closed poll by itself once its
// close block is finalized. RPC errors retry with backoff. Nothing is written
// until the final commit, so an interrupted job is safely started again.

import { randomUUID } from 'node:crypto';

import { HttpError } from './http.mjs';
import { canTally, normalizeExclusions, pollPhase, presentResult, resolveDueSnapshots, tallyPoll } from './polls.mjs';

export const SYSTEM_TALLY_ACTOR = Object.freeze({ id: 'auto-tally', role: 'system', system: true });

/** Job states. `running` from a previous process is restarted by the next tick. */
export const JOB_STATES = Object.freeze([
  'queued',
  'running',
  'waiting_finality',
  'retrying',
  'needs_review',
  'failed',
  'done',
]);

const RETRYABLE_CODES = new Set(['RPC_UNAVAILABLE', 'RPC_DISAGREEMENT']);

function fail(status, message, code) {
  throw new HttpError(status, message, { code });
}

function errorCode(err) {
  return String(err?.extra?.code || err?.code || 'INTERNAL').slice(0, 64);
}

/** What the job does after an error: wait, retry with backoff, stop for review, or stop. */
export function classifyTallyError(err) {
  const code = errorCode(err);
  if (code === 'CLOSE_NOT_FINAL') return 'waiting_finality';
  if (code === 'SNAPSHOT_MISMATCH' && err?.extra?.diagnostics) return 'needs_review';
  if (RETRYABLE_CODES.has(code)) return 'retrying';
  if (!(err instanceof HttpError)) return 'retrying';
  if (Number(err.status) >= 500) return 'retrying';
  return 'failed';
}

function isTransient(err) {
  return classifyTallyError(err) === 'retrying';
}

/**
 * Wrap a token source so each RPC call retries a few times on a transient error,
 * with a short backoff. A refusal (4xx) is passed through at once.
 */
export function retryingSource(source, { attempts = 3, baseMs = 250, onError } = {}) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return new Proxy(source, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return async function retried(...args) {
        let last;
        for (let i = 0; i < Math.max(1, attempts); i += 1) {
          try {
            return await value.apply(target, args);
          } catch (err) {
            last = err;
            if (typeof onError === 'function') onError(err);
            if (!isTransient(err) || i === attempts - 1) throw err;
            if (baseMs > 0) await sleep(baseMs * 2 ** i);
          }
        }
        throw last;
      };
    },
  });
}

/**
 * Our own errors are written for people. Anything else may quote an RPC address, which
 * carries the provider key, so only its name is kept. `detail` is for the operator.
 */
function jobError(err) {
  const ours = err instanceof HttpError;
  return {
    code: errorCode(err),
    message: ours ? String(err.message).slice(0, 300) : `internal error (${String(err?.name || 'Error').slice(0, 60)})`,
    ...(ours && err.detail ? { detail: String(err.detail).slice(0, 300) } : {}),
  };
}

function shownError(error, full) {
  if (!error) return null;
  return full ? error : { code: error.code, message: error.message };
}

/** Operator view. `full` adds diagnostics (voter addresses) and who started the job. */
export function jobView(job, { full = false } = {}) {
  if (!job) return null;
  const view = {
    id: job.id,
    pollId: job.pollId,
    state: job.state,
    phase: job.phase || null,
    processed: Number(job.processed || 0),
    total: Number(job.total || 0),
    attempts: Number(job.attempts || 0),
    rpc: job.rpc || 'default',
    rpcErrors: Number(job.rpcErrors || 0),
    trigger: job.trigger || 'manual',
    startedAt: job.startedAt || null,
    updatedAt: job.updatedAt || null,
    finishedAt: job.finishedAt || null,
    nextAttemptAt: job.nextAttemptAt ?? null,
    lastError: shownError(job.lastError, full),
    resultHash: job.resultHash || null,
    hasDiagnostics: Boolean(job.diagnostics),
  };
  if (full) {
    view.requestedBy = job.requestedBy || null;
    view.diagnostics = job.diagnostics || null;
    view.exclusions = job.exclusions || [];
  }
  return view;
}

export function createPollTallyService(deps, options = {}) {
  const config = deps.config;
  const opt = {
    // Can change in Site admin while this runs.
    get autoTally() {
      return options.autoTally ?? config.pollAutoTally !== false;
    },
    set autoTally(on) {
      options = { ...options, autoTally: on };
    },
    concurrency: Number(options.concurrency ?? config.pollTallyRpcConcurrency ?? 4) || 4,
    maxAttempts: Number(options.maxAttempts ?? config.pollTallyMaxAttempts ?? 8) || 8,
    backoffSeconds: Number(options.backoffSeconds ?? config.pollTallyBackoffSeconds ?? 30),
    maxBackoffSeconds: Number(options.maxBackoffSeconds ?? 900),
    finalityRecheckSeconds: Number(options.finalityRecheckSeconds ?? config.pollTallyTickSeconds ?? 60),
    rpcAttempts: Number(options.rpcAttempts ?? 3),
    rpcRetryMs: Number(options.rpcRetryMs ?? 250),
  };
  const running = new Map();
  const listeners = new Map();
  const nowSec = () => Number(config.nowFn());
  const iso = (sec) => new Date(sec * 1000).toISOString();

  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event)?.delete(fn);
  }

  /** Internal hook for notifications ("poll.tallied", "poll.tally_failed"). Never throws. */
  async function emit(event, payload) {
    for (const fn of [...(listeners.get(event) || [])]) {
      try {
        await fn(payload);
      } catch (err) {
        if (!config.quiet) console.warn(`[poll-tally] ${event} listener failed: ${err?.message || err}`);
      }
    }
    try {
      await deps.plugins?.emit?.(event, payload);
    } catch {
      /* plugin hooks never block a tally */
    }
  }

  function writable() {
    return config.writerActive !== false && deps.store?.writerActive !== false;
  }

  async function persistJob(pollId, job) {
    const poll = deps.store.getPoll(pollId);
    if (!poll) return;
    poll.tallyJob = { ...job };
    if (writable()) await deps.store.savePoll(poll);
  }

  function status(pollId) {
    const live = running.get(pollId);
    if (live) return live.job;
    return deps.store.getPoll(pollId)?.tallyJob || null;
  }

  function sourceFor(poll, rpc) {
    try {
      return deps.tokenRegistry.get(poll.tokenChainId, rpc && rpc !== 'default' ? { rpc } : {});
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
    }
  }

  async function execute(actor, poll, job) {
    const touch = () => {
      job.updatedAt = iso(nowSec());
    };
    let lastPhase = null;
    try {
      job.state = 'running';
      touch();
      await persistJob(poll.id, job);
      const source = retryingSource(sourceFor(poll, job.rpc), {
        attempts: opt.rpcAttempts,
        baseMs: opt.rpcRetryMs,
        onError: (err) => {
          if (isTransient(err)) job.rpcErrors = Number(job.rpcErrors || 0) + 1;
        },
      });
      const result = await tallyPoll(deps, actor, poll.id, {
        source,
        concurrency: opt.concurrency,
        rpc: job.rpc,
        exclude: job.exclusions || [],
        onProgress: ({ phase, processed, total }) => {
          job.phase = phase;
          job.processed = processed;
          job.total = total;
          touch();
          if (phase !== lastPhase) {
            lastPhase = phase;
            persistJob(poll.id, job).catch(() => {});
          }
        },
      });
      job.state = 'done';
      job.phase = 'done';
      job.finishedAt = iso(nowSec());
      job.nextAttemptAt = null;
      job.lastError = null;
      job.diagnostics = null;
      job.resultHash = result.resultHash || null;
      touch();
      await persistJob(poll.id, job);
      await emit('poll.tallied', {
        pollId: poll.id,
        title: poll.title,
        jurisdictionId: poll.jurisdictionId,
        resultHash: result.resultHash,
        outcome: result.outcome,
        trigger: job.trigger,
        excluded: (result.exclusions || []).length,
      });
      return result;
    } catch (err) {
      const next = classifyTallyError(err);
      const now = nowSec();
      job.lastError = jobError(err);
      job.diagnostics = err?.extra?.diagnostics || null;
      if (errorCode(err) === 'ALREADY_TALLIED') {
        job.state = 'done';
        job.nextAttemptAt = null;
      } else if (next === 'waiting_finality') {
        job.state = 'waiting_finality';
        job.nextAttemptAt = now + opt.finalityRecheckSeconds;
      } else if (next === 'retrying') {
        job.attempts = Number(job.attempts || 0) + 1;
        if (job.attempts >= opt.maxAttempts) {
          job.state = 'failed';
          job.nextAttemptAt = null;
        } else {
          job.state = 'retrying';
          const wait = Math.min(opt.backoffSeconds * 2 ** (job.attempts - 1), opt.maxBackoffSeconds);
          job.nextAttemptAt = now + wait;
        }
      } else {
        job.state = next;
        job.nextAttemptAt = null;
      }
      job.finishedAt = job.state === 'failed' || job.state === 'needs_review' ? iso(now) : null;
      touch();
      try {
        await persistJob(poll.id, job);
      } catch {
        /* the in-memory state still answers the status endpoint */
      }
      if (job.state === 'failed' || job.state === 'needs_review') {
        await emit('poll.tally_failed', {
          pollId: poll.id,
          title: poll.title,
          jurisdictionId: poll.jurisdictionId,
          state: job.state,
          error: shownError(job.lastError, false),
          mismatches: job.diagnostics?.mismatches?.length || 0,
        });
      }
      throw err;
    }
  }

  /**
   * Start (or join) the tally job for a poll. Returns the job at once; the
   * promise of the run is kept for `wait`.
   * opts: { trigger: 'manual'|'auto', rpc: 'default'|'primary'|'secondary', exclude: [{ voter, reason }] }
   */
  function start(actor, pollId, opts = {}) {
    const poll = deps.store.getPoll(pollId);
    if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
    if (!actor?.system && !canTally(actor, poll, deps.store)) fail(403, 'tally_operator required', 'FORBIDDEN');
    const now = nowSec();
    const phase = pollPhase(poll, now);
    const existing = running.get(poll.id);
    if (existing) return { job: existing.job, started: false };
    if (phase === 'TALLIED') {
      return { job: poll.tallyJob || null, started: false, result: presentResult(deps.store.getPollResult(poll.id), poll) };
    }
    if (phase !== 'CLOSED' && phase !== 'TALLYING') fail(409, 'poll is not closed', 'CLOSE_NOT_FINAL');
    const rpc = ['default', 'primary', 'secondary'].includes(opts.rpc) ? opts.rpc : 'default';
    const exclusions = normalizeExclusions(opts.exclude);
    if (exclusions.length) {
      if (opts.confirmExclusion !== true) {
        fail(400, 'set confirmExclusion: true; excluded ballots are published with the result', 'INVALID_CHOICES');
      }
      const known = new Set(
        (poll.tallyJob?.diagnostics?.mismatches || []).map((m) => String(m.voter).toLowerCase()),
      );
      for (const row of exclusions) {
        if (!known.has(row.voter.toLowerCase())) {
          fail(400, `${row.voter} is not in the last mismatch report; run the tally again first`, 'INVALID_CHOICES');
        }
      }
    }
    const previous = poll.tallyJob || {};
    const job = {
      id: randomUUID(),
      pollId: poll.id,
      state: 'queued',
      phase: null,
      processed: 0,
      total: deps.store.listPollBallots(poll.id).length,
      // Automatic retries keep counting attempts; an operator's click starts over.
      attempts: opts.trigger === 'auto' && previous.state !== 'done' ? Number(previous.attempts || 0) : 0,
      rpc,
      rpcErrors: 0,
      trigger: opts.trigger === 'auto' ? 'auto' : 'manual',
      requestedBy: actor?.id || null,
      startedAt: iso(now),
      updatedAt: iso(now),
      finishedAt: null,
      nextAttemptAt: null,
      lastError: null,
      diagnostics: null,
      exclusions,
      resultHash: null,
    };
    const entry = { job, promise: null };
    running.set(poll.id, entry);
    entry.promise = execute(actor, poll, job).finally(() => {
      running.delete(poll.id);
    });
    // The caller reads the job state; an unobserved failure is already recorded on it.
    entry.promise.catch(() => {});
    return { job, started: true };
  }

  /** Wait for the job on this poll (if any) and return its result, or throw its error. */
  async function wait(pollId) {
    const entry = running.get(pollId);
    if (!entry) return null;
    return entry.promise;
  }

  /** Resolves when no job is running (tests, shutdown). */
  async function idle() {
    while (running.size) {
      await Promise.allSettled([...running.values()].map((e) => e.promise));
    }
  }

  /** Background pass: tally every closed poll whose job is not stopped or backing off. */
  async function tick() {
    if (!config.pollsEnabled || !writable()) return [];
    // Announced polls fix their snapshot block once its time is final, even if nobody opens them.
    await resolveDueSnapshots(deps).catch((err) => {
      if (!config.quiet) console.warn(`[poll-snapshot] ${jobError(err).message}`);
    });
    if (!opt.autoTally) return [];
    const now = nowSec();
    const started = [];
    for (const poll of deps.store.listPolls()) {
      const phase = pollPhase(poll, now);
      if (phase !== 'CLOSED' && phase !== 'TALLYING') continue;
      if (running.has(poll.id)) continue;
      const job = poll.tallyJob;
      if (job && (job.state === 'failed' || job.state === 'needs_review')) continue;
      if (job?.nextAttemptAt != null && now < Number(job.nextAttemptAt)) continue;
      try {
        const out = start(SYSTEM_TALLY_ACTOR, poll.id, { trigger: 'auto', rpc: job?.rpc });
        if (out.started) started.push(poll.id);
      } catch (err) {
        if (!config.quiet) console.warn(`[poll-tally] ${poll.id}: ${jobError(err).message}`);
      }
    }
    return started;
  }

  function summary() {
    const counts = { running: 0, waiting_finality: 0, retrying: 0, needs_review: 0, failed: 0 };
    const now = nowSec();
    for (const poll of deps.store.listPolls()) {
      const phase = pollPhase(poll, now);
      if (phase !== 'CLOSED' && phase !== 'TALLYING') continue;
      const job = status(poll.id);
      const state = job?.state === 'queued' ? 'running' : job?.state;
      if (state && state in counts) counts[state] += 1;
    }
    return { autoTally: opt.autoTally, ...counts };
  }

  return { start, wait, idle, tick, status, summary, on, emit, options: opt };
}
