// NOT FOR PROFIT — civic public good, not a commercial product.
// The node's civic-vote path on the rollup (src/rollup/service.mjs): unit rules with a fake
// L1/L2 client, then the real thing — node service, L2 operator, Anvil L1 — when Foundry is installed.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';

import { toFunctionSelector } from 'viem';

import * as bc from '../public/ballot-crypto.js';
import { createRollupClient, RollupError } from '../src/rollup/client.mjs';
import { RollupService } from '../src/rollup/service.mjs';
import { encryptRollupBallot, rollupChoices } from '../public/rollup-vote.js';

class MemStore {
  constructor() {
    this.elections = new Map();
    this.registrations = [];
    this.disqualifications = [];
    this.persists = 0;
    this.spent = new Set();
  }
  votePassSpent(id, hash) {
    return this.spent.has(`${id}:${hash}`);
  }
  async spendVotePass(id, hash) {
    this.spent.add(`${id}:${hash}`);
  }
  async unspendVotePass(id, hash) {
    this.spent.delete(`${id}:${hash}`);
  }
  add(e) {
    this.elections.set(e.id, e);
    return e;
  }
  requireElection(id) {
    const e = this.elections.get(id);
    if (!e) throw new Error('no election');
    return e;
  }
  listElections() {
    return [...this.elections.values()];
  }
  listEligibleRegistrations(id) {
    return this.registrations.filter((r) => r.electionId === id);
  }
  listDisqualifications(id) {
    return this.disqualifications.filter((d) => d.electionId === id);
  }
  async persist() {
    this.persists += 1;
  }
}

/** What votePass.verify returns: the hash of one voter's pass. */
const passHash = (n) => n.toString(16).padStart(64, '0');

const vote = (over = {}) => ({
  id: 'e1',
  electionType: 'vote',
  title: 'Parks',
  startTime: 2_000_000_000,
  cutoffTime: 2_000_003_600,
  ballotSpecHash: '0x' + '11'.repeat(32),
  questions: [{ id: 'q', options: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }, { id: 'c', label: 'East' }] }],
  ...over,
});

function fakeClient() {
  const calls = [];
  const record = (name) => async (...args) => {
    calls.push([name, ...args]);
    return {};
  };
  return {
    calls,
    chainId: 31337,
    address: '0x00000000000000000000000000000000000000aa',
    account: '0x00000000000000000000000000000000000000bb',
    jurisdictionId: '0x' + '22'.repeat(32),
    hex32: (v) => `0x${BigInt(v).toString(16).padStart(64, '0')}`,
    now: async () => 1_900_000_000,
    info: { status: 'scheduled', startTime: 2_000_000_000, cutoffTime: 2_000_003_600, optionCount: 3, threshold: 1, ballotCount: 0, jointKey: ['1', '2'] },
    async election() {
      return this.info;
    },
    createElection: async (config) => {
      calls.push(['createElection', config]);
      return { electionId: 7, configHash: '0x01', tx: '0xtx' };
    },
    registerVoters: record('registerVoters'),
    closeElection: record('closeElection'),
    disqualify: record('disqualify'),
    submitBallot: async (b) => {
      calls.push(['submitBallot', b]);
      return { status: 'pending', commitment: '99' };
    },
    guardian: async () => ({ committed: false, excluded: false, sharesPosted: false }),
    committee: async () => ({}),
  };
}

describe('rollup service rules (fake L1/L2)', () => {
  test('only a civic VOTE with 1–4 choose-one questions and at most 8 options can use the rollup', async () => {
    const store = new MemStore();
    const svc = new RollupService({ store, client: fakeClient(), config: {} });
    store.add(vote({ id: 'poll', electionType: 'poll' }));
    await assert.rejects(svc.prepare('poll'), /only civic votes/);
    store.add(vote({ id: 'two', questions: [vote().questions[0], { ...vote().questions[0], id: 'q2' }] }));
    assert.equal((await svc.prepare('two')).minBallots >= 5, true, 'two questions of 3 fit');
    store.add(vote({ id: 'three', questions: [1, 2, 3].map((i) => ({ ...vote().questions[0], id: `q${i}` })) }));
    await assert.rejects(svc.prepare('three'), (err) => err.extra?.code === 'BAD_BALLOT_SHAPE' && /at most 8 options/.test(err.message));
    store.add(vote({ id: 'one-option', questions: [{ id: 'q', options: [{ id: 'a' }] }] }));
    await assert.rejects(svc.prepare('one-option'), /at least 2 options/);
    store.add(vote());
    // The contract shows no totals of fewer than five ballots.
    await assert.rejects(svc.prepare('e1', { minBallots: 4 }), (err) => err.extra?.code === 'BAD_MIN_BALLOTS');
    const r = await svc.prepare('e1', { minBallots: 6 });
    assert.equal(r.minBallots, 6);
  });

  test('a vote whose chain is gone is left alone, and so is the one that has its number now', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const logs = [];
    const events = [];
    const svc = new RollupService({ store, client, config: {}, log: (m) => logs.push(m) });
    svc.events = { emit: (type) => events.push(type) };
    store.add(vote({ rollup: { electionId: 7, configHash: '0xAB', threshold: 2, guardians: [], synced: { commitments: [], disqualified: [] }, mailbox: [] } }));
    store.registrations.push({ electionId: 'e1', identityCommitment: '5' });
    const another = { ...client.info, configHash: '0xcd' };
    for (const info of [null, another]) {
      client.info = info;
      await svc.tick();
      await svc.tick();
      for (const call of ['view', 'syncRoll', 'close', 'finalize', 'ballotContext']) {
        await assert.rejects(svc[call]('e1'), (err) => err.status === 409 && err.extra?.code === 'NOT_ON_THIS_CHAIN', call);
      }
    }
    assert.deepEqual(client.calls, [], 'its voters are not put on the roll of the other vote');
    assert.equal(logs.length, 1, 'said once');
    assert.deepEqual(events, [], 'and no alarm');
    client.info = { ...another, configHash: '0xab' };
    await svc.tick();
    assert.deepEqual(client.calls.map((c) => c[0]), ['registerVoters'], 'its own vote is recognised');
  });

  test('waiting for the guardians is no failure', async () => {
    const store = new MemStore();
    const client = fakeClient();
    client.info = { ...client.info, status: 'closed', threshold: 2 };
    const events = [];
    const svc = new RollupService({ store, client, config: {} });
    svc.events = { emit: (type, data) => events.push([type, data.posted]) };
    store.add(vote({ rollup: { electionId: 7, threshold: 2, guardians: [{ index: 1 }, { index: 2 }], synced: { commitments: [], disqualified: [] }, mailbox: [] } }));
    await svc.tick();
    assert.deepEqual(events, [['rollup.observed', undefined], ['rollup.threshold_not_met', 0], ['rollup.tick_ok', undefined]]);
  });

  test('one guardian alone cannot open a result', async () => {
    const store = new MemStore();
    const svc = new RollupService({ store, client: fakeClient(), config: {} });
    store.add(vote());
    await svc.prepare('e1');
    await svc.enrollGuardian('e1', { identityKey: bc.identityKeypair().key.map(String) });
    await assert.rejects(svc.publish('e1'), (err) => err.extra?.code === 'ONE_GUARDIAN_ALONE');
  });

  test('guardians enroll by identity key before publishing, and publish sends them to L1', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const svc = new RollupService({ store, client, config: {} });
    store.add(vote());
    await assert.rejects(svc.enrollGuardian('e1', { identityKey: ['1', '2'] }), /Baby Jubjub point/);
    const keys = [1, 2, 3].map(() => bc.identityKeypair().key);
    for (const key of keys) await svc.enrollGuardian('e1', { identityKey: key.map(String) });
    await assert.rejects(svc.enrollGuardian('e1', { identityKey: keys[0].map(String) }), /already a guardian/);

    await svc.publish('e1', { metadataURI: 'https://vote.example/e1' });
    const [, config] = client.calls.find((c) => c[0] === 'createElection');
    assert.deepEqual(config.questionSizes, [3]);
    assert.equal(config.threshold, 2, 'default threshold is a majority');
    assert.deepEqual(config.guardians, keys);
    assert.equal(config.registrar, client.account);
    assert.equal(store.requireElection('e1').rollup.electionId, 7);
    await assert.rejects(svc.enrollGuardian('e1', { identityKey: bc.identityKeypair().key.map(String) }), /fixed once/);
  });

  test('roll sync sends each new commitment and disqualification once', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const svc = new RollupService({ store, client, config: {} });
    store.add(vote({ rollup: { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] } }));
    store.registrations.push({ electionId: 'e1', identityCommitment: '0x05' }, { electionId: 'e1', identityCommitment: '0x06' });
    assert.deepEqual(await svc.syncRoll('e1'), { registered: 2, disqualified: 0 });
    store.registrations.push({ electionId: 'e1', identityCommitment: '0x07' });
    store.disqualifications.push({ electionId: 'e1', identityCommitment: '0x05', reasonCode: 5 });
    assert.deepEqual(await svc.syncRoll('e1'), { registered: 1, disqualified: 1 });
    assert.deepEqual(
      client.calls.filter((c) => c[0] === 'registerVoters').map((c) => c[2]),
      [['5', '6'], ['7']],
    );
  });

  test('a cast ballot leaves only a receipt on the node, never the ciphertexts', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const svc = new RollupService({ store, client, config: {} });
    const e = store.add(vote({ rollup: { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] } }));
    const ctx = bc.contextOf({ chainId: 31337, rollup: client.address });
    const jointKey = bc.mulBase(5n);
    const ballot = bc.encryptBallot({ ctx, electionId: 7, nullifier: 123n, jointKey, optionCount: 3, choice: 1 });
    const receipt = await svc.castBallot('e1', bc.toJSONSafe({ nullifier: 123n, ...ballot }), { passHash: passHash(1) });
    assert.equal(receipt.status, 'pending');
    assert.equal(client.calls.find((c) => c[0] === 'submitBallot')[1].electionId, 7);
    const stored = JSON.stringify(bc.toJSONSafe(e));
    for (const [c1] of ballot.ciphertexts) assert.ok(!stored.includes(c1[0].toString()), 'no ciphertext stored');
    assert.deepEqual(Object.keys(e.rollup.receipts), ['123']);
  });

  test('close and finalize are idempotent: a request after the tick acted just reads L1', async () => {
    const store = new MemStore();
    const client = fakeClient();
    client.guardian = async () => ({ committed: true, excluded: false, sharesPosted: true });
    client.guardianCommitments = async () => [];
    client.accumulator = async () => null;
    client.result = async () => ({ counts: ['1', '2'] });
    const svc = new RollupService({ store, client, config: {} });
    store.add(vote({ rollup: { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] } }));
    client.info = { ...client.info, status: 'scheduled' };
    await svc.close('e1');
    assert.equal(client.calls.filter((c) => c[0] === 'closeElection').length, 1);
    for (const status of ['closing', 'closed', 'finalized', 'withheld']) {
      client.info = { ...client.info, status };
      await svc.close('e1');
    }
    assert.equal(client.calls.filter((c) => c[0] === 'closeElection').length, 1, 'no second close is sent');
    client.info = { ...client.info, status: 'finalized' };
    assert.equal((await svc.finalize('e1')).l1.status, 'finalized');
    client.info = { ...client.info, status: 'scheduled' };
    await assert.rejects(svc.finalize('e1'), (err) => err.extra?.code === 'NOT_CLOSED' || err.code === 'NOT_CLOSED');
  });

  test('a second ballot under a nullifier is refused, also when both arrive at once', async () => {
    const store = new MemStore();
    const client = fakeClient();
    let release;
    const gate = new Promise((r) => (release = r));
    const submit = client.submitBallot;
    client.submitBallot = async (b) => {
      await gate;
      return submit(b);
    };
    const svc = new RollupService({ store, client, config: {} });
    store.add(vote({ rollup: { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] } }));
    const ctx = bc.contextOf({ chainId: 31337, rollup: client.address });
    const ballot = () => bc.toJSONSafe({ nullifier: 55n, ...bc.encryptBallot({ ctx, electionId: 7, nullifier: 55n, jointKey: bc.mulBase(5n), optionCount: 3, choice: 0 }) });
    const first = svc.castBallot('e1', ballot(), { passHash: passHash(1) });
    await assert.rejects(svc.castBallot('e1', ballot(), { passHash: passHash(2) }), (err) => err.extra?.code === 'NULLIFIER_USED');
    release();
    await first;
    client.receipt = async () => ({ status: 'pending' });
    await assert.rejects(svc.castBallot('e1', ballot(), { passHash: passHash(2) }), /already cast/);
    assert.equal(client.calls.filter((c) => c[0] === 'submitBallot').length, 1);
    // A ballot the batch rejected may be cast again.
    client.receipt = async () => ({ status: 'rejected', reason: 'not on the roll' });
    await svc.castBallot('e1', ballot(), { passHash: passHash(2) });
    assert.equal(client.calls.filter((c) => c[0] === 'submitBallot').length, 2);
  });

  test('one pass is one ballot: in parallel, after a refusal, and when the answer is lost', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const svc = new RollupService({ store, client, config: {} });
    const e = store.add(vote({ rollup: { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] } }));
    const ballot = (nullifier) => ({ nullifier, ciphertexts: [[[1n, 2n], [3n, 4n]]], proof: { a: 1n } });
    const pass = { passHash: passHash(9) };
    const spent = (err) => err.extra?.code === 'VOTE_PASS_SPENT';
    const at = [];
    let answer = async () => ({ status: 'pending', commitment: '1' });
    client.submitBallot = async (b) => {
      // The pass is already spent when the ballot leaves the node.
      assert.equal(store.votePassSpent('e1', pass.passHash), true);
      at.push(String(b.nullifier));
      return answer();
    };
    await assert.rejects(svc.castBallot('e1', ballot(1n)), (err) => err.extra?.code === 'VOTE_PASS_REQUIRED');

    // The operator refuses: nothing was cast, so the pass is good again.
    answer = async () => {
      throw new RollupError('ballot proof does not verify', { status: 400, code: 'L2_REJECTED' });
    };
    await assert.rejects(svc.castBallot('e1', ballot(1n), pass), /does not verify/);
    assert.equal(store.votePassSpent('e1', pass.passHash), false);

    // No answer: the operator may hold the ballot. The pass can only repeat that one ballot.
    answer = async () => {
      throw new RollupError('the L2 operator is unreachable', { status: 503, code: 'L2_UNREACHABLE' });
    };
    await assert.rejects(svc.castBallot('e1', ballot(1n), pass), /unreachable/);
    await assert.rejects(svc.castBallot('e1', ballot(2n), pass), spent);
    answer = async () => ({ status: 'pending', commitment: '1' });
    const both = await Promise.allSettled([svc.castBallot('e1', ballot(1n), pass), svc.castBallot('e1', ballot(3n), pass)]);
    assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected']);
    await assert.rejects(svc.castBallot('e1', ballot(4n), pass), spent);
    assert.deepEqual([...new Set(at)], ['1'], 'only one nullifier ever reached the operator');
    assert.deepEqual(Object.keys(e.rollup.receipts), ['1']);
    assert.deepEqual(e.rollup.attempts, {});

    // Ten at once with a fresh pass: one ballot.
    at.length = 0;
    pass.passHash = passHash(10);
    const ten = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => svc.castBallot('e1', ballot(BigInt(100 + i)), pass)));
    assert.equal(ten.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(at.length, 1);
  });
});

// ------------------------------------------------------------------ integration

const anvilHelpers = await import('../../../l2/rollup/test/helpers/anvil.mjs');
const skip = anvilHelpers.foundryAvailable() ? false : process.env.CI === 'true' ? false : 'Foundry not installed';

describe('rollup client chain guard', () => {
  test('an L1_RPC on another chain is refused before any read or write', async () => {
    let calls = 0;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        calls += 1;
        const { id, method } = JSON.parse(body);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id, ...(method === 'eth_chainId' ? { result: '0x7a69' } : { error: { code: -32601, message: 'unexpected' } }) }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const client = createRollupClient({
        l1Rpc: `http://127.0.0.1:${server.address().port}`,
        chainId: 1,
        address: `0x${'11'.repeat(20)}`,
        privateKey: `0x${'22'.repeat(32)}`,
      });
      await assert.rejects(client.election(1), (err) => err.code === 'L1_CHAIN_MISMATCH' && /serves chain 31337/.test(err.message));
      await assert.rejects(client.closeElection(1), (err) => err.code === 'L1_CHAIN_MISMATCH');
      assert.equal(calls, 1, 'the chain id is asked once, and nothing else is sent');
    } finally {
      server.close();
    }
  });
});

describe('a contract from before December 2026', () => {
  // A site that is updated keeps the contract it has. Two calls do not name the recipient there.
  for (const older of [true, false]) {
    test(`${older ? 'an older' : 'the present'} contract gets the calls it knows`, async () => {
      const selectors = [];
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const { id, method, params } = JSON.parse(body);
          const selector = method === 'eth_call' ? params[0].data.slice(0, 10) : null;
          const minBallots = selector === toFunctionSelector('MIN_BALLOTS()');
          if (selector && !minBallots) selectors.push(selector);
          let answer = { error: { code: -32601, message: 'the test ends here' } };
          if (method === 'eth_chainId') answer = { result: '0x7a69' };
          else if (minBallots && older) answer = { error: { code: 3, message: 'execution reverted', data: '0x' } };
          else if (minBallots) answer = { result: `0x${'5'.padStart(64, '0')}` };
          else if (selector) answer = { result: '0x' };
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
        });
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      try {
        const client = createRollupClient({
          l1Rpc: `http://127.0.0.1:${server.address().port}`,
          chainId: 31337,
          address: `0x${'11'.repeat(20)}`,
          privateKey: `0x${'22'.repeat(32)}`,
        });
        await assert.rejects(client.revealShare(1, 2, 3, 4n), RollupError);
        await assert.rejects(client.expireShareDispute(1, 2, 3), RollupError);
        assert.deepEqual(
          selectors,
          (older
            ? ['revealShare(uint32,uint8,uint256)', 'expireShareDispute(uint32,uint8)']
            : ['revealShare(uint32,uint8,uint8,uint256)', 'expireShareDispute(uint32,uint8,uint8)']
          ).map((signature) => toFunctionSelector(signature)),
        );
      } finally {
        server.close();
      }
    });
  }
});

describe('civic vote through node, L2 operator and L1', { skip }, () => {
  let anvil;
  let server;
  let op;
  let svc;
  let store;
  let deployment;

  before(async () => {
    const { createL1 } = await import('../../../l2/rollup/l1.mjs');
    const { Operator } = await import('../../../l2/rollup/operator.mjs');
    const { createApi } = await import('../../../l2/rollup/server.mjs');
    anvil = await anvilHelpers.startAnvil();
    // The Docker Compose layout: governor, operator and node clerk are three accounts.
    deployment = anvilHelpers.deployLocal(anvil.rpcUrl, { operator: anvilHelpers.OPERATOR_ADDRESS, clerk: anvilHelpers.CLERK_ADDRESS });
    assert.equal(deployment.operator, anvilHelpers.OPERATOR_ADDRESS);
    assert.equal(deployment.clerk, anvilHelpers.CLERK_ADDRESS);
    const l1 = createL1({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: anvilHelpers.OPERATOR_KEY });
    op = await new Operator({ l1, chainId: 31337, allowMockProofs: true }).init();
    server = createApi(op, { ballotToken: 'node-token' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    store = new MemStore();
    svc = new RollupService({
      store,
      config: {},
      client: createRollupClient({
        l1Rpc: anvil.rpcUrl,
        chainId: 31337,
        address: deployment.rollup,
        privateKey: anvilHelpers.CLERK_KEY,
        jurisdictionId: deployment.jurisdictionId,
        l2Url: `http://127.0.0.1:${server.address().port}`,
        l2Token: 'node-token',
      }),
    });
  });

  after(() => {
    server?.close();
    anvil?.stop();
  });

  test('draft → guardians → L1 → roll → ballots → close → shares → certified totals', { timeout: 600_000 }, async () => {
    const now = await anvil.now();
    // Two questions: where (3 options) and whether to build a pool (Yes / No / Abstain).
    const pool = { id: 'pool', prompt: 'Build a pool?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }, { id: 'x', label: 'Abstain' }] };
    store.add(vote({ startTime: now + 2 * 3600, cutoffTime: now + 3 * 3600, questions: [vote().questions[0], pool] }));
    await svc.prepare('e1', { threshold: 2, minBallots: 5 });
    const guardians = [1, 2, 3].map((index) => ({ index, ...bc.identityKeypair() }));
    for (const g of guardians) await svc.enrollGuardian('e1', { label: `G${g.index}`, identityKey: g.key.map(String) });
    let view = await svc.publish('e1');
    assert.equal(view.l1.status, 'keygen');
    const electionId = view.l1.electionId;
    const ctx = bc.contextOf({ chainId: 31337, rollup: deployment.rollup });

    // Guardians commit and deal through the node's relay and mailbox (what rollup-guardian does).
    for (const g of guardians) {
      g.polynomial = bc.dealPolynomial(2);
      await svc.commitGuardian('e1', g.index, bc.toJSONSafe(
        bc.commitGuardian({ ctx, electionId, index: g.index, polynomial: g.polynomial, identitySecret: g.secret }),
      ));
      for (const r of guardians) {
        const share = bc.evalPolynomial(g.polynomial.coefficients, r.index);
        const box = await bc.sealBox({ senderSecret: g.secret, recipientKey: r.key, payload: { share }, context: `t:${g.index}:${r.index}` });
        await svc.postShareMessage('e1', { from: g.index, to: r.index, box });
      }
    }
    for (const g of guardians) {
      g.share = 0n;
      for (const m of svc.inbox('e1', g.index)) {
        const sender = guardians.find((x) => x.index === m.from);
        const { share } = await bc.openBox({ recipientSecret: g.secret, senderKey: sender.key, box: m.box, context: `t:${m.from}:${g.index}` });
        g.share = (g.share + share) % bc.ORDER;
      }
    }

    // Registrations made on the node reach L1 at finalizeKey; the operator applies them.
    const voters = [1, 2, 3, 4, 5].map((i) => ({ secret: 500n + BigInt(i), commitment: bc.poseidon2(400n + BigInt(i), 500n + BigInt(i)) }));
    for (const v of voters) store.registrations.push({ electionId: 'e1', identityCommitment: v.commitment.toString() });
    await anvil.warp(3601);
    view = await svc.finalizeKey('e1');
    assert.equal(view.l1.status, 'scheduled');
    await op.tick();
    assert.equal(op.state.publicView(electionId).rollSize, 5);

    // Voting: the browser's job, then POST /vote → castBallot.
    await anvil.warp(3601);
    await op.sync();
    const context = await svc.ballotContext('e1');
    assert.deepEqual(context.questionSizes, [3, 3], 'the layout L1 stored');
    assert.equal(context.optionCount, 6);
    const answers = [
      [{ questionId: 'q', optionId: 'c' }, { questionId: 'pool', optionId: 'y' }],
      [{ questionId: 'q', optionId: 'a' }, { questionId: 'pool', optionId: 'x' }],
      [{ questionId: 'q', optionId: 'c' }, { questionId: 'pool', optionId: 'n' }],
      [{ questionId: 'q', optionId: 'b' }, { questionId: 'pool', optionId: 'n' }],
      [{ questionId: 'q', optionId: 'c' }, { questionId: 'pool', optionId: 'y' }],
    ];
    for (const [i, a] of answers.entries()) {
      const body = encryptRollupBallot({ context, choices: rollupChoices(a, context), nullifier: bc.nullifierOf(voters[i].secret, electionId) });
      await svc.castBallot('e1', body, { passHash: passHash(20 + i) });
    }
    await op.tick();
    const receipt = await svc.receipt('e1', bc.nullifierOf(voters[0].secret, electionId));
    assert.equal(receipt.status, 'settled');

    // After the cutoff the node's tick closes the vote; guardians post shares; the node finalizes.
    // Somebody clicks in the same moment: both must succeed.
    await anvil.warp(3601);
    await Promise.all([svc.tick(), svc.close('e1'), svc.close('e1')]);
    await op.tick();
    view = await svc.view('e1');
    assert.equal(view.l1.status, 'closed');
    const accumulator = view.accumulator.map((w) => [w[0].map(BigInt), w[1].map(BigInt)]);
    await Promise.all(guardians.slice(0, 2).map((g) =>
      svc.postShares('e1', g.index, bc.toJSONSafe(
        bc.decryptionShares({ ctx, electionId, index: g.index, secretShare: g.share, accumulator }),
      )),
    ));
    await Promise.all([svc.finalize('e1'), svc.tick(), svc.finalize('e1')]);
    view = await svc.view('e1');
    assert.equal(view.l1.status, 'finalized');
    assert.deepEqual(view.result.counts, ['1', '1', '3', '2', '2', '1']);
    assert.deepEqual(view.l1.questionSizes, [3, 3]);
  });
});
