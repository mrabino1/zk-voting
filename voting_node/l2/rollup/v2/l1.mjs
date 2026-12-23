// NOT FOR PROFIT — civic public good, not a commercial product.
// ZkVotingRollupV2 on L1, for one L2 of it: what happened there, and sending what the operator
// has. Everything fits public transactions; a proof goes in two parts.

import { createRequire } from 'node:module';

import { createPublicClient, createWalletClient, createNonceManager, defineChain, getAddress, http, numberToHex, pad, parseAbi, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { jsonRpc } from 'viem/nonce';

import { l1ViemHttp } from '../../l1RpcAuth.js';

const require = createRequire(import.meta.url);
const { ROLLUP_V2_ABI, keepTime } = require('../../../packages/chain-client/index.js');

export { ROLLUP_V2_ABI };

/** `FriVerifier` and `MockProofLedger`. */
const LEDGER_ABI = parseAbi([
  'function isMock() view returns (bool)',
  'function proven(uint256 claim) view returns (bool)',
  'function check(uint256 claim, bytes head, uint256 first, bytes queries) returns (bool)',
  'function say(uint256 claim)',
  'error NotAProof()',
]);
/** `FriVerifier.HEAD_SIZE`, `QUERY_SIZE` and its number of queries. */
const HEAD = 7_256;
const QUERY = 5_392;
const QUERIES = 28;

/** Names of `IZkVotingRollupV2.Status`, in order. */
export const STATUS = ['none', 'open', 'closing', 'counted', 'withheld', 'cancelled', 'unopened'];

/** A proof's calls to `check`: [first query, head, queries], each within 128 KB. */
export function proofParts(proof) {
  const hex = String(proof).slice(2);
  if (hex.length !== 2 * (HEAD + QUERIES * QUERY)) throw new Error('not a proof for L1');
  const cut = (from, to) => `0x${hex.slice(2 * from, 2 * to)}`;
  const half = QUERIES / 2;
  return [0, half].map((first) => [first, cut(0, HEAD), cut(HEAD + first * QUERY, HEAD + (first + half) * QUERY)]);
}

/** `ZkVotingRollupV2.PAGE_ENTRIES`, and how many pages go into one transaction (64 KB). */
const PAGE = 256;
const PAGES_PER_TX = 8;

/**
 * A roll as the calls to `registerVoters` that write it: [{ page, bytes }]. In an order that says
 * nothing about when somebody was put on the list. `before` is how many entries the roll on L1
 * has: a shorter one is filled up with zeros, which nobody can vote with, so that none stays.
 */
export function pagesOf(entries, before = 0) {
  const all = entries.map((e) => e.toLowerCase()).sort();
  while (all.length < before) all.push(`0x${'0'.repeat(64)}`);
  const out = [];
  for (let at = 0; at < all.length; at += PAGE * PAGES_PER_TX) {
    const part = all.slice(at, at + PAGE * PAGES_PER_TX);
    out.push({ page: at / PAGE, bytes: `0x${part.map((e) => e.slice(2)).join('')}` });
  }
  return out;
}

/** The JSON form of an election (`packages/ballot/ceremony.js`), as viem wants it. */
export const forAbi = (e) => ({ ...e, jointKey: e.jointKey.map(BigInt) });

/**
 * @param {object} opts
 * @param {string} opts.rpcUrl
 * @param {number} opts.chainId
 * @param {string} opts.rollup
 * @param {number} opts.l2Id 0 while there is none yet (`registerL2`)
 * @param {string} [opts.privateKey] without it: read only
 */
export function createL1V2({ rpcUrl, chainId, rollup, l2Id, privateKey, env = process.env }) {
  const chain = defineChain({
    id: Number(chainId),
    name: `l1-${chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const transport = l1ViemHttp(http, rpcUrl, env);
  const publicClient = createPublicClient({ chain, transport });
  const account = privateKey ? privateKeyToAccount(privateKey, { nonceManager: createNonceManager({ source: jsonRpc() }) }) : null;
  const wallet = account ? createWalletClient({ chain, transport, account }) : null;
  const address = getAddress(rollup);
  const id = Number(l2Id);
  const read = (functionName, args = [], blockTag = 'latest') =>
    publicClient.readContract({ address, abi: ROLLUP_V2_ABI, functionName, args, blockTag });

  async function sendTo(to, abi, functionName, args) {
    if (!wallet) throw new Error('OPERATOR_PRIVATE_KEY is not set: this operator only watches');
    // Simulated first: a refusal comes back with its reason and costs nothing.
    await publicClient.simulateContract({ address: to, abi, functionName, args, account });
    const gas = await publicClient.estimateContractGas({ address: to, abi, functionName, args, account });
    const hash = await wallet.writeContract({ address: to, abi, functionName, args, gas: gas + gas / 5n });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 10 * 60_000 });
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted in ${hash}`);
    return receipt;
  }
  const send = (functionName, args) => sendTo(address, ROLLUP_V2_ABI, functionName, args);

  /** The verifier that this L2 has for `kind`: batches, forcedBallots or results. */
  async function ledger(kind) {
    const version = await read('getVersion', [(await read('getL2', [id])).version]);
    return { address: version[kind], broken: version.broken };
  }

  return {
    version: 2,
    address,
    l2Id: id,
    chainId: Number(chainId),
    account: account?.address ?? null,
    publicClient,
    read,
    send,

    /** Starts an L2 for this account, which becomes its admin, operator and clerk; gives its id. */
    async registerL2() {
      const said = parseEventLogs({ abi: ROLLUP_V2_ABI, logs: (await send('registerL2', [])).logs, eventName: 'L2Registered' });
      return Number(said[0].args.l2Id);
    },

    /** Sends ETH from this account. */
    async pay(to, wei) {
      if (!wallet) throw new Error('there is no key to pay with');
      const hash = await wallet.sendTransaction({ to: getAddress(to), value: BigInt(wei) });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 10 * 60_000 });
      if (receipt.status !== 'success') throw new Error(`the payment reverted in ${hash}`);
      return hash;
    },

    /** Puts an election on L1 that every guardian has signed; gives its id. */
    async createElection(election, signatures) {
      const { logs } = await send('createElection', [id, forAbi(election), signatures]);
      return Number(parseEventLogs({ abi: ROLLUP_V2_ABI, logs, eventName: 'ElectionCreated' })[0].args.electionId);
    },

    /** The L2, the time on L1, and what this account may do. */
    async now() {
      const [block, l2, overdue, operator] = await Promise.all([
        publicClient.getBlock({ blockTag: 'latest' }),
        read('getL2', [id]),
        read('isOverdue', [id]),
        account ? read('isOperator', [id, account.address]) : false,
      ]);
      return { block: Number(block.number), time: Number(block.timestamp), overdue, operator, ...numbers(l2) };
    },

    /** Lets time pass on the built-in test chain; `times` are the ones that elections wait for. */
    keepTime: (times) => keepTime(publicClient, { chainId, times }),

    /** Batches that L1 will not take back: the chain itself has finalized them. */
    async settled() {
      if (Number(chainId) === 31337) return Number((await read('getL2', [id])).finalized);
      return Number((await read('getL2', [id], 'finalized')).finalized);
    },

    batch: async (number) => numbers(await read('getBatch', [id, BigInt(number)])),
    election: async (electionId) => {
      const e = numbers(await read('getElection', [id, electionId]));
      return { ...e, status: STATUS[e.status] };
    },

    /** Everything that happened to this L2 in these blocks, in order. */
    async events(fromBlock, toBlock) {
      const out = [];
      let step = 5_000;
      for (let from = fromBlock; from <= toBlock; ) {
        const to = Math.min(toBlock, from + step - 1);
        let logs;
        try {
          logs = await publicClient.request({
            method: 'eth_getLogs',
            params: [{ address, topics: [null, pad(numberToHex(id))], fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
          });
        } catch (err) {
          // Some servers allow fewer blocks at once.
          if (step <= 100) throw err;
          step = Math.ceil(step / 5);
          continue;
        }
        for (const e of parseEventLogs({ abi: ROLLUP_V2_ABI, logs })) {
          // Two events are about versions, which are numbered as well.
          if (e.args.l2Id != null) out.push({ name: e.eventName, tx: e.transactionHash, ...e.args });
        }
        from = to + 1;
      }
      return out;
    },

    ledger,
    isMock: async () => {
      const kinds = await Promise.all(['batches', 'forcedBallots', 'results'].map(ledger));
      const mock = await Promise.all(
        kinds.map((l) => publicClient.readContract({ address: l.address, abi: LEDGER_ABI, functionName: 'isMock' })),
      );
      return mock.some(Boolean);
    },
    async proven(kind, claim) {
      const { address: to } = await ledger(kind);
      return publicClient.readContract({ address: to, abi: LEDGER_ABI, functionName: 'proven', args: [BigInt(claim)] });
    },
    /**
     * Brings a proof, unless L1 has it already. Without one, says so to a mock verifier.
     * @returns {Promise<string[]>} transactions
     */
    async bring(kind, claim, proof) {
      if (await this.proven(kind, claim)) return [];
      const { address: to } = await ledger(kind);
      if (!proof) return [(await sendTo(to, LEDGER_ABI, 'say', [BigInt(claim)])).transactionHash];
      const parts = proofParts(proof).map(([first, head, queries]) => [BigInt(claim), head, BigInt(first), queries]);
      // Both at once: they may come in any order.
      const sent = await Promise.all(parts.map((args) => sendTo(to, LEDGER_ABI, 'check', args)));
      return sent.map((r) => r.transactionHash);
    },
  };
}

/** bigint fields that are small numbers, as numbers. */
function numbers(o) {
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, typeof v === 'bigint' && k !== 'claim' && k !== 'totals' ? Number(v) : v]),
  );
}
