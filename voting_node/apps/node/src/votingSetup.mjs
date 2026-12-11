// NOT FOR PROFIT — civic public good, not a commercial product.
//
// /setup, "How will civic votes be counted?": the choice a person deploying a fork makes
// without knowing chain ids, contract addresses or environment variables.
//
//   polls       Polls only. Counted on this node; no blockchain. Civic votes are off.
//   local-test  The built-in test chain (Compose services l1 + l1-deploy, chain 31337).
//               Free practice elections; nothing of value at stake.
//   shared      The one shared ZkVotingRollup on a public network from networks.json.
//               This node gets its own keys; the person funds them with ETH for gas.
//
// Settings land in INSTALL_DIR/voting.json (packages/chain-client/install.js). The node and
// the l2 operator read them at start-up after the environment, so a value set in the
// environment always wins and is shown here as fixed.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { decodeFunctionResult, encodeFunctionData, keccak256, pad, parseAbi, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { HttpError } from './http.mjs';
import { settingSource } from './platformEnv.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

/** Settings that decide where civic votes settle. If the operator typed any, setup leaves them alone. */
export const ROLLUP_ENV = Object.freeze([
  'L1_RPC',
  'L1_CHAIN_ID',
  'ROLLUP_ADDRESS',
  'ROLLUP_DEPLOYMENT_FILE',
  'ROLLUP_JURISDICTION_ID',
  'ROLLUP_DEPLOY_BLOCK',
  'ROLLUP_PRIVATE_KEY',
  'OPERATOR_PRIVATE_KEY',
]);

function addressOf(key) {
  try {
    return /^0x[0-9a-fA-F]{64}$/.test(String(key || '')) ? privateKeyToAccount(key).address : null;
  } catch {
    return null;
  }
}

/** Public view of networks.json for the setup screen. */
export function networksForSetup() {
  return install.listNetworks().map((n) => ({
    id: n.id,
    name: n.name,
    chainId: n.chainId,
    kind: n.kind,
    builtIn: Boolean(n.builtIn),
    summary: n.summary,
    available: Boolean(n.civicVotes?.available) && Boolean(n.rollup?.address),
    rollupVersion: Number(n.rollup?.version) || 1,
    availabilityNote: n.civicVotes?.note || '',
    explorer: n.explorer || null,
    rpcHints: n.rpcHints || [],
    faucet: n.faucet || null,
    joinPolicy: n.joinPolicy || null,
  }));
}

/** Names of rollup settings the operator fixed in the environment (not filled by setup). */
export function envLockedRollupSettings(env = process.env) {
  const locked = ROLLUP_ENV.filter((name) => settingSource(name, env) === 'environment');
  // The operator key lives in the l2 container only; docker-compose.coolify.yml tells the
  // node whether it is set (OPERATOR_PRIVATE_KEY_SET), never its value.
  if (!locked.includes('OPERATOR_PRIVATE_KEY') && /^(1|true)$/i.test(String(env.OPERATOR_PRIVATE_KEY_SET || '').trim())) {
    locked.push('OPERATOR_PRIVATE_KEY');
  }
  return locked;
}

/** Elections already published to L1 under the current settings. Changing the mode would strand them. */
export function publishedCivicVotes(store) {
  const rows = typeof store?.listElections === 'function' ? store.listElections() : [];
  return rows.filter((e) => e?.rollup?.electionId).map((e) => ({ id: e.id, title: e.title }));
}

/**
 * What /setup shows for this step.
 * @param {{ installDir?: string, store?: object, requestRestart?: Function|null }} deps
 */
export function votingSetupStatus(deps, env = process.env) {
  const dir = deps.installDir || '';
  const saved = dir ? install.readVotingConfig(dir) : null;
  const locked = envLockedRollupSettings(env);
  let mode = saved?.mode || null;
  // Configured by hand in the environment, without /setup: describe what is there.
  if (!mode && locked.length) mode = 'environment';
  const keys = {};
  if (dir && saved?.mode === 'shared') {
    const read = (name) => {
      try {
        return fs.readFileSync(path.join(dir, name), 'utf8').trim();
      } catch {
        return '';
      }
    };
    keys.nodeAddress = addressOf(read(install.INSTALL_FILES.nodeKey));
    keys.operatorAddress = addressOf(read(install.INSTALL_FILES.operatorKey));
  }
  return {
    available: Boolean(dir),
    mode,
    network: saved?.network || (saved?.mode === 'local-test' ? 'local-test' : null),
    l1Rpc: saved?.mode === 'shared' ? redactRpc(saved.l1Rpc) : null,
    jurisdictionId: saved?.mode === 'shared' ? saved.jurisdictionId || null : null,
    savedAt: saved?.savedAt || null,
    lockedByEnvironment: locked,
    keys,
    published: publishedCivicVotes(deps.store),
    restartsAutomatically: typeof deps.requestRestart === 'function',
    networks: networksForSetup(),
  };
}

/** Show an RPC URL without credentials a provider may have put in its path or query. */
export function redactRpc(url) {
  try {
    const u = new URL(String(url));
    const path = u.pathname.length > 12 ? `${u.pathname.slice(0, 6)}…` : u.pathname;
    return `${u.protocol}//${u.host}${path}${u.search ? '?…' : ''}`;
  } catch {
    return null;
  }
}

/** Ask an RPC endpoint for its chain id. */
export async function rpcChainId(url, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`the RPC answered HTTP ${res.status}`);
  // Never echo the response body: the address is typed by a person and could point anywhere.
  const body = await res.json().catch(() => {
    throw new Error('the address did not answer like an Ethereum RPC');
  });
  if (!body || typeof body.result !== 'string') throw new Error('the RPC did not return a chain id');
  return Number(BigInt(body.result));
}

function validRpcUrl(raw) {
  const value = String(raw || '').trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return value;
}

/**
 * Save the voting mode. Throws HttpError with a plain-English message a non-technical
 * person can act on.
 * @param {{ mode: string, network?: string, l1Rpc?: string }} body
 */
export async function saveVotingMode(deps, body, { env = process.env, fetchImpl = fetch } = {}) {
  const dir = deps.installDir || '';
  if (!dir) {
    throw new HttpError(409, 'This deployment has no shared settings volume, so setup cannot change how civic votes are counted. Use docker-compose.coolify.yml, or set the rollup variables in the environment.', {
      code: 'SETUP_NO_INSTALL_DIR',
    });
  }
  const locked = envLockedRollupSettings(env);
  if (locked.length) {
    throw new HttpError(409, `These are fixed in your hosting environment, so setup leaves them alone: ${locked.join(', ')}. Remove them there to choose here instead.`, {
      code: 'SETUP_ROLLUP_FIXED_BY_ENV',
      locked,
    });
  }
  const published = publishedCivicVotes(deps.store);
  const current = install.readVotingConfig(dir);
  const mode = String(body?.mode || '');
  if (!install.VOTING_MODES.includes(mode)) {
    throw new HttpError(400, 'Choose polls only, the built-in test chain, or a shared Ethereum network.', { code: 'SETUP_BAD_MODE' });
  }
  const sameAsNow = current && current.mode === mode && (mode !== 'shared' || current.network === body?.network);
  if (published.length && !sameAsNow) {
    throw new HttpError(409, `${published.length} civic vote${published.length === 1 ? ' is' : 's are'} already on the current chain. Changing how votes are counted now would strand ${published.length === 1 ? 'it' : 'them'}.`, {
      code: 'SETUP_CIVIC_VOTES_PUBLISHED',
      published,
    });
  }

  if (mode === 'polls') return install.writeVotingConfig(dir, { mode });

  if (mode === 'local-test') {
    const local = install.findNetwork('local-test');
    try {
      const chainId = await rpcChainId(install.LOCAL_TEST_CHAIN.l1Rpc, { fetchImpl, timeoutMs: 4000 });
      if (chainId !== local.chainId) throw new Error(`it reports chain ${chainId}`);
    } catch (err) {
      throw new HttpError(409, `The built-in test chain is not running in this deployment (${err.message}). It is part of docker-compose.coolify.yml, and of docker-compose.yml with COMPOSE_PROFILES=local-l1.`, {
        code: 'SETUP_TEST_CHAIN_DOWN',
      });
    }
    return install.writeVotingConfig(dir, { mode });
  }

  // shared
  const network = install.findNetwork(String(body?.network || ''));
  if (!network || network.builtIn) {
    throw new HttpError(400, 'Choose one of the listed public networks.', { code: 'SETUP_BAD_NETWORK' });
  }
  const view = networksForSetup().find((n) => n.id === network.id);
  if (!view.available) {
    throw new HttpError(409, view.availabilityNote || `${network.name} is not available yet.`, { code: 'SETUP_NETWORK_UNAVAILABLE' });
  }
  const l1Rpc = validRpcUrl(body?.l1Rpc);
  if (!l1Rpc) {
    throw new HttpError(400, `Paste the full RPC address for ${network.name}, starting with https://`, { code: 'SETUP_BAD_RPC' });
  }
  let chainId;
  try {
    chainId = await rpcChainId(l1Rpc, { fetchImpl });
  } catch (err) {
    throw new HttpError(400, `Could not reach that RPC address: ${err.message}. Check it is copied in full.`, { code: 'SETUP_RPC_UNREACHABLE' });
  }
  if (chainId !== network.chainId) {
    throw new HttpError(400, `That RPC address is for chain ${chainId}, not ${network.name} (chain ${network.chainId}). Use an address for ${network.name}.`, {
      code: 'SETUP_RPC_WRONG_CHAIN',
      chainId,
    });
  }
  // Where to start looking for the governor's approval (approvalStatus below): the block
  // the keys were made at. Kept when the same network is saved again.
  const sameNetwork = current?.mode === 'shared' && current.network === network.id;
  let watchFromBlock = sameNetwork ? current.watchFromBlock : undefined;
  if (watchFromBlock === undefined) {
    watchFromBlock = await rpcCall(l1Rpc, 'eth_blockNumber', [], { fetchImpl })
      .then((hex) => Number(BigInt(hex)))
      .catch(() => undefined);
  }
  return install.writeVotingConfig(dir, {
    mode,
    network: network.id,
    chainId: network.chainId,
    l1Rpc,
    rollupAddress: network.rollup.address,
    rollupVersion: network.rollup.version ?? undefined,
    deployBlock: network.rollup.deployBlock ?? undefined,
    // A jurisdiction already found for these keys stays.
    jurisdictionId: sameNetwork ? current.jurisdictionId : undefined,
    watchFromBlock,
  });
}

// ------------------------------------------------------------------ governor approval
//
// On a shared network the contract's governor must (1) approve this site's L2 operator
// account (setOperator) and (2) create a jurisdiction whose admin makes this site's node
// account a clerk (setClerk). Both show on L1. /setup polls approvalStatus() while it
// waits, and saves the jurisdiction id as soon as it appears, so nobody has to copy it
// into ROLLUP_JURISDICTION_ID by hand.

const ROLLUP_READ_ABI = parseAbi([
  'function isOperator(address) view returns (bool)',
  'function isClerk(bytes32, address) view returns (bool)',
  'function jurisdiction(bytes32) view returns (address admin, string name)',
]);
export const CLERK_SET_TOPIC = keccak256(stringToHex('ClerkSet(bytes32,address,bool)'));
export const JURISDICTION_CREATED_TOPIC = keccak256(stringToHex('JurisdictionCreated(bytes32,address,string)'));

/** One JSON-RPC call. Never echoes the response body. */
export async function rpcCall(url, method, params, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`the RPC answered HTTP ${res.status}`);
  const body = await res.json().catch(() => {
    throw new Error('the address did not answer like an Ethereum RPC');
  });
  if (body?.error) throw new Error(String(body.error.message || 'RPC error').slice(0, 160));
  return body?.result;
}

async function readRollup(url, to, functionName, args, opts) {
  const data = encodeFunctionData({ abi: ROLLUP_READ_ABI, functionName, args });
  const raw = await rpcCall(url, 'eth_call', [{ to, data }, 'latest'], opts);
  return decodeFunctionResult({ abi: ROLLUP_READ_ABI, functionName, data: raw });
}

/** Logs with `topic2` as the second indexed argument, newest range first, in chunks a public RPC accepts. */
async function findLogs(url, { address, topic0, topic2, fromBlock, toBlock }, opts) {
  const filter = (from, to) => ({
    address,
    topics: [topic0, null, topic2],
    fromBlock: `0x${from.toString(16)}`,
    toBlock: `0x${to.toString(16)}`,
  });
  try {
    return await rpcCall(url, 'eth_getLogs', [filter(fromBlock, toBlock)], opts);
  } catch {
    // Many providers cap the block range. Walk back in steps of 10,000 blocks.
  }
  const out = [];
  const step = 10_000n;
  let reads = 0;
  for (let hi = toBlock; hi >= fromBlock && reads < 100; hi -= step, reads += 1) {
    const lo = hi - step + 1n > fromBlock ? hi - step + 1n : fromBlock;
    const logs = await rpcCall(url, 'eth_getLogs', [filter(lo, hi)], opts);
    if (Array.isArray(logs)) out.push(...logs);
    if (lo === fromBlock) break;
  }
  return out;
}

/**
 * Has the governor approved this site yet? Reads L1 with the saved RPC. When a
 * jurisdiction lists the node account as clerk, its id is saved to voting.json and
 * `saved` is true (the caller restarts so the node and l2 pick it up).
 */
export async function approvalStatus(deps, { env = process.env, fetchImpl = fetch } = {}) {
  const dir = deps.installDir || '';
  const cfg = dir ? install.readVotingConfig(dir) : null;
  if (cfg?.mode !== 'shared') return { applies: false };
  const status = votingSetupStatus(deps, env);
  const nodeAddress = status.keys?.nodeAddress || null;
  const operatorAddress = status.keys?.operatorAddress || null;
  const out = {
    applies: true,
    nodeAddress,
    operatorAddress,
    operatorApproved: null,
    jurisdictionId: cfg.jurisdictionId || null,
    nodeIsClerk: null,
    adminOf: [],
    ready: false,
    saved: false,
    error: null,
    checkedAt: new Date().toISOString(),
  };
  if (!cfg.l1Rpc || !cfg.rollupAddress || !nodeAddress || !operatorAddress) {
    out.error = 'The shared network settings are incomplete. Save the network again.';
    return out;
  }
  const opts = { fetchImpl };
  try {
    out.operatorApproved = Boolean(await readRollup(cfg.l1Rpc, cfg.rollupAddress, 'isOperator', [operatorAddress], opts));
    if (out.jurisdictionId) {
      out.nodeIsClerk = Boolean(await readRollup(cfg.l1Rpc, cfg.rollupAddress, 'isClerk', [out.jurisdictionId, nodeAddress], opts));
    } else {
      const latest = BigInt(await rpcCall(cfg.l1Rpc, 'eth_blockNumber', [], opts));
      const from = BigInt(cfg.watchFromBlock ?? cfg.deployBlock ?? 0);
      const nodeTopic = pad(nodeAddress.toLowerCase(), { size: 32 });
      const clerkLogs = await findLogs(cfg.l1Rpc, { address: cfg.rollupAddress, topic0: CLERK_SET_TOPIC, topic2: nodeTopic, fromBlock: from, toBlock: latest }, opts);
      // Newest first: the jurisdiction this node is a clerk of now.
      const ids = [...new Set((clerkLogs || []).map((l) => l.topics?.[1]).filter(Boolean).reverse())];
      for (const id of ids) {
        if (await readRollup(cfg.l1Rpc, cfg.rollupAddress, 'isClerk', [id, nodeAddress], opts)) {
          out.jurisdictionId = id;
          out.nodeIsClerk = true;
          break;
        }
      }
      if (!out.jurisdictionId) {
        out.nodeIsClerk = false;
        const adminLogs = await findLogs(cfg.l1Rpc, { address: cfg.rollupAddress, topic0: JURISDICTION_CREATED_TOPIC, topic2: nodeTopic, fromBlock: from, toBlock: latest }, opts);
        out.adminOf = [...new Set((adminLogs || []).map((l) => l.topics?.[1]).filter(Boolean))];
      }
      if (out.jurisdictionId && settingSource('ROLLUP_JURISDICTION_ID', env) !== 'environment') {
        const fresh = install.readVotingConfig(dir);
        if (fresh?.mode === 'shared' && !fresh.jurisdictionId && fresh.network === cfg.network) {
          install.writeVotingConfig(dir, { ...fresh, jurisdictionId: out.jurisdictionId });
          out.saved = true;
        }
      }
    }
  } catch (err) {
    out.error = `Could not read the shared contract: ${String(err?.shortMessage || err?.message || err).slice(0, 160)}`;
  }
  out.ready = Boolean(out.operatorApproved && out.jurisdictionId && out.nodeIsClerk);
  return out;
}
