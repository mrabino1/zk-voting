#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Puts ZkVotingRollupV2 on a test chain, and starts an L2 on it, without a compiler: the code
// comes from packages/chain-client/contracts/v2.json. A site does this from /setup, for its
// built-in chain or for a testnet that has no shared contract yet. By hand:
//
//   L1_RPC=… PRIVATE_KEY=… [OPERATOR=0x…] [VERIFIER=mock] node l2/rollup/v2/deploy.mjs [record.json]
//   L1_RPC=… PRIVATE_KEY=… ROLLUP_ADDRESS=0x…  node l2/rollup/v2/deploy.mjs       only starts an L2

import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { createPublicClient, createWalletClient, defineChain, getAddress, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { l1ViemHttp } from '../../l1RpcAuth.js';
import { ROLLUP_V2_ABI, createL1V2 } from './l1.mjs';

const contracts = () => createRequire(import.meta.url)('../../../packages/chain-client/contracts/v2.json').code;

/** The local chain and the two public testnets. The contracts are not audited. */
export const DEPLOYABLE = Object.freeze([31337, 11155111, 560048]);
/** Gas of everything that `deployV2` and `startL2` send, measured, with some room. */
export const DEPLOY_GAS = Object.freeze({ proofs: 19_500_000n, mock: 5_500_000n, startL2: 300_000n });

/**
 * @param {object} opts
 * @param {string} opts.rpcUrl
 * @param {number} opts.chainId
 * @param {string} opts.privateKey pays, and becomes governor unless `governor` is given: the governor
 *   may list new verifiers, 30 days ahead, and nothing else
 * @param {boolean} [opts.mock] verifiers that believe everybody: for practice, without proofs
 * @param {object} [opts.done] what an earlier try has put there: { batches, forcedBallots, results, rollup }
 * @param {(done: object) => void | Promise<void>} [opts.onStep] after each contract, for `done`
 * @returns {Promise<{ rollup: string, deployBlock: number, governor: string }>}
 */
export async function deployV2({ rpcUrl, chainId, privateKey, governor, mock = false, done = {}, onStep = () => {}, env = process.env, log = () => {} }) {
  if (!DEPLOYABLE.includes(Number(chainId))) throw new Error('these contracts are for test chains only: nobody has audited them');
  const chain = defineChain({ id: Number(chainId), name: `l1-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const transport = l1ViemHttp(http, rpcUrl, env);
  const publicClient = createPublicClient({ chain, transport });
  const account = privateKeyToAccount(privateKey);
  const wallet = createWalletClient({ chain, transport, account });
  const code = contracts();
  const made = { ...done };

  async function put(key, name, args = []) {
    if (made[key] && ((await publicClient.getCode({ address: made[key] })) ?? '0x') !== '0x') return made[key];
    const hash = await wallet.deployContract({ abi: name === 'ZkVotingRollupV2' ? ROLLUP_V2_ABI : [], bytecode: code[name], args });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 15 * 60_000 });
    if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`${name} could not be put on the chain (${hash})`);
    made[key] = getAddress(receipt.contractAddress);
    made.deployBlock ??= Number(receipt.blockNumber);
    log(`${name} is at ${made[key]}`);
    await onStep({ ...made });
    return made[key];
  }

  const verifiers = [];
  for (const [key, name] of [['batches', 'FriBatchVerifier'], ['forcedBallots', 'FriForcedBallotVerifier'], ['results', 'FriResultVerifier']]) {
    verifiers.push(await put(key, mock ? 'MockProofLedger' : name));
  }
  const rollup = await put('rollup', 'ZkVotingRollupV2', [getAddress(governor || account.address), ...verifiers]);
  return { rollup, deployBlock: made.deployBlock, governor: getAddress(governor || account.address) };
}

/**
 * This account's L2 on the contract: the one it has already, or a new one. `operator`, another
 * account, may then settle its batches.
 * @returns {Promise<number>} the id of the L2
 */
export async function startL2({ rpcUrl, chainId, rollup, privateKey, operator = null, env = process.env, log = () => {} }) {
  const open = (l2Id) => createL1V2({ rpcUrl, chainId, rollup, l2Id, privateKey, env });
  let l1 = open(0);
  let id = 0;
  // After a stop in the middle of this it can be there already. An account that has never sent
  // anything has none.
  if (await l1.publicClient.getTransactionCount({ address: l1.account })) {
    const count = Number(await l1.read('l2Count'));
    for (let n = count; n > Math.max(0, count - 200) && !id; n -= 1) if ((await l1.read('getL2', [n])).admin === l1.account) id = n;
  }
  if (!id) {
    id = await l1.registerL2();
    log(`L2 ${id} is started`);
  }
  l1 = open(id);
  if (operator && getAddress(operator) !== l1.account && !(await l1.read('isOperator', [id, getAddress(operator)]))) {
    await l1.send('setOperator', [id, getAddress(operator), true]);
    log(`${getAddress(operator)} is its operator`);
  }
  return id;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { L1_RPC: rpcUrl, PRIVATE_KEY: privateKey, ROLLUP_ADDRESS, OPERATOR: operator, GOVERNOR: governor, VERIFIER = 'fri' } = process.env;
  if (!rpcUrl || !privateKey) {
    console.error('L1_RPC and PRIVATE_KEY are needed');
    process.exit(2);
  }
  const chainId = await createPublicClient({ transport: l1ViemHttp(http, rpcUrl, process.env) }).getChainId();
  const mock = VERIFIER === 'mock';
  const common = { rpcUrl, chainId, privateKey, log: console.log };
  const made = ROLLUP_ADDRESS ? { rollup: getAddress(ROLLUP_ADDRESS), deployBlock: 0 } : await deployV2({ ...common, governor, mock });
  const l2Id = await startL2({ ...common, rollup: made.rollup, operator });
  const record = JSON.stringify({ chainId, rollupVersion: 2, ...made, l2Id, trustedSettlement: mock }, null, 1);
  if (process.argv[2]) writeFileSync(process.argv[2], `${record}\n`);
  console.log(record);
}
