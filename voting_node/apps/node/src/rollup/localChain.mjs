// NOT FOR PROFIT — civic public good, not a commercial product.
// The built-in chain (Compose service l1): puts ZkVotingRollupV2 on it and starts this site's L2
// there, unless both are there. So a new site can hold a vote minutes after it was installed, and
// an updated one gets the new contract next to the old. The verifiers on this chain believe
// everybody: whoever runs the site runs this chain as well, so proofs would prove nothing.

import { createRequire } from 'node:module';

import { createPublicClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { deployV2, startL2 } from '../../../../l2/rollup/v2/deploy.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');
const CHAIN_ID = 31337;

/** Is that contract on the chain now? A practice chain can be started anew. */
const isThere = async (client, address) => ((await client.getCode({ address }).catch(() => null)) ?? '0x') !== '0x';

/**
 * @param {{ dir: string, waitMs?: number, log?: (line: string) => void, rpcUrl?: string }} opts
 *   `dir`: the install volume, where the record goes for the node and the l2
 * @returns {Promise<{ record: object, made: boolean }>} throws when the chain does not answer in time
 */
export async function ensureLocalRollup({ dir, waitMs = 20_000, log = () => {}, rpcUrl = install.LOCAL_TEST_CHAIN.l1Rpc }) {
  const client = createPublicClient({ transport: http(rpcUrl, { retryCount: 0, timeout: 4_000 }) });
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const id = await client.getChainId();
      if (id !== CHAIN_ID) throw Object.assign(new Error(`it is chain ${id}`), { final: true });
      break;
    } catch (err) {
      if (err.final || Date.now() >= until) throw new Error(`the built-in chain does not answer: ${err.shortMessage || err.message}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const name = install.INSTALL_FILES.localRollup;
  const known = install.readJsonFile(dir, name);
  if (known?.rollup && known.l2Id && (await isThere(client, known.rollup))) return { record: known, made: false };

  const { nodeKey, operatorKey } = install.LOCAL_TEST_CHAIN;
  const common = { rpcUrl, chainId: CHAIN_ID, privateKey: nodeKey, env: {}, log };
  const { rollup, deployBlock, governor } = await deployV2({ ...common, mock: true });
  const l2Id = await startL2({ ...common, rollup, operator: privateKeyToAccount(operatorKey).address });
  const record = install.writeJsonFile(dir, name, { chainId: CHAIN_ID, rollupVersion: 2, rollup, l2Id, deployBlock, governor, trustedSettlement: true });
  log(`civic votes are on the built-in chain now: contract ${rollup}, L2 ${l2Id}`);
  return { record, made: true };
}
