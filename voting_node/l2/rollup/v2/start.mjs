// NOT FOR PROFIT — civic public good, not a commercial product.
// Start the v2 operator from the environment (main.mjs and boot.mjs call this once they know
// the rollup is v2: ROLLUP_VERSION=2 or `rollupVersion: 2` in the deployment record).
//
//   L1_SUBMIT_MODE           public | private-builder (see ./submit.mjs; required off chain 31337)
//   L1_PRIVATE_SUBMIT_RPC    the builder / private-transaction RPC for private-builder
//   ZKV_PROVER_BIN           the prover service binary (default voting_node/prover/target/release/zkv_prover)
//   ZKV_PROVER_SHAPE         prioritySlots,ballotSlots,ballotChunks. Only the default shape
//                            matches the verifying key in FriBatchVerifier; a smaller one is
//                            for a rollup deployed with VERIFIER=mock (faster local runs).
//   ROLLUP_DEPLOY_BLOCK      first L1 block to read (default: the record's deployBlock, else 0)

import path from 'node:path';

import { DEFAULT_BINARY, startProver } from '../prover.mjs';
import { createL1V2 } from './l1.mjs';
import { OperatorV2 } from './operator.mjs';
import { submitSettings } from './submit.mjs';

/** Parse ZKV_PROVER_SHAPE ("4,8,4"); null for the default shape. */
export function proverShape(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const parts = text.split(',').map((x) => Number(x.trim()));
  if (parts.length !== 3 || !parts.every((n) => Number.isInteger(n) && n > 0)) {
    throw new Error('ZKV_PROVER_SHAPE is prioritySlots,ballotSlots,ballotChunks (three positive integers)');
  }
  return parts;
}

/**
 * @param {object} opts
 * @param {Record<string, string|undefined>} opts.env
 * @param {number} opts.chainId
 * @param {string} opts.privateKey operator key
 * @param {{ deployBlock?: number|null } | null} [opts.deployment]
 * @param {(...a: unknown[]) => void} [opts.log]
 * @param {object} [opts.deps] test seams: createL1V2, startProver, exit
 * @returns {Promise<{ l1: object, operator: OperatorV2 }>}
 */
export async function startV2({ env, chainId, privateKey, deployment = null, log = () => {}, deps = {} }) {
  const submit = submitSettings(env, chainId);
  const makeL1 = deps.createL1V2 || createL1V2;
  const l1 = makeL1({ rpcUrl: env.L1_RPC, chainId, rollup: env.ROLLUP_ADDRESS, privateKey, submit, env });
  if (!(await l1.isV2())) throw new Error(`rollup at ${l1.address} is not a ZkVotingRollupV2 (set ROLLUP_VERSION=1 or fix the deployment record)`);

  const shape = proverShape(env.ZKV_PROVER_SHAPE);
  const mock = await l1.isMockVerifier();
  if (shape && !mock) {
    throw new Error('ZKV_PROVER_SHAPE is set but the rollup verifies real proofs: only the default shape matches FriBatchVerifier');
  }
  if (mock) log('v2 rollup settles against MockBatchVerifier: TRUSTED settlement, never a binding election');
  if (submit.mode === 'public' && Number(chainId) !== 31337) {
    log('L1_SUBMIT_MODE=public off the local chain: verifyBatch is ~160 KB; most public RPCs refuse transactions over 128 KB');
  }

  const dataDir = env.L2_DATA_DIR || './data';
  const start = deps.startProver || startProver;
  const prover = await start({
    chainId: Number(chainId),
    rollup: l1.address,
    stateLog: path.join(dataDir, 'prover-state.log'),
    shape: shape || undefined,
    binary: String(env.ZKV_PROVER_BIN || '').trim() || DEFAULT_BINARY,
    log: (line) => log(line),
    // Without its prover this process can only refuse ballots. End it: the container's restart
    // policy brings both back, and the operator picks up from its files.
    onExit: (code) => {
      log(`the prover service stopped (code ${code}); restarting the operator`);
      (deps.exit || process.exit)(4);
    },
  });
  const fromBlock = /^\d+$/.test(String(env.ROLLUP_DEPLOY_BLOCK || '').trim())
    ? Number(env.ROLLUP_DEPLOY_BLOCK)
    : (deployment?.deployBlock ?? 0);
  const operator = new OperatorV2({
    l1,
    prover,
    chainId,
    dataDir,
    fromBlock,
    batchMaxWaitSeconds:
      env.L2_BATCH_MAX_WAIT_SECONDS != null && env.L2_BATCH_MAX_WAIT_SECONDS !== ''
        ? Number(env.L2_BATCH_MAX_WAIT_SECONDS)
        : Number(chainId) === 31337
          ? 0
          : 600,
    log,
  });
  try {
    await operator.init();
  } catch (err) {
    await prover.stop?.();
    throw err;
  }
  log(`v2 operator for ${l1.address}: prover shape ${JSON.stringify(prover.shape)}, submit mode ${submit.mode}`);
  return { l1, operator };
}
