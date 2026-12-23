// NOT FOR PROFIT — civic public good, not a commercial product.
// The v2 operator (l2/rollup/v2): record decoding against the prover's own fixture, the
// submission settings, and an election settled on Anvil against ZkVotingRollupV2
// (script/DeployV2.s.sol, VERIFIER=mock) with the prover replaced at its JSON boundary by
// helpers/fake-prover.mjs. The real prover runs in v2-real-prover.test.mjs (opt-in).

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { createL1V2 } from '../v2/l1.mjs';
import { OperatorV2 } from '../v2/operator.mjs';
import {
  closeRecords,
  forcedRequest,
  l2BallotKeys,
  nullifierHex,
  nullifierLimbs,
  onchainOpsHash,
  priorityRequest,
  questionSizes,
  requestsConsumed,
} from '../v2/records.mjs';
import { submitSettings, createSubmitter } from '../v2/submit.mjs';
import { proverShape, startV2 } from '../v2/start.mjs';
import { createFakeProver } from './helpers/fake-prover.mjs';
import { CONTRACTS, DEV_KEY, OPERATOR_ADDRESS, OPERATOR_KEY, deployV2, foundryAvailable, startAnvil } from './helpers/anvil.mjs';

const fixture = JSON.parse(readFileSync(path.join(CONTRACTS, 'test/fixtures/l1/rollup_v2.json'), 'utf8'));
const forcedFixture = JSON.parse(readFileSync(path.join(CONTRACTS, 'test/fixtures/l1/forced1.json'), 'utf8'));

// ---------------------------------------------------------------- records

test('a CREATE record from L1 becomes the prover request that made it', () => {
  const req = priorityRequest(1, fixture.batch1.priority_records[0]);
  assert.deepEqual(req, {
    op: 'create',
    election_id: fixture.election.id,
    config: fixture.election.config,
    start: fixture.election.start,
    cutoff: fixture.election.cutoff,
    question_sizes: fixture.election.question_sizes,
    joint_key: fixture.election.joint_key,
  });
  assert.throws(() => priorityRequest(2, fixture.batch1.priority_records[0]), /does not match/);
});

test('the compact layout gives the options per question', () => {
  assert.deepEqual(questionSizes(3, 0b1), [3]);
  assert.deepEqual(questionSizes(5, 0b01001), [3, 2]);
  assert.deepEqual(questionSizes(8, 0x55), [2, 2, 2, 2]);
});

test('REGISTER, DISQUALIFY and CLOSE records decode', () => {
  const reg = priorityRequest(2, fixture.batch1.priority_records[1]);
  assert.deepEqual(reg, { op: 'register', election_id: 1, commitment: fixture.registered[0] });
  const dq = priorityRequest(3, `0x03000000070${'a'.repeat(63)}0005${'00'.repeat(95)}`);
  assert.equal(dq.op, 'disqualify');
  assert.equal(dq.election_id, 7);
  assert.equal(dq.reason, 5);
  // L1 queues CLOSE as its type and id only (the rest is L2's answer).
  assert.deepEqual(priorityRequest(6, '0x0600000001'), { op: 'close', election_id: 1 });
});

test('a ForcedBallotQueued event becomes the prover’s forced request', () => {
  const req = forcedRequest({
    electionId: 1,
    nullifier: fixture.forced.nullifier,
    eligibleRoot: fixture.forced.eligible_root,
    ciphertexts: fixture.forced.ciphertexts,
  });
  assert.equal(req.op, 'forced');
  assert.deepEqual(req.nullifier, forcedFixture.nullifier_limbs);
  assert.deepEqual(req.ciphertexts, forcedFixture.ciphertexts);
  assert.equal(req.eligible_root, forcedFixture.eligible_root);
  assert.equal(nullifierHex(nullifierLimbs(fixture.forced.nullifier)), fixture.forced.nullifier);
  assert.throws(() => forcedRequest({ electionId: 1, nullifier: '0x01', eligibleRoot: '0x01', ciphertexts: ['1'] }), /20 limbs/);
});

test('what L1 needs back from a sealed batch', () => {
  assert.equal(requestsConsumed(fixture.batch1), 3);
  assert.equal(requestsConsumed(fixture.batch2), 0, 'an L2 ballot is not an L1 request');
  assert.equal(requestsConsumed(fixture.batch3), 1, 'a forced ballot applied in the ballot lane is');
  assert.equal(requestsConsumed(fixture.batch4), 1);
  assert.equal(closeRecords(fixture.batch1.priority_records), '0x');
  assert.equal(closeRecords(fixture.batch4.priority_records), fixture.batch4.priority_records[0]);
  assert.equal(onchainOpsHash(fixture.batch1.priority_records), `0x${'00'.repeat(32)}`);
  assert.match(onchainOpsHash(fixture.batch4.priority_records), /^0x[0-9a-f]{64}$/);
  const keys = l2BallotKeys(fixture.batch2.ballot_records);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].electionId, 1);
  assert.deepEqual(l2BallotKeys(fixture.batch3.ballot_records), [], 'forced ballots have no L2 receipt');
});

// ---------------------------------------------------------------- settings

test('the submission mode must be chosen off the local chain', () => {
  assert.deepEqual(submitSettings({}, 31337), { mode: 'public', privateRpc: null });
  assert.throws(() => submitSettings({}, 11155111), /L1_SUBMIT_MODE is required on chain 11155111.*128 KB/s);
  assert.deepEqual(submitSettings({ L1_SUBMIT_MODE: 'public' }, 11155111), { mode: 'public', privateRpc: null });
  assert.throws(() => submitSettings({ L1_SUBMIT_MODE: 'private-builder' }, 11155111), /needs L1_PRIVATE_SUBMIT_RPC/);
  assert.throws(() => submitSettings({ L1_SUBMIT_MODE: 'private-builder', L1_PRIVATE_SUBMIT_RPC: 'http://builder' }, 1), /https/);
  assert.deepEqual(submitSettings({ L1_SUBMIT_MODE: 'private-builder', L1_PRIVATE_SUBMIT_RPC: 'https://rpc.builder.example' }, 1), {
    mode: 'private-builder',
    privateRpc: 'https://rpc.builder.example',
  });
  assert.throws(() => submitSettings({ L1_SUBMIT_MODE: 'mempool' }, 31337), /must be "public" or "private-builder"/);
});

test('ZKV_PROVER_SHAPE parses or refuses', () => {
  assert.equal(proverShape(''), null);
  assert.deepEqual(proverShape('4, 2,2'), [4, 2, 2]);
  assert.throws(() => proverShape('4,2'), /three positive integers/);
});

// ------------------------------------------------------------- on Anvil

const skip = foundryAvailable() ? false : process.env.CI === 'true' ? false : 'Foundry (anvil, forge) not installed';
let anvil;
let deployment;

before(async () => {
  if (skip) return;
  anvil = await startAnvil();
  deployment = deployV2(anvil.rpcUrl, { verifier: 'mock', operator: OPERATOR_ADDRESS });
});

after(() => anvil?.stop());

const digest = (n) => `0x${'00'.repeat(24)}${BigInt(n).toString(16).padStart(16, '0')}`;

test('DeployV2 writes the record the operator reads', { skip }, () => {
  assert.equal(deployment.rollupVersion, 2);
  assert.equal(deployment.chainId, 31337);
  assert.equal(deployment.trustedSettlement, true);
  assert.match(deployment.rollup, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(deployment.operator, OPERATOR_ADDRESS);
});

test('the v2 operator settles an election on ZkVotingRollupV2 through the prover boundary', { skip, timeout: 300_000 }, async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'zkv-l2v2-'));
  try {
    const l1 = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: OPERATOR_KEY });
    const clerk = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: DEV_KEY });
    assert.equal(await l1.isV2(), true);
    const prover = createFakeProver({ chainId: 31337, rollup: deployment.rollup });
    const op = await new OperatorV2({ l1, prover, chainId: 31337, dataDir }).init();

    const now = await anvil.now();
    const jointKey = Array.from({ length: 10 }, (_, i) => BigInt(i + 1));
    await clerk.send('createElection', [digest(9), now + 3600, now + 7200, [3], jointKey]);
    await clerk.send('registerVoters', [1, [digest(101), digest(102)]]);

    // Batch 1: CREATE and two REGISTERs, settled.
    const b1 = await op.tick();
    assert.equal(b1.batchNumber, 1);
    assert.equal(b1.priorityRecords, 3);
    assert.ok(b1.txs.commit && b1.txs.verify && b1.txs.execute);
    assert.equal(await l1.read('totalBatchesExecuted'), 1n);
    assert.equal(await l1.read('openPriorityRequests'), 0n);
    assert.deepEqual(prover.calls.filter((c) => c.op !== 'status' && c.op !== 'seal').map((c) => c.op), ['create', 'register', 'register']);
    assert.equal(await op.tick(), null, 'nothing to do');

    // A ballot before the start is refused; in the window it is taken and settled.
    const nullifier = [1, 2, 3, 4, 5, 6, 7, 8];
    const ballot = { electionId: 1, nullifier, ciphertexts: [[[1], [2]]], proof: '0x900d' };
    await assert.rejects(op.submitBallot(ballot), (e) => e.status === 409 && /not started/.test(e.message));
    await anvil.warp(3700);
    await op.sync();
    await assert.rejects(op.submitBallot({ ...ballot, proof: '0xbad' }), (e) => e.status === 400);
    await assert.rejects(op.submitBallot({ ...ballot, nullifier: [1, 2] }), (e) => e.status === 400 && /nullifier/.test(e.message));
    await assert.rejects(op.submitBallot({ ...ballot, electionId: 9 }), (e) => e.status === 404);
    const receipt = await op.submitBallot(ballot);
    assert.equal(receipt.status, 'pending');
    const b2 = await op.tick();
    assert.equal(b2.ballotRecords, 1);
    assert.equal(op.receipt(1, BigInt(nullifierHex(nullifier))).status, 'settled');

    // CLOSE after the cutoff: L1 learns the ballot count from the executed batch.
    await anvil.warp(3700);
    await clerk.send('closeElection', [1]);
    const b3 = await op.tick();
    assert.equal(b3.priorityRecords, 1);
    const e = await l1.read('election', [1]);
    assert.equal(e.status, 3, 'Closed');
    assert.equal(e.ballotCount, 1);
    await op.sync();
    assert.equal(op.publicView(1).status, 'closed');
    assert.equal(op.status().lastBatch, 3);

    // A restart picks up where it stopped: the prover replays to the same batch and root.
    const again = await new OperatorV2({ l1, prover, chainId: 31337, dataDir }).init();
    assert.equal(again.status().lastBatch, 3);
    assert.equal(await again.tick(), null);

    // A prover that is not where the data directory says refuses to start.
    const stranger = createFakeProver({ chainId: 31337, rollup: deployment.rollup });
    await assert.rejects(new OperatorV2({ l1, prover: stranger, chainId: 31337, dataDir }).init(), /does not match/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a request the prover refuses stops the feed and is reported', { skip, timeout: 120_000 }, async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'zkv-l2v2-'));
  try {
    const fresh = deployV2(anvil.rpcUrl, { verifier: 'mock', operator: OPERATOR_ADDRESS });
    const l1 = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: fresh.rollup, privateKey: OPERATOR_KEY });
    const clerk = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: fresh.rollup, privateKey: DEV_KEY });
    const prover = createFakeProver({ chainId: 31337, rollup: fresh.rollup, failOn: (op) => op === 'register' });
    const logs = [];
    const op = await new OperatorV2({ l1, prover, chainId: 31337, dataDir, log: (m) => logs.push(m) }).init();
    const now = await anvil.now();
    await clerk.send('createElection', [digest(9), now + 3600, now + 7200, [2], Array(10).fill(1n)]);
    await clerk.send('registerVoters', [1, [digest(5)]]);
    const b = await op.tick();
    assert.equal(b.priorityRecords, 1, 'only CREATE');
    assert.deepEqual(op.status().stuck, { id: 1, opType: 2, reason: 'refused register' });
    assert.ok(logs.some((l) => /refused by the prover/.test(l)));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('startV2 refuses a v1 rollup and a non-default shape against real verifiers', { skip, timeout: 120_000 }, async () => {
  const base = { L1_RPC: anvil.rpcUrl, L2_DATA_DIR: mkdtempSync(path.join(tmpdir(), 'zkv-l2v2-')) };
  const notV2 = () => ({ address: deployment.rollup, isV2: async () => false });
  await assert.rejects(
    startV2({ env: { ...base, ROLLUP_ADDRESS: deployment.rollup }, chainId: 31337, privateKey: OPERATOR_KEY, deps: { createL1V2: notV2 } }),
    /not a ZkVotingRollupV2/,
  );
  const real = () => ({ address: deployment.rollup, isV2: async () => true, isMockVerifier: async () => false });
  await assert.rejects(
    startV2({ env: { ...base, ROLLUP_ADDRESS: deployment.rollup, ZKV_PROVER_SHAPE: '4,2,2' }, chainId: 31337, privateKey: OPERATOR_KEY, deps: { createL1V2: real } }),
    /only the default shape/,
  );
  await assert.rejects(
    startV2({ env: { ...base, ROLLUP_ADDRESS: deployment.rollup }, chainId: 11155111, privateKey: OPERATOR_KEY, deps: { createL1V2: real } }),
    /L1_SUBMIT_MODE is required/,
  );
  // With the fake prover it starts and the operator is live.
  const { operator } = await startV2({
    env: { ...base, ROLLUP_ADDRESS: deployment.rollup },
    chainId: 31337,
    privateKey: OPERATOR_KEY,
    deployment,
    deps: { startProver: async ({ chainId, rollup }) => createFakeProver({ chainId, rollup }) },
  });
  assert.equal(operator.status().rollupVersion, 2);
  assert.equal(operator.status().submitMode, 'public');
  rmSync(base.L2_DATA_DIR, { recursive: true, force: true });
});

test('private-builder mode signs locally and sends the raw transaction to the builder RPC', { skip, timeout: 60_000 }, async () => {
  const sent = [];
  // The "builder" forwards to Anvil, as a builder would include it in its block.
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, method: body.method });
    return fetch(anvil.rpcUrl, init);
  };
  const l1 = createL1V2({
    rpcUrl: anvil.rpcUrl,
    chainId: 31337,
    rollup: deployment.rollup,
    privateKey: DEV_KEY,
    submit: submitSettings({ L1_SUBMIT_MODE: 'private-builder', L1_PRIVATE_SUBMIT_RPC: 'http://builder.invalid' }, 31337),
    fetchImpl,
  });
  const receipt = await l1.send('setClerk', [OPERATOR_ADDRESS, true]);
  assert.equal(receipt.status, 'success');
  assert.deepEqual(sent, [{ url: 'http://builder.invalid', method: 'eth_sendRawTransaction' }]);
  assert.equal(await l1.read('isClerk', [OPERATOR_ADDRESS]), true);
  assert.equal(typeof createSubmitter, 'function');
});

test('POST /v1/ballots hands a v2 ballot to the v2 operator as sent', async () => {
  const { createApi } = await import('../server.mjs');
  const got = [];
  const op = {
    version: 2,
    status: () => ({ rollupVersion: 2 }),
    submitBallot: async (b) => {
      got.push(b);
      return { status: 'pending' };
    },
  };
  const server = createApi(op, { ballotToken: 'tok' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/v1/ballots`;
    // A Plonky2 voter proof is larger than a v1 ballot body may be.
    const body = { electionId: 1, nullifier: [1, 2, 3, 4, 5, 6, 7, 8], ciphertexts: [[['1'], ['2']]], proof: `0x${'ab'.repeat(200_000)}` };
    const res = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer tok' }, body: JSON.stringify(body) });
    assert.equal(res.status, 202);
    assert.deepEqual(got[0], body);
    const noAuth = await fetch(url, { method: 'POST', body: '{}' });
    assert.equal(noAuth.status, 401);
  } finally {
    server.close();
  }
});
