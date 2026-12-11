// NOT FOR PROFIT — token-poll tally job: 202 + progress, bounded RPC concurrency,
// automatic tally on the writer, retry through an RPC outage, checkpoint-mismatch
// diagnostics, explicit exclusions, the operator monitor and /health.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { verifyPollBundle } from '../../../tools/auditor/verifyPoll.mjs';
import { HttpError } from '../src/http.mjs';
import { classifyTallyError, retryingSource } from '../src/pollTally.mjs';
import { configDiag } from '../src/superAdmin/diagnostics.mjs';
import { createMemoryTokenChain, createTokenRegistry } from '../src/tokenSource.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const OPTIONS = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B' },
];

async function openPoll(fx, { weightSource } = {}) {
  const admin = await login(fx.api, 'admin');
  const created = await fx.api('POST', '/api/polls', {
    jar: admin.jar,
    body: {
      title: 'Job poll',
      pollType: 'plurality',
      options: OPTIONS,
      startTime: fx.clock.t - 10,
      cutoffTime: fx.clock.t + 400,
      jurisdictionId: 'demo',
      ...(weightSource ? { weightSource } : {}),
    },
  });
  assert.equal(created.status, 201, created.text);
  const scheduled = await fx.api('POST', `/api/polls/${created.json.poll.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
  assert.equal(scheduled.status, 200, scheduled.text);
  return { admin, poll: scheduled.json };
}

async function cast(fx, poll, account, choices) {
  const typed = await fx.api(
    'GET',
    `/api/polls/${poll.id}/typed-data?address=${account.address}&choices=${choices.join(',')}&issuedAt=${fx.clock.t}`,
  );
  assert.equal(typed.status, 200, typed.text);
  const message = {
    ...typed.json.typedData.message,
    zkVotingChainId: BigInt(typed.json.typedData.message.zkVotingChainId),
    issuedAt: BigInt(typed.json.typedData.message.issuedAt),
  };
  const sig = await account.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollBallot',
    message,
  });
  const res = await fx.api('POST', `/api/polls/${poll.id}/ballots`, {
    body: { voter: account.address, choices, sig, issuedAt: fx.clock.t },
  });
  assert.equal(res.status, 201, res.text);
  return res;
}

/** Move past the cutoff and finalize the close block (balance_hold). */
function closeAndFinalize(fx, { finalize = true } = {}) {
  fx.chain.mine({ timestamp: BigInt(fx.clock.t + 400) });
  fx.clock.t += 400;
  if (finalize) {
    const last = fx.chain.mine({ timestamp: BigInt(fx.clock.t + 1) });
    fx.chain.finalizeThrough(last.number);
  }
}

/** Wrap a source: `down` fails every call, `failNext` fails that many calls, `delayMs` slows each call. */
function flaky(chain, state) {
  return new Proxy(chain, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || ['mint', 'transfer', 'mine', 'finalizeThrough', 'delegate'].includes(prop)) {
        return value;
      }
      return async (...args) => {
        state.calls = (state.calls || 0) + 1;
        if (state.down) throw new HttpError(503, 'token RPC unavailable', { code: 'RPC_UNAVAILABLE' });
        if (state.failNext > 0) {
          state.failNext -= 1;
          throw new Error('socket hang up');
        }
        if (state.delayMs) {
          state.inFlight = (state.inFlight || 0) + 1;
          state.maxInFlight = Math.max(state.maxInFlight || 0, state.inFlight);
          await new Promise((r) => setTimeout(r, state.delayMs));
          state.inFlight -= 1;
        }
        if (state.lie && prop === 'getPastVotes') return state.lie(args, await value.apply(target, args));
        return value.apply(target, args);
      };
    },
  });
}

describe('token poll tally job', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('POST answers 202 with a job id; progress is visible; RPC calls are bounded', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const voters = [freshAccount(), freshAccount(), freshAccount(), freshAccount()];
    for (const v of voters) fx.chain.mint(v.address, 100n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    for (const v of voters) await cast(fx, poll, v, [0]);
    closeAndFinalize(fx);
    const state = { delayMs: 15 };
    fx.registry.inject(fx.chain.chainId, flaky(fx.chain, state));
    fx.pollTally.options.concurrency = 2;

    const accepted = await fx.api('POST', `/api/polls/${poll.id}/tally`, { jar: admin.jar, body: {} });
    assert.equal(accepted.status, 202, accepted.text);
    assert.ok(accepted.json.jobId);
    assert.equal(accepted.json.statusUrl, `/api/polls/${poll.id}/tally`);
    assert.equal(accepted.json.job.total, 4);
    const again = await fx.api('POST', `/api/polls/${poll.id}/tally`, { jar: admin.jar, body: {} });
    assert.equal(again.status, 202);
    assert.equal(again.json.jobId, accepted.json.jobId, 'a second click joins the running job');

    const during = await fx.api('GET', `/api/polls/${poll.id}/tally`, { jar: admin.jar });
    assert.equal(during.status, 200);
    assert.ok(['queued', 'running'].includes(during.json.job.state), during.text);
    assert.equal(during.json.job.total, 4);

    await fx.pollTally.idle();
    assert.ok(state.maxInFlight <= 2, `max in flight ${state.maxInFlight}`);
    assert.ok(state.maxInFlight >= 2, 'ballots are processed in parallel');
    const finished = await fx.api('GET', `/api/polls/${poll.id}/tally`);
    assert.equal(finished.json.state, 'TALLIED');
    assert.equal(finished.json.job.state, 'done');
    assert.equal(finished.json.job.processed, 4);
    assert.equal(finished.json.job.phase, 'done');
    assert.equal(finished.json.job.diagnostics, undefined, 'the public view has no operator detail');
    const results = await fx.api('GET', `/api/polls/${poll.id}/results`);
    assert.equal(results.json.official, true);
    assert.equal(results.json.counts.a, '400');
    assert.equal(finished.json.job.resultHash, results.json.resultHash);
  });

  test('an RPC outage retries with backoff and the next tick finishes the tally', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const a = freshAccount();
    fx.chain.mint(a.address, 70n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    await cast(fx, poll, a, [1]);
    closeAndFinalize(fx);
    const state = { down: true };
    fx.registry.inject(fx.chain.chainId, flaky(fx.chain, state));
    fx.pollTally.options.rpcRetryMs = 0;
    const events = [];
    fx.pollTally.on('poll.tallied', (e) => events.push(['tallied', e]));
    fx.pollTally.on('poll.tally_failed', (e) => events.push(['failed', e]));

    const accepted = await fx.api('POST', `/api/polls/${poll.id}/tally`, { jar: admin.jar, body: {} });
    assert.equal(accepted.status, 202);
    await fx.pollTally.idle();
    let job = (await fx.api('GET', `/api/polls/${poll.id}/tally`, { jar: admin.jar })).json.job;
    assert.equal(job.state, 'retrying');
    assert.equal(job.attempts, 1);
    assert.equal(job.lastError.code, 'RPC_UNAVAILABLE');
    assert.ok(job.rpcErrors >= 3, 'each RPC call was retried before the job gave up this round');
    assert.equal(job.nextAttemptAt, fx.clock.t + 30);
    // Nothing was written: the ballot is untouched, so the job can simply run again.
    assert.equal(fx.store.listPollBallots(poll.id)[0].finalWeight, null);
    assert.equal(fx.store.getPollResult(poll.id), null);

    assert.deepEqual(await fx.pollTally.tick(), [], 'no retry before the backoff ends');
    fx.clock.t += 31;
    state.down = false;
    state.failNext = 2; // a short blip is absorbed inside the job
    assert.deepEqual(await fx.pollTally.tick(), [poll.id]);
    await fx.pollTally.idle();
    job = (await fx.api('GET', `/api/polls/${poll.id}/tally`, { jar: admin.jar })).json.job;
    assert.equal(job.state, 'done', JSON.stringify(job));
    assert.equal(job.trigger, 'auto');
    assert.equal(events.length, 1);
    assert.equal(events[0][0], 'tallied');
    assert.equal(events[0][1].pollId, poll.id);
    assert.equal(fx.store.getPollResult(poll.id).counts.b, '70');
    assert.equal(fx.store.getPollResult(poll.id).tallyBy, 'auto-tally');
  });

  test('repeated outages stop as failed, raise poll.tally_failed, and need an operator', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const a = freshAccount();
    fx.chain.mint(a.address, 5n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    await cast(fx, poll, a, [0]);
    closeAndFinalize(fx);
    const state = { down: true };
    fx.registry.inject(fx.chain.chainId, flaky(fx.chain, state));
    Object.assign(fx.pollTally.options, { rpcRetryMs: 0, maxAttempts: 2 });
    const failed = [];
    fx.pollTally.on('poll.tally_failed', (e) => failed.push(e));
    await fx.pollTally.tick();
    await fx.pollTally.idle();
    fx.clock.t += 31;
    await fx.pollTally.tick();
    await fx.pollTally.idle();
    const job = fx.pollTally.status(poll.id);
    assert.equal(job.state, 'failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].state, 'failed');
    fx.clock.t += 3600;
    assert.deepEqual(await fx.pollTally.tick(), [], 'a failed job waits for an operator');
    state.down = false;
    const manual = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar, body: {} });
    assert.equal(manual.status, 200, manual.text);
    assert.equal(manual.json.official, true);
  });

  test('the background tick waits for a finalized close block, then tallies by itself', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const a = freshAccount();
    fx.chain.mint(a.address, 9n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx);
    await cast(fx, poll, a, [0]);
    assert.deepEqual(await fx.pollTally.tick(), [], 'an open poll is not tallied');
    closeAndFinalize(fx, { finalize: false });
    assert.deepEqual(await fx.pollTally.tick(), [poll.id]);
    await fx.pollTally.idle();
    assert.equal(fx.pollTally.status(poll.id).state, 'waiting_finality');
    assert.equal(fx.pollTally.status(poll.id).attempts, 0, 'waiting for finality is not a failure');
    const last = fx.chain.mine({ timestamp: BigInt(fx.clock.t + 2) });
    fx.chain.finalizeThrough(last.number);
    fx.clock.t += 61;
    assert.deepEqual(await fx.pollTally.tick(), [poll.id]);
    await fx.pollTally.idle();
    assert.equal(fx.pollTally.status(poll.id).state, 'done');
    assert.equal(fx.store.getPoll(poll.id).resultHash, fx.store.getPollResult(poll.id).resultHash);

    fx.pollTally.options.autoTally = false;
    assert.deepEqual(await fx.pollTally.tick(), []);
  });

  test('a standby node never runs the automatic tally', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const a = freshAccount();
    fx.chain.mint(a.address, 9n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx);
    await cast(fx, poll, a, [0]);
    closeAndFinalize(fx);
    fx.config.writerActive = false;
    assert.deepEqual(await fx.pollTally.tick(), []);
    fx.config.writerActive = true;
    assert.deepEqual(await fx.pollTally.tick(), [poll.id]);
  });

  test('error classification and the per-call retry wrapper', async () => {
    assert.equal(classifyTallyError(new HttpError(409, 'x', { code: 'CLOSE_NOT_FINAL' })), 'waiting_finality');
    assert.equal(classifyTallyError(new HttpError(503, 'x', { code: 'RPC_UNAVAILABLE' })), 'retrying');
    assert.equal(classifyTallyError(new HttpError(409, 'x', { code: 'RPC_DISAGREEMENT' })), 'retrying');
    assert.equal(classifyTallyError(new Error('ECONNRESET')), 'retrying');
    assert.equal(
      classifyTallyError(new HttpError(409, 'x', { code: 'SNAPSHOT_MISMATCH', diagnostics: { mismatches: [] } })),
      'needs_review',
    );
    assert.equal(classifyTallyError(new HttpError(409, 'x', { code: 'SNAPSHOT_REORG' })), 'failed');
    let n = 0;
    const src = retryingSource({ async read() { n += 1; if (n < 3) throw new Error('blip'); return 'ok'; } }, { baseMs: 0 });
    assert.equal(await src.read(), 'ok');
    let refused = 0;
    const strict = retryingSource({ async read() { refused += 1; throw new HttpError(400, 'no', { code: 'TOKEN_UNSUPPORTED' }); } }, { baseMs: 0 });
    await assert.rejects(strict.read(), /no/);
    assert.equal(refused, 1, 'a refusal is not retried');
  });
});

describe('erc20_votes checkpoint mismatch', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  async function snapshotPoll() {
    const fx = await startPollNode();
    const d1 = freshAccount();
    const d2 = freshAccount();
    fx.chain.mint(d1.address, 1000n);
    fx.chain.mint(d2.address, 300n);
    fx.chain.delegate(d1.address, d1.address);
    fx.chain.delegate(d2.address, d2.address);
    const snap = fx.chain.mine({ timestamp: 1_700_000_050n });
    fx.chain.finalizeThrough(snap.number);
    const { admin, poll } = await openPoll(fx, { weightSource: 'erc20_votes' });
    await cast(fx, poll, d1, [0]);
    await cast(fx, poll, d2, [1]);
    fx.clock.t += 500;
    const close = fx.chain.mine({ timestamp: BigInt(fx.clock.t - 1), finalized: true });
    fx.chain.finalizeThrough(close.number);
    // The primary RPC now replays a different checkpoint for d1.
    const state = {
      lie: ([, addr], real) => (addr.toLowerCase() === d1.address.toLowerCase() ? real + 1n : real),
    };
    fx.registry.inject(fx.chain.chainId, flaky(fx.chain, state));
    const tallyUser = await login(fx.api, 'tally-op', 'tally_operator');
    return { fx, admin, poll, d1, d2, tallyUser };
  }

  test('every mismatch is reported to the operator, and a retry on the second RPC can finish', async () => {
    const { fx, poll, d1, tallyUser } = await snapshotPoll();
    stops.push(() => fx.stop());
    const res = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: tallyUser.jar, body: {} });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.json.code, 'SNAPSHOT_MISMATCH');
    assert.equal(res.json.diagnostics.checked, 2);
    assert.equal(res.json.diagnostics.mismatches.length, 1);
    const row = res.json.diagnostics.mismatches[0];
    assert.equal(row.voter, d1.address);
    assert.equal(row.expectedWeight, '1000');
    assert.equal(row.replayedWeight, '1001');
    assert.equal(row.checkpointOk, false);

    const operator = await fx.api('GET', `/api/polls/${poll.id}/tally`, { jar: tallyUser.jar });
    assert.equal(operator.json.job.state, 'needs_review');
    assert.equal(operator.json.job.diagnostics.mismatches[0].voter, d1.address);
    const anon = await fx.api('GET', `/api/polls/${poll.id}/tally`);
    assert.equal(anon.json.job.state, 'needs_review');
    assert.equal(anon.json.job.hasDiagnostics, true);
    assert.equal(anon.json.job.diagnostics, undefined);
    assert.deepEqual(await fx.pollTally.tick(), [], 'a mismatch is never retried or skipped silently');
    assert.equal(fx.store.getPollResult(poll.id), null);

    const noSecond = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, {
      jar: tallyUser.jar,
      body: { rpc: 'secondary' },
    });
    assert.equal(noSecond.status, 409, noSecond.text);
    assert.match(noSecond.json.error, /TOKEN_RPC_31337_2 is not set/);

    fx.registry.inject(fx.chain.chainId, fx.chain, { rpc: 'secondary' });
    const retried = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, {
      jar: tallyUser.jar,
      body: { rpc: 'secondary' },
    });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.json.tallyRpc, 'secondary');
    assert.equal(retried.json.counts.a, '1000');
    assert.equal(retried.json.exclusions, undefined);
    const pack = await fx.api('GET', `/api/polls/${poll.id}/artifacts`);
    const offline = await verifyPollBundle(pack.json, { offline: true });
    assert.equal(offline.ok, true, offline.errors.join('; '));
  });

  test('exclusion is an explicit, recorded, public decision', async () => {
    const { fx, poll, d1, d2, tallyUser } = await snapshotPoll();
    stops.push(() => fx.stop());
    const first = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: tallyUser.jar, body: {} });
    assert.equal(first.status, 409);
    const exclude = [{ voter: d1.address, reason: 'Primary and archive RPC disagree on the checkpoint; see ticket 12.' }];
    const unconfirmed = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: tallyUser.jar, body: { exclude } });
    assert.equal(unconfirmed.status, 400);
    assert.match(unconfirmed.json.error, /confirmExclusion/);
    const noReason = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, {
      jar: tallyUser.jar,
      body: { exclude: [{ voter: d1.address }], confirmExclusion: true },
    });
    assert.equal(noReason.status, 400);
    const wrongVoter = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, {
      jar: tallyUser.jar,
      body: { exclude: [{ voter: d2.address, reason: 'x' }], confirmExclusion: true },
    });
    assert.equal(wrongVoter.status, 400);
    assert.match(wrongVoter.json.error, /not in the last mismatch report/);

    const done = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, {
      jar: tallyUser.jar,
      body: { exclude, confirmExclusion: true },
    });
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json.exclusions.length, 1);
    assert.equal(done.json.exclusions[0].voter, d1.address);
    assert.equal(done.json.exclusions[0].expectedWeight, '1000');
    assert.equal(done.json.exclusions[0].replayedWeight, '1001');
    assert.equal(done.json.exclusions[0].reason, exclude[0].reason);
    assert.ok(done.json.flags.includes('BALLOTS_EXCLUDED'));
    assert.ok(done.json.exclusionDecision.decidedAt);
    assert.equal(done.json.participation, '300');
    const results = await fx.api('GET', `/api/polls/${poll.id}/results`);
    assert.equal(results.json.exclusions[0].voter, d1.address);
    const pack = await fx.api('GET', `/api/polls/${poll.id}/artifacts`);
    const row = pack.json.ballots.find((b) => b.voter === d1.address);
    assert.equal(row.status, 'excluded_checkpoint_mismatch');
    const offline = await verifyPollBundle(pack.json, { offline: true });
    assert.equal(offline.ok, true, offline.errors.join('; '));
    assert.equal(offline.summary.exclusions, 1);
    const hidden = structuredClone(pack.json);
    delete hidden.result.exclusions;
    const bad = await verifyPollBundle(hidden, { offline: true });
    assert.equal(bad.ok, false, 'an exclusion that is not published fails the audit');
    const pdf = await fx.api('GET', `/api/polls/${poll.id}/outcome.pdf`);
    assert.equal(pdf.status, 200);
  });
});

describe('operator monitor and poll health', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('monitor shows ballots, RPC health, time to close and the tally job; /health has poll RPC health', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const a = freshAccount();
    fx.chain.mint(a.address, 9n);
    const first = fx.chain.mine({ timestamp: 1_700_000_050n });
    fx.chain.finalizeThrough(first.number);
    fx.chain.mine({ timestamp: 1_700_000_062n });
    const { admin, poll } = await openPoll(fx);
    await cast(fx, poll, a, [0]);
    const mon = await fx.api('GET', `/api/polls/${poll.id}/monitor`, { jar: admin.jar });
    assert.equal(mon.status, 200, mon.text);
    assert.equal(mon.json.state, 'OPEN');
    assert.equal(mon.json.ballots.count, 1);
    assert.equal(mon.json.ballots.lastBallotAt, fx.clock.t);
    assert.equal(mon.json.secondsToClose, 400);
    assert.equal(mon.json.rpc.status, 'ok');
    assert.equal(mon.json.rpc.agreement, 'single');
    assert.equal(mon.json.rpc.endpoints[0].name, 'TOKEN_RPC_31337');
    assert.ok(mon.json.rpc.endpoints[0].lagBlocks >= 1);
    assert.equal(mon.json.tally, null);
    assert.equal(mon.json.autoTally, true);
    const voter = await login(fx.api, 'someone', 'voter');
    assert.equal((await fx.api('GET', `/api/polls/${poll.id}/monitor`, { jar: voter.jar })).status, 403);
    assert.equal((await fx.api('GET', `/api/polls/${poll.id}/monitor`)).status, 401);

    const health = await fx.api('GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.polls.rpc.status, 'ok');
    assert.equal(health.json.polls.openPolls, 1);
    assert.equal(health.json.polls.tallyJobs.autoTally, true);
    assert.equal(/https?:\/\//.test(JSON.stringify(health.json.polls)), false, 'no RPC URL is shown');
  });

  test('registry health compares TOKEN_RPC_1 and TOKEN_RPC_1_2 and names an endpoint that is down', async () => {
    const left = createMemoryTokenChain({ chainId: 1 });
    const right = createMemoryTokenChain({ chainId: 1 });
    for (const chain of [left, right]) {
      const b = chain.mine({ timestamp: 1_700_000_000n });
      chain.finalizeThrough(b.number);
    }
    const registry = createTokenRegistry({ tokenRpcs: {} });
    registry.inject(1, left, { rpc: 'primary' });
    registry.inject(1, right, { rpc: 'secondary' });
    const agree = await registry.health(1, { maxAgeMs: 0 });
    assert.equal(agree.agreement, 'agree');
    assert.equal(agree.status, 'ok');
    assert.deepEqual(agree.endpoints.map((e) => e.name), ['TOKEN_RPC_1', 'TOKEN_RPC_1_2']);

    const other = createMemoryTokenChain({ chainId: 1 });
    const ob = other.mine({ timestamp: 1_700_000_005n });
    other.finalizeThrough(ob.number);
    registry.inject(1, other, { rpc: 'secondary' });
    const split = await registry.health(1, { maxAgeMs: 0 });
    assert.equal(split.agreement, 'disagree');
    assert.equal(split.status, 'degraded');

    registry.inject(1, flaky(right, { down: true }), { rpc: 'secondary' });
    const down = await registry.health(1, { maxAgeMs: 0 });
    assert.equal(down.status, 'degraded');
    assert.equal(down.endpoints[1].ok, false);
    assert.equal(down.endpoints[1].error, 'RPC_UNAVAILABLE');

    const diag = configDiag({
      config: { tokenRpcs: { 1: { primary: 'https://rpc.example/key', secondary: '' } }, pollAutoTally: true },
    });
    assert.deepEqual(diag.tokenRpcSet, { TOKEN_RPC_1: true, TOKEN_RPC_1_2: false });
    assert.equal(JSON.stringify(diag).includes('rpc.example'), false);
  });
});
