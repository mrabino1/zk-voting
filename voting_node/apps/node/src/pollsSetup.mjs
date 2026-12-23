// NOT FOR PROFIT — civic public good, not a commercial product.
//
// /setup, "Token polls (ERC-20)": everything a token-weighted poll needs, without
// editing environment variables (docs/POLLS.md).
//
//   - the one ERC-20 every poll reads (VOTING_TOKEN_ADDRESS),
//   - one or two read-only Ethereum mainnet RPC addresses (TOKEN_RPC_1, TOKEN_RPC_1_2),
//   - the token's deployment block (VOTING_TOKEN_START_BLOCK), found for the installer,
//   - live checks: the RPC is on Ethereum mainnet, the address is an ERC-20, whether it
//     has vote checkpoints (erc20_votes), and whether the RPC still serves old state
//     (an "archive" node). Without old state a poll cannot be counted or audited later.
//
// Saved in INSTALL_DIR/polls.json (packages/chain-client/install.js). At start-up the node
// fills whichever of these variables are still empty; a variable set in the hosting
// environment always wins and is shown here as fixed. RPC addresses often carry a
// provider key in their path, so they are shown redacted and never sent back whole.
//
// The node only reads the token. It never sends a transaction.

import { createRequire } from 'node:module';

import { getAddress, isAddress } from 'viem';

import { HttpError } from './http.mjs';
import { settingSource } from './platformEnv.mjs';
import {
  createViemTokenSource,
  ETHEREUM_MAINNET_CHAIN_ID,
  tokenChainAllowed,
  ZERO_ADDRESS,
} from './tokenSource.mjs';
import { redactRpc, rpcChainId } from './votingSetup.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

export const POLLS_ENV = Object.freeze([
  'POLLS_ENABLED',
  'VOTING_TOKEN_ADDRESS',
  'VOTING_TOKEN_CHAIN_ID',
  'VOTING_TOKEN_START_BLOCK',
  'TOKEN_RPC_1',
  'TOKEN_RPC_1_2',
]);

/** How far back the archive check reads when no start block is known yet (about two weeks). */
export const ARCHIVE_PROBE_DEPTH = 100_000n;

const NOT_ARCHIVE_RE = /missing trie node|header not found|state (is )?not available|historical state|pruned|archive|state .*unavailable|block .*not found|unknown block|too old/i;

export function envLockedPollSettings(env = process.env) {
  return POLLS_ENV.filter((name) => settingSource(name, env) === 'environment');
}

function readSaved(dir) {
  return dir ? install.readJsonFile(dir, install.INSTALL_FILES.polls) : null;
}

/** What /setup shows for this step. RPC addresses redacted. */
export function pollsSetupStatus(deps, env = process.env) {
  const dir = deps.installDir || '';
  const saved = readSaved(dir);
  const config = deps.config || {};
  return {
    available: Boolean(dir),
    lockedByEnvironment: envLockedPollSettings(env),
    restartsAutomatically: typeof deps.requestRestart === 'function',
    production: Boolean(config.production),
    active: {
      pollsEnabled: Boolean(config.pollsEnabled),
      pollsReady: Boolean(config.pollsReady),
      token: config.votingToken?.configured ? config.votingToken.address : null,
      chainId: config.votingToken?.chainId ?? ETHEREUM_MAINNET_CHAIN_ID,
      startBlock: config.votingTokenStartBlock || '0',
      reason: config.votingToken?.reason || null,
    },
    saved: saved && typeof saved.enabled === 'boolean'
      ? {
          enabled: saved.enabled,
          tokenAddress: saved.tokenAddress || '',
          chainId: saved.chainId || ETHEREUM_MAINNET_CHAIN_ID,
          startBlock: saved.startBlock || '',
          rpc1: saved.rpc1 ? redactRpc(saved.rpc1) : null,
          rpc2: saved.rpc2 ? redactRpc(saved.rpc2) : null,
          savedAt: saved.savedAt || null,
        }
      : null,
  };
}

function bad(message, code, extra = {}) {
  return new HttpError(400, message, { code, ...extra });
}

function validTokenRpc(raw, { production }) {
  const value = String(raw || '').trim();
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return value;
  // A local Anvil test chain is plain http; never in production.
  if (!production && url.protocol === 'http:') return value;
  return null;
}

/** RPC addresses from the form; an empty field keeps the saved one (the page only sees it redacted). */
function rpcsFrom(deps, body) {
  const production = Boolean(deps.config?.production);
  const saved = readSaved(deps.installDir || '') || {};
  const rpc1 = validTokenRpc(body?.rpc1, { production });
  const rpc2 = validTokenRpc(body?.rpc2, { production });
  if (rpc1 === null || rpc2 === null) {
    throw bad('Paste the full RPC address, starting with https://', 'SETUP_BAD_TOKEN_RPC');
  }
  const primary = rpc1 || saved.rpc1 || '';
  // "-" clears the second RPC.
  const secondary = String(body?.rpc2 || '').trim() === '-' ? '' : rpc2 || saved.rpc2 || '';
  if (!primary) throw bad('Paste an Ethereum mainnet RPC address. Token weights are read from it.', 'SETUP_BAD_TOKEN_RPC');
  if (secondary && secondary === primary) {
    throw bad('The second RPC must be a different provider, or left empty.', 'SETUP_BAD_TOKEN_RPC');
  }
  return { primary, secondary };
}

function tokenFrom(body) {
  const raw = String(body?.tokenAddress || '').trim();
  if (!raw || !isAddress(raw, { strict: false })) {
    throw bad('Paste the token contract address: 0x followed by 40 letters and digits.', 'SETUP_BAD_TOKEN');
  }
  return getAddress(raw);
}

function startBlockFrom(body) {
  const raw = String(body?.startBlock ?? '').trim();
  if (!raw) return null;
  if (!/^\d{1,12}$/.test(raw)) throw bad('The start block is a whole number (a block height).', 'SETUP_BAD_START_BLOCK');
  return BigInt(raw);
}

/** Default hooks; tests replace them with an in-memory chain. */
const defaultHooks = {
  chainIdOf: (url) => rpcChainId(url),
  sourceFor: ({ chainId, primaryUrl, secondaryUrl }) => createViemTokenSource({ chainId, primaryUrl, secondaryUrl }),
};

/** Ask every RPC for its chain id. They must agree and be allowed (mainnet; 31337 outside production). */
async function chainOf(deps, rpcs, hooks) {
  const production = Boolean(deps.config?.production);
  const ids = [];
  for (const [label, url] of [['first', rpcs.primary], ['second', rpcs.secondary]]) {
    if (!url) continue;
    let id;
    try {
      id = Number(await hooks.chainIdOf(url));
    } catch (err) {
      throw bad(`Could not reach the ${label} RPC address: ${err?.message || 'no answer'}. Check it is copied in full.`, 'SETUP_TOKEN_RPC_UNREACHABLE');
    }
    if (!tokenChainAllowed(id, { production })) {
      throw bad(
        `The ${label} RPC address is for chain ${id}. Token polls read Ethereum mainnet (chain 1)${production ? '' : ', or the local test chain 31337'}. Use a mainnet RPC address.`,
        'SETUP_TOKEN_RPC_WRONG_CHAIN',
        { chainId: id },
      );
    }
    ids.push(id);
  }
  if (ids.length === 2 && ids[0] !== ids[1]) {
    throw bad(`The two RPC addresses are on different chains (${ids[0]} and ${ids[1]}).`, 'SETUP_TOKEN_RPC_WRONG_CHAIN');
  }
  return ids[0];
}

/** The provider's own words when there are any. The reader already took the RPC address out of them. */
function plainError(err) {
  return String(err?.detail || err?.shortMessage || err?.message || err || 'error').replace(/\s+/g, ' ').slice(0, 200);
}

/** More log requests than this for one scan of the token's history deserves a warning. */
const MANY_LOG_REQUESTS = 5_000n;

/**
 * Run every check the installer needs before saving. Throws for what makes polls
 * impossible (unreachable RPC, wrong chain, not an ERC-20); returns warnings for the rest.
 */
export async function checkTokenSetup(deps, body, hooks = {}) {
  const h = { ...defaultHooks, ...(deps.tokenSetupHooks || {}), ...hooks };
  const rpcs = rpcsFrom(deps, body);
  const token = tokenFrom(body);
  const startBlock = startBlockFrom(body);
  const chainId = await chainOf(deps, rpcs, h);
  const source = h.sourceFor({ chainId, primaryUrl: rpcs.primary, secondaryUrl: rpcs.secondary });

  let info;
  try {
    info = await source.probeToken(token);
  } catch (err) {
    if (err?.extra?.code === 'RPC_DISAGREEMENT') {
      throw bad('The two RPC addresses give different answers. One of them is behind or wrong.', 'SETUP_TOKEN_RPC_DISAGREE');
    }
    if (err?.extra?.code === 'TOKEN_UNSUPPORTED' || err?.status === 400) {
      throw bad(`${token} is not an ERC-20 token this site can read (it must answer decimals, symbol and totalSupply).`, 'SETUP_TOKEN_NOT_ERC20');
    }
    throw bad(`The RPC did not answer for the token: ${plainError(err)}.`, 'SETUP_TOKEN_RPC_UNREACHABLE');
  }

  const latest = await source.latestBlock();
  const warnings = [];

  // erc20_votes: delegated voting power with block-number checkpoints (OpenZeppelin ERC20Votes).
  let votes = { supported: false, clockMode: null };
  try {
    const mode = String(await source.clockMode(token));
    votes = { supported: mode.includes('mode=blocknumber'), clockMode: mode };
    if (!votes.supported) warnings.push(`This token's vote checkpoints use "${mode}", not block numbers, so only "balance held" polls are possible.`);
  } catch {
    warnings.push('This token has no vote checkpoints (no CLOCK_MODE), so only "balance held" polls are possible. Delegated-vote polls (erc20_votes) need an ERC20Votes token.');
  }

  if (startBlock !== null && startBlock > BigInt(latest.number)) {
    throw bad(`Block ${startBlock} is in the future: the chain is at block ${latest.number}.`, 'SETUP_BAD_START_BLOCK');
  }
  if (startBlock !== null && startBlock > 0n && typeof source.hasCode === 'function') {
    try {
      if (!(await source.hasCode(token, startBlock))) {
        throw bad(`The token did not exist yet at block ${startBlock}. Use its deployment block ("Find it for me").`, 'SETUP_BAD_START_BLOCK');
      }
      // Later is worse: a delegation made before the start block would be missed, and that
      // delegate could not vote.
      if (await source.hasCode(token, startBlock - 1n)) {
        throw bad(`The token already existed before block ${startBlock}. Use its deployment block, or earlier delegations would not count ("Find it for me").`, 'SETUP_BAD_START_BLOCK');
      }
    } catch (err) {
      if (err instanceof HttpError && err.extra?.code === 'SETUP_BAD_START_BLOCK') throw err;
      // The archive check below explains a node that cannot read old blocks.
    }
  }

  // Archive check: can the RPC still read state from long ago? Polls are counted and
  // audited against a past block; a pruned ("full") node forgets state after ~128 blocks.
  const latestN = BigInt(latest.number);
  const oldBlock = startBlock && startBlock > 0n ? startBlock : latestN > ARCHIVE_PROBE_DEPTH ? latestN - ARCHIVE_PROBE_DEPTH : 1n;
  const archive = { ok: true, block: oldBlock.toString(), message: '' };
  try {
    await source.balanceAt(token, ZERO_ADDRESS, oldBlock);
  } catch (err) {
    archive.ok = false;
    const text = plainError(err);
    archive.message = NOT_ARCHIVE_RE.test(text)
      ? `This RPC cannot read block ${oldBlock}: it is not an archive node. Polls need one, so that weights can be read at the snapshot block and anyone can audit the count later. Ask your provider for "archive" access.`
      : `Reading block ${oldBlock} failed (${text}). If this RPC is not an archive node, polls cannot be counted or audited later.`;
    warnings.push(archive.message);
  }

  // Delegated-vote polls read every delegation since the start block, page by page.
  if (votes.supported && startBlock && typeof source.logRange === 'function') {
    try {
      const width = await source.logRange(token);
      const requests = (latestN - startBlock) / width + 1n;
      if (requests > MANY_LOG_REQUESTS) {
        warnings.push(`This RPC returns event logs for only ${width} blocks at a time, so a delegated-vote poll needs about ${requests} requests to read who holds voting power. Use a provider (or plan) with a wider eth_getLogs range.`);
      }
    } catch (err) {
      warnings.push(`This RPC did not return the token's event logs (${plainError(err)}). Polls cannot be counted without them.`);
    }
  }

  if (startBlock === null || startBlock === 0n) {
    warnings.push('Set the start block (the token\'s deployment block). Delegated-vote polls cannot be counted without it.');
  }

  return {
    ok: true,
    chainId,
    latestBlock: String(latest.number),
    token: {
      address: info.address || token,
      symbol: String(info.symbol ?? ''),
      decimals: Number(info.decimals),
      totalSupply: String(info.totalSupply ?? '0'),
    },
    votes,
    archive,
    secondRpc: Boolean(rpcs.secondary),
    startBlock: startBlock === null ? null : startBlock.toString(),
    warnings,
  };
}

/**
 * The token's deployment block: the first block where the address has code. A binary
 * search over eth_getCode (about 25 reads). Needs an archive RPC.
 */
export async function findTokenStartBlock(deps, body, hooks = {}) {
  const h = { ...defaultHooks, ...(deps.tokenSetupHooks || {}), ...hooks };
  const rpcs = rpcsFrom(deps, body);
  const token = tokenFrom(body);
  const chainId = await chainOf(deps, rpcs, h);
  const source = h.sourceFor({ chainId, primaryUrl: rpcs.primary, secondaryUrl: '' });
  const latest = BigInt((await source.latestBlock()).number);
  const codeAt = async (n) => {
    try {
      return await source.hasCode(token, n);
    } catch (err) {
      throw bad(
        `The RPC could not read block ${n} (${plainError(err)}). Finding the start block needs an archive node; or type the block from the token's page on a block explorer ("Contract Creation").`,
        'SETUP_TOKEN_RPC_NOT_ARCHIVE',
      );
    }
  };
  if (!(await codeAt(latest))) throw bad(`There is no contract at ${token} on this chain.`, 'SETUP_TOKEN_NOT_ERC20');
  let lo = 0n;
  let hi = latest;
  let reads = 0;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (await codeAt(mid)) hi = mid;
    else lo = mid + 1n;
    reads += 1;
    if (reads > 64) break;
  }
  return { startBlock: hi.toString(), reads };
}

function refuseIfUnsaveable(deps, env) {
  if (!deps.installDir) {
    throw new HttpError(409, 'This deployment has no shared settings volume, so setup cannot save token poll settings. Set POLLS_ENABLED, VOTING_TOKEN_ADDRESS, VOTING_TOKEN_START_BLOCK and TOKEN_RPC_1 in the environment.', {
      code: 'SETUP_NO_INSTALL_DIR',
    });
  }
  const locked = envLockedPollSettings(env);
  if (locked.length) {
    throw new HttpError(409, `Token polls are set by environment variables (${locked.join(', ')}), so setup leaves them alone. Remove them there to choose here instead.`, {
      code: 'SETUP_POLLS_FIXED_BY_ENV',
      locked,
    });
  }
}

/**
 * Save. { enabled: false } turns token polls off. { enabled: true, ... } runs every check
 * again on the server and saves only if the token is usable. A start block is required
 * on mainnet.
 */
export async function savePollsSetup(deps, body, { env = process.env, hooks = {} } = {}) {
  refuseIfUnsaveable(deps, env);
  if (body?.enabled !== true) {
    install.writeJsonFile(deps.installDir, install.INSTALL_FILES.polls, { enabled: false });
    return { enabled: false, check: null };
  }
  const check = await checkTokenSetup(deps, body, hooks);
  if (!check.startBlock || check.startBlock === '0') {
    if (check.chainId === ETHEREUM_MAINNET_CHAIN_ID) {
      throw bad('Set the start block (the token\'s deployment block) first. "Find it for me" looks it up.', 'SETUP_BAD_START_BLOCK');
    }
  }
  const rpcs = rpcsFrom(deps, body);
  install.writeJsonFile(deps.installDir, install.INSTALL_FILES.polls, {
    enabled: true,
    tokenAddress: check.token.address,
    chainId: check.chainId,
    startBlock: check.startBlock || '0',
    rpc1: rpcs.primary,
    ...(rpcs.secondary ? { rpc2: rpcs.secondary } : {}),
  });
  return { enabled: true, check };
}
