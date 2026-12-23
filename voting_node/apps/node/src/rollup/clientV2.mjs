// NOT FOR PROFIT — civic public good, not a commercial product.
// The site's view of its L2 on ZkVotingRollupV2: the contract on L1 and the operator's API.
// The site's account is a clerk of the L2: it creates elections that the guardians have signed,
// and writes their rolls. It can do nothing else, and nothing that a guardian or a voter does
// goes through it.

import { createL1V2, pagesOf } from '../../../../l2/rollup/v2/l1.mjs';
import { redactL1RpcAuth } from '../../../../l2/l1RpcAuth.js';
import { fromRevert, l1AuthEnv, l2Health, RollupError } from './client.mjs';

/** The contract has room for eight options (`IZkVotingRollupV2.Election.totals`). */
export const countsOf = (totals, options) => Array.from({ length: options }, (_, i) => Number((BigInt(totals) >> BigInt(32 * (7 - i))) & 0xffffffffn));

/**
 * @param {object} cfg config.rollup: { version: 2, l1Rpc, chainId, address, l2Id, privateKey, l2Url }
 * @returns {null | object} null without a v2 contract
 */
export function createRollupClientV2(cfg, { fetchImpl = globalThis.fetch } = {}) {
  if (Number(cfg?.version) !== 2 || !cfg.l1Rpc || !cfg.address) return null;
  const authEnv = l1AuthEnv(cfg);
  const l1 = createL1V2({
    rpcUrl: cfg.l1Rpc,
    chainId: cfg.chainId,
    rollup: cfg.address,
    l2Id: Number(cfg.l2Id) || 0,
    privateKey: cfg.privateKey || undefined,
    env: authEnv,
  });

  // The chain id is in everything that people sign, so the RPC must serve that chain. Asked
  // once; a failed call is repeated on the next use, a mismatch is not.
  let checked = null;
  function onExpectedChain() {
    checked ??= l1.publicClient.getChainId().then(
      (actual) => {
        if (actual === Number(cfg.chainId)) return;
        throw new RollupError(`L1_RPC serves chain ${actual}, but the node is configured for ${cfg.chainId} (L1_CHAIN_ID)`, { status: 503, code: 'L1_CHAIN_MISMATCH' });
      },
      (err) => {
        checked = null;
        throw new RollupError(`L1 unreachable: ${redactL1RpcAuth(err?.shortMessage || err?.message || 'error', authEnv)}`, { status: 503, code: 'L1_UNREACHABLE' });
      },
    );
    return checked;
  }

  const onL1 = (f) => async (...args) => {
    await onExpectedChain();
    try {
      return await f(...args);
    } catch (err) {
      throw err instanceof RollupError ? err : fromRevert(err, authEnv);
    }
  };
  const byClerk = (f) =>
    onL1((...args) => {
      if (!l1.account) throw new RollupError('the node has no L1 key (ROLLUP_PRIVATE_KEY)', { status: 503, code: 'NO_L1_KEY' });
      return f(...args);
    });

  /** Asks the operator. `raw`: gives the response itself. */
  async function l2(path, { method = 'GET', body } = {}) {
    if (!cfg.l2Url) throw new RollupError('the L2 operator URL is not configured', { status: 503, code: 'NO_L2' });
    let res;
    try {
      res = await fetchImpl(new URL(path, cfg.l2Url), { method, body, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new RollupError('the L2 operator is unreachable', { status: 503, code: 'L2_UNREACHABLE' });
    }
    const json = await res.json().catch(() => ({}));
    if (['degraded', 'starting', 'standby'].includes(json.status) && !res.ok) {
      throw new RollupError(`the L2 operator is not ready (${json.reason || json.status})`, { status: 503, code: 'L2_DEGRADED', reason: json.reason || json.status });
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new RollupError(redactL1RpcAuth(json.error || `L2 answered ${res.status}`, authEnv), { status: res.status, code: 'L2_REJECTED' });
    return json;
  }

  return {
    version: 2,
    address: l1.address,
    chainId: l1.chainId,
    l2Id: l1.l2Id,
    account: l1.account,
    jurisdictionId: null,
    place: { chainId: l1.chainId, rollup: l1.address, l2Id: l1.l2Id },

    /** The site account's balance and the current gas price, both in wei. */
    async accountBalance() {
      if (!l1.account) return null;
      const [balanceWei, gasPriceWei] = await Promise.all([l1.publicClient.getBalance({ address: l1.account }), l1.publicClient.getGasPrice()]);
      return { balanceWei, gasPriceWei };
    },
    async balances(addresses) {
      const [gasPriceWei, ...balances] = await Promise.all([l1.publicClient.getGasPrice(), ...addresses.map((address) => l1.publicClient.getBalance({ address }))]);
      return { gasPriceWei, balances };
    },
    isOperator: onL1((address) => l1.read('isOperator', [l1.l2Id, address])),
    pay: byClerk((to, wei) => l1.pay(to, wei)),
    /** Do this L2's verifiers believe everybody? Then nothing on it is a real vote. */
    isMock: onL1(() => l1.isMock()),
    now: async () => Number((await l1.publicClient.getBlock({ blockTag: 'latest' })).timestamp),
    /** Lets time pass on the built-in test chain; `times` are the ones that votes wait for. */
    keepTime: (times) => l1.keepTime(times),

    /** The election as L1 has it, or null. */
    election: onL1(async (id) => {
      const e = await l1.election(id);
      return e.status === 'none' ? null : e;
    }),
    /** An election with this configuration that this L2 has already, or null. */
    findElection: onL1(async (configHash) => {
      const { elections } = await l1.now();
      for (let id = elections; id > Math.max(0, elections - 200); id -= 1) if ((await l1.election(id)).configHash === configHash) return id;
      return null;
    }),
    createElection: byClerk((election, signatures) => l1.createElection(election, signatures)),
    /** The whole roll; `before` is how many entries L1 has now. */
    registerVoters: byClerk(async (id, entries, before = 0) => {
      for (const part of pagesOf(entries, before)) await l1.send('registerVoters', [l1.l2Id, id, part.page, part.bytes]);
    }),
    cancelElection: byClerk((id) => l1.send('cancelElection', [l1.l2Id, id])),

    // ----------------------------------------------------------------- the operator
    l2Health: () => l2Health(cfg.l2Url, fetchImpl),
    l2Status: () => l2('/v2/status'),
    l2Batches: (limit = 50) => l2(`/v2/batches?limit=${limit}`),
    l2Election: (id) => l2(`/v2/elections/${id}`),
    putManifest: (id, text) => l2(`/v2/elections/${id}/manifest`, { method: 'PUT', body: text }),
    putCeremony: (id, ceremony) => l2(`/v2/elections/${id}/ceremony`, { method: 'PUT', body: JSON.stringify(ceremony) }),
  };
}
