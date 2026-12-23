// NOT FOR PROFIT — token poll administration: private drafts, cancel, archive,
// correction notices, start-in-the-past, optional jurisdiction, announced
// snapshots, and the audit trail.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { BOT_OPERATIONS } from '../src/botApiCatalog.mjs';
import { canonicalPollParams, hashCanonical } from '../src/pollTypedData.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const OPTIONS = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B' },
];

async function draft(fx, jar, extra = {}) {
  const created = await fx.api('POST', '/api/polls', {
    jar,
    body: {
      title: 'Lifecycle poll',
      pollType: 'plurality',
      options: OPTIONS,
      startTime: fx.clock.t + 60,
      cutoffTime: fx.clock.t + 600,
      ...extra,
    },
  });
  assert.equal(created.status, 201, created.text);
  return created.json.poll;
}

async function signAndCast(fx, poll, account, choices) {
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
  const signature = await account.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollBallot',
    message,
  });
  return fx.api('POST', `/api/polls/${poll.id}/ballots`, {
    body: { voter: account.address, choices, sig: signature, issuedAt: fx.clock.t },
  });
}

describe('token poll administration', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('drafts are private to the site owner, and only a draft can be deleted', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const admin = await login(fx.api, 'admin');
    const poll = await draft(fx, admin.jar, { jurisdictionId: 'demo' });
    assert.equal(poll.state, 'DRAFT');

    const anonList = await fx.api('GET', '/api/polls');
    assert.equal(anonList.json.polls.length, 0);
    const voter = await login(fx.api, 'voter1', 'voter');
    const padmin = await login(fx.api, 'padmin', 'platform_admin');
    for (const jar of [undefined, voter.jar, padmin.jar]) {
      assert.equal((await fx.api('GET', '/api/polls', { jar })).json.polls.length, 0);
      for (const suffix of ['', '/results', '/artifacts', '/ballots.json', `/weight?address=${freshAccount().address}`]) {
        const res = await fx.api('GET', `/api/polls/${poll.id}${suffix}`, { jar });
        assert.equal(res.status, 404, `${suffix} ${res.text}`);
      }
    }
    const ownList = await fx.api('GET', '/api/polls', { jar: admin.jar });
    assert.equal(ownList.json.polls.length, 1);
    assert.equal(ownList.json.polls[0].audit[0].action, 'create');
    assert.equal(ownList.json.polls[0].audit[0].actorHandle, 'admin');

    const denied = await fx.api('DELETE', `/api/polls/${poll.id}`, { jar: padmin.jar });
    assert.equal(denied.status, 403);
    const removed = await fx.api('DELETE', `/api/polls/${poll.id}`, { jar: admin.jar });
    assert.equal(removed.status, 200, removed.text);
    assert.equal((await fx.api('GET', `/api/polls/${poll.id}`, { jar: admin.jar })).status, 404);
    const audit = fx.store.data.siteAudit.filter((row) => row.scope === 'polls').map((row) => row.reason);
    assert.deepEqual(audit, ['poll.create', 'poll.delete_draft']);

    const second = await draft(fx, admin.jar);
    await fx.api('POST', `/api/polls/${second.id}/schedule`, { jar: admin.jar });
    const notDraft = await fx.api('DELETE', `/api/polls/${second.id}`, { jar: admin.jar });
    assert.equal(notDraft.status, 409);
    assert.equal(notDraft.json.code, 'POLL_NOT_DRAFT');
    const publicView = await fx.api('GET', `/api/polls/${second.id}`);
    assert.equal(publicView.status, 200);
    assert.equal(publicView.json.state, 'SCHEDULED');
    assert.equal(publicView.json.audit, undefined);
  });

  test('a past start is refused unless startNow is sent, and jurisdiction is optional', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const admin = await login(fx.api, 'admin');
    const poll = await draft(fx, admin.jar, { startTime: fx.clock.t - 100 });
    assert.equal(poll.jurisdictionId, null);
    const refused = await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'START_IN_PAST');
    const ok = await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.startTime, fx.clock.t);
    assert.equal(ok.json.state, 'OPEN');
    assert.equal(canonicalPollParams(ok.json).jurisdictionId, null);
    assert.equal(ok.json.audit.at(-1).action, 'schedule');
    assert.equal(ok.json.audit.at(-1).startNow, true);

    const late = await draft(fx, admin.jar, { startTime: fx.clock.t - 600, cutoffTime: fx.clock.t - 10 });
    const closed = await fx.api('POST', `/api/polls/${late.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
    assert.equal(closed.status, 409);
    assert.equal(closed.json.code, 'WINDOW_IN_PAST');

    const bad = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: { title: 'x', pollType: 'plurality', options: OPTIONS, startTime: fx.clock.t + 5, cutoffTime: fx.clock.t + 50, jurisdictionId: 'nope' },
    });
    assert.equal(bad.status, 400);
  });

  test('cancel needs a public reason, keeps ballots, and blocks the tally', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const admin = await login(fx.api, 'admin');
    const poll = await draft(fx, admin.jar, { startTime: fx.clock.t + 10, quorum: { mode: 'absolute', value: '5' }, passThresholdBps: 6000 });
    assert.deepEqual(poll.quorum, { mode: 'absolute', value: '5' });
    assert.equal(poll.passThresholdBps, 6000);
    await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar });
    fx.clock.t += 20;
    assert.equal((await signAndCast(fx, poll, voter, ['a'])).status, 201);

    const noReason = await fx.api('POST', `/api/polls/${poll.id}/cancel`, { jar: admin.jar, body: {} });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.json.code, 'REASON_REQUIRED');
    const padmin = await login(fx.api, 'padmin', 'platform_admin');
    assert.equal((await fx.api('POST', `/api/polls/${poll.id}/cancel`, { jar: padmin.jar, body: { reason: 'no' } })).status, 403);
    const cancelled = await fx.api('POST', `/api/polls/${poll.id}/cancel`, {
      jar: admin.jar,
      body: { reason: 'The proposal text had the wrong treasury address.' },
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.json.state, 'CANCELLED');
    assert.equal(cancelled.json.cancelled.fromState, 'OPEN');
    assert.equal(cancelled.json.audit.at(-1).ballotsKept, 1);

    const publicView = await fx.api('GET', `/api/polls/${poll.id}`);
    assert.equal(publicView.json.state, 'CANCELLED');
    assert.match(publicView.json.cancelled.reason, /treasury address/);
    assert.equal(fx.store.listPollBallots(poll.id).length, 1);
    const late = await signAndCast(fx, poll, freshAccount(), ['a']);
    assert.equal(late.status, 409);
    fx.clock.t += 1000;
    const tally = await login(fx.api, 'tally1', 'tally_operator');
    const refused = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: tally.jar });
    assert.equal(refused.status, 409);
    const status = Object.values(fx.explorer.chain.txs).find((tx) => tx.type === 'poll_status' && tx.payload.pollId === poll.id);
    assert.equal(status.payload.status, 'CANCELLED');
    assert.match(status.payload.reason, /treasury/);
    const again = await fx.api('POST', `/api/polls/${poll.id}/cancel`, { jar: admin.jar, body: { reason: 'again please' } });
    assert.equal(again.status, 409);

    const archived = await fx.api('POST', `/api/polls/${poll.id}/archive`, { jar: admin.jar, body: {} });
    assert.equal(archived.status, 200, archived.text);
    assert.equal(archived.json.archived, true);
  });

  test('archive hides a tallied poll from the default list, and a correction supersedes the result hash', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const admin = await login(fx.api, 'admin');
    const poll = await draft(fx, admin.jar, { startTime: fx.clock.t + 10, cutoffTime: fx.clock.t + 400 });
    await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar });
    const early = await fx.api('POST', `/api/polls/${poll.id}/archive`, { jar: admin.jar, body: {} });
    assert.equal(early.status, 409);
    fx.clock.t += 20;
    assert.equal((await signAndCast(fx, poll, voter, ['a'])).status, 201);
    fx.clock.t += 400;
    fx.chain.mine({ timestamp: BigInt(fx.clock.t) });
    const close = await fx.chain.blockBeforeTimestamp(fx.clock.t);
    fx.chain.finalizeThrough(close.number + 1n);
    const tally = await login(fx.api, 'tally1', 'tally_operator');
    const done = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: tally.jar });
    assert.equal(done.status, 200, done.text);
    const resultHash = done.json.resultHash;

    const noReason = await fx.api('POST', `/api/polls/${poll.id}/corrections`, { jar: admin.jar, body: {} });
    assert.equal(noReason.status, 400);
    const corrected = await fx.api('POST', `/api/polls/${poll.id}/corrections`, {
      jar: admin.jar,
      body: { reason: 'Option labels were swapped on the public page.', correctedOutcome: 'A is the option labelled Yes.' },
    });
    assert.equal(corrected.status, 201, corrected.text);
    const notice = corrected.json.corrections[0];
    assert.equal(notice.supersedes, resultHash);
    assert.match(notice.noticeHash, /^0x[0-9a-f]{64}$/);
    const results = await fx.api('GET', `/api/polls/${poll.id}/results`);
    assert.equal(results.json.resultHash, resultHash, 'the stored result is not edited');
    const row = Object.values(fx.explorer.chain.txs).find((tx) => tx.type === 'poll_correction');
    assert.equal(row.payload.supersedes, resultHash);

    const archived = await fx.api('POST', `/api/polls/${poll.id}/archive`, { jar: admin.jar, body: {} });
    assert.equal(archived.status, 200, archived.text);
    assert.equal((await fx.api('GET', '/api/polls')).json.polls.length, 0);
    const only = await fx.api('GET', '/api/polls?archived=only');
    assert.equal(only.json.polls.length, 1);
    assert.equal(only.json.polls[0].archived, true);
    const byId = await fx.api('GET', `/api/polls/${poll.id}`);
    assert.equal(byId.status, 200);
    assert.equal(byId.json.corrections.length, 1);
    const back = await fx.api('POST', `/api/polls/${poll.id}/archive`, { jar: admin.jar, body: { archived: false } });
    assert.equal(back.json.archived, false);
    assert.equal((await fx.api('GET', '/api/polls')).json.polls.length, 1);
    const actions = back.json.audit.map((entry) => entry.action);
    assert.deepEqual(actions, ['create', 'schedule', 'correction', 'archive', 'unarchive']);
  });

  test('erc20_votes can announce a future snapshot time, then resolve the block once finalized', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const holder = freshAccount();
    fx.chain.mint(holder.address, 700n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const admin = await login(fx.api, 'admin');
    const snapshotTime = fx.clock.t + 3600;
    const badOrder = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: {
        title: 'Announced',
        pollType: 'plurality',
        weightSource: 'erc20_votes',
        options: OPTIONS,
        snapshotTime,
        startTime: snapshotTime - 10,
        cutoffTime: snapshotTime + 7200,
      },
    });
    assert.equal(badOrder.status, 400);
    const holdTime = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: { title: 'x', pollType: 'plurality', options: OPTIONS, snapshotTime, startTime: snapshotTime + 60, cutoffTime: snapshotTime + 600 },
    });
    assert.equal(holdTime.status, 400);
    const poll = await draft(fx, admin.jar, {
      weightSource: 'erc20_votes',
      snapshotTime,
      startTime: snapshotTime + 1800,
      cutoffTime: snapshotTime + 7200,
    });
    const scheduled = await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar });
    assert.equal(scheduled.status, 200, scheduled.text);
    assert.equal(scheduled.json.state, 'ANNOUNCED');
    assert.equal(scheduled.json.snapshotBlock, null);
    assert.equal(scheduled.json.snapshotTime, snapshotTime);
    const announcedHash = scheduled.json.pollParamsHash;
    assert.equal(scheduled.json.announcedParamsHash, announcedHash);
    assert.equal(hashCanonical(canonicalPollParams(scheduled.json)), announcedHash);
    assert.equal(canonicalPollParams(scheduled.json).snapshotTime, snapshotTime);

    const weight = await fx.api('GET', `/api/polls/${poll.id}/weight?address=${holder.address}`);
    assert.equal(weight.json.state, 'ANNOUNCED');
    assert.equal(weight.json.currentBalance, '700');
    const typed = await fx.api('GET', `/api/polls/${poll.id}/typed-data?address=${holder.address}&choices=a`);
    assert.equal(typed.status, 409);

    // The holder delegates during the announcement window.
    fx.chain.delegate(holder.address, holder.address);
    fx.chain.mine({ timestamp: BigInt(snapshotTime - 5) });
    const tooEarly = await fx.api('POST', `/api/polls/${poll.id}/resolve-snapshot`, { jar: admin.jar });
    assert.equal(tooEarly.json.resolved, false);
    fx.clock.t = snapshotTime + 60;
    const notFinal = await fx.api('POST', `/api/polls/${poll.id}/resolve-snapshot`, { jar: admin.jar });
    assert.equal(notFinal.json.resolved, false);
    const after = fx.chain.mine({ timestamp: BigInt(snapshotTime + 12) });
    fx.chain.finalizeThrough(after.number);
    const resolved = await fx.api('POST', `/api/polls/${poll.id}/resolve-snapshot`, { jar: admin.jar });
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(resolved.json.resolved, true);
    const view = resolved.json.poll;
    assert.equal(view.state, 'SCHEDULED');
    assert.equal(view.snapshotBlock, Number(after.number) - 1);
    assert.equal(view.snapshotLeafCount, 1);
    assert.equal(view.announcedParamsHash, announcedHash);
    assert.notEqual(view.pollParamsHash, announcedHash);
    assert.equal(hashCanonical(canonicalPollParams(view)), view.pollParamsHash);
    assert.equal(view.audit.at(-1).action, 'snapshot_resolved');
    assert.equal(view.audit.at(-1).actorHandle, 'system');
    const frozen = await fx.api('PATCH', `/api/polls/${poll.id}`, { jar: admin.jar, body: { snapshotTime: snapshotTime + 5 } });
    assert.equal(frozen.status, 409);
  });

  test('the background poll tick resolves an announced snapshot nobody opens', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const holder = freshAccount();
    fx.chain.mint(holder.address, 500n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const admin = await login(fx.api, 'admin');
    const snapshotTime = fx.clock.t + 3600;
    const poll = await draft(fx, admin.jar, {
      weightSource: 'erc20_votes',
      snapshotTime,
      startTime: snapshotTime + 1800,
      cutoffTime: snapshotTime + 7200,
    });
    const scheduled = await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar });
    assert.equal(scheduled.json.state, 'ANNOUNCED');
    fx.chain.delegate(holder.address, holder.address);
    fx.clock.t = snapshotTime + 60;
    const after = fx.chain.mine({ timestamp: BigInt(snapshotTime + 12) });
    fx.chain.finalizeThrough(after.number);
    // No route is called: only the tick the server arms on the writer.
    await fx.pollTally.tick();
    const stored = fx.store.getPoll(poll.id);
    assert.equal(stored.snapshotBlock != null, true, 'the tick resolved the snapshot block');
  });

  test('the bot catalog lists every poll route and matches who may tally', () => {
    const want = [
      ['POST', '/api/polls'],
      ['PATCH', '/api/polls/:id'],
      ['DELETE', '/api/polls/:id'],
      ['POST', '/api/polls/:id/schedule'],
      ['POST', '/api/polls/:id/cancel'],
      ['POST', '/api/polls/:id/archive'],
      ['POST', '/api/polls/:id/corrections'],
      ['POST', '/api/polls/:id/resolve-snapshot'],
    ];
    for (const [method, path] of want) {
      const entry = BOT_OPERATIONS.find((row) => row.method === method && row.path === path);
      assert.ok(entry, `${method} ${path}`);
      assert.equal(entry.apiKey, false, `${method} ${path} refuses an API key`);
    }
    const tally = BOT_OPERATIONS.find((row) => row.method === 'POST' && row.path === '/api/polls/:id/tally');
    assert.equal(tally.minLevel, 'officer');
    assert.doesNotMatch(tally.summary, /any signed-in person/i);
  });
});
