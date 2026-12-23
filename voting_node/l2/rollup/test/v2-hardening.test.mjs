// NOT FOR PROFIT — civic public good, not a commercial product.
// The v2 operator when something goes wrong: the prover process dies, a ballot names itself in
// two ways, a voter votes twice before a batch, the prover is not where L1 is, an election is
// about to close. No Anvil and no real prover: L1 is a stub, and the prover the fake one.

import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { startProver } from '../prover.mjs';
import { createApi, openBallotsAllowed } from '../server.mjs';
import { EMPTY_STATE_ROOT, MAX_TIMESTAMP_LAG_SECONDS, OperatorV2 } from '../v2/operator.mjs';
import { nullifierHex } from '../v2/records.mjs';
import { startV2 } from '../v2/start.mjs';
import { createFakeProver } from './helpers/fake-prover.mjs';

const ROLLUP = '0x1111111111111111111111111111111111111111';
const NULLIFIER = [1, 2, 3, 4, 5, 6, 7, 8];
const KEY = BigInt(nullifierHex(NULLIFIER));
const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zkv-v2-hard-'));
  dirs.push(dir);
  return dir;
};

/** L1 with one open election and batches that settle at once. `t` is its clock. */
function stubL1({ start = -100, cutoff = 10_000 } = {}) {
  const l1 = {
    address: ROLLUP,
    submitMode: 'public',
    t: Math.floor(Date.now() / 1000),
    sent: [],
    committed: 0n,
    isV2: async () => true,
    isMockVerifier: async () => true,
    read: async (name) =>
      ({ EMPTY_STATE_ROOT, desertMode: false, totalBatchesCommitted: l1.committed, totalBatchesVerified: l1.committed, totalBatchesExecuted: l1.committed })[name],
    latestBlock: async () => ({ number: 5n, timestamp: BigInt(l1.t) }),
    commitBatch: async (_last, batch) => {
      l1.sent.push(batch);
      l1.committed += 1n;
      return { receipt: { transactionHash: `0x${l1.sent.length}` }, commitment: l1.expect };
    },
  };
  const base = l1.t;
  l1.eventsBetween = async () => ({
    requests: [],
    forced: new Map(),
    elections: [{ event: 'created', id: 1, startTime: base + start, cutoffTime: base + cutoff }],
  });
  return l1;
}

async function operator({ dataDir, prover, l1 = stubL1(), ...options } = {}) {
  const p = prover || createFakeProver({ chainId: 1, rollup: ROLLUP });
  const seal = p.seal;
  p.seal = async (...args) => {
    const batch = await seal(...args);
    l1.expect = batch.commitment;
    return batch;
  };
  const op = await new OperatorV2({ l1, prover: p, chainId: 1, dataDir, now: () => l1.t * 1000, ...options }).init();
  return { op, l1, prover: p };
}
const ballot = (over = {}) => ({ electionId: 1, nullifier: NULLIFIER, ciphertexts: [], proof: '0x00', ...over });

async function listen(op, options) {
  const server = createApi(op, options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
}

test('when the prover process dies, requests fail at once, /health says so, and the operator ends itself', async () => {
  const bin = path.join(tmp(), 'dying_prover');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
console.log(JSON.stringify({ ready: true, shape: {} }));
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const r = JSON.parse(l);
  if (r.op === 'ballot') process.exit(101);
  console.log(JSON.stringify({ id: r.id, ok: true, state_root: '${EMPTY_STATE_ROOT}', batches: 0 }));
});
`,
  );
  chmodSync(bin, 0o755);
  const exits = [];
  const l1 = stubL1();
  const { operator: op } = await startV2({
    env: { L1_RPC: 'http://unused', ROLLUP_ADDRESS: ROLLUP, L2_DATA_DIR: tmp(), ZKV_PROVER_BIN: bin, L1_SUBMIT_MODE: 'public' },
    chainId: 1,
    privateKey: '0x01',
    deps: { createL1V2: () => l1, startProver, exit: (code) => exits.push(code) },
  });
  op.now = () => l1.t * 1000;
  const api = await listen(op, { ballotToken: 'tok' });
  const post = async (body) => {
    const res = await fetch(`${api.url}/v1/ballots`, {
      method: 'POST', headers: { authorization: 'Bearer tok' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    return [res.status, (await res.json()).error];
  };
  try {
    assert.equal((await fetch(`${api.url}/health`)).status, 200);
    assert.equal((await post(ballot()))[0], 503, 'the ballot that was being checked');
    assert.equal((await post(ballot()))[0], 503, 'and the next one, without waiting for an answer that never comes');
    const health = await fetch(`${api.url}/health`);
    assert.equal(health.status, 503);
    assert.equal((await health.json()).reason, 'prover_unavailable');
    assert.deepEqual(exits, [4], 'the container restarts it');
    assert.equal(op.mempool.size, 0);
  } finally {
    api.close();
  }
});

test('a proof that is not hex and a limb above 32 bits are refused before the prover sees them', async () => {
  const { op, prover } = await operator();
  await assert.rejects(op.submitBallot(ballot({ proof: '€a' })), (e) => e.status === 400);
  for (const bad of [2 ** 32, -1, 1.5, '4294967296', 'x', null, [1]]) {
    await assert.rejects(op.submitBallot(ballot({ nullifier: [...NULLIFIER.slice(0, 7), bad] })), (e) => e.status === 400, String(bad));
  }
  assert.equal(prover.calls.some((c) => c.op === 'ballot'), false);
  await op.submitBallot(ballot({ nullifier: [...NULLIFIER.slice(0, 7), 2 ** 32 - 1] }));
  assert.equal(await op.tick().then((b) => b.ballotRecords), 1);
  assert.equal(op.mempool.size, 0, 'nothing left behind to seal empty batches for');
});

test('one ballot waits per voter, the last one, and nobody can read when it came in', async () => {
  const dataDir = tmp();
  const { op } = await operator({ dataDir });
  const first = await op.submitBallot(ballot());
  const second = await op.submitBallot(ballot({ proof: '0x01' }));
  assert.notEqual(first.commitment, second.commitment);
  assert.equal(op.mempool.size, 1);
  assert.deepEqual(op.receipt(1, KEY), { status: 'pending', commitment: second.commitment });
  const file = path.join(dataDir, 'rollup-operator-v2.json');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /receivedAt|arrivals/);
  assert.equal((await op.tick()).ballotRecords, 1);
  assert.deepEqual(op.receipt(1, KEY), { status: 'settled', commitment: second.commitment, batchNumber: 1 });

  // A file from before: its times are dropped when it is read.
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.receipts = saved.receipts.map(([k, r]) => [k, { ...r, receivedAt: 1 }]);
  op._load({ ...saved, unsettled: [] });
  assert.equal(op.receipt(1, KEY).receivedAt, undefined);
});

test('a newer ballot that arrives while a batch is proved stays pending; the receipt never claims it settled', async () => {
  const prover = createFakeProver({ chainId: 1, rollup: ROLLUP });
  const { op } = await operator({ prover });
  await op.submitBallot(ballot());
  const seal = prover.seal;
  let newer;
  prover.seal = async (...args) => {
    const batch = await seal(...args);
    newer = await op.submitBallot(ballot({ proof: '0x01' }));
    return batch;
  };
  await op.tick();
  prover.seal = seal;
  assert.deepEqual(op.receipt(1, KEY), { status: 'pending', commitment: newer.commitment });
  await op.tick();
  assert.deepEqual(op.receipt(1, KEY), { status: 'settled', commitment: newer.commitment, batchNumber: 2 });
});

test('a batch that does not start where L1 is, is not sent, and nothing is sent after it', async () => {
  const prover = createFakeProver({ chainId: 1, rollup: ROLLUP });
  const { op, l1 } = await operator({ prover });
  const seal = prover.seal;
  prover.seal = async (...args) => ({ ...(await seal(...args)), prev_root: `0x${'77'.repeat(32)}` });
  await op.submitBallot(ballot());
  await assert.rejects(op.tick(), /restore the prover state log/);
  await assert.rejects(op.tick(), /restore the prover state log/);
  assert.deepEqual(l1.sent, []);
  const api = await listen(op, { ballotToken: 'tok' });
  try {
    const health = await fetch(`${api.url}/health`);
    assert.equal(health.status, 503);
    assert.equal((await health.json()).reason, 'prover_state');
  } finally {
    api.close();
  }
});

test('a refused ballot costs no batch, and a newer one from the same voter is kept', async () => {
  const prover = createFakeProver({ chainId: 1, rollup: ROLLUP });
  const { op, l1 } = await operator({ prover });
  const seal = prover.seal;
  const first = await op.submitBallot(ballot());
  let newer;
  prover.seal = async () => {
    newer = await op.submitBallot(ballot({ proof: '0x01' }));
    return { batch_number: null, dropped: [{ election_id: 1, nullifier: NULLIFIER, commitment: first.commitment, reason: 'encrypt it again' }] };
  };
  assert.equal(await op.tick(), null);
  assert.deepEqual(op.receipt(1, KEY), { status: 'pending', commitment: newer.commitment });
  prover.seal = async () => ({
    batch_number: null,
    dropped: [{ election_id: 1, nullifier: NULLIFIER, commitment: newer.commitment, reason: 'encrypt it again' }],
  });
  assert.equal(await op.tick(), null);
  assert.deepEqual(op.receipt(1, KEY), { status: 'rejected', reason: 'encrypt it again' });
  assert.deepEqual(l1.sent, [], 'nothing went to L1');
  assert.equal(op.mempool.size, 0);
  prover.seal = seal;
  assert.equal(await op.tick(), null, 'and nothing is waiting');
});

test('a batch that cannot be proved is reported, and tried again', async () => {
  const prover = createFakeProver({ chainId: 1, rollup: ROLLUP });
  const { op, l1 } = await operator({ prover });
  const seal = prover.seal;
  prover.seal = async () => {
    throw Object.assign(new Error('batch 1 could not be proved; nothing was changed'), { prover: true });
  };
  await op.submitBallot(ballot());
  await assert.rejects(op.tick(), /could not be proved/);
  assert.deepEqual(op.status().unproved, { batchNumber: 1, reason: 'batch 1 could not be proved; nothing was changed' });
  assert.deepEqual(l1.sent, []);
  prover.seal = seal;
  assert.equal((await op.tick()).ballotRecords, 1);
  assert.equal(op.status().unproved, undefined);
});

test('a ballot accepted before the cutoff is sealed in a batch dated before the cutoff', async () => {
  const l1 = stubL1({ cutoff: 30 });
  const cutoff = l1.t + 30;
  const { op } = await operator({ l1 });
  await op.submitBallot(ballot());
  l1.t += 120;
  await op.sync();
  await assert.rejects(op.submitBallot(ballot()), (e) => e.status === 409, 'a new one is too late');
  await op.tick();
  assert.equal(l1.sent[0].timestamp, cutoff - 1);
  assert.ok(l1.t - l1.sent[0].timestamp < MAX_TIMESTAMP_LAG_SECONDS, 'L1 still takes it');

  // Too long ago for L1: the batch carries the real time instead of one L1 would refuse.
  const late = stubL1({ cutoff: 30 });
  const slow = await operator({ l1: late });
  await slow.op.submitBallot(ballot());
  late.t += 20 * 60;
  await slow.op.sync();
  assert.equal(slow.op.batchTimestamp(), late.t);
});

test('without a token ballots are taken only on this machine and the local test chain', async () => {
  assert.equal(openBallotsAllowed({ host: '127.0.0.1', chainId: 31337 }), true);
  assert.equal(openBallotsAllowed({ host: undefined, chainId: '31337' }), true, 'the default host is 127.0.0.1');
  assert.equal(openBallotsAllowed({ host: '0.0.0.0', chainId: 31337 }), false);
  assert.equal(openBallotsAllowed({ host: '127.0.0.1', chainId: 11155111 }), false);
  assert.equal(openBallotsAllowed({ host: '127.0.0.1', chainId: undefined }), false);
  const { op } = await operator();
  const closed = await listen(op, {});
  const open = await listen(op, { openBallots: () => true });
  try {
    const post = (url) => fetch(`${url}/v1/ballots`, { method: 'POST', body: JSON.stringify(ballot()) });
    const refused = await post(closed.url);
    assert.equal(refused.status, 503);
    assert.match((await refused.json()).error, /L2_BALLOT_TOKEN/);
    assert.equal((await post(open.url)).status, 202);
  } finally {
    closed.close();
    open.close();
  }
});
