// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Settings the first-run setup screen writes, shared by the node and the L2 operator.
//
// A person who forks this repository and clicks "Deploy" in Coolify should not have to
// invent secrets or know which chain id, contract address or RPC they need. So:
//
//   - The Compose file mounts one small volume, INSTALL_DIR (default /install), into both
//     the node and the l2 container.
//   - Secrets that only these two containers share (the L2 ballot token) are generated
//     here once, on first boot, by whichever container starts first.
//   - The setup screen (/setup) writes voting.json: how civic votes are settled
//     ("polls only", the built-in test chain, or a shared ZkVotingRollup on a public
//     network). Keys it generates sit next to it, readable by the owner only.
//   - /setup also writes polls.json (token polls) and mail.json (email, with its
//     password). Only the node reads those (role "node").
//   - At start-up both containers call applyInstallEnv(process.env): every variable that
//     is still empty is filled from these files. A variable set in the environment
//     (Coolify's Environment Variables, .env) always wins, so nothing changes for an
//     operator who configures by hand.
//
// The files hold secrets. They live on a Docker volume that only these containers mount,
// like the .env file they replace. They are not encrypted at rest: a key that could decrypt
// them would have to sit on the same volume.

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LOCAL_CHAIN_ID = 31337;

/** Anvil's public test accounts used by script/DeployLocal.s.sol (Compose service l1-deploy). */
const LOCAL_TEST_CHAIN = Object.freeze({
  l1Rpc: 'http://l1:8545',
  deploymentFile: '/deployments/local.json',
  // Account 2 is the clerk DeployLocal.s.sol registers; account 1 is the operator.
  nodeKey: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  operatorKey: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
});

const MODES = Object.freeze(['polls', 'local-test', 'shared']);

const FILES = Object.freeze({
  ballotToken: 'l2-ballot-token',
  voting: 'voting.json',
  nodeKey: 'node.key',
  operatorKey: 'operator.key',
  // Node only (the l2 never reads them): token polls and outgoing email, saved on /setup.
  polls: 'polls.json',
  mail: 'mail.json',
});

function installDir(env = process.env) {
  return String(env.INSTALL_DIR || '').trim();
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (err) {
    if (err && err.code === 'ENOENT') return '';
    throw err;
  }
}

/** Write a file only the owner can read, atomically (rename), creating the directory. */
function writePrivate(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Read a secret, or create it once. Safe when the node and l2 start at the same time:
 * the first `wx` create wins and the other reads what it wrote.
 */
function sharedSecret(dir, name, make = () => crypto.randomBytes(32).toString('hex')) {
  const file = path.join(dir, name);
  const existing = readText(file);
  if (existing) return existing;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const value = make();
  // Write a complete temp file, then link it into place. link() fails if the name exists,
  // so the first writer wins, and a crash can never leave an empty secret behind.
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${value}\n`, { mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
    return value;
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const v = readText(file);
      if (v) return v;
      // Linked files are always complete, so an empty one is left over from a crash in an
      // older release (or edited by hand). Replace it rather than refusing to start.
      fs.renameSync(tmp, file);
      return value;
    }
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** voting.json, or null when setup has not chosen yet. */
function readVotingConfig(dir) {
  if (!dir) return null;
  const raw = readText(path.join(dir, FILES.voting));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && MODES.includes(parsed.mode) ? parsed : null;
  } catch {
    return null;
  }
}

/** A small JSON settings file on the install volume, or null. */
function readJsonFile(dir, name) {
  if (!dir) return null;
  const raw = readText(path.join(dir, name));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Save a node-only settings file (polls.json, mail.json). Owner-readable only: mail.json holds a password. */
function writeJsonFile(dir, name, value) {
  if (!dir) throw new Error('INSTALL_DIR is not set; setup cannot save this setting');
  const out = { version: 1, ...value, savedAt: new Date().toISOString() };
  writePrivate(path.join(dir, name), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

/** Fingerprint of voting.json, so a running container can notice setup changed it. */
function votingConfigStamp(dir) {
  if (!dir) return '';
  const raw = readText(path.join(dir, FILES.voting));
  return raw ? crypto.createHash('sha256').update(raw).digest('hex') : '';
}

function isHex32(value) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(value || ''));
}

/** A new secp256k1 private key (any 32 bytes below the curve order is valid; reject the rest). */
function newPrivateKey() {
  const N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
  for (;;) {
    const k = BigInt(`0x${crypto.randomBytes(32).toString('hex')}`);
    if (k > 0n && k < N) return `0x${k.toString(16).padStart(64, '0')}`;
  }
}

/**
 * The key file for `role` ("node" or "operator"), created on first use.
 * Only used for a shared public deployment; the test chain uses Anvil's public keys.
 */
function ensureKey(dir, role) {
  const name = role === 'operator' ? FILES.operatorKey : FILES.nodeKey;
  return sharedSecret(dir, name, newPrivateKey);
}

/**
 * Save the voting mode chosen on /setup. `settings` for mode "shared":
 *   { network, chainId, l1Rpc, rollupAddress, jurisdictionId?, deployBlock?, watchFromBlock? }
 * watchFromBlock is the L1 block when the keys were made: setup looks for the governor's
 * approval (ClerkSet for the node account) from there on.
 */
function writeVotingConfig(dir, settings) {
  if (!dir) throw new Error('INSTALL_DIR is not set; setup cannot save the voting mode');
  if (!MODES.includes(settings?.mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
  const out = { version: 1, mode: settings.mode, savedAt: new Date().toISOString() };
  if (settings.mode === 'shared') {
    for (const key of ['network', 'chainId', 'l1Rpc', 'rollupAddress', 'rollupVersion', 'jurisdictionId', 'deployBlock', 'watchFromBlock']) {
      if (settings[key] !== undefined && settings[key] !== null && settings[key] !== '') out[key] = settings[key];
    }
    ensureKey(dir, 'node');
    ensureKey(dir, 'operator');
  }
  writePrivate(path.join(dir, FILES.voting), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

/**
 * The environment the containers should run with: `env`, plus every value setup knows
 * that `env` leaves empty. Returns { env, sources } where sources[NAME] is "setup" for
 * each filled value. Never throws on a missing directory: an install without
 * INSTALL_DIR behaves exactly as before.
 */
function installEnv(env = process.env, { role = 'l2' } = {}) {
  const out = { ...env };
  const sources = {};
  const dir = installDir(env);
  if (!dir) return { env: out, sources, mode: null };
  const fill = (name, value) => {
    if (value === undefined || value === null || value === '') return;
    if (String(out[name] ?? '').trim() !== '') return;
    out[name] = String(value);
    sources[name] = 'setup';
  };

  fill('L2_BALLOT_TOKEN', sharedSecret(dir, FILES.ballotToken));

  const voting = readVotingConfig(dir);
  if (voting?.mode === 'local-test') {
    fill('L1_RPC', LOCAL_TEST_CHAIN.l1Rpc);
    fill('L1_CHAIN_ID', LOCAL_CHAIN_ID);
    fill('ROLLUP_DEPLOYMENT_FILE', LOCAL_TEST_CHAIN.deploymentFile);
    fill('ROLLUP_PRIVATE_KEY', LOCAL_TEST_CHAIN.nodeKey);
    fill('OPERATOR_PRIVATE_KEY', LOCAL_TEST_CHAIN.operatorKey);
    // The batch validity circuit is not built; the l2 accepts the mock path on 31337 only.
    // The node does not get it: there it would also waive the eligibility proof of polls.
    if (role === 'l2') fill('ZK_VOTING_ALLOW_MOCK_PROOFS', '1');
  } else if (voting?.mode === 'shared') {
    fill('L1_RPC', voting.l1Rpc);
    fill('L1_CHAIN_ID', voting.chainId);
    fill('ROLLUP_ADDRESS', voting.rollupAddress);
    fill('ROLLUP_VERSION', voting.rollupVersion);
    fill('ROLLUP_JURISDICTION_ID', voting.jurisdictionId);
    fill('ROLLUP_DEPLOY_BLOCK', voting.deployBlock);
    const nodeKey = readText(path.join(dir, FILES.nodeKey));
    const operatorKey = readText(path.join(dir, FILES.operatorKey));
    if (isHex32(nodeKey)) fill('ROLLUP_PRIVATE_KEY', nodeKey);
    if (isHex32(operatorKey)) fill('OPERATOR_PRIVATE_KEY', operatorKey);
  }
  if (role === 'node') {
    const polls = readJsonFile(dir, FILES.polls);
    if (polls && typeof polls.enabled === 'boolean') {
      fill('POLLS_ENABLED', polls.enabled ? '1' : '0');
      if (polls.enabled) {
        fill('VOTING_TOKEN_ADDRESS', polls.tokenAddress);
        fill('VOTING_TOKEN_CHAIN_ID', polls.chainId);
        fill('VOTING_TOKEN_START_BLOCK', polls.startBlock);
        if (polls.rpc1) fill(`TOKEN_RPC_${polls.chainId || 1}`, polls.rpc1);
        if (polls.rpc2) fill(`TOKEN_RPC_${polls.chainId || 1}_2`, polls.rpc2);
      }
    }
    const mail = readJsonFile(dir, FILES.mail);
    if (mail?.transport === 'ses') {
      fill('SES_FROM_ADDRESS', mail.from);
      fill('AWS_REGION', mail.ses?.region);
      fill('AWS_ACCESS_KEY_ID', mail.ses?.accessKeyId);
      fill('AWS_SECRET_ACCESS_KEY', mail.ses?.secretAccessKey);
    } else if (mail?.transport === 'smtp') {
      fill('SMTP_FROM', mail.from);
      fill('SMTP_HOST', mail.smtp?.host);
      fill('SMTP_PORT', mail.smtp?.port);
      fill('SMTP_SECURE', mail.smtp?.secure === undefined ? '' : mail.smtp.secure ? '1' : '0');
      fill('SMTP_USER', mail.smtp?.user);
      fill('SMTP_PASSWORD', mail.smtp?.password);
    }
  }
  return { env: out, sources, mode: voting?.mode || null };
}

/** Fill process.env in place (start-up only). Returns the names it filled. */
function applyInstallEnv(target = process.env, opts = {}) {
  const { env, sources, mode } = installEnv(target, opts);
  for (const name of Object.keys(sources)) target[name] = env[name];
  return { filled: Object.keys(sources), mode };
}

module.exports = {
  INSTALL_FILES: FILES,
  VOTING_MODES: MODES,
  LOCAL_TEST_CHAIN,
  installDir,
  sharedSecret,
  readVotingConfig,
  readJsonFile,
  writeJsonFile,
  votingConfigStamp,
  writeVotingConfig,
  ensureKey,
  newPrivateKey,
  installEnv,
  applyInstallEnv,
};

/**
 * The networks /setup offers (networks.json), with the built-in test chain first.
 * `ZK_VOTING_NETWORKS_FILE` may name a JSON file of the same shape whose entries are merged
 * over these by `id` (`civicVotes` and `rollup` field by field), or added: how a fork that
 * deployed ZkVotingRollupV2 on a testnet turns civic votes on there without editing this file.
 */
function listNetworks(env = process.env) {
  // Read fresh each time: tiny file, and a redeploy with an updated registry needs no restart.
  const raw = fs.readFileSync(path.join(__dirname, 'networks.json'), 'utf8');
  const parsed = JSON.parse(raw);
  const base = Array.isArray(parsed.networks) ? parsed.networks : [];
  const file = String(env.ZK_VOTING_NETWORKS_FILE || '').trim();
  if (!file) return base;
  let extra;
  try {
    extra = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`ZK_VOTING_NETWORKS_FILE ${file} is not readable JSON: ${err.message}`);
  }
  const merged = base.map((n) => ({ ...n }));
  for (const o of Array.isArray(extra?.networks) ? extra.networks : []) {
    if (!o || typeof o.id !== 'string') continue;
    const i = merged.findIndex((n) => n.id === o.id);
    if (i < 0) {
      merged.push(o);
      continue;
    }
    const n = merged[i];
    merged[i] = {
      ...n,
      ...o,
      civicVotes: { ...(n.civicVotes || {}), ...(o.civicVotes || {}) },
      rollup: { ...(n.rollup || {}), ...(o.rollup || {}) },
      builtIn: n.builtIn,
    };
  }
  return merged;
}

function findNetwork(id) {
  return listNetworks().find((n) => n.id === id) || null;
}

module.exports.listNetworks = listNetworks;
module.exports.findNetwork = findNetwork;
