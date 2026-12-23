// NOT FOR PROFIT — civic public good, not a commercial product.
// Start the v2 operator from the environment (main.mjs and boot.mjs call this once they know
// the rollup is v2: ROLLUP_VERSION=2 or `rollupVersion: 2` in the deployment record).
//
//   ROLLUP_L2_ID             which L2 of the contract (default: the record's l2Id)
//   OPERATOR_PRIVATE_KEY     an operator of it. Without one it only watches: it follows L1,
//                            checks everything and answers questions
//   ROLLUP_DEPLOY_BLOCK      first L1 block to read (default: the record's deployBlock, else 0)
//   L1_CONFIRMATIONS         blocks before a request on L1 counts here (default 0 on 31337, else 5)
//   L2_BATCH_MAX_WAIT_SECONDS  how long ballots wait for a fuller batch (default 0 on 31337; else
//                            the operator spreads about twelve batches over the time that a vote
//                            is open). Each batch costs about 13 million gas, however full. When
//                            the money is short they wait longer, so that it lasts to the result
//   L2_BATCH_BALLOTS         ballots in one batch at most (default 5100)
//   L2_BATCH_LEAST_BALLOTS   so many ballots of an election go into a batch together, except its
//                            last ones (default 1 on 31337, else 5): L1 gets encrypted sums, and
//                            the difference between two should not be one person's ballot
//   ZKV_PROVER_BIN           the prover (default voting_node/prover/target/release/zkv_prover)
//   ZKV_PROVER_WORKERS       commands that start provers, separated by ";", for several machines:
//                            "zkv_prover worker; ssh prover-2 zkv_prover worker". "none": not here.
//                            Empty: what Site admin > Civic votes: proofs says, INSTALL_DIR/provers.json. The
//                            machines that are added there come by themselves (machines.mjs)

import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_BINARY, proverVersion, startProver } from '../prover.mjs';
import { createL1V2 } from './l1.mjs';
import { createMachines } from './machines.mjs';
import { OperatorV2 } from './operator.mjs';

const install = createRequire(import.meta.url)('../../../packages/chain-client/install.js');

function whole(env, name, otherwise) {
  const raw = String(env[name] ?? '').trim();
  if (!raw) return otherwise;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} is not a whole number`);
  return Number(raw);
}

/**
 * Where this L2's files are: a folder of its own under L2_DATA_DIR, because a site can move to
 * another network, and its practice chain can be started anew. Then the contract may have the
 * same address again, but the block that it came with is another one.
 */
export async function dataDirOf(l1, base, deployBlock) {
  // Releases before the site's own pages for these votes had them in the base folder.
  if (existsSync(path.join(base, 'operator.json'))) return base;
  let mark = '';
  if (l1.chainId === 31337) {
    const { hash } = await l1.publicClient.getBlock({ blockNumber: BigInt(deployBlock || 0) });
    mark = `-${hash.slice(2, 10)}`;
  }
  return path.join(base, `v2-${l1.chainId}-${l1.address.slice(2, 10).toLowerCase()}-${l1.l2Id}${mark}`);
}

/**
 * @param {object} opts
 * @param {Record<string, string|undefined>} opts.env
 * @param {number} opts.chainId
 * @param {string} [opts.privateKey]
 * @param {{ deployBlock?: number|null, l2Id?: number|null } | null} [opts.deployment]
 * @param {(...a: unknown[]) => void} [opts.log]
 * @param {object} [opts.deps] for tests: startProver, exit
 */
export async function startV2({ env, chainId, privateKey, deployment = null, log = () => {}, deps = {} }) {
  const l2Id = whole(env, 'ROLLUP_L2_ID', deployment?.l2Id ?? null);
  if (!l2Id) throw new Error('ROLLUP_L2_ID is required: which L2 of the rollup this operator runs');
  const l1 = createL1V2({ rpcUrl: env.L1_RPC, chainId, rollup: env.ROLLUP_ADDRESS, l2Id, privateKey, env });
  const local = Number(chainId) === 31337;
  let state;
  try {
    state = await l1.now();
  } catch (err) {
    throw new Error(`there is no L2 ${l2Id} on a ZkVotingRollupV2 at ${l1.address} (${err.shortMessage || err.message})`);
  }
  if (privateKey && !state.operator) log(`${l1.account} is not an operator of L2 ${l2Id}: it only watches, and helps if a request is overdue`);
  const mock = await l1.isMock();
  if (mock) log('this rollup believes every proof (mock verifiers): TRUSTED settlement, never a binding election');

  const fromBlock = whole(env, 'ROLLUP_DEPLOY_BLOCK', deployment?.deployBlock ?? 0);
  const dataDir = await dataDirOf(l1, env.L2_DATA_DIR || './data', fromBlock);
  const batchBallots = whole(env, 'L2_BATCH_BALLOTS', 5_100);
  const binary = String(env.ZKV_PROVER_BIN || '').trim() || DEFAULT_BINARY;
  const installDir = install.installDir(env);
  const workers = String(env.ZKV_PROVER_WORKERS || '').trim() || (install.readProvers(installDir).here ? '' : 'none');
  // Other machines may come and make proofs. The name of a socket is at most 107 bytes long.
  let join = '';
  if (!mock && installDir) {
    join = path.resolve(dataDir, 'join.sock');
    if (join.length > 100) join = path.join(os.tmpdir(), `zkv-join-${process.pid}.sock`);
    mkdirSync(path.dirname(join), { recursive: true });
  }
  const prover = await (deps.startProver || startProver)({
    chainId: Number(chainId),
    rollup: l1.address,
    l2Id,
    dataDir: path.join(dataDir, 'prover'),
    workers,
    join,
    batchBallots,
    proofs: !mock,
    binary,
    log,
    // Without its prover this process can only refuse ballots. End it: the container's restart
    // policy brings both back, and the operator goes on from its files.
    onExit: (code) => {
      log(`the prover service stopped (code ${code}); restarting the operator`);
      (deps.exit || process.exit)(4);
    },
  });
  const operator = new OperatorV2({
    l1,
    prover,
    dataDir,
    fromBlock,
    confirmations: whole(env, 'L1_CONFIRMATIONS', local ? 0 : 5),
    maxWaitSeconds: whole(env, 'L2_BATCH_MAX_WAIT_SECONDS', local ? 0 : null),
    batchBallots,
    atLeast: whole(env, 'L2_BATCH_LEAST_BALLOTS', local ? 1 : 5),
    proofs: !mock,
    log,
  });
  try {
    await operator.init();
  } catch (err) {
    await prover.stop?.();
    throw err;
  }
  if (installDir) {
    if (join && workers === 'none') log('this machine makes no proofs: they come from the machines in Site admin > Civic votes: proofs');
    operator.machines = createMachines({ socket: join, known: () => install.readProvers(installDir).machines, version: proverVersion(binary), log });
  }
  log(`operator of L2 ${l2Id} on ${l1.address}; the key for sealed ballots is ${operator.sealKeys.publicKey}`);
  return { l1, operator };
}
