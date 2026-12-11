// NOT FOR PROFIT — civic public good, not a commercial product.
// How the v2 operator's L1 transactions reach a block.
//
// A batch proof is 159,528 bytes, so `verifyBatch` is a ~160 KB transaction. Public mempools
// (geth's txpool, most RPC providers) refuse transactions over 128 KB. Two ways out, and the
// project has not chosen yet (voting_node/docs/L2.md, "The v2 rollup"):
//   - send it straight to a block builder (a private RPC that never gossips it), or
//   - move the last layer to `conj128-r8` (84 KB proofs; rests on the proximity-gap conjecture).
//
//   L1_SUBMIT_MODE=public            sign and send through L1_RPC (default on the local chain,
//                                    where Anvil takes any size)
//   L1_SUBMIT_MODE=private-builder   sign locally, send the raw transaction to L1_PRIVATE_SUBMIT_RPC
//                                    (eth_sendRawTransaction), wait for the receipt on L1_RPC

import { encodeFunctionData, serializeTransaction } from 'viem';

export const SUBMIT_MODES = Object.freeze(['public', 'private-builder']);
/** geth's txpool limit (txMaxSize, 4 × 32 KiB), which most public endpoints share. */
export const PUBLIC_MEMPOOL_MAX_TX_BYTES = 128 * 1024;
/** The encoded batch proof (`FriVerifier.PROOF_LENGTH`). */
export const BATCH_PROOF_BYTES = 159_528;

/**
 * Read and check the submission settings. Off the local chain the mode must be chosen on
 * purpose: a public mempool drops `verifyBatch`, and a batch committed but never verified
 * holds the L1 queue until desert mode.
 * @returns {{ mode: 'public'|'private-builder', privateRpc: string|null }}
 */
export function submitSettings(env, chainId) {
  const raw = String(env.L1_SUBMIT_MODE || '').trim().toLowerCase();
  const privateRpc = String(env.L1_PRIVATE_SUBMIT_RPC || '').trim() || null;
  if (!raw) {
    if (Number(chainId) === 31337) return { mode: 'public', privateRpc: null };
    throw new Error(
      `L1_SUBMIT_MODE is required on chain ${chainId}: a batch proof makes verifyBatch about 160 KB, above the 128 KB ` +
        'public mempools accept. Set L1_SUBMIT_MODE=private-builder with L1_PRIVATE_SUBMIT_RPC (a block builder or ' +
        'private-transaction RPC), or L1_SUBMIT_MODE=public only if your L1_RPC is a node that accepts large transactions.',
    );
  }
  if (!SUBMIT_MODES.includes(raw)) throw new Error(`L1_SUBMIT_MODE must be "public" or "private-builder" (got "${raw}")`);
  if (raw === 'private-builder') {
    if (!privateRpc) throw new Error('L1_SUBMIT_MODE=private-builder needs L1_PRIVATE_SUBMIT_RPC');
    let url;
    try {
      url = new URL(privateRpc);
    } catch {
      throw new Error('L1_PRIVATE_SUBMIT_RPC is not a URL');
    }
    if (url.protocol !== 'https:' && !(Number(chainId) === 31337 && url.protocol === 'http:')) {
      throw new Error('L1_PRIVATE_SUBMIT_RPC must be https:// (http:// only on the local chain)');
    }
  }
  return { mode: raw, privateRpc: raw === 'private-builder' ? privateRpc : null };
}

/**
 * @param {object} opts
 * @param {'public'|'private-builder'} opts.mode
 * @param {string|null} [opts.privateRpc]
 * @param {import('viem').PublicClient} opts.publicClient
 * @param {import('viem').WalletClient} opts.wallet
 * @param {import('viem').Account} opts.account
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {number} [opts.receiptTimeoutMs] how long to wait for a private transaction to land
 */
export function createSubmitter({ mode, privateRpc = null, publicClient, wallet, account, fetchImpl = globalThis.fetch, receiptTimeoutMs = 10 * 60_000 }) {
  const txOf = ({ address, abi, functionName, args }) => ({
    account,
    to: address,
    data: encodeFunctionData({ abi, functionName, args }),
  });

  async function sendPrivate(request) {
    const prepared = await wallet.prepareTransactionRequest(txOf(request));
    const raw = await wallet.signTransaction(prepared);
    const res = await fetchImpl(privateRpc, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`private submit RPC answered HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(`private submit RPC refused the transaction: ${body.error.message || 'error'}`);
    return body.result;
  }

  return {
    mode,
    /** Bytes of the signed transaction for `request` (for size checks and tests). */
    async size(request) {
      const prepared = await wallet.prepareTransactionRequest(txOf(request));
      return (serializeTransaction(prepared).length - 2) / 2;
    },
    /**
     * Send one contract call and wait for its receipt.
     * @param {{ address: string, abi: object[], functionName: string, args: unknown[] }} request
     */
    async send(request) {
      const hash = mode === 'private-builder' ? await sendPrivate(request) : await wallet.sendTransaction(txOf(request));
      return publicClient.waitForTransactionReceipt({ hash, timeout: receiptTimeoutMs });
    },
  };
}
