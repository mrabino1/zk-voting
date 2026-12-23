// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Where civic votes are counted: a choice that whoever installs this makes in the browser, without
// knowing chain ids, contract addresses or environment variables.
//
//   polls       Polls only, counted on this server. No civic votes.
//   local-test  The practice chain inside this installation (rollup/localChain.mjs). Free, and
//               nothing is at stake.
//   shared      A public network from networks.json. This site runs an L2 of its own there.
//
// The first two apply at once. On a public network somebody has to send ETH first, and starting
// the L2 takes some minutes. So that choice is prepared next to the current one, in
// INSTALL_DIR/voting-next.json, and takes its place in voting.json when the L2 is there. The node
// and the l2 operator read voting.json when they start, after the environment
// (packages/chain-client/install.js): what somebody has set there always wins and is shown as fixed.

import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { privateKeyToAccount } from 'viem/accounts';

import { DEPLOY_GAS, DEPLOYABLE, deployV2, startL2 } from '../../../l2/rollup/v2/deploy.mjs';
import { createL1V2 } from '../../../l2/rollup/v2/l1.mjs';
import { serverUrl } from './config.mjs';
import { HttpError } from './http.mjs';
import { settingSource } from './platformEnv.mjs';
import { gasOfAnElection, priceOf } from './rollup/purse.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');
const { INSTALL_FILES: FILES } = install;

/** Settings that decide where civic votes settle. If somebody typed one, setup leaves them alone. */
export const ROLLUP_ENV = Object.freeze([
  'L1_RPC',
  'L1_CHAIN_ID',
  'ROLLUP_ADDRESS',
  'ROLLUP_DEPLOYMENT_FILE',
  'ROLLUP_VERSION',
  'ROLLUP_L2_ID',
  'ROLLUP_JURISDICTION_ID',
  'ROLLUP_DEPLOY_BLOCK',
  'ROLLUP_PRIVATE_KEY',
  'OPERATOR_PRIVATE_KEY',
]);

/** Proofs are made on this server, or on others that it is told about (ZKV_PROVER_WORKERS). */
export const PROOFS_NEED_GB = 12;

const addressOf = (key) => privateKeyToAccount(key).address;

/** Public view of networks.json for the setup screen. */
export function networksForSetup() {
  return install.listNetworks().map((n) => {
    const listed = Boolean(n.rollup?.address);
    // Until there is a shared contract on a test network, a site puts one there itself.
    const ownContract = !n.builtIn && !listed && DEPLOYABLE.includes(Number(n.chainId));
    return {
      id: n.id,
      name: n.name,
      chainId: n.chainId,
      kind: n.kind,
      builtIn: Boolean(n.builtIn),
      summary: n.summary,
      available: Boolean(n.civicVotes?.available) && (listed || ownContract),
      ownContract,
      availabilityNote: n.civicVotes?.note || '',
      explorer: n.explorer || null,
      rpcHints: n.rpcHints || [],
      browserRpcs: n.browserRpcs || [],
      faucet: n.faucet || null,
    };
  });
}

/** Names of rollup settings that are fixed in the environment (not filled by setup). */
export function envLockedRollupSettings(env = process.env) {
  const locked = ROLLUP_ENV.filter((name) => settingSource(name, env) === 'environment');
  // The operator key lives in the l2 container only; the compose files tell the node whether it is
  // set (OPERATOR_PRIVATE_KEY_SET), never its value.
  if (!locked.includes('OPERATOR_PRIVATE_KEY') && /^(1|true)$/i.test(String(env.OPERATOR_PRIVATE_KEY_SET || '').trim())) {
    locked.push('OPERATOR_PRIVATE_KEY');
  }
  return locked;
}

/**
 * Civic votes that need the network that this site uses now: their questions are fixed, and they
 * are not counted yet. Votes on the first rollup are not among them. They are on the practice
 * chain of this installation, which runs whatever new votes are on.
 */
export function unfinishedCivicVotes(store) {
  const rows = typeof store?.listElections === 'function' ? store.listElections() : [];
  return rows.filter((e) => e?.rollup?.version === 2 && e.rollup.plan && !e.rollup.result && !e.cancelled).map((e) => ({ id: e.id, title: e.title }));
}

const readNext = (dir) => (dir ? install.readJsonFile(dir, FILES.nextVoting) : null);

/**
 * What /setup shows for this step.
 * @param {{ installDir?: string, store?: object, requestRestart?: Function|null }} deps
 */
export function votingSetupStatus(deps, env = process.env) {
  const dir = deps.installDir || '';
  const saved = dir ? install.readVotingConfig(dir) : null;
  const next = readNext(dir);
  const locked = envLockedRollupSettings(env);
  let mode = saved?.mode || null;
  // Configured by hand in the environment, without /setup: describe what is there.
  if (!mode && locked.length) mode = 'environment';
  const shared = saved?.mode === 'shared' ? saved : null;
  return {
    available: Boolean(dir),
    mode,
    network: shared?.network || (saved?.mode === 'local-test' ? 'local-test' : null),
    l1Rpc: shared ? redactRpc(shared.l1Rpc) : null,
    l2Id: shared?.l2Id ?? null,
    contract: shared?.rollupAddress ?? null,
    practice: saved?.mode === 'local-test' || Boolean(shared?.practice),
    browserRpcs: shared?.browserRpcs || [],
    relay: shared?.relay || null,
    savedAt: saved?.savedAt || null,
    next: next ? { network: next.network, practice: Boolean(next.practice) } : null,
    lockedByEnvironment: locked,
    unfinished: unfinishedCivicVotes(deps.store),
    restartsAutomatically: typeof deps.requestRestart === 'function',
    networks: networksForSetup(),
    machine: { memoryGb: Math.round(os.totalmem() / 2 ** 30), processors: os.availableParallelism(), proofsNeedGb: PROOFS_NEED_GB },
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

/** One JSON-RPC call. Never echoes the response body: the address is typed by a person and could point anywhere. */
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

/** Ask an RPC endpoint for its chain id. */
export async function rpcChainId(url, opts = {}) {
  const result = await rpcCall(url, 'eth_chainId', [], { timeoutMs: 8000, ...opts });
  if (typeof result !== 'string') throw new Error('the RPC did not return a chain id');
  return Number(BigInt(result));
}

const listOf = (raw) => (Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/)).map((s) => String(s).trim()).filter(Boolean);

/**
 * Save where civic votes are counted. Throws HttpError in words that a person can act on.
 * @param {{ mode: string, network?: string, l1Rpc?: string, practice?: boolean, relay?: string,
 *   browserRpcs?: string[] | string }} body
 * @returns {Promise<{ applied: boolean, mode: string, network: string | null }>} `applied`: it is in
 *   voting.json, so the containers have to start anew
 */
export async function saveVotingMode(deps, body, { env = process.env, fetchImpl = fetch } = {}) {
  const dir = deps.installDir || '';
  if (!dir) {
    throw new HttpError(409, 'This installation has no shared settings volume, so this cannot be saved here. Use one of the compose files that come with it, or set the rollup variables in the environment.', {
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
  const current = install.readVotingConfig(dir);
  const mode = String(body?.mode || '');
  if (!install.VOTING_MODES.includes(mode)) {
    throw new HttpError(400, 'Choose polls only, the practice chain, or a public Ethereum network.', { code: 'SETUP_BAD_MODE' });
  }
  if (jobs.get(dir)?.working) throw new HttpError(409, 'Your L2 is being started at the moment. Wait until that is done.', { code: 'SETUP_L2_STARTING' });

  if (mode !== 'shared') {
    if (current?.mode !== mode) refuseIfUnfinished(deps.store);
    if (mode === 'local-test') await practiceChainAnswers(fetchImpl);
    install.writeVotingConfig(dir, { mode });
    rmSync(path.join(dir, FILES.nextVoting), { force: true });
    return { applied: true, mode, network: null };
  }

  const network = install.findNetwork(String(body?.network || ''));
  if (!network || network.builtIn) {
    throw new HttpError(400, 'Choose one of the listed public networks.', { code: 'SETUP_BAD_NETWORK' });
  }
  const view = networksForSetup().find((n) => n.id === network.id);
  if (!view.available) {
    throw new HttpError(409, view.availabilityNote || `${network.name} is not available yet.`, { code: 'SETUP_NETWORK_UNAVAILABLE' });
  }
  const running = current?.mode === 'shared' && current.network === network.id && current.l2Id ? current : null;
  const waiting = readNext(dir)?.network === network.id ? readNext(dir) : null;

  // An address that was saved is shown without its key, so an empty field means: that one.
  const l1Rpc = String(body?.l1Rpc || '').trim() ? serverUrl(body.l1Rpc) : (waiting ?? running)?.l1Rpc;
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
  const browserRpcs = listOf(body?.browserRpcs ?? view.browserRpcs);
  if (!browserRpcs.length || !browserRpcs.every(serverUrl)) {
    throw new HttpError(400, 'Name at least one public RPC address for voters\u2019 browsers, each starting with https://', { code: 'SETUP_BAD_BROWSER_RPC' });
  }
  const relay = String(body?.relay || '').trim();
  if (relay && !serverUrl(relay)) throw new HttpError(400, 'The address of a relay starts with https://', { code: 'SETUP_BAD_RELAY' });
  const servers = { l1Rpc, browserRpcs, relay: relay || undefined };

  if (running) {
    install.writeVotingConfig(dir, { ...running, ...servers });
    return { applied: true, mode, network: network.id };
  }
  refuseIfUnfinished(deps.store);
  const practice = view.ownContract ? body?.practice !== false : undefined;
  install.ensureKey(dir, 'node');
  install.ensureKey(dir, 'operator');
  install.writeJsonFile(dir, FILES.nextVoting, {
    mode,
    network: network.id,
    chainId: network.chainId,
    ...servers,
    practice,
    rollupVersion: 2,
    rollupAddress: network.rollup.address || undefined,
    deployBlock: network.rollup.address ? network.rollup.deployBlock ?? 0 : undefined,
    // What an earlier try has put on the chain stays useful.
    making: waiting && waiting.practice === practice ? waiting.making : undefined,
  });
  jobs.delete(dir);
  return { applied: false, mode, network: network.id };
}

function refuseIfUnfinished(store) {
  const unfinished = unfinishedCivicVotes(store);
  if (!unfinished.length) return;
  const one = unfinished.length === 1;
  throw new HttpError(
    409,
    `${one ? 'A civic vote is' : `${unfinished.length} civic votes are`} still going on where votes are counted now: ${unfinished.map((e) => e.title).join(', ')}. Wait until ${one ? 'it is' : 'they are'} counted, or cancel ${one ? 'it' : 'them'}.`,
    { code: 'SETUP_CIVIC_VOTES_UNFINISHED', unfinished },
  );
}

async function practiceChainAnswers(fetchImpl) {
  try {
    const chainId = await rpcChainId(install.LOCAL_TEST_CHAIN.l1Rpc, { fetchImpl, timeoutMs: 4000 });
    if (chainId !== install.findNetwork('local-test').chainId) throw new Error(`it reports chain ${chainId}`);
  } catch (err) {
    throw new HttpError(409, `The practice chain is not running in this installation (${err.message}). It is the service "l1" of the compose files.`, { code: 'SETUP_TEST_CHAIN_DOWN' });
  }
}

// --------------------------------------------------------------- this site's own L2

/** install dir → what is being done, or has gone wrong. It starts again where it stopped. */
const jobs = new Map();
const plain = (err) => String(err?.shortMessage || err?.message || err).slice(0, 300);

function parts(deps) {
  const dir = deps.installDir || '';
  const next = readNext(dir);
  if (!next) throw new HttpError(409, 'Choose a public network first.', { code: 'SETUP_NO_NETWORK' });
  const [nodeKey, operatorKey] = [install.ensureKey(dir, 'node'), install.ensureKey(dir, 'operator')];
  const own = !next.rollupAddress;
  const gas = gasOfAnElection(next.practice);
  const start = (own && !next.making?.rollup ? (next.practice ? DEPLOY_GAS.mock : DEPLOY_GAS.proofs) : 0n) + DEPLOY_GAS.startL2;
  return { dir, next, nodeKey, operatorKey, own, start, first: gas.site + gas.operator };
}

/** How far it is: which account to send ETH to, how much, and what is being done. */
export async function nextStatus(deps, { env = process.env } = {}) {
  const { dir, next, nodeKey, operatorKey, own, start, first } = parts(deps);
  const network = networksForSetup().find((n) => n.id === next.network);
  const job = jobs.get(dir) || {};
  const out = {
    network: next.network,
    name: network?.name || next.network,
    explorer: network?.explorer || null,
    faucet: network?.faucet || null,
    practice: Boolean(next.practice),
    ownContract: own,
    account: addressOf(nodeKey),
    operator: addressOf(operatorKey),
    contract: next.rollupAddress || next.making?.rollup || null,
    working: Boolean(job.working),
    doing: job.doing || null,
    done: job.done || 0,
    of: job.of || 0,
    problem: job.problem || null,
  };
  try {
    const l1 = createL1V2({ rpcUrl: next.l1Rpc, chainId: next.chainId, rollup: out.contract || out.account, l2Id: 0, env });
    const [balance, gasPrice] = await Promise.all([l1.publicClient.getBalance({ address: out.account }), l1.publicClient.getGasPrice()]);
    const price = priceOf(gasPrice);
    Object.assign(out, {
      balanceWei: String(balance),
      gasPriceWei: String(gasPrice),
      startWei: String(start * price),
      /** With this the first vote is paid for as well. */
      neededWei: String((start + first) * price),
      enough: balance >= start * price,
    });
  } catch (err) {
    out.problem ??= `The RPC address does not answer: ${plain(err)}`;
  }
  return out;
}

/**
 * Starts this site's L2 on the network that was chosen, and puts the contract there first where
 * no shared one is listed. Returns at once; nextStatus() says how it goes.
 * @returns {Promise<void>} for tests: resolves when it is over
 */
export async function startNext(deps, { env = process.env, onDone = () => {} } = {}) {
  const { dir, next, nodeKey, operatorKey, own } = parts(deps);
  if (jobs.get(dir)?.working) throw new HttpError(409, 'That is being done already.', { code: 'SETUP_L2_STARTING' });
  refuseIfUnfinished(deps.store);
  const status = await nextStatus(deps, { env });
  if (status.enough === undefined) throw new HttpError(409, status.problem, { code: 'SETUP_RPC_UNREACHABLE' });
  if (!status.enough) throw new HttpError(409, 'There is not enough ETH on the account yet.', { code: 'SETUP_NOT_FUNDED' });

  const operator = addressOf(operatorKey);
  const steps = [];
  if (own && !next.making?.rollup) for (let n = 1; n <= 4; n += 1) steps.push(`contract ${n}`);
  steps.push('l2');
  const job = { working: true, done: 0, of: steps.length, doing: steps[0] };
  jobs.set(dir, job);
  const step = () => {
    job.done += 1;
    job.doing = steps[job.done] ?? null;
  };
  const common = { rpcUrl: next.l1Rpc, chainId: next.chainId, privateKey: nodeKey, env };
  const work = async () => {
    let { rollupAddress, deployBlock } = next;
    if (own) {
      const before = Object.keys(next.making || {}).filter((k) => k !== 'deployBlock').length;
      job.done = next.making?.rollup ? 0 : before;
      job.doing = steps[job.done];
      const made = await deployV2({
        ...common,
        mock: Boolean(next.practice),
        done: next.making || {},
        onStep: (making) => {
          install.writeJsonFile(dir, FILES.nextVoting, { ...readNext(dir), making });
          step();
        },
      });
      ({ rollup: rollupAddress, deployBlock } = made);
    }
    const l2Id = await startL2({ ...common, rollup: rollupAddress, operator });
    step();
    const { making: _done, savedAt: _then, version: _v, ...settled } = readNext(dir);
    install.writeVotingConfig(dir, { ...settled, rollupAddress, deployBlock, l2Id });
    rmSync(path.join(dir, FILES.nextVoting), { force: true });
    return { l2Id, contract: rollupAddress, network: next.network };
  };
  return work().then(
    async (made) => {
      jobs.delete(dir);
      await onDone(made);
    },
    (err) => {
      Object.assign(job, { working: false, problem: plain(err) });
    },
  );
}

/** Forgets the network that was being prepared. Its account keeps its key, and its ETH. */
export function forgetNext(deps) {
  const dir = deps.installDir || '';
  if (jobs.get(dir)?.working) throw new HttpError(409, 'Your L2 is being started at the moment. Wait until that is done.', { code: 'SETUP_L2_STARTING' });
  if (dir) rmSync(path.join(dir, FILES.nextVoting), { force: true });
  jobs.delete(dir);
}
