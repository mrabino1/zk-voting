// NOT FOR PROFIT — civic public good, not a commercial product.
// The browser half of a civic vote on the rollup (public/rollup-vote.js): what it sends must
// verify exactly as the L2 operator checks it, and a blank ballot is never a vote for option 0.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as bc from '../public/ballot-crypto.js';
import {
  describeRollupReceipt,
  encryptRollupBallot,
  fetchRollupReceipt,
  isRollupVote,
  loadBallotContext,
  rollupBallotProblems,
  rollupChoices,
  rollupQuestionSizes,
} from '../public/rollup-vote.js';

const rollup = '0x00000000000000000000000000000000000000aa';
const context = bc.toJSONSafe({
  electionId: 7,
  chainId: 31337,
  rollup,
  jointKey: bc.mulBase(12345n),
  optionCount: 3,
  questionSizes: [3],
  questions: [{ id: 'q', prompt: 'Where?', options: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }, { id: 'c', label: 'East' }] }],
  status: 'scheduled',
});
const two = {
  ...context,
  optionCount: 5,
  questionSizes: [3, 2],
  questions: [
    context.questions[0],
    { id: 'p', prompt: 'Pool?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }] },
  ],
};

test('only a vote published on the rollup takes the rollup path', () => {
  assert.equal(isRollupVote({ chainMode: 'rollup', rollupElectionId: '7' }), true);
  assert.equal(isRollupVote({ chainMode: 'node', rollupElectionId: null }), false);
  assert.equal(isRollupVote({ chainMode: 'rollup' }), false);
});

test('the choice is the option position; blank, unknown or several options are refused', () => {
  assert.deepEqual(rollupChoices([{ questionId: 'q', optionId: 'b' }], context), [1]);
  assert.deepEqual(rollupChoices([{ questionId: 'q', optionIds: ['c'] }], context), [2]);
  assert.throws(() => rollupChoices([{ questionId: 'q' }], context), /Choose an answer first/);
  assert.throws(() => rollupChoices([{ questionId: 'q', optionId: 'z' }], context), /not on this ballot/);
  assert.throws(() => rollupChoices([{ questionId: 'q', optionIds: ['a', 'b'] }], context), /Choose one answer/);
  assert.throws(() => rollupChoices([], context), /Answer every question/);
});

test('several questions: one choice each, matched by question id, none skipped', () => {
  assert.deepEqual(rollupChoices([{ questionId: 'p', optionId: 'n' }, { questionId: 'q', optionId: 'c' }], two), [2, 1]);
  assert.deepEqual(rollupChoices([{ optionId: 'a' }, { optionId: 'y' }], two), [0, 0], 'by position without ids');
  assert.throws(() => rollupChoices([{ questionId: 'q', optionId: 'a' }], two), /Answer every question/);
  assert.throws(() => rollupChoices([{ questionId: 'q', optionId: 'a' }, { questionId: 'p' }], two), /question 2/);
  assert.throws(() => rollupChoices([{ questionId: 'q', optionId: 'a' }, { questionId: 'p', optionId: 'a' }], two), /not on this ballot, in question 2/);
  assert.throws(() => rollupChoices([{ optionId: 'a' }, { optionId: 'y' }], { ...two, questionSizes: [2, 3] }), /not the ones on Ethereum/);
});

test('ballot shape rules: 1–4 choose-one questions, 2+ options each, at most 8 options', () => {
  const q = (n, extra = {}) => ({ type: 'SINGLE_CHOICE', options: Array.from({ length: n }, (_, i) => ({ id: `o${i}` })), ...extra });
  assert.deepEqual(rollupBallotProblems([q(3)]), []);
  assert.deepEqual(rollupBallotProblems([{ type: 'YES_NO' }]), []);
  assert.deepEqual(rollupQuestionSizes([q(3), q(2), { type: 'YES_NO' }]), [3, 2, 2]);
  assert.equal(rollupBallotProblems([]).length, 1);
  assert.equal(rollupBallotProblems([q(1)]).length, 1);
  assert.equal(rollupBallotProblems([q(9)]).length, 1);
  assert.equal(rollupBallotProblems([q(3), q(3), q(3)]).length, 1);
  assert.equal(rollupBallotProblems([q(2), q(2), q(2), q(2), q(2)]).length, 2);
  assert.equal(rollupBallotProblems([q(3, { type: 'RANKED' })]).length, 1);
  assert.equal(rollupBallotProblems([q(3, { type: 'MULTI_CHOICE', maxSelections: 2 })]).length, 1);
  assert.deepEqual(rollupBallotProblems([q(3, { type: 'MULTI_CHOICE', maxSelections: 1 })]), []);
  assert.throws(() => rollupQuestionSizes([q(1)]), /at least 2 options/);
});

test('the encrypted ballot verifies as the operator checks it, and carries no choice', () => {
  const body = encryptRollupBallot({ context, choices: [2], nullifier: '987654321' });
  assert.equal(body.nullifier, '987654321');
  const parsed = bc.fromJSONSafe(body);
  const ok = bc.verifyBallot({
    ctx: bc.contextOf({ chainId: 31337, rollup }),
    electionId: 7,
    nullifier: 987654321n,
    jointKey: bc.mulBase(12345n),
    questionSizes: [3],
    ciphertexts: parsed.ciphertexts,
    proof: parsed.proof,
  });
  assert.equal(ok, true);
  assert.deepEqual(Object.keys(body).sort(), ['ciphertexts', 'nullifier', 'proof']);
  // Bound to the election: the same ballot does not verify for another one.
  assert.equal(
    bc.verifyBallot({ ctx: bc.contextOf({ chainId: 31337, rollup }), electionId: 8, nullifier: 987654321n, jointKey: bc.mulBase(12345n), questionSizes: [3], ciphertexts: parsed.ciphertexts, proof: parsed.proof }),
    false,
  );
});

test('a two-question ballot verifies with its layout and not as one flat question', () => {
  const body = encryptRollupBallot({ context: two, choices: [1, 0], nullifier: '5' });
  const parsed = bc.fromJSONSafe(body);
  const args = { ctx: bc.contextOf({ chainId: 31337, rollup }), electionId: 7, nullifier: 5n, jointKey: bc.mulBase(12345n), ciphertexts: parsed.ciphertexts, proof: parsed.proof };
  assert.equal(parsed.ciphertexts.length, 5);
  assert.equal(bc.verifyBallot({ ...args, questionSizes: [3, 2] }), true);
  assert.equal(bc.verifyBallot({ ...args, questionSizes: [2, 3] }), false);
  assert.equal(bc.verifyBallot({ ...args, optionCount: 5 }), false);
});

test('ballot context and receipts come from the node routes', async () => {
  const seen = [];
  const api = async (url, options) => {
    seen.push(url);
    if (url.endsWith('/ballot-context')) return context;
    // The nullifier next to a session, or in a logged URL, would say whose ballot it is.
    assert.deepEqual(options, { method: 'POST', body: { nullifier: '5' }, credentials: 'omit' });
    const err = new Error('no ballot under this nullifier');
    err.status = 404;
    throw err;
  };
  assert.equal((await loadBallotContext(api, 'e-1')).electionId, 7);
  assert.equal(await fetchRollupReceipt(api, 'e-1', '5'), null);
  assert.deepEqual(seen, ['/api/elections/e-1/rollup/ballot-context', '/api/elections/e-1/rollup/receipts']);
  await assert.rejects(loadBallotContext(async () => ({ ...context, status: 'closed' }), 'e-1'), /takes no ballots now/);
});

test('receipt text follows the operator status and never names a choice', () => {
  assert.match(describeRollupReceipt({ status: 'pending' }), /has arrived/);
  assert.match(describeRollupReceipt({ status: 'committed', batchNumber: 3, l1Tx: `0x${'ab'.repeat(32)}` }), /batch 3/);
  assert.match(describeRollupReceipt({ status: 'settled', batchNumber: 3 }), /^Your ballot counts\./);
  assert.match(describeRollupReceipt({ status: 'rejected', reason: 'closed' }), /refused: closed\. It does not count/);
});
