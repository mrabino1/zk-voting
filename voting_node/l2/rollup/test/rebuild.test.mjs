// NOT FOR PROFIT — civic public good, not a commercial product.
// Rebuilding the operator's state file from L1 (scripts/rebuild-from-l1.mjs) against a real
// L1 (Anvil + DeployLocal): commit batches, lose the file, rebuild, compare roots, keep
// batching, and close with the right sum. Skipped without Foundry (fails in CI).

import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import * as bc from '../../../apps/node/public/ballot-crypto.js';
import { createL1 } from '../l1.mjs';
import { Operator } from '../operator.mjs';
import { LOST_REASON, STATE_FILE, rebuildFromL1 } from '../rebuild.mjs';
import { main as cli } from '../scripts/rebuild-from-l1.mjs';
import { DEV_KEY, deployLocal, foundryAvailable, startAnvil } from './helpers/anvil.mjs';

const skip = foundryAvailable() ? false : process.env.CI === 'true' ? false : 'Foundry (anvil, forge) not installed';
const toHex32 = (v) => `0x${BigInt(v).toString(16).padStart(64, '0')}`;
const stateJson = (op) => JSON.stringify(op.state.toJSON());

let anvil;
let l1;
let deployment;
let ctx;
let tmp;

before(async () => {
  if (skip) return;
  anvil = await startAnvil();
  deployment = deployLocal(anvil.rpcUrl);
  l1 = createL1({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: DEV_KEY });
  ctx = bc.contextOf({ chainId: 31337, rollup: l1.address });
  tmp = mkdtempSync(path.join(os.tmpdir(), 'zkv-rebuild-'));
});

after(() => {
  anvil?.stop();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const newOperator = (dataDir) => new Operator({ l1, dataDir, chainId: 31337, allowMockProofs: true }).init();

async function createElection({ k = 2, voters = 6 } = {}) {
  const now = await anvil.now();
  const guardians = [1, 2, 3].map((index) => ({ index, id: bc.identityKeypair(), poly: bc.dealPolynomial(k) }));
  const receipt = await l1.send('createElection', [
    {
      jurisdictionId: deployment.jurisdictionId,
      startTime: BigInt(now + 2 * 3600),
      cutoffTime: BigInt(now + 30 * 24 * 3600),
      questionSizes: [3],
      minBallots: 5,
      registrar: l1.account,
      officer: l1.account,
      guardians: guardians.map((g) => g.id.key),
      threshold: k,
      ballotSpecHash: toHex32(7),
      metadataURI: 'ipfs://ballot',
    },
  ]);
  const { parseEventLogs } = await import('viem');
  const electionId = Number(parseEventLogs({ abi: (await import('../l1.mjs')).ROLLUP_ABI, logs: receipt.logs, eventName: 'ElectionCreated' })[0].args.electionId);
  for (const g of guardians) {
    const c = bc.commitGuardian({ ctx, electionId, index: g.index, polynomial: g.poly, identitySecret: g.id.secret });
    await l1.send('commitGuardian', [electionId, g.index, c.cx, c.cy, c.pok, c.auth]);
  }
  await anvil.warp(3601);
  await l1.send('finalizeKey', [electionId]);
  const jointKey = bc.jointKeyOf(guardians.map((g) => g.poly.commitments));
  const people = Array.from({ length: voters }, (_, i) => ({ secret: 1000n * BigInt(electionId) + BigInt(i) + 1n }));
  await l1.send('registerVoters', [electionId, people.map((v) => bc.poseidon2(7n, v.secret))]);
  return { electionId, guardians, jointKey, people, k };
}

function castWith(op, election) {
  return (i, choice) => {
    const { electionId, jointKey, people } = election;
    const nullifier = bc.nullifierOf(people[i].secret, electionId);
    const ballot = bc.encryptBallot({ ctx, electionId, nullifier, jointKey, optionCount: 3, choice });
    return op.submitBallot({ electionId, nullifier, ...ballot });
  };
}

async function decryptTotals(election) {
  const { electionId, guardians, k } = election;
  const info = await l1.read('election', [electionId]);
  const acc = (await l1.read('accumulator', [electionId])).map((w) => [
    [w[0], w[1]],
    [w[2], w[3]],
  ]);
  const secretShare = (j) => guardians.reduce((s, d) => (s + bc.evalPolynomial(d.poly.coefficients, j)) % bc.ORDER, 0n);
  const subset = [1, 2].slice(0, k);
  const sharesByIndex = {};
  for (const j of subset) {
    sharesByIndex[j] = bc
      .decryptionShares({ ctx, electionId, index: j, secretShare: secretShare(j), accumulator: acc })
      .map((s) => [s.dX, s.dY]);
  }
  return { ballotCount: Number(info.ballotCount), totals: bc.openTotals({ accumulator: acc, sharesByIndex, subset, ballotCount: Number(info.ballotCount) }) };
}

test('the operator state is rebuilt from L1 and batching continues', { skip, timeout: 900_000 }, async () => {
  const d1 = path.join(tmp, 'op1');
  const op1 = await newOperator(d1);
  const e1 = await createElection();
  assert.deepEqual((await op1.tick()).ops, { create: 1, register: 6 });
  await anvil.warp(3601);
  await op1.sync();
  const cast1 = castWith(op1, e1);

  // Batch 2: three ballots. A copy of the file is taken here ("last night's backup").
  for (const [i, choice] of [0, 1, 2].entries()) await cast1(i, choice);
  await op1.tick();
  const backupA = path.join(tmp, 'backup-a.json');
  copyFileSync(path.join(d1, STATE_FILE), backupA);

  // Batch 3: one new ballot and one revote (voter 0 moves 0 → 2).
  await cast1(3, 2);
  await cast1(0, 2);
  await op1.tick();
  // One ballot waits for a batch when a second copy is taken; one more arrives after it.
  const pending = await cast1(4, 1);
  const backupB = path.join(tmp, 'backup-b.json');
  copyFileSync(path.join(d1, STATE_FILE), backupB);
  const lostReceipt = await cast1(5, 0);
  const committedRoot = op1.last.stateRoot; // batch 3's root, as L1 stored it
  assert.equal(Number(await l1.read('totalBatchesCommitted')), 3);

  // Disaster: the l2-data volume is gone.
  rmSync(d1, { recursive: true, force: true });
  const d2 = path.join(tmp, 'op2');

  // From L1 alone the open election cannot be rebuilt: its ballot vectors were never on L1.
  const bare = await rebuildFromL1(l1, { dataDir: d2 });
  assert.equal(bare.ok, false);
  assert.deepEqual(bare.report.unrecoverableElections, [{ electionId: e1.electionId, ballotsWithoutVector: 4 }]);
  assert.equal(existsSync(path.join(d2, STATE_FILE)), false, 'nothing is written');

  // The older copy lacks batch 3's vectors.
  const partial = await rebuildFromL1(l1, { dataDir: d2, sources: [backupA] });
  assert.equal(partial.ok, false);
  assert.equal(partial.report.unrecoverableElections[0].electionId, e1.electionId);

  // Both copies together, plus the node's receipts.
  const nodeReceipts = [pending, lostReceipt].map((r) => ({ electionId: r.electionId, nullifier: BigInt(r.nullifier), commitment: BigInt(r.commitment) }));
  const rebuilt = await rebuildFromL1(l1, { dataDir: d2, sources: [backupA, backupB], nodeReceipts });
  assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt.report));
  assert.equal(rebuilt.report.written, true);
  assert.equal(rebuilt.report.stateRoot, committedRoot.toString());
  assert.deepEqual(rebuilt.report.requeued, [{ electionId: e1.electionId, nullifier: pending.nullifier }]);
  assert.deepEqual(rebuilt.report.lostBallots, [{ electionId: e1.electionId, nullifier: lostReceipt.nullifier, canCastAgain: true }]);

  // A second run refuses to overwrite, from the library and from the CLI.
  await assert.rejects(rebuildFromL1(l1, { dataDir: d2 }), /already exists/);
  const out = { lines: [], log(...a) { this.lines.push(a.join(' ')); }, error(...a) { this.lines.push(a.join(' ')); } };
  const env = { L1_RPC: anvil.rpcUrl, L1_CHAIN_ID: '31337', ROLLUP_ADDRESS: deployment.rollup, L2_DATA_DIR: d2 };
  assert.equal(await cli([], { ...env }, out), 1);
  assert.match(out.lines.join('\n'), /already exists; pass --force/);

  // The rebuilt operator picks up where the lost one stopped.
  const op2 = await newOperator(d2);
  assert.equal(op2.state.root, op2.last.stateRoot);
  assert.equal(op2.receipt(e1.electionId, pending.nullifier).status, 'pending');
  assert.equal(op2.receipt(e1.electionId, lostReceipt.nullifier).status, 'rejected');
  assert.equal(op2.receipt(e1.electionId, lostReceipt.nullifier).reason, LOST_REASON);
  assert.equal(op2.receipt(e1.electionId, bc.nullifierOf(e1.people[0].secret, e1.electionId)).status, 'settled');
  const b4 = await op2.tick();
  assert.equal(b4.batchNumber, 4);
  assert.equal(b4.ops.ballots, 1, 'the queued ballot is batched');
  // The voter whose ballot was lost casts again through the normal path.
  await castWith(op2, e1)(5, 0);
  await op2.tick();

  // Close: the sum on L1 includes every ballot, with the revote counted once.
  await anvil.warp(31 * 24 * 3600);
  await l1.send('closeElection', [e1.electionId]);
  await op2.tick();
  const { ballotCount, totals } = await decryptTotals(e1);
  assert.equal(ballotCount, 6);
  // Voter 0: 2 (revote), 1: 1, 2: 2, 3: 2, 4: 1, 5: 0.
  assert.deepEqual(totals, [1n, 2n, 3n]);

  // With every election closed, L1 alone is enough, and the file equals the live one.
  const d3 = path.join(tmp, 'op3');
  const fromL1 = await rebuildFromL1(l1, { dataDir: d3 });
  assert.equal(fromL1.ok, true, JSON.stringify(fromL1.report));
  const op3 = await newOperator(d3);
  assert.equal(stateJson(op3), stateJson(op2));
  assert.equal(op3.nextRequest, op2.nextRequest);
  assert.equal(String(op3.last.commitment), String(op2.last.commitment));

  // --force keeps a copy of the replaced file, and batching goes on from the rebuild.
  assert.equal(await cli(['--force', '--data-dir', d3], { ...env }, out), 0);
  assert.ok(readdirSync(d3).some((f) => f.startsWith(`${STATE_FILE}.bak-`)));
  const op4 = await newOperator(d3);
  const e2 = await createElection({ voters: 2 });
  const b = await op4.tick();
  assert.deepEqual(b.ops, { create: 1, register: 2 });
  assert.equal(BigInt(await l1.read('executedStateRoot')), op4.state.root);
  assert.equal(JSON.parse(readFileSync(path.join(d3, STATE_FILE), 'utf8')).batches.at(-1).batchNumber, b.batchNumber);
  assert.ok(e2.electionId > e1.electionId);
});
