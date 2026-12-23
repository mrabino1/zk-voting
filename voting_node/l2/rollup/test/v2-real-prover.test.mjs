// NOT FOR PROFIT — civic public good, not a commercial product.
// OPT-IN, slow: an election on ZkVotingRollupV2 with real proofs and the real verifiers on
// Anvil, in two parts of 83 KB for each proof: requests, ordinary ballots, one ballot that its
// voter brings to L1 without the operator, the end, and the result.
//
// And a second one, where the operator makes no proofs and another machine makes them all.
//
//   npm run prover:build && npm run ballot:build
//   ZKV_E2E_REAL_PROVER=1 node --test l2/rollup/test/v2-real-prover.test.mjs
//
// About 5 minutes on 4 cores. Needs 10 GB of memory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import express from 'express';

import { openBooth } from '../../../packages/ballot/booth.js';
import { nodeBallotMaker } from '../../../packages/ballot/node.js';
import { operatorDoor } from '../../../apps/node/src/routes/l2.mjs';
import { startWorker, versionOf, workFor } from '../../../prover/box/box.mjs';
import { DEFAULT_BINARY } from '../prover.mjs';
import { hashOf } from '../v2/machines.mjs';
import { skipV2, startWorld, until } from './helpers/v2.mjs';

const install = createRequire(import.meta.url)('../../../packages/chain-client/install.js');

const skip = process.env.ZKV_E2E_REAL_PROVER !== '1' ? 'opt-in: set ZKV_E2E_REAL_PROVER=1 (slow)' : skipV2;

let world;
let maker;
after(async () => {
  maker?.close();
  await world?.close();
});

test('an election with real proofs', { skip, timeout: 3_600_000 }, async () => {
  world = await startWorld({ verifier: 'fri' });
  maker = nodeBallotMaker();
  const a = await world.operator();
  const since = Date.now();
  const log = (what) => console.log(`${((Date.now() - since) / 1000).toFixed(0).padStart(5)} s  ${what}`);
  const settled = async (number, what) => {
    await until(async () => (await a.op.tick(), a.op.l2.finalized >= number), { tries: 2000, ms: 500, what });
    log(`${what}: batch ${number} is final on L1`);
    assert.deepEqual(a.op.status().troubles, {});
  };
  assert.equal(a.op.status().trustedSettlement, false);

  const e = await (await world.election(a, { voters: 7, startsIn: 7200 })).create();
  await until(async () => (await a.op.prover.request('status')).batches >= 1);
  await a.op.tick();
  const sealed = async () => (await a.op.prover.request('status')).batches;
  await settled(await sealed(), 'the election and its roll');
  await world.anvil.warp(7300);
  await a.op.follow();

  const booth = await openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: a.url, election: e.id, maker });
  for (const [i, choices] of [[1, 0], [2, 0], [1, 1], [0, 1], [1, 0]].entries()) await booth.vote({ secret: e.people[i].secret, choices });
  log('five ballots are with the operator');
  await a.op.tick();
  const withBallots = await sealed();
  await settled(withBallots, 'five ballots');

  // Another voter goes to L1. Whoever makes the proof for it learns no more than the operator.
  const own = await openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: a.url, election: e.id, maker });
  await assert.rejects(async () => {
    const stop = globalThis.fetch;
    globalThis.fetch = (url, init) => (String(url).endsWith('v2/ballots') ? Promise.reject(new Error('the operator refuses')) : stop(url, init));
    try {
      await own.vote({ secret: e.people[5].secret, choices: [2, 1] });
    } finally {
      globalThis.fetch = stop;
    }
  }, /the operator refuses/);
  const f = await a.op.prover.request('force', own.ballot());
  log('its proof for L1 is made');
  await a.l1.bring('forcedBallots', BigInt(f.claim), f.proof);
  await a.l1.send('forceBallot', [world.place.l2Id, e.id, f.nullifier, f.roll, f.key, f.commitment, own.ballot().ballot]);
  await a.op.tick();
  await settled(await sealed(), 'the forced ballot');
  assert.equal(await booth.counted(own.ballot().nullifier), true);

  await world.anvil.warp(3600);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'closing'), { what: 'the end' });
  await a.op.tick();
  await settled(await sealed(), 'the end');
  await e.guardian(0, 'open', e.dir);
  await e.guardian(1, 'open', e.dir);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'counted'), { ms: 500, what: 'the result' });
  log('the result is on L1');
  assert.deepEqual(a.op.elections.get(e.id).result.totals, [1, 3, 2, 3, 3]);
  assert.equal(a.op.elections.get(e.id).result.ballots, 6);
  for (const line of world.lines.filter((l) => /batch|failed/.test(l))) console.log(line);
});

test('proofs from another machine only', { skip, timeout: 3_600_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zkv-install-'));
  const token = 'a-code-that-somebody-has-pasted';
  install.writeJsonFile(dir, install.INSTALL_FILES.provers, { here: false, machines: [{ id: 'box', name: 'box', hash: hashOf(token) }] });
  const w = await startWorld({ verifier: 'fri', env: { INSTALL_DIR: dir } });
  const a = await w.operator();
  // The site is in between, as in real life.
  const app = express().use('/l2', operatorDoor({ l2Url: a.url }));
  const site = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const stop = new AbortController();
  const binary = process.env.ZKV_PROVER_BIN || DEFAULT_BINARY;
  const worker = startWorker(binary, (why) => assert.ok(stop.signal.aborted, why));
  t.after(async () => {
    stop.abort();
    worker.stop();
    site.closeAllConnections();
    site.close();
    await w.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await (await w.election(a, { voters: 7, startsIn: 7200 })).create();
  const sealed = await until(async () => (await a.op.prover.request('status')).batches, { what: 'a batch' });
  await a.op.tick();
  assert.equal(a.op.machines.list()[0].state, 'never', 'it waits for a machine');
  assert.ok(a.op.l2.finalized < sealed);
  await worker.started;
  const work = workFor({ site: `http://127.0.0.1:${site.address().port}`, token, version: versionOf(binary), worker, signal: stop.signal });
  work.catch(() => {});
  await until(async () => (await a.op.tick(), a.op.l2.finalized >= sealed), { tries: 2000, ms: 500, what: 'its proof on L1' });
  assert.deepEqual(a.op.status().troubles, {});
  assert.ok(a.op.machines.list()[0].jobs >= 3);
});
