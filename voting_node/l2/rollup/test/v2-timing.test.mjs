// NOT FOR PROFIT — civic public good, not a commercial product.
// When a v2 operator makes its batches: often enough for voters, seldom enough that the money lasts
// to the result, and always so that the ballots are on L1 when the vote ends. The clock, L1 and the
// prover are made up here; v2-operator.test.mjs has the real ones.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { GAS } from '../v2/gas.mjs';
import { OperatorV2 } from '../v2/operator.mjs';

const HOUR = 3600;
const GWEI = 10n ** 9n;
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A vote of `hours`, with a ballot every half minute, and what the operator does with it. `gas`: what its money is worth. */
async function run({ hours, gas = 10n ** 12n, maxWaitSeconds = null, batchBallots = 5_100, every = 30, down = null, l1 = {}, others = [] }) {
  const start = 1_800_000_000;
  const end = start + hours * HOUR;
  const world = { t: start, waiting: 0, last: start - 1200, next: 2, requests: 2, wei: gas * GWEI, batches: [], ballots: 0 };
  const dir = mkdtempSync(path.join(tmpdir(), 'zkv-timing-'));
  dirs.push(dir);
  const op = new OperatorV2({
    dataDir: dir,
    maxWaitSeconds,
    batchBallots,
    atLeast: 5,
    proofs: true,
    now: () => world.t * 1000,
    l1: {
      address: '0x1',
      l2Id: 1,
      account: '0x2',
      // Two thirds of a gwei: with the margin for a rising price it is reckoned as one.
      publicClient: { getBalance: async () => world.wei, getGasPrice: async () => (GWEI * 2n) / 3n + 1n },
      read: async () => ({ time: world.closedAt ?? start - 5000 }),
      ...l1,
    },
    prover: {
      request: async (what, fields) => {
        if (what === 'status') return { batches: world.batches.length, waiting: world.waiting, requests: world.requests, nextRequest: world.next, time: world.last };
        if (what === 'election') return { waiting: world.waiting };
        assert.equal(what, 'seal');
        const batch = { at: world.t, time: fields.time, ballots: fields.time < end ? world.waiting : 0, requests: fields.time < end ? 0 : world.requests - world.next };
        if (!batch.ballots && !batch.requests) return { batch: null, dropped: [] };
        if (batch.ballots) world.waiting = 0;
        if (batch.requests) world.next = world.requests;
        world.last = fields.time;
        world.batches.push(batch);
        world.wei -= GAS.batch * GWEI;
        return { batch: { number: world.batches.length, ...batch }, dropped: [] };
      },
    },
  });
  op.elections.set(1, { election: 1, status: 'open', created: 0, lastRequest: 1, start, end, shares: [] });
  others.forEach((e, i) => op.elections.set(i + 2, { election: i + 2, created: 0, lastRequest: 1, start: start - 9000, end: start - 1000, shares: [], ...e }));
  const waits = [];
  for (; world.t < end + 20 * 60; world.t += every) {
    const isDown = down && world.t >= end + down[0] && world.t < end + down[1];
    if (world.t < end && !isDown) {
      world.waiting += 1;
      world.ballots += 1;
      op.firstBallotAt ??= op.now();
    }
    if (isDown) continue;
    op.l2 = { time: world.t, operator: true, overdue: false, committed: world.batches.length, finalized: world.batches.length };
    op.l1TimeAt = op.now();
    op.wait = await op._wait(op.time());
    if (world.t < end) waits.push(op.wait);
    await op.seal();
    if (world.t >= end && !world.waiting && world.closedAt == null) {
      // The end of the vote is on L1.
      Object.assign(world, { closedAt: world.t, requests: world.requests + 1 });
      Object.assign(op.elections.get(1), { status: 'closing', closing: world.requests - 1 });
    }
  }
  const after_ = world.batches.filter((b) => b.at >= end);
  return { ...world, end, start, waits, whileOpen: world.batches.filter((b) => b.at < end), after: after_, gasLeft: world.wei / GWEI };
}

test('a day of voting takes a dozen batches, and not one every ten minutes', async () => {
  const day = await run({ hours: 12 });
  assert.ok(day.whileOpen.length >= 11 && day.whileOpen.length <= 13, `${day.whileOpen.length} batches`);
  assert.ok(day.waits.every((w) => w === HOUR));
  // Nobody waits longer than was said.
  day.whileOpen.reduce((before, b) => (assert.ok(b.at - before <= HOUR + 60), b.at), day.start);
  assert.equal(day.waiting, 0);
  // Two more: the last ballots, in the name of a moment before the end, and then the end itself.
  assert.deepEqual(day.after.map((b) => [b.time < day.end, b.requests]), [[true, 0], [false, 1]]);
  assert.ok(day.after[1].at - day.end <= 60, 'the guardians can begin at once');
});

test('short votes and long ones', async () => {
  const hour = await run({ hours: 1 });
  assert.ok(hour.waits.every((w) => w === 600));
  assert.ok(hour.whileOpen.length <= 7);
  const week = await run({ hours: 7 * 24, every: 300 });
  assert.ok(week.waits.every((w) => w === 6 * HOUR), 'never longer than six hours');
  assert.ok(week.whileOpen.length <= 29);
});

test('shortly before the end everything that is here goes to L1', async () => {
  for (const hours of [2, 12, 72]) {
    const v = await run({ hours });
    const [last] = v.whileOpen.slice(-1);
    assert.ok(v.end - last.at <= 15 * 60, `${hours} hours: the last batch came ${v.end - last.at} s before the end`);
  }
  // So a server that is gone from two minutes before the end until too late loses what came in the last minutes, and no more.
  const gone = await run({ hours: 12, down: [-120, 19 * 60] });
  assert.ok(gone.whileOpen.at(-1).at >= gone.end - 15 * 60);
  assert.ok(gone.waiting <= 30, `${gone.waiting} of ${gone.ballots} ballots were not on L1`);
});

test('with little money the batches are fewer, and enough is left for the end and the result', async () => {
  const { batch, result } = GAS;
  for (const spare of [0n, 1n, 3n, 7n]) {
    const v = await run({ hours: 12, gas: (spare + 3n) * batch + result + 1_000_000n });
    assert.equal(v.waiting, 0, 'every ballot is on L1');
    assert.ok(v.whileOpen.length <= Number(spare) + 1, `${v.whileOpen.length} batches with money for ${spare} besides the end`);
    assert.ok(v.gasLeft >= result, `the result can be paid, with ${v.gasLeft} left`);
  }
  // Others that wait for their guardians have their share of it, and one that starts next week has none yet.
  const alone = await run({ hours: 12, gas: 8n * batch + result });
  const besides = await run({ hours: 12, gas: 8n * batch + result, others: [{ status: 'closing', closing: 0 }] });
  assert.ok(besides.whileOpen.length < alone.whileOpen.length);
  assert.ok(besides.gasLeft >= 2n * result, 'enough for both results');
  const later = await run({ hours: 12, gas: 8n * batch + result, others: [{ status: 'open', start: 1_800_000_000 + 7 * 24 * HOUR, end: 1_800_000_000 + 8 * 24 * HOUR }] });
  assert.equal(later.whileOpen.length, alone.whileOpen.length);
  // More money, more batches.
  const rich = await run({ hours: 12, gas: 10n ** 12n });
  const poor = await run({ hours: 12, gas: 5n * batch + result });
  assert.ok(poor.whileOpen.length < rich.whileOpen.length);
});

test('a wait that somebody has set stays, unless the money is short', async () => {
  const set = await run({ hours: 12, maxWaitSeconds: 1800 });
  assert.ok(set.waits.every((w) => w === 1800));
  const short = await run({ hours: 12, maxWaitSeconds: 600, gas: 6n * GAS.batch + GAS.result });
  assert.ok(short.waits[0] > 600, `${short.waits[0]}`);
  assert.ok(short.gasLeft >= GAS.result);
  const none = await run({ hours: 1, maxWaitSeconds: 0 });
  assert.ok(none.waits.every((w) => w === 0));
});

test('a full batch goes at once, and L1 that does not answer stops nothing', async () => {
  const full = await run({ hours: 12, batchBallots: 100 });
  assert.ok(full.whileOpen.length >= 14, 'about every fifty minutes');
  const silent = await run({ hours: 12, l1: { publicClient: { getBalance: async () => Promise.reject(new Error('no answer')), getGasPrice: async () => 1n } } });
  assert.ok(silent.waits.every((w) => w === HOUR));
});
