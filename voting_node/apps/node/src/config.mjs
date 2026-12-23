// NOT FOR PROFIT — civic public good, not a commercial product.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { brandName, resolveClientBrand } from './branding.mjs';
import { SIGN_IN_WAYS } from './signInWays.mjs';
import {
  resolveDisclosureDelaySeconds,
  resolveDisclosureIntervalSeconds,
  resolveDisclosureMinBlockVotes,
  resolveResultsMinVotes,
} from './disclosure.mjs';
import { normalizeEmail } from './identity.mjs';
import { resolveEnvCeremonyUrl, resolveEnvEntropy } from './entropy.mjs';
import { DEFAULT_CHAIN_ID, resolveEnvChainId } from './setup.mjs';
import { resolveSetupToken } from './setupToken.mjs';
import { resolveTallyChallengeSeconds } from './supplementaryBatch.mjs';
import { resolveVotingToken, tokenRpcMap } from './tokenSource.mjs';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** POLL_PROPOSERS and the holder-proposal rules. Bad values fall back to the safe default. */
export function pollProposalConfig(overrides = {}, env = process.env) {
  const rawMode = String((overrides.mode ?? env.POLL_PROPOSERS) || 'super_admin').trim().toLowerCase();
  const mode = ['super_admin', 'holders', 'both'].includes(rawMode) ? rawMode : 'super_admin';
  const rawThreshold = String((overrides.threshold ?? env.POLL_PROPOSAL_THRESHOLD) || '1%').trim();
  let threshold = { kind: 'bps_of_supply', value: '100' };
  const pct = rawThreshold.match(/^(\d+(?:\.\d{1,2})?)%$/);
  if (pct) {
    const bps = Math.round(Number(pct[1]) * 100);
    if (bps >= 1 && bps <= 10000) threshold = { kind: 'bps_of_supply', value: String(bps) };
  } else if (/^\d+$/.test(rawThreshold) && rawThreshold !== '0') {
    threshold = { kind: 'absolute', value: BigInt(rawThreshold).toString() };
  }
  const weight = String(overrides.weight ?? env.POLL_PROPOSAL_WEIGHT ?? 'balance').trim().toLowerCase() === 'votes' ? 'votes' : 'balance';
  const num = (value, fallback, min) => {
    // Compose passes an empty text for what nobody has set, and that is not zero.
    const n = String(value ?? '').trim() === '' ? NaN : Number(value);
    return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
  };
  return {
    mode,
    holders: mode === 'holders' || mode === 'both',
    superAdmin: mode === 'super_admin' || mode === 'both',
    threshold,
    weight,
    minDelaySeconds: num(overrides.minDelaySeconds ?? env.POLL_PROPOSAL_MIN_DELAY_SECONDS, 3600, 0),
    minDurationSeconds: num(overrides.minDurationSeconds ?? env.POLL_PROPOSAL_MIN_DURATION_SECONDS, 86400, 60),
    maxDurationSeconds: num(overrides.maxDurationSeconds ?? env.POLL_PROPOSAL_MAX_DURATION_SECONDS, 30 * 86400, 60),
    maxActivePerProposer: num(overrides.maxActivePerProposer ?? env.POLL_PROPOSAL_MAX_ACTIVE, 3, 1),
    // Tokens can move to the next wallet, so there is a limit for the whole site as well.
    maxActive: num(overrides.maxActive ?? env.POLL_PROPOSAL_MAX_TOTAL, 50, 1),
  };
}

/** What comes with the software (public/locales). */
export const LANGUAGES = Object.freeze(['en', 'es', 'zh', 'fil', 'vi', 'ar', 'fr', 'ko', 'pt', 'hi']);

function csv(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * A number of seconds from the environment, at least `min`. "60" and "60s" are the same; anything
 * else keeps the default with a warning. (A bare Number() made a timer that never rests out of "60s".)
 */
export function secondsSetting(name, value, { min, fallback }) {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  const n = Number(/^(\d+(?:\.\d+)?)\s*s?$/i.exec(raw)?.[1]);
  if (Number.isFinite(n)) return Math.max(min, n);
  console.warn(`[zk-voting] ${name}=${raw} is not a number of seconds; using ${fallback}`);
  return fallback;
}

function envFlag(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

/**
 * IS_DEMO marks the disposable public demo instance.
 * Accepts true/false/1/0, case-insensitively. Unset or blank is false
 * (fail safe: a clone is a real election). Anything else is false and `warn`
 * is called. `yes` / `on` are not accepted.
 * @param {unknown} value
 * @param {{ warn?: (message: string) => void }} [opts]
 * @returns {boolean}
 */
export function parseIsDemo(value, { warn = () => {} } = {}) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return value;
  const raw = String(value);
  const s = raw.trim().toLowerCase();
  if (s === '') return false;
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  warn(
    `[zk-voting] IS_DEMO=${JSON.stringify(raw.slice(0, 80))} is not true/false/1/0; treating as false`,
  );
  return false;
}

/** At least two labels, no scheme, port, path, or IPv4 literal. */
const VOTE_FQDN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isIpv4Literal(host) {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return false;
  return host.split('.').every((octet) => Number(octet) <= 255);
}

/**
 * Bare public hostname for this Node, e.g. `vote.domain.tld`.
 * Empty means a local demo. A trailing DNS dot is stripped.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeVoteFqdn(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const host = raw.toLowerCase().replace(/\.$/, '');
  const tld = host.slice(host.lastIndexOf('.') + 1);
  if (!VOTE_FQDN_RE.test(host) || isIpv4Literal(host) || !/[a-z]/.test(tld)) {
    throw new Error(
      `VOTE_FQDN must be a bare hostname such as vote.domain.tld (no scheme, port, or path); received ${JSON.stringify(raw)}`,
    );
  }
  return host;
}

/**
 * FRAME_ANCESTORS: https origins that may show the public pages in a frame (a forum that embeds
 * a poll, say), separated by spaces or commas. Empty: no site may. Office pages never may.
 */
export function resolveFrameAncestors(value) {
  const out = [];
  for (const item of String(value || '').split(/[\s,]+/).filter(Boolean)) {
    let url;
    try {
      url = new URL(item);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== 'https:' || url.origin !== item.replace(/\/$/, '')) {
      throw new Error(`FRAME_ANCESTORS takes https origins such as https://forum.example.org; received ${JSON.stringify(item)}`);
    }
    if (!out.includes(url.origin)) out.push(url.origin);
  }
  return out;
}

/** Hop count for Express `trust proxy`, or false when the TCP peer is the client. */
export function resolveTrustProxy(value) {
  if (value === undefined || value === null || value === '') return false;
  if (value === true) return 1;
  if (value === false) return false;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  const s = String(value).trim().toLowerCase();
  if (!s || ['0', 'false', 'no', 'off'].includes(s)) return false;
  if (['1', 'true', 'yes', 'on'].includes(s)) return 1;
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return false;
}

/**
 * Seconds between accepted /feedback submissions for one IP.
 * The floor is 3600: one per hour is the maximum rate.
 */
export function resolveFeedbackRateWindow(value) {
  if (value === undefined || value === null || value === '') return 3600;
  const n = Number(value);
  if (!Number.isFinite(n)) return 3600;
  return Math.max(3600, Math.floor(n));
}

export function resolveFeedbackMinSubmitMs(value) {
  if (value === undefined || value === null || value === '') return 3000;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 3000;
  return Math.min(60_000, Math.floor(n));
}

export function resolveFeedbackMaxBodyBytes(value) {
  const fallback = 16 * 1024;
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1024) return fallback;
  return Math.min(256 * 1024, Math.floor(n));
}

/**
 * Deploy-time contact email for the seeded platform super admin.
 * Empty (or whitespace) leaves the stored contactEmail alone.
 * Any other value must pass `normalizeEmail` or startup fails closed.
 * The address is read from the process environment at runtime. It is not
 * baked into the image.
 * @param {unknown} value
 * @returns {string}
 */
export function resolveSuperAdminEmail(value) {
  if (value === undefined || value === null) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  try {
    return normalizeEmail(raw);
  } catch {
    throw new Error(
      'SUPER_ADMIN_EMAIL is set but is not a valid email address. Refusing to start.',
    );
  }
}

function isDevHost(value) {
  const host = String(value || '').trim().toLowerCase();
  return host === '' || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function originList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return csv(value);
}

/**
 * `VOTE_FQDN` is the voting authority for this host. Passkeys, the browser
 * origin, and official links follow it unless the operator set a public
 * `RP_ID` or an explicit `PUBLIC_BASE_URL`. `localhost` does not override it.
 * @param {Record<string, unknown>} overrides
 * @param {string[]} defaultOrigins
 */
function resolveVoteAuthority(overrides, defaultOrigins, env) {
  const voteFqdn = normalizeVoteFqdn(
    overrides.voteFqdn !== undefined ? overrides.voteFqdn : env.VOTE_FQDN,
  );
  const rpRaw = String(overrides.rpID !== undefined ? overrides.rpID : env.RP_ID || '').trim();
  const rpID = isDevHost(rpRaw) ? voteFqdn || rpRaw || 'localhost' : rpRaw;

  const listed = originList(overrides.origins !== undefined ? overrides.origins : env.WEBAUTHN_ORIGINS);
  let origins = listed.length ? listed.slice() : voteFqdn ? [] : defaultOrigins.slice();
  if (voteFqdn) {
    const authorityOrigin = `https://${voteFqdn}`;
    origins = [authorityOrigin, ...origins.filter((origin) => origin !== authorityOrigin)];
  }

  const publicRaw = String(
    overrides.publicBaseUrl !== undefined ? overrides.publicBaseUrl : env.PUBLIC_BASE_URL || '',
  ).trim();
  const publicBaseUrl = publicRaw || (voteFqdn ? `https://${voteFqdn}` : '');

  return { voteFqdn, rpID, origins, publicBaseUrl };
}

/**
 * Parent domains whose subdomains may host this Node. A rotating test
 * hostname is allowed when it equals a suffix or is one label-path under it.
 * Values come from `WEBAUTHN_HOST_SUFFIXES` (comma-separated). No host is
 * built into the source.
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseHostSuffixes(value) {
  const items = Array.isArray(value) ? value : String(value || '').split(',');
  const out = [];
  for (const item of items) {
    const host = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/\.$/, '')
      .replace(/^\*\./, '')
      .replace(/^\./, '');
    if (!host || host.includes('://') || host.includes('/') || host.includes(':') || host.includes('*')) continue;
    if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.') || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
      continue;
    }
    if (isDevHost(host) || isIpv4Literal(host)) continue;
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

function headerFirst(req, name) {
  const headers = req?.headers || {};
  const value = typeof req?.get === 'function' ? req.get(name) : headers[name];
  return String(value || '')
    .split(',')[0]
    .trim();
}

function hostnameOf(hostHeader) {
  const raw = String(hostHeader || '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end === -1 ? '' : raw.slice(1, end);
  }
  return raw.replace(/:\d+$/, '').replace(/\.$/, '');
}

function requestProto(config, req) {
  if (config?.trustProxy) {
    const forwarded = headerFirst(req, 'x-forwarded-proto');
    if (forwarded === 'https' || forwarded === 'http') return forwarded;
  }
  if (req?.protocol === 'https' || req?.protocol === 'http') return req.protocol;
  if (req?.secure) return 'https';
  return 'http';
}

function uniqueStrings(list) {
  const out = [];
  for (const item of list) {
    if (item && !out.includes(item)) out.push(item);
  }
  return out;
}

function hostAllowed(config, hostname, origin, proto) {
  if (isDevHost(hostname)) return proto === 'http' || proto === 'https';
  if (proto !== 'https') return false;
  if (config.voteFqdn && hostname === config.voteFqdn) return true;
  if ((config.origins || []).includes(origin)) return true;
  const rp = String(config.rpID || '');
  if (rp && !isDevHost(rp) && (hostname === rp || hostname.endsWith(`.${rp}`))) return true;
  for (const suffix of config.webauthnHostSuffixes || []) {
    if (hostname === suffix || hostname.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

function rpIdForHost(config, hostname) {
  if (isDevHost(hostname)) return 'localhost';
  const rp = String(config.rpID || '');
  if (rp && !isDevHost(rp) && (hostname === rp || hostname.endsWith(`.${rp}`))) return rp;
  return hostname;
}

/**
 * RP ID and origins for one WebAuthn ceremony.
 * The request host is used only when it is already allowed by config
 * (`VOTE_FQDN`, `WEBAUTHN_ORIGINS`, `RP_ID`, or `WEBAUTHN_HOST_SUFFIXES`).
 * An unknown Host header does not widen the allowlist.
 * @param {Record<string, unknown>} config
 * @param {object} [req]
 */
export function resolveRequestWebAuthn(config, req = {}) {
  const fallbackOrigins = Array.isArray(config.origins) ? config.origins.slice() : [];
  const fallback = {
    rpID: config.rpID || 'localhost',
    origins: fallbackOrigins,
    origin: fallbackOrigins[0] || '',
  };
  const trust = Boolean(config?.trustProxy);
  const forwardedHost = trust ? headerFirst(req, 'x-forwarded-host') : '';
  const hostHeader = forwardedHost || headerFirst(req, 'host') || '';
  const hostname = hostnameOf(hostHeader);
  const proto = requestProto(config, req);
  if (!hostname || !hostHeader) return fallback;
  const origin = `${proto}://${hostHeader}`;
  if (!hostAllowed(config, hostname, origin, proto)) return fallback;
  return {
    rpID: rpIdForHost(config, hostname),
    origins: uniqueStrings([origin, ...fallbackOrigins]),
    origin,
  };
}

const { assertKeyAllowedOnChain, readDeployment, rollupVersionOf } = createRequire(import.meta.url)('@zk-voting/chain-client');
const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

/** Inside one's own network a server may do without https: an Ethereum node next to this one. */
const NEARBY = /^(localhost|127(\.\d+){3}|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|[a-z0-9-]+|.+\.(local|internal|lan))$/;

/** The address of a server as somebody has typed it, or null: https, and no password in it. */
export function serverUrl(raw) {
  const text = String(raw || '').trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  return url.protocol === 'https:' || (url.protocol === 'http:' && NEARBY.test(url.hostname)) ? text : null;
}

/** Several of them, separated by commas or spaces. */
const serverList = (value, name) =>
  String(value || '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((text) => {
      if (!serverUrl(text)) throw new Error(`${name} has something that is not an https address: ${text}`);
      return new URL(text).href;
    });

/**
 * The node's rollup connection. Explicit env wins; ROLLUP_DEPLOYMENT_FILE (the record that
 * the deploy scripts write, shared by Docker Compose) fills the address, chain and
 * jurisdiction when they are unset. A public Anvil dev key is refused off chain 31337.
 */
export function resolveRollupConfig(env = process.env) {
  const deployment = readDeployment(String(env.ROLLUP_DEPLOYMENT_FILE || '').trim());
  const lead = String(env.ROLL_CLOSES_BEFORE_SECONDS || '').trim();
  if (lead && !/^\d{1,7}$/.test(lead)) throw new Error('ROLL_CLOSES_BEFORE_SECONDS is not a whole number');
  const cfg = {
    l1Rpc: env.L1_RPC || env.L1_RPC_URL || '',
    chainId: Number(env.L1_CHAIN_ID || deployment?.chainId || 31337),
    address: env.ROLLUP_ADDRESS || deployment?.rollup || '',
    privateKey: env.ROLLUP_PRIVATE_KEY || '',
    jurisdictionId: env.ROLLUP_JURISDICTION_ID || deployment?.jurisdictionId || '',
    l2Url: env.L2_URL || 'http://l2:8546',
    l2Token: env.L2_BALLOT_TOKEN || '',
    // Optional bearer token. Blank sends no Authorization header. Never logged.
    authToken: String(env.L1_RPC_AUTH_TOKEN || '').trim(),
    // First L1 block to scan for rollup events (the outcomes monitor's L1 audit). Some RPCs
    // refuse a log query from block 0.
    fromBlock: /^\d+$/.test(String(env.ROLLUP_DEPLOY_BLOCK || '').trim()) ? String(env.ROLLUP_DEPLOY_BLOCK).trim() : '0',
    // 1: ZkVotingRollup. 2: ZkVotingRollupV2 (ROLLUP_VERSION, else the deployment record).
    version: rollupVersionOf(env, deployment),
    // The rest is for ZkVotingRollupV2 (docs/L2.md). Which L2 of the contract is this site's:
    l2Id: Number(env.ROLLUP_L2_ID || deployment?.l2Id || 0),
    // How long before the start of a vote its roll closes (default 1 hour; 2 minutes on 31337).
    rollLeadSeconds: lead ? Number(lead) : null,
    // Ethereum servers that voters' browsers ask, best run by different people.
    browserRpcs: serverList(env.L1_BROWSER_RPCS, 'L1_BROWSER_RPCS'),
    // A relay that somebody else runs: ballots go through it (l2/relay).
    relay: serverList(env.L2_RELAY_URL, 'L2_RELAY_URL')[0] ?? null,
  };
  assertKeyAllowedOnChain(cfg.privateKey, cfg.chainId, 'ROLLUP_PRIVATE_KEY');
  return cfg;
}

/**
 * The first rollup contract of a site that has moved to ZkVotingRollupV2: the votes that are on
 * it are counted there. Null when there is none.
 */
export function resolveOlderRollupConfig(env = process.env) {
  const file = String(env.ROLLUP_V1_DEPLOYMENT_FILE || '').trim();
  const deployment = readDeployment(file);
  if (!deployment || deployment.rollupVersion !== 1) return null;
  const { l1Rpc, privateKey } = install.olderRollup(env, deployment);
  const { L1_CHAIN_ID: _chain, ROLLUP_ADDRESS: _address, ROLLUP_VERSION: _version, ROLLUP_JURISDICTION_ID: _jurisdiction, ...rest } = env;
  const cfg = resolveRollupConfig({ ...rest, L1_RPC: l1Rpc, ROLLUP_PRIVATE_KEY: privateKey, ROLLUP_DEPLOYMENT_FILE: file });
  return cfg.l1Rpc ? cfg : null;
}

/**
 * @param {Record<string, unknown>} [overrides]
 * @param {Record<string, string | undefined>} [env] with what is saved in the browser filled in
 *   (settings.mjs); the environment alone before the database is open
 */
export function getConfig(overrides = {}, env = process.env) {
  const port = Number(overrides.port ?? env.PORT ?? 3000);
  const defaultOrigins = [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
  const authority = resolveVoteAuthority(overrides, defaultOrigins, env);

  const isTest = env.NODE_ENV === 'test';
  const chainIdEnv = resolveEnvChainId(
    Object.prototype.hasOwnProperty.call(overrides, 'chainId') ? overrides.chainId : env.CHAIN_ID,
  );
  const disclosureIntervalSeconds = resolveDisclosureIntervalSeconds(
    overrides.disclosureIntervalSeconds ?? env.DISCLOSURE_INTERVAL_SECONDS,
    { isTest },
  );
  const disclosureDelaySeconds = resolveDisclosureDelaySeconds(
    overrides.disclosureDelaySeconds ?? env.DISCLOSURE_DELAY_SECONDS,
    { isTest },
  );
  const resultsMinVotes = resolveResultsMinVotes(
    overrides.resultsMinVotes ?? env.RESULTS_MIN_VOTES,
    { isTest },
  );
  const disclosureMinBlockVotes = resolveDisclosureMinBlockVotes(
    overrides.disclosureMinBlockVotes ?? env.DISCLOSURE_MIN_BLOCK_VOTES,
    { isTest },
  );
  // Polls: a later ballot under the same nullifier replaces the earlier one in the
  // node's count. Off by default. Civic votes on the rollup refuse a second ballot
  // until the eligibility proof binds a nullifier to its voter (routes/elections.mjs).
  const allowRevote = envFlag(
    Object.prototype.hasOwnProperty.call(overrides, 'allowRevote')
      ? overrides.allowRevote
      : env.ALLOW_REVOTE,
    false,
  );

  const provingPath = envFlag(overrides.provingPath ?? env.ZK_VOTING_PROVING_PATH, false);
  const mocksAllowed = env.NODE_ENV !== 'production' || parseIsDemo(Object.prototype.hasOwnProperty.call(overrides, 'isDemo') ? overrides.isDemo : env.IS_DEMO);
  const useMockVerifier = provingPath
    ? false
    : envFlag(overrides.useMockVerifier ?? env.ZK_VOTING_USE_MOCK_VERIFIER, false);
  // Mock Groth16 (`proof.accept`) runs only when the process opts in.
  // Chain id and NODE_ENV do not enable it.
  const allowMockProofs = Object.prototype.hasOwnProperty.call(overrides, 'allowMockProofs')
    ? Boolean(overrides.allowMockProofs)
    : // The operator reads the same variable (l2/README.md) and one .env often feeds both. Here it
      // would switch off the vote pass and ballot proofs of polls, so only the test suite can.
      isTest && envFlag(env.ZK_VOTING_ALLOW_MOCK_PROOFS, false);
  const hashScheme =
    overrides.hashScheme ||
    env.ZK_VOTING_HASH_SCHEME ||
    (provingPath ? 'zk-voting.hash.poseidon-bn254-x5-t3-v1' : 'zk-voting.hash.keccak-dev-v1');

  const config = {
    nfp: true,
    app: 'zk-voting',
    pkgRoot: PKG_ROOT,
    port,
    host: String(overrides.host ?? env.HOST ?? '0.0.0.0'),
    // CHAIN_ID from the environment. null = not fixed; the first-run setup
    // screen may choose it. Read it through config.chainId (see setup.mjs).
    chainIdEnv,
    chainId: chainIdEnv ?? DEFAULT_CHAIN_ID,
    setupToken: String(overrides.setupToken ?? env.SETUP_TOKEN ?? '').trim(),
    // Retired with the Groth16 ceremony: only its contribution page reads these two.
    // ENTROPY_CEREMONY_URL (public ceremony origin). ZK_ENTROPY is attached
    // below as a non-enumerable property so it never ends up in a JSON dump.
    // Read both through entropyInfo() in entropy.mjs.
    entropyCeremonyUrlEnv: resolveEnvCeremonyUrl(overrides.entropyCeremonyUrl ?? env.ENTROPY_CEREMONY_URL),
    firstRunRedirect: envFlag(overrides.firstRunRedirect ?? env.FIRST_RUN_REDIRECT, !isTest),
    // Disposable public demo only. A clone (unset, false, or garbage) never
    // schedules the monthly soft-delete purge. See src/demoPurge.mjs.
    isDemo: parseIsDemo(
      Object.prototype.hasOwnProperty.call(overrides, 'isDemo') ? overrides.isDemo : env.IS_DEMO,
      {
        warn(message) {
          if (env.NODE_ENV === 'test') return;
          console.warn(message);
        },
      },
    ),
    disclosureIntervalSeconds,
    disclosureDelaySeconds,
    resultsMinVotes,
    disclosureMinBlockVotes,
    allowRevote,
    nowFn: overrides.nowFn || (() => Math.floor(Date.now() / 1000)),
    rpID: authority.rpID,
    voteFqdn: authority.voteFqdn,
    origins: authority.origins,
    frameAncestors: resolveFrameAncestors(overrides.frameAncestors ?? env.FRAME_ANCESTORS),
    // Other sites whose pages may call the API as the signed-in visitor (corsPolicy.mjs).
    corsOrigins: overrides.corsOrigins ?? env.CORS_ALLOWED_ORIGINS ?? '',
    // The language for whoever has not chosen one, and those that the site offers (empty: all).
    defaultLanguage: LANGUAGES.includes(overrides.defaultLanguage ?? env.DEFAULT_LANGUAGE) ? (overrides.defaultLanguage ?? env.DEFAULT_LANGUAGE) : 'en',
    languages: csv(overrides.languages ?? env.LANGUAGES).filter((code) => LANGUAGES.includes(code)),
    production: env.NODE_ENV === 'production',
    // Empty: every way there is (signInWays.mjs).
    signInMethods: csv(overrides.signInMethods ?? env.SIGN_IN_METHODS).filter((way) => SIGN_IN_WAYS.some(([id]) => id === way)),
    // Notices by email: at most one message to a person in so many minutes, and so many a minute.
    notifyDigestMinutes: overrides.notifyDigestMinutes ?? (isTest ? 15 : Number(env.NOTIFY_DIGEST_MINUTES || 15)),
    notifyEmailPerMinute: overrides.notifyEmailPerMinute ?? (isTest ? 60 : Number(env.NOTIFY_EMAIL_PER_MINUTE || 60)),
    adminHandle: env.ADMIN_HANDLE || 'admin',
    // Optional bearer token for an L1 RPC that requires auth. Blank sends no
    // Authorization header. Tests never inherit an operator token.
    l1RpcAuthToken: isTest ? '' : String(env.L1_RPC_AUTH_TOKEN || '').trim(),
    // ZkVotingRollup (smart-contracts/docs/ROLLUP.md). Civic votes run there; polls stay here.
    // NODE_ENV=test connects only when a test passes `overrides.rollup`.
    rollup: overrides.rollup ?? (isTest ? null : resolveRollupConfig(env)),
    rollupV1: overrides.rollupV1 ?? (isTest ? null : resolveOlderRollupConfig(env)),
    dataDir: env.DATA_DIR || path.join(PKG_ROOT, 'data'),
    // Postgres app state. Unset → JSON files in dataDir (dev fallback). The
    // test suite stays on JSON unless TEST_DATABASE_URL points at a scratch DB.
    databaseUrl: isTest ? env.TEST_DATABASE_URL || '' : env.DATABASE_URL || '',
    l2ChainFile: env.L2_CHAIN_FILE || '',
    allowDevLogin: (() => {
      if (env.NODE_ENV === 'production') return false;
      if (overrides.allowDevLogin !== undefined) return Boolean(overrides.allowDevLogin);
      return env.NODE_ENV === 'test' || env.ALLOW_DEV_LOGIN === '1';
    })(),
    // Whoever types a number is believed: for tests, a developer's machine and a public demo, never
    // for a site that holds real votes.
    allowSmartCardMock: env.NODE_ENV === 'test' || (mocksAllowed && env.ALLOW_SMART_CARD_MOCK === '1'),
    allowCivicIdMock: env.NODE_ENV === 'test' || (mocksAllowed && (env.ALLOW_CIVIC_ID_MOCK === '1' || env.ALLOW_SMART_CARD_MOCK === '1')),
    sesFromAddress: String(
      overrides.sesFromAddress ?? env.SES_FROM_ADDRESS ?? env.AWS_SES_FROM ?? '',
    ).trim(),
    awsRegion: String(overrides.awsRegion ?? env.AWS_REGION ?? env.SES_REGION ?? '').trim(),
    sesConfigurationSet: String(env.SES_CONFIGURATION_SET || '').trim(),
    sesEndpoint: String(env.SES_ENDPOINT || '').trim(),
    sesDryRun: envFlag(env.SES_DRY_RUN, false),
    // Generic SMTP, used when SES is not configured (src/mailer.mjs). /setup can save these.
    smtpHost: String(env.SMTP_HOST || '').trim(),
    smtpPort: Number(env.SMTP_PORT || 0) || 587,
    smtpSecure: String(env.SMTP_SECURE || '').trim() === '' ? undefined : envFlag(env.SMTP_SECURE, false),
    smtpUser: String(env.SMTP_USER || '').trim(),
    smtpPassword: String(env.SMTP_PASSWORD || ''),
    smtpFrom: String(env.SMTP_FROM || '').trim(),
    credentialProviderSecret: String(
      overrides.credentialProviderSecret ?? env.CREDENTIAL_PROVIDER_SECRET ?? '',
    ).trim(),
    credentialProviderId: String(
      overrides.credentialProviderId ?? env.CREDENTIAL_PROVIDER_ID ?? 'manual',
    ).trim() || 'manual',
    requireEmailMfa: (() => {
      if (overrides.requireEmailMfa !== undefined) return Boolean(overrides.requireEmailMfa);
      if (env.REQUIRE_EMAIL_MFA !== undefined && env.REQUIRE_EMAIL_MFA !== '') {
        return envFlag(env.REQUIRE_EMAIL_MFA, false);
      }
      if (isTest) return false;
      const from = String(env.SES_FROM_ADDRESS || env.AWS_SES_FROM || '').trim();
      const region = String(env.AWS_REGION || env.SES_REGION || '').trim();
      const smtp = String(env.SMTP_HOST || '').trim() && String(env.SMTP_FROM || '').trim();
      return Boolean((from && region) || smtp);
    })(),
    captureEmail: isTest,
    includeOtpInCapture: isTest,
    allowCaptureMailer: isTest || envFlag(env.ALLOW_CAPTURE_MAILER, false),
    receiptPdfSecret: String(overrides.receiptPdfSecret ?? env.RECEIPT_PDF_SECRET ?? '').trim(),
    // NON-PRODUCTION: accept JSON "ciphertext" ballots (plaintext answers). Off by
    // default; the shipped client always encrypts. Only fixtures turn this on.
    allowPlaintextBallots: Boolean(
      overrides.allowPlaintextBallots ?? envFlag(env.ZKV_ALLOW_PLAINTEXT_BALLOTS, false),
    ),
    publicBaseUrl: authority.publicBaseUrl,
    mailWebhookUrl: String(overrides.mailWebhookUrl ?? env.MAIL_WEBHOOK_URL ?? '').trim(),
    sessionCookie: 'zk-voting.sid',
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    mfaCookie: 'zk-voting.mfa',
    mfaTtlMs: 10 * 60 * 1000,
    quiet: env.NODE_ENV === 'test',
    publicDir: path.join(PKG_ROOT, 'public'),
    distDir: path.join(PKG_ROOT, 'dist'),
    provingPath,
    useMockVerifier,
    allowMockProofs,
    hashScheme,
    pollsEnabled:
      overrides.pollsEnabled !== undefined
        ? Boolean(overrides.pollsEnabled)
        : envFlag(env.POLLS_ENABLED, false),
    pollMaxOptions: Number(env.POLL_MAX_OPTIONS || 32),
    // Who may create token polls (docs/POLLS.md#who-proposes): super_admin (default),
    // holders (ERC-20 holders over a threshold; the site owner only moderates), or both.
    pollProposals: pollProposalConfig(overrides.pollProposals || {}, env),
    // Tally a closed poll by itself once its close block is finalized (docs/POLLS.md#tally).
    // Whether Site admin asks GitHub for newer versions (updates.mjs).
    lookForUpdates: overrides.lookForUpdates !== undefined ? Boolean(overrides.lookForUpdates) : envFlag(env.LOOK_FOR_UPDATES, true),
    pollAutoTally:
      overrides.pollAutoTally !== undefined
        ? Boolean(overrides.pollAutoTally)
        : envFlag(env.POLL_AUTO_TALLY, true),
    pollTallyTickSeconds: Number(env.POLL_TALLY_TICK_SECONDS || 60),
    pollTallyRpcConcurrency: Math.max(1, Math.min(32, Number(env.POLL_TALLY_RPC_CONCURRENCY || 4) || 4)),
    pollTallyMaxAttempts: Math.max(1, Number(env.POLL_TALLY_MAX_ATTEMPTS || 8) || 8),
    pollTallyBackoffSeconds: Math.max(1, Number(env.POLL_TALLY_BACKOFF_SECONDS || 30) || 30),
    tokenRpcs: tokenRpcMap(),
    // The Groth16 ceremony, retired in December 2026 (docs/self-hosting/ceremony.md). An old one can
    // still be read and checked; a new one is refused, except in tests. Empty dirs mean
    // DATA_DIR/ceremonies and DATA_DIR/ceremony-inputs.
    ceremonyAllowNew: envFlag(env.CEREMONY_ALLOW_NEW, false),
    ceremonyDir: env.CEREMONY_DIR || '',
    ceremonyInputDir: env.CEREMONY_INPUT_DIR || '',
    ceremonyMaxZkeyBytes: megabytes(env.CEREMONY_MAX_ZKEY_MB, 1024),
    ceremonyMaxInputBytes: megabytes(env.CEREMONY_MAX_INPUT_MB, 2048),
    // Beacon = a future Ethereum mainnet block hash, read from this read-only
    // JSON-RPC (comma-separate several to require agreement). Unset fails closed.
    ceremonyEthRpcUrls: String(env.CEREMONY_ETH_RPC_URL || '')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),
    ceremonyBeaconMinBlocksAhead: strictPositiveInt(env.CEREMONY_BEACON_MIN_BLOCKS_AHEAD, 32),
    ...overrides,
  };
  // The spread copies a raw override, including 0. Re-apply the floor after it.
  // TODO(#113): align this window with the sealed-vote contracts challenge period.
  config.tallyChallengeSeconds = resolveTallyChallengeSeconds(
    Object.prototype.hasOwnProperty.call(overrides, 'tallyChallengeSeconds')
      ? overrides.tallyChallengeSeconds
      : env.TALLY_CHALLENGE_SECONDS,
    { isTest, isProduction: env.NODE_ENV === 'production' },
  );
  // Display name (site admin > BRAND_NAME > "ZK-Voting"); live, so a rename in
  // site admin reaches mail, PDFs and the WebAuthn rpName without a restart.
  for (const key of ['product', 'rpName']) {
    if (overrides[key] === undefined) {
      Object.defineProperty(config, key, { get: brandName, enumerable: true, configurable: true });
    }
  }
  // `VOTE_FQDN` wins over a localhost template even when overrides spread last.
  config.voteFqdn = authority.voteFqdn;
  config.clientBrand = resolveClientBrand({
    voteFqdn: config.voteFqdn,
    env: {
      CLIENT_BRAND_NAME: overrides.clientBrandName ?? env.CLIENT_BRAND_NAME,
      CLIENT_LOGO_URL: overrides.clientLogoUrl ?? env.CLIENT_LOGO_URL,
      CLIENT_BRAND_URL: overrides.clientBrandUrl ?? env.CLIENT_BRAND_URL,
      CLIENT_BRAND_SUBTITLE: overrides.clientBrandSubtitle ?? env.CLIENT_BRAND_SUBTITLE,
    },
  });
  config.rpID = authority.rpID;
  config.origins = authority.origins;
  config.publicBaseUrl = authority.publicBaseUrl;
  // Resolve after the spread so an override cannot leave an empty token in place
  // of a generated one, and so the token string stays off JSON dumps.
  const tokenState = resolveSetupToken(config.setupToken);
  Object.defineProperty(config, 'setupToken', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: tokenState.setupToken,
  });
  config.setupTokenGenerated = tokenState.setupTokenGenerated;
  config.setupTokenConsumed = false;
  config.webauthnHostSuffixes = parseHostSuffixes(
    Object.prototype.hasOwnProperty.call(overrides, 'webauthnHostSuffixes')
      ? overrides.webauthnHostSuffixes
      : env.WEBAUTHN_HOST_SUFFIXES,
  );
  config.trustProxy = resolveTrustProxy(
    overrides.trustProxy !== undefined ? overrides.trustProxy : env.TRUST_PROXY,
  );
  config.feedbackRateWindowSeconds = resolveFeedbackRateWindow(
    overrides.feedbackRateWindowSeconds !== undefined
      ? overrides.feedbackRateWindowSeconds
      : env.FEEDBACK_RATE_WINDOW_SECONDS,
  );
  config.feedbackMinSubmitMs = resolveFeedbackMinSubmitMs(
    overrides.feedbackMinSubmitMs !== undefined
      ? overrides.feedbackMinSubmitMs
      : env.FEEDBACK_MIN_SUBMIT_MS,
  );
  config.feedbackMaxBodyBytes = resolveFeedbackMaxBodyBytes(
    overrides.feedbackMaxBodyBytes !== undefined
      ? overrides.feedbackMaxBodyBytes
      : env.FEEDBACK_MAX_BODY_BYTES,
  );
  config.production = env.NODE_ENV === 'production';
  config.votingToken = resolveVotingToken({
    address:
      overrides.votingTokenAddress !== undefined
        ? overrides.votingTokenAddress
        : env.VOTING_TOKEN_ADDRESS,
    chainId:
      overrides.votingTokenChainId !== undefined
        ? overrides.votingTokenChainId
        : env.VOTING_TOKEN_CHAIN_ID,
    production: config.production,
  });
  config.votingTokenStartBlock = String(
    overrides.votingTokenStartBlock !== undefined
      ? overrides.votingTokenStartBlock
      : env.VOTING_TOKEN_START_BLOCK || '0',
  );
  config.pollsReady = Boolean(config.pollsEnabled) && config.votingToken.configured;
  // Overrides are merged over the defaults above; normalize the proposal rules after that.
  config.pollProposals = pollProposalConfig(overrides.pollProposals || {}, env);
  config.superAdminEmail = resolveSuperAdminEmail(
    Object.prototype.hasOwnProperty.call(overrides, 'superAdminEmail')
      ? overrides.superAdminEmail
      : env.SUPER_ADMIN_EMAIL,
  );
  config.superAdminApiPepper = String(
    Object.prototype.hasOwnProperty.call(overrides, 'superAdminApiPepper')
      ? overrides.superAdminApiPepper
      : env.SUPER_ADMIN_API_PEPPER || '',
  ).trim();
  config.superAdminStepUpMs = resolveStepUpMs(
    Object.prototype.hasOwnProperty.call(overrides, 'superAdminStepUpMs')
      ? overrides.superAdminStepUpMs
      : env.SUPER_ADMIN_STEP_UP_MS,
  );
  config.logLevel = LOG_LEVELS.includes(overrides.logLevel) ? overrides.logLevel : 'info';
  applySiteAdminConfig(config, overrides, env);
  delete config.entropy; // a test override copied by ...overrides; keep it out of dumps
  Object.defineProperty(config, 'entropyEnv', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: resolveEnvEntropy(Object.prototype.hasOwnProperty.call(overrides, 'entropy') ? overrides.entropy : env.ZK_ENTROPY),
  });
  return config;
}

/** Repository root (apps/node/../..). Bundled plugins live in `<repo>/plugins`. */
export const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..');

function pick(overrides, key, envValue) {
  return Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : envValue;
}

function positiveInt(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max);
}

/** Default, floor and ceiling for PLUGIN_UPDATE_INTERVAL_MS. 0 disables the timer. */
export const PLUGIN_UPDATE_INTERVAL_DEFAULT_MS = 12 * 60 * 60 * 1000;
export const PLUGIN_UPDATE_INTERVAL_MIN_MS = 60 * 1000;
export const PLUGIN_UPDATE_INTERVAL_MAX_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How often to look for plugin updates. `0` / `off` disables the timer.
 * A positive value is clamped to 1 minute .. 7 days. The timer still does
 * nothing until a plugin manifest sets an update source.
 * @param {unknown} value
 */
export function resolvePluginUpdateIntervalMs(value) {
  if (value === undefined || value === null || value === '') return PLUGIN_UPDATE_INTERVAL_DEFAULT_MS;
  if (typeof value === 'string' && ['off', 'false', 'no'].includes(value.trim().toLowerCase())) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return PLUGIN_UPDATE_INTERVAL_DEFAULT_MS;
  if (n === 0) return 0;
  return Math.min(PLUGIN_UPDATE_INTERVAL_MAX_MS, Math.max(PLUGIN_UPDATE_INTERVAL_MIN_MS, Math.floor(n)));
}

/**
 * Site admin: layout and plugins. Safe defaults: zip upload OFF, 1 MiB zip cap,
 * a fresh sign-in (10 min) required to install.
 */
function applySiteAdminConfig(config, overrides, env) {
  // Starts the node with every plugin off, for when one of them breaks the site.
  config.pluginsSafeMode = envFlag(pick(overrides, 'pluginsSafeMode', env.PLUGINS_SAFE_MODE), false);
  config.pluginsAllowUpload = envFlag(pick(overrides, 'pluginsAllowUpload', env.PLUGINS_ALLOW_UPLOAD), false);
  config.pluginsBundledDir = String(
    pick(overrides, 'pluginsBundledDir', env.PLUGINS_DIR) || path.join(REPO_ROOT, 'plugins'),
  );
  config.pluginsUploadDir = String(
    pick(overrides, 'pluginsUploadDir', env.PLUGINS_UPLOAD_DIR) || path.join(config.dataDir, 'plugins'),
  );
  config.pluginMaxZipBytes = positiveInt(
    pick(overrides, 'pluginMaxZipBytes', env.PLUGIN_MAX_ZIP_BYTES),
    1024 * 1024,
    16 * 1024 * 1024,
  );
  config.pluginReauthMs = positiveInt(
    pick(overrides, 'pluginReauthMs', env.PLUGIN_REAUTH_MS),
    10 * 60 * 1000,
    60 * 60 * 1000,
  );
  config.pluginUpdateIntervalMs = resolvePluginUpdateIntervalMs(
    pick(overrides, 'pluginUpdateIntervalMs', env.PLUGIN_UPDATE_INTERVAL_MS),
  );
  config.layoutFile = String(
    pick(overrides, 'layoutFile', env.LAYOUT_FILE) || path.join(PKG_ROOT, 'site', 'layout.json'),
  );
  config.layoutOverrideModule = String(
    pick(overrides, 'layoutOverrideModule', env.LAYOUT_OVERRIDE_MODULE) ||
      path.join(PKG_ROOT, 'site', 'layout.override.mjs'),
  );
  // Landing page builder: the fork's committed defaults (docs/self-hosting/customizing.md).
  config.landingFile = String(
    pick(overrides, 'landingFile', env.LANDING_FILE) || path.join(PKG_ROOT, 'site', 'landing.json'),
  );
  config.customCssFile = String(
    pick(overrides, 'customCssFile', env.CUSTOM_CSS_FILE) || path.join(PKG_ROOT, 'site', 'custom.css'),
  );
  config.customHeaderFile = String(
    pick(overrides, 'customHeaderFile', env.CUSTOM_HEADER_FILE) || path.join(PKG_ROOT, 'site', 'header.html'),
  );
  config.customFooterFile = String(
    pick(overrides, 'customFooterFile', env.CUSTOM_FOOTER_FILE) || path.join(PKG_ROOT, 'site', 'footer.html'),
  );
  config.appVersion = String(pick(overrides, 'appVersion', '') || readPackageVersion());
  // Which state of the source this is (updates.mjs). setup.sh and update.sh put it into the image;
  // Coolify tells every container.
  const known = (key, names, looksRight) => {
    const value = String([pick(overrides, key, ''), ...names.map((n) => env[n])].find((v) => String(v || '').trim()) || '').trim();
    return looksRight.test(value) ? value : null;
  };
  config.commit = known('commit', ['SITE_COMMIT', 'SOURCE_COMMIT'], /^[0-9a-f]{7,64}$/);
  config.commitDate = known('commitDate', ['SITE_COMMIT_DATE'], /^\d{4}-\d\d-\d\d$/);
  config.branch = known('branch', ['SITE_BRANCH', 'COOLIFY_BRANCH'], /^(?!HEAD$)[A-Za-z0-9][\w./-]{0,200}$/);
}

let packageVersion = '';
function readPackageVersion() {
  if (packageVersion) return packageVersion;
  try {
    packageVersion = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    packageVersion = '0.0.0';
  }
  return packageVersion;
}

const LOG_LEVELS = ['error', 'warn', 'info', 'debug'];

function strictPositiveInt(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`expected a positive integer, got ${value}`);
  return n;
}

function megabytes(value, fallbackMb) {
  const n = Number(value);
  const mb = Number.isFinite(n) && n > 0 ? n : fallbackMb;
  return Math.floor(mb * 1024 * 1024);
}

function resolveStepUpMs(value) {
  if (value === undefined || value === null || value === '') return 15 * 60 * 1000;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60_000) return 15 * 60 * 1000;
  return Math.min(24 * 60 * 60 * 1000, Math.floor(n));
}

export { PKG_ROOT };
