// NOT FOR PROFIT — civic public good, not a commercial product.
// viem client for ZkVotingRollupV2, as the v2 operator uses it. Writes go through a submitter
// (./submit.mjs), so `verifyBatch`'s ~160 KB transaction can bypass the public mempool.

import { createRequire } from 'node:module';

import { createPublicClient, createWalletClient, defineChain, getAddress, http, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { l1ViemHttp } from '../../l1RpcAuth.js';
import { createSubmitter } from './submit.mjs';

const require = createRequire(import.meta.url);
const { ROLLUP_V2_ABI } = require('../../../packages/chain-client/index.js');

export { ROLLUP_V2_ABI };

const ZERO32 = `0x${'00'.repeat(32)}`;

/** The genesis `StoredBatch` the constructor stores (batch 0, the empty state). */
export function genesisBatch(emptyStateRoot) {
  return {
    batchNumber: 0n,
    timestamp: 0n,
    priorityOperations: 0n,
    stateRoot: emptyStateRoot,
    onchainOpsHash: ZERO32,
    commitment: ZERO32,
  };
}

/** A `StoredBatch` as viem wants it. */
export function storedForAbi(b) {
  return {
    batchNumber: BigInt(b.batchNumber),
    timestamp: BigInt(b.timestamp),
    priorityOperations: BigInt(b.priorityOperations),
    stateRoot: b.stateRoot,
    onchainOpsHash: b.onchainOpsHash,
    commitment: b.commitment,
  };
}

/**
 * @param {object} opts
 * @param {string} opts.rpcUrl
 * @param {number} opts.chainId
 * @param {string} opts.rollup
 * @param {string} opts.privateKey operator key
 * @param {{ mode: string, privateRpc: string|null }} [opts.submit] see submitSettings
 */
export function createL1V2({ rpcUrl, chainId, rollup, privateKey, submit = { mode: 'public', privateRpc: null }, env = process.env, fetchImpl }) {
  const chain = defineChain({
    id: Number(chainId),
    name: `l1-${chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const transport = l1ViemHttp(http, rpcUrl, env);
  const publicClient = createPublicClient({ chain, transport });
  const account = privateKey ? privateKeyToAccount(privateKey) : null;
  const wallet = account ? createWalletClient({ chain, transport, account }) : null;
  const address = getAddress(rollup);
  const abi = ROLLUP_V2_ABI;
  const read = (functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });
  const submitter = wallet ? createSubmitter({ ...submit, publicClient, wallet, account, fetchImpl }) : null;

  async function send(functionName, args) {
    if (!submitter) throw new Error('L1 submitter key is not configured');
    // Simulate first: a revert comes back with its reason and costs no gas.
    await publicClient.simulateContract({ address, abi, functionName, args, account });
    const receipt = await submitter.send({ address, abi, functionName, args });
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted in ${receipt.transactionHash}`);
    return receipt;
  }

  return {
    version: 2,
    address,
    chainId: Number(chainId),
    account: account?.address ?? null,
    submitMode: submit.mode,
    publicClient,
    read,
    send,

    latestBlock: () => publicClient.getBlock({ blockTag: 'latest' }),

    /** Is this a v2 rollup? (v1 has no `forcedBallotVerifier`.) */
    async isV2() {
      try {
        await read('forcedBallotVerifier');
        return true;
      } catch {
        return false;
      }
    },

    /**
     * Queue events and elections in `[fromBlock, toBlock]`: `requests` in L1 order,
     * `forced` (requestId → the forced ballot), `elections` (created, closed).
     */
    async eventsBetween(fromBlock, toBlock) {
      const logs = await publicClient.getLogs({ address, fromBlock, toBlock });
      const events = parseEventLogs({ abi, logs });
      const requests = [];
      const forced = new Map();
      const elections = [];
      for (const ev of events) {
        const a = ev.args;
        if (ev.eventName === 'PriorityRequestQueued') {
          requests.push({ id: Number(a.requestId), opType: Number(a.opType), record: a.record, expiration: Number(a.expiration) });
        } else if (ev.eventName === 'ForcedBallotQueued') {
          forced.set(Number(a.requestId), {
            electionId: Number(a.electionId),
            nullifier: a.nullifier,
            eligibleRoot: a.eligibleRoot,
            commitment: a.commitment,
            ciphertexts: a.ciphertexts.map((x) => x.toString()),
          });
        } else if (ev.eventName === 'ElectionCreated') {
          elections.push({
            event: 'created',
            id: Number(a.electionId),
            configHash: a.configHash,
            startTime: Number(a.startTime),
            cutoffTime: Number(a.cutoffTime),
            questionSizes: a.questionSizes.map(Number),
            optionCount: a.questionSizes.reduce((n, q) => n + Number(q), 0),
          });
        } else if (ev.eventName === 'CloseRequested') {
          elections.push({ event: 'closing', id: Number(a.electionId) });
        } else if (ev.eventName === 'ElectionClosed') {
          elections.push({ event: 'closed', id: Number(a.electionId), ballotCount: Number(a.ballotCount), accumulatorDigest: a.accumulatorDigest });
        }
      }
      requests.sort((x, y) => x.id - y.id);
      return { requests, forced, elections };
    },

    /** Commit one batch; returns the commitment L1 computed from the records. */
    async commitBatch(last, next) {
      const receipt = await send('commitBatch', [
        storedForAbi(last),
        {
          newStateRoot: next.newStateRoot,
          timestamp: BigInt(next.timestamp),
          priorityRecords: next.priorityRecords,
          ballotRecords: next.ballotRecords,
        },
      ]);
      const ev = parseEventLogs({ abi, logs: receipt.logs, eventName: 'BatchCommitted' })[0];
      return { receipt, commitment: ev.args.commitment };
    },

    verifyBatch: (batch, proof) => send('verifyBatch', [storedForAbi(batch), proof]),
    executeBatches: (batches, closeRecords) => send('executeBatches', [batches.map(storedForAbi), closeRecords]),

    async isMockVerifier() {
      const verifier = await read('batchVerifier');
      return publicClient.readContract({
        address: verifier,
        abi: [{ type: 'function', name: 'isMock', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] }],
        functionName: 'isMock',
      });
    },
  };
}
