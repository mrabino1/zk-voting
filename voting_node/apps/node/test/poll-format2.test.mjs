// NOT FOR PROFIT — token polls, ballot format 2: several questions, approval and
// weighted (split) answers, and revoting before close.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { verifyPollBundle } from '../../../tools/auditor/verifyPoll.mjs';
import { canonicalPollParams, hashCanonical } from '../src/pollTypedData.mjs';
import { evaluateWeightedPoll, tallyWeightedByType } from '../src/weightedTally.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const OPTS = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B' },
  { id: 'c', label: 'C' },
];

async function schedule(fx, body) {
  const admin = await login(fx.api, 'admin');
  const created = await fx.api('POST', '/api/polls', {
    jar: admin.jar,
    body: { title: 'Format two', startTime: fx.clock.t - 10, cutoffTime: fx.clock.t + 400, ...body },
  });
  assert.equal(created.status, 201, created.text);
  const scheduled = await fx.api('POST', `/api/polls/${created.json.poll.id}/schedule`, {
    jar: admin.jar,
    body: { startNow: true },
  });
  assert.equal(scheduled.status, 200, scheduled.text);
  return { admin, poll: scheduled.json };
}

async function cast(fx, poll, account, answers, { issuedAt = fx.clock.t } = {}) {
  const typed = await fx.api('POST', `/api/polls/${poll.id}/typed-data`, {
    body: { address: account.address, answers, issuedAt },
  });
  if (typed.status !== 200) return typed;
  const msg = typed.json.typedData.message;
  const sig = await account.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollBallot',
    message: { ...msg, zkVotingChainId: BigInt(msg.zkVotingChainId), issuedAt: BigInt(msg.issuedAt) },
  });
  return fx.api('POST', `/api/polls/${poll.id}/ballots`, {
    body: { voter: account.address, answers, sig, issuedAt },
  });
}

async function closeTally(fx, poll, admin) {
  fx.chain.mine({ timestamp: BigInt(fx.clock.t + 400) });
  const close = await fx.chain.blockBeforeTimestamp(fx.clock.t + 400);
  fx.chain.finalizeThrough(close.number + 1n);
  fx.clock.t += 400;
  const tallied = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
  assert.equal(tallied.status, 200, tallied.text);
  return tallied.json;
}

describe('token poll ballot format 2', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('approval and weighted counting (unit)', () => {
    const ids = ['a', 'b', 'c', 'abstain'];
    const approval = tallyWeightedByType('approval', ids, [
      { choices: ['a', 'b'], weight: 10n },
      { choices: ['b'], weight: 5n },
      { choices: ['abstain'], weight: 7n },
    ]);
    assert.equal(approval.counts.a, 10n);
    assert.equal(approval.counts.b, 15n);
    assert.equal(approval.counts.abstain, 7n);
    assert.equal(approval.nonAbstain, 15n, 'approval voters, not approvals');
    assert.equal(approval.winner, 'b');

    const weighted = tallyWeightedByType('weighted', ids, [
      { choices: ['a', 'b'], shares: [1, 2], weight: 100n },
      { choices: ['c'], shares: [1], weight: 50n },
    ]);
    assert.equal(weighted.counts.a, 33n);
    assert.equal(weighted.counts.b, 66n);
    assert.equal(weighted.counts.c, 50n);
    assert.equal(weighted.roundingDust, 1n);

    const majority = evaluateWeightedPoll({
      pollType: 'weighted',
      optionIds: ids,
      ballots: [
        { choices: ['a', 'b'], shares: [3, 2], weight: 100n },
        { choices: ['c'], shares: [1], weight: 40n },
      ],
      totalSupply: 1000n,
      decisionRule: 'simple_majority',
    });
    assert.equal(majority.outcome, 'NO_MAJORITY', 'a split ballot gives no option a majority');
  });

  test('a legacy plurality poll keeps its params hash shape', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const { poll } = await schedule(fx, { pollType: 'plurality', options: OPTS.slice(0, 2) });
    assert.equal(poll.ballotFormat, 1);
    assert.equal(poll.allowRevote, false);
    const params = canonicalPollParams({ ...poll, options: poll.options });
    assert.equal('questions' in params, false);
    assert.equal('allowRevote' in params, false);
    assert.equal(hashCanonical(params), poll.pollParamsHash);
  });

  test('a multi-question poll: plurality, approval, weighted and ranked, tallied and audited', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const alice = freshAccount();
    const bob = freshAccount();
    const carol = freshAccount();
    fx.chain.mint(alice.address, 600n);
    fx.chain.mint(bob.address, 300n);
    fx.chain.mint(carol.address, 100n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await schedule(fx, {
      questions: [
        { id: 'budget', prompt: 'Adopt the budget?', pollType: 'plurality', options: ['Yes', 'No'] },
        { id: 'grants', prompt: 'Which grants?', pollType: 'approval', maxSelections: 2, options: OPTS },
        { id: 'split', prompt: 'Split the treasury', pollType: 'weighted', options: OPTS },
        { id: 'chair', prompt: 'Rank the chairs', pollType: 'ranked_irv', options: OPTS },
      ],
    });
    assert.equal(poll.ballotFormat, 2);
    assert.equal(poll.pollType, 'multi');
    assert.equal(poll.questions.length, 4);
    assert.equal(poll.questions[1].maxSelections, 2);
    assert.ok(poll.questions.every((q) => q.options.at(-1).id === 'abstain'));
    assert.equal(hashCanonical(canonicalPollParams(poll)), poll.pollParamsHash);

    // Every question needs an answer.
    const missing = await cast(fx, poll, alice, [{ questionId: 'budget', choices: ['o1'] }]);
    assert.equal(missing.status, 400);
    // Approval cap and abstain-alone rules.
    const tooMany = await cast(fx, poll, alice, [
      { questionId: 'budget', choices: ['o1'] },
      { questionId: 'grants', choices: ['a', 'b', 'c'] },
      { questionId: 'split', choices: ['a'] },
      { questionId: 'chair', choices: ['a'] },
    ]);
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.json.error, /at most 2/);
    const badAbstain = await cast(fx, poll, alice, [
      { questionId: 'budget', choices: ['o1', 'abstain'] },
      { questionId: 'grants', choices: ['a'] },
      { questionId: 'split', choices: ['a'] },
      { questionId: 'chair', choices: ['a'] },
    ]);
    assert.equal(badAbstain.status, 400);

    const ok1 = await cast(fx, poll, alice, [
      { questionId: 'budget', choices: ['o1'] },
      { questionId: 'grants', choices: ['a', 'b'] },
      { questionId: 'split', choices: ['a', 'b'], shares: [3, 1] },
      { questionId: 'chair', choices: ['a', 'b'] },
    ]);
    assert.equal(ok1.status, 201, ok1.text);
    const ok2 = await cast(fx, poll, bob, [
      { questionId: 'budget', choices: ['o2'] },
      { questionId: 'grants', choices: ['b'] },
      { questionId: 'split', choices: ['c'] },
      { questionId: 'chair', choices: ['b', 'a'] },
    ]);
    assert.equal(ok2.status, 201, ok2.text);
    const ok3 = await cast(fx, poll, carol, [
      { questionId: 'budget', choices: ['abstain'] },
      { questionId: 'grants', choices: ['abstain'] },
      { questionId: 'split', choices: ['abstain'] },
      { questionId: 'chair', choices: ['c'] },
    ]);
    assert.equal(ok3.status, 201, ok3.text);
    // A format-1 style choice list is refused on a format-2 poll.
    const flat = await fx.api('GET', `/api/polls/${poll.id}/typed-data?address=${alice.address}&choices=0`);
    assert.equal(flat.status, 400);

    const result = await closeTally(fx, poll, admin);
    assert.equal(result.ballotFormat, 2);
    assert.equal(result.outcome, 'DECIDED');
    assert.equal(result.participation, '1000');
    const byId = Object.fromEntries(result.questions.map((q) => [q.questionId, q]));
    assert.equal(byId.budget.counts.o1, '600');
    assert.equal(byId.budget.counts.o2, '300');
    assert.equal(byId.budget.counts.abstain, '100');
    assert.equal(byId.budget.winner, 'o1');
    assert.equal(byId.grants.decisionRule, 'approval');
    assert.equal(byId.grants.counts.a, '600');
    assert.equal(byId.grants.counts.b, '900');
    assert.equal(byId.grants.winner, 'b');
    assert.equal(byId.split.counts.a, '450');
    assert.equal(byId.split.counts.b, '150');
    assert.equal(byId.split.counts.c, '300');
    assert.equal(byId.split.winner, null, '450 of 900 is not a majority');
    assert.equal(byId.split.outcome, 'NO_MAJORITY');
    assert.equal(byId.chair.pollType, 'ranked_irv');
    assert.equal(byId.chair.winner, 'a', 'c is eliminated, then a holds 600 of 900');

    const pack = await fx.api('GET', `/api/polls/${poll.id}/artifacts`);
    assert.equal(pack.status, 200);
    const verdict = await verifyPollBundle(pack.json, { offline: true });
    assert.equal(verdict.ok, true, verdict.errors.join('; '));
    // Tampering with an answer breaks the audit.
    const bad = structuredClone(pack.json);
    bad.ballots[0].answers[0].choices = [bad.ballots[0].answers[0].choices[0] === 'o1' ? 'o2' : 'o1'];
    const failed = await verifyPollBundle(bad, { offline: true });
    assert.equal(failed.ok, false);

    const pdf = await fx.api('GET', `/api/polls/${poll.id}/outcome.pdf`);
    assert.equal(pdf.status, 200);
  });

  test('approval and weighted single-question polls use format 2', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const { poll } = await schedule(fx, { pollType: 'approval', options: OPTS });
    assert.equal(poll.ballotFormat, 2);
    assert.equal(poll.pollType, 'approval');
    assert.equal(poll.decisionRule, 'approval');
    assert.equal(poll.questions[0].maxSelections, 3);
    const bad = await fx.api('POST', '/api/polls', {
      jar: (await login(fx.api, 'admin')).jar,
      body: { title: 'x', pollType: 'condorcet', options: OPTS, startTime: fx.clock.t, cutoffTime: fx.clock.t + 10 },
    });
    assert.equal(bad.status, 400);
  });

  test('revoting: off by default; when on, the latest signed ballot counts', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const voter = freshAccount();
    fx.chain.mint(voter.address, 500n);
    fx.chain.mine({ timestamp: 1_700_000_050n });

    const fixed = await schedule(fx, { pollType: 'approval', options: OPTS });
    const first = await cast(fx, fixed.poll, voter, [{ questionId: 'q1', choices: ['a'] }]);
    assert.equal(first.status, 201, first.text);
    fx.clock.t += 5;
    const again = await cast(fx, fixed.poll, voter, [{ questionId: 'q1', choices: ['b'] }]);
    assert.equal(again.status, 409);
    assert.equal(again.json.code, 'ALREADY_VOTED');

    const { admin, poll } = await schedule(fx, { pollType: 'approval', options: OPTS, allowRevote: true });
    assert.equal(poll.allowRevote, true);
    assert.equal(canonicalPollParams(poll).allowRevote, true);
    const t0 = fx.clock.t;
    const v1 = await cast(fx, poll, voter, [{ questionId: 'q1', choices: ['a'] }], { issuedAt: t0 });
    assert.equal(v1.status, 201, v1.text);
    fx.clock.t += 5;
    const v2 = await cast(fx, poll, voter, [{ questionId: 'q1', choices: ['b', 'c'] }], { issuedAt: fx.clock.t });
    assert.equal(v2.status, 201, v2.text);
    // Replaying an older signature cannot undo the newer choice.
    const replay = await cast(fx, poll, voter, [{ questionId: 'q1', choices: ['a'] }], { issuedAt: t0 });
    assert.equal(replay.status, 409);
    assert.equal(replay.json.code, 'STALE_BALLOT');

    const rows = await fx.api('GET', `/api/polls/${poll.id}/ballots.json`);
    assert.equal(rows.json.ballots.length, 1);
    assert.equal(rows.json.ballots[0].revision, 1);
    assert.equal(rows.json.ballots[0].replaced.length, 1);
    assert.equal(rows.json.ballots[0].replaced[0].choices, undefined, 'a replaced choice is not kept');

    const result = await closeTally(fx, poll, admin);
    assert.equal(result.counts.a, '0');
    assert.equal(result.counts.b, '500');
    assert.equal(result.counts.c, '500');
    const pack = await fx.api('GET', `/api/polls/${poll.id}/artifacts`);
    const verdict = await verifyPollBundle(pack.json, { offline: true });
    assert.equal(verdict.ok, true, verdict.errors.join('; '));
  });
});
