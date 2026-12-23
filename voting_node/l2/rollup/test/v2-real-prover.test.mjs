// NOT FOR PROFIT — civic public good, not a commercial product.
// OPT-IN, slow: the v2 operator with the real Rust prover service (default shape, so the
// production circuits and the verifying key compiled into FriBatchVerifier) against
// ZkVotingRollupV2 on Anvil, deployed by script/DeployV2.s.sol with the FRI verifiers.
// An election: CREATE + two REGISTERs, one L2 ballot, one forced ballot proved for L1 and
// queued with forceBallot, then CLOSE: four batches, each proved, committed, verified on L1
// with its ~160 KB proof, and executed.
//
//   (cd voting_node/prover && cargo build --release)
//   ZKV_E2E_REAL_PROVER=1 node --test l2/rollup/test/v2-real-prover.test.mjs
//
// About 10-20 minutes on 4 cores (circuit build 2-3 min, then each batch's proof: the first
// batch's lanes take ~220 s). Needs more than 12 GB of RAM: the Keccak last layer of the
// default shape peaked above 11.8 GB, and a 16 GB container shared with other work OOM-killed it.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { DEFAULT_BINARY, startProver } from '../prover.mjs';
import { createL1V2 } from '../v2/l1.mjs';
import { OperatorV2 } from '../v2/operator.mjs';
import { DEV_KEY, OPERATOR_ADDRESS, OPERATOR_KEY, deployV2, foundryAvailable, startAnvil } from './helpers/anvil.mjs';

const skip =
  process.env.ZKV_E2E_REAL_PROVER !== '1'
    ? 'opt-in: set ZKV_E2E_REAL_PROVER=1 (slow, needs the prover built and Foundry)'
    : !existsSync(DEFAULT_BINARY)
      ? 'zkv_prover not built (cd voting_node/prover && cargo build --release)'
      : !foundryAvailable()
        ? 'Foundry (anvil, forge) not installed'
        : false;

let anvil;
let prover;
after(async () => {
  await prover?.stop();
  anvil?.stop();
});

const strip = ({ id, ok, ...rest }) => rest;

test('a v2 election settles on L1 with real FRI proofs', { skip, timeout: 3_600_000 }, async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'zkv-l2v2-real-'));
  const log = (...m) => console.log(new Date().toISOString(), ...m);
  try {
    anvil = await startAnvil();
    const deployment = deployV2(anvil.rpcUrl, { verifier: 'fri', operator: OPERATOR_ADDRESS });
    const l1 = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: OPERATOR_KEY });
    const clerk = createL1V2({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: DEV_KEY });
    assert.equal(await l1.isMockVerifier(), false);

    let t = Date.now();
    prover = await startProver({ chainId: 31337, rollup: l1.address, stateLog: path.join(dataDir, 'prover-state.log'), testHelpers: true, log });
    log(`prover ready in ${((Date.now() - t) / 1000).toFixed(1)} s, shape ${JSON.stringify(prover.shape)}`);
    const op = await new OperatorV2({ l1, prover, chainId: 31337, dataDir, log }).init();

    const { joint_key } = await prover.request('test_key', { secret: '31337' });
    const voters = [
      { trapdoor: [1, 2, 3, 4], secret: [5, 6, 7, 8] },
      { trapdoor: [9, 10, 11, 12], secret: [13, 14, 15, 16] },
    ];
    const commitments = [];
    for (const v of voters) commitments.push((await prover.request('identity', v)).commitment);

    const now = await anvil.now();
    await clerk.send('createElection', [`0x${'09'.repeat(32)}`, now + 600, now + 3600, [3], joint_key.map(BigInt)]);
    await clerk.send('registerVoters', [1, commitments]);

    const settle = async (label) => {
      const t0 = Date.now();
      const b = await op.tick();
      log(`${label}: batch ${b.batchNumber} proved in ${Number(b.provingSeconds).toFixed(1)} s, settled in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      assert.ok(b.txs.commit && b.txs.verify && b.txs.execute, `${label} settled`);
      return b;
    };
    const b1 = await settle('create + register');
    assert.equal(b1.priorityRecords, 3);

    // Voting opens. Voter 1 votes through L2; voter 2 forces a ballot through L1.
    await anvil.warp(700);
    await op.sync();
    const ballot = strip(await prover.request('voter_prove', { election_id: 1, ...voters[0], choices: [2], seed: 7 }));
    const receipt = await op.submitBallot({ electionId: 1, nullifier: ballot.nullifier, ciphertexts: ballot.ciphertexts, proof: ballot.proof });
    assert.equal(receipt.status, 'pending');
    const b2 = await settle('one L2 ballot');
    assert.equal(b2.ballotRecords, 1);

    const late = strip(await prover.request('voter_prove', { election_id: 1, ...voters[1], choices: [1], seed: 8 }));
    t = Date.now();
    const forced = await prover.forceProve(late);
    log(`forced ballot proved in ${((Date.now() - t) / 1000).toFixed(1)} s`);
    const flat = forced.ciphertexts.flatMap(([c1, c2]) => [...c1, ...c2]).map(BigInt);
    await clerk.send('forceBallot', [1, forced.eligible_root, forced.nullifier, flat, forced.proof]);
    const b3 = await settle('forced ballot');
    assert.equal(b3.ballotRecords, 1);
    assert.equal(await l1.read('openPriorityRequests'), 0n);

    await anvil.warp(3600);
    await clerk.send('closeElection', [1]);
    await settle('close');
    const e = await l1.read('election', [1]);
    assert.equal(e.status, 3, 'Closed');
    assert.equal(e.ballotCount, 2);
    assert.equal(await l1.read('totalBatchesExecuted'), 4n);
    assert.equal((await prover.status()).state_root, await l1.read('executedStateRoot'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
