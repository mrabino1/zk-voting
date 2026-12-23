// NOT FOR PROFIT — civic public good, not a commercial product.
// Delegate directory and gasless delegation for the host ERC-20 (erc20_votes).
//
// Profiles: any address signs an EIP-712 DelegateProfile (EOA or ERC-1271).
// A newer issuedAt replaces the profile; the delegate can withdraw it with a
// signed DelegateProfileWithdrawal; the site owner can hide it with a public
// reason (logged in the site audit log, area "delegates").
//
// Gasless delegation: the holder signs the token's own
// Delegation(delegatee, nonce, expiry). The Node checks it and keeps it in a
// public queue. Anyone, usually the delegate, submits delegateBySig from their
// own wallet and pays the gas. The Node NEVER sends a transaction: it only
// reads nonces, delegates and balances to mark queue entries done or stale.

import { randomUUID } from 'node:crypto';

import {
  getAddress,
  getTypesForEIP712Domain,
  hashDomain,
  hashStruct,
  hashTypedData,
  isAddress,
  keccak256,
  parseSignature,
  recoverTypedDataAddress,
  stringToHex,
  verifyTypedData,
} from 'viem';

import { HttpError } from './http.mjs';
import { mapLimit } from './mapLimit.mjs';
import { isSuperAdmin } from './roles.mjs';
import { appendSiteAudit } from './siteAudit.mjs';
import { DELEGATION_TYPES, ZERO_ADDRESS } from './tokenSource.mjs';

export const PROFILE_DOMAIN_NAME = 'ZK-Voting Delegate Profile';
export const PROFILE_DOMAIN_VERSION = '1';
export const NAME_MAX = 80;
export const STATEMENT_MAX = 8000;
export const LINKS_MAX = 5;
const LINK_MAX = 500;
const REASON_MIN = 3;
const REASON_MAX = 500;
/** A signed profile or withdrawal must be fresh: at most a day old, five minutes ahead. */
const ISSUED_PAST_SECONDS = 86_400;
const ISSUED_FUTURE_SECONDS = 300;
/** Delegation expiry: at least ten minutes ahead, at most a year. Default a week. */
const EXPIRY_MIN_SECONDS = 600;
const EXPIRY_MAX_SECONDS = 365 * 86_400;
const EXPIRY_DEFAULT_SECONDS = 7 * 86_400;
/** Queue entries are re-checked on read at most this often. */
const RECHECK_SECONDS = 15;
const RECHECK_BATCH = 50;
const MAX_PROFILES = 10_000;
const MAX_PENDING = 20_000;
/** Profiles whose power is read one by one when the token's logs are not available. */
const POWER_READS_MAX = 50;
/** A contract wallet's signature can be long, not unbounded. */
const SIGNATURE_MAX_CHARS = 2 + 2 * 8192;
/** secp256k1 n / 2. delegateBySig (OpenZeppelin ECDSA) refuses a higher s. */
const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export const PROFILE_TYPES = Object.freeze({
  DelegateProfile: [
    { name: 'delegate', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'name', type: 'string' },
    { name: 'statementHash', type: 'bytes32' },
    { name: 'links', type: 'string[]' },
    { name: 'issuedAt', type: 'uint256' },
  ],
});

export const WITHDRAW_TYPES = Object.freeze({
  DelegateProfileWithdrawal: [
    { name: 'delegate', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'issuedAt', type: 'uint256' },
  ],
});

/** Per-store caches (one app per store), so tests with separate apps never share them. */
const caches = new WeakMap();

function cacheFor(deps) {
  let c = caches.get(deps.store);
  if (!c) {
    c = { domain: null, delegators: null, meta: null };
    caches.set(deps.store, c);
  }
  return c;
}

function fail(status, message, code) {
  throw new HttpError(status, message, { code });
}

function now(deps) {
  return Number(deps.config.nowFn());
}

function iso(deps) {
  return new Date(now(deps) * 1000).toISOString();
}

function hostToken(deps) {
  const vt = deps.config.votingToken;
  if (!vt?.configured) fail(404, 'delegates need VOTING_TOKEN_ADDRESS', 'NOT_FOUND');
  return { token: getAddress(vt.address), chainId: Number(vt.chainId) };
}

function sourceOf(deps, chainId) {
  try {
    return deps.tokenRegistry.get(chainId);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
  }
}

export function addressField(raw, field = 'address') {
  const text = String(raw ?? '').trim();
  if (!isAddress(text, { strict: false })) fail(400, `${field} must be an address`, 'BAD_ADDRESS');
  return getAddress(text);
}

function intField(raw, field) {
  const n = Number(raw);
  if (raw == null || raw === '' || !Number.isSafeInteger(n) || n < 0) fail(400, `${field} must be a whole number`, 'BAD_REQUEST');
  return n;
}

function uintString(raw, field) {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,78}$/.test(text)) fail(400, `${field} must be a whole number`, 'BAD_REQUEST');
  return BigInt(text).toString();
}

// Control characters other than tab and newline never belong in a profile.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function normalizeName(raw) {
  const text = String(raw ?? '').replace(CONTROL, '').replace(/\s+/g, ' ').trim();
  if (!text) fail(400, 'name is required', 'BAD_PROFILE');
  if (text.length > NAME_MAX) fail(400, `name is longer than ${NAME_MAX} characters`, 'BAD_PROFILE');
  return text;
}

export function normalizeStatement(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
  if (text.length > STATEMENT_MAX) fail(400, `statement is longer than ${STATEMENT_MAX} characters`, 'BAD_PROFILE');
  return text;
}

/** Same rule as a poll's discussion link: http(s) only, no password in the URL. */
function normalizeLink(raw) {
  const text = String(raw ?? '').trim();
  if (text.length > LINK_MAX) fail(400, 'link is too long', 'BAD_PROFILE');
  let url;
  try {
    url = new URL(text);
  } catch {
    fail(400, 'links must be http(s) URLs', 'BAD_PROFILE');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(400, 'links must be http(s) URLs', 'BAD_PROFILE');
  if (url.username || url.password) fail(400, 'links must not include a password', 'BAD_PROFILE');
  return url.toString();
}

export function normalizeLinks(raw) {
  if (raw == null || raw === '') return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/\n/);
  const out = [];
  for (const item of list) {
    if (String(item ?? '').trim() === '') continue;
    const link = normalizeLink(item);
    if (!out.includes(link)) out.push(link);
  }
  if (out.length > LINKS_MAX) fail(400, `at most ${LINKS_MAX} links`, 'BAD_PROFILE');
  return out;
}

export function statementHashOf(statement) {
  return keccak256(stringToHex(String(statement ?? '')));
}

export function profileDomain(chainId) {
  return { name: PROFILE_DOMAIN_NAME, version: PROFILE_DOMAIN_VERSION, chainId: Number(chainId) };
}

export function profileTypedData({ chainId, delegate, token, name, statementHash, links, issuedAt }) {
  return {
    domain: profileDomain(chainId),
    types: PROFILE_TYPES,
    primaryType: 'DelegateProfile',
    message: { delegate, token, name, statementHash, links, issuedAt: Number(issuedAt) },
  };
}

export function withdrawTypedData({ chainId, delegate, token, issuedAt }) {
  return {
    domain: profileDomain(chainId),
    types: WITHDRAW_TYPES,
    primaryType: 'DelegateProfileWithdrawal',
    message: { delegate, token, issuedAt: Number(issuedAt) },
  };
}

function hashesOf(typed) {
  return {
    digest: hashTypedData(typed),
    domainHash: hashDomain({ domain: typed.domain, types: { EIP712Domain: getTypesForEIP712Domain({ domain: typed.domain }) } }),
    messageHash: hashStruct({ data: typed.message, primaryType: typed.primaryType, types: typed.types }),
  };
}

/** Ordinary signature first, then ERC-1271 on the address (the castBallot pattern). */
async function signatureKind(source, address, typed, sig) {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(String(sig || ''))) fail(400, 'signature required', 'BAD_SIGNATURE');
  if (String(sig).length > SIGNATURE_MAX_CHARS) fail(400, 'signature is too long', 'BAD_SIGNATURE');
  try {
    if (await verifyTypedData({ address, ...typed, signature: sig })) return 'eoa';
  } catch {
    /* not an ordinary signature: try ERC-1271 */
  }
  if (await source.isValidSignature(address, hashTypedData(typed), sig)) return 'erc1271';
  return null;
}

function checkIssuedAt(deps, issuedAt) {
  const t = now(deps);
  if (issuedAt > t + ISSUED_FUTURE_SECONDS) fail(400, 'issuedAt is in the future', 'BAD_ISSUED_AT');
  if (issuedAt < t - ISSUED_PAST_SECONDS) fail(400, 'issuedAt is more than a day old: sign again', 'BAD_ISSUED_AT');
}

/** The newest issuedAt this address has used, so an older signature can never come back. */
function lastIssued(profile) {
  if (!profile) return -1;
  return Math.max(Number(profile.issuedAt ?? -1), Number(profile.withdrawn?.issuedAt ?? -1));
}

function profileFields(deps, body) {
  const { token, chainId } = hostToken(deps);
  const delegate = addressField(body.delegate ?? body.address, 'delegate');
  const name = normalizeName(body.name);
  const statement = normalizeStatement(body.statement);
  const links = normalizeLinks(body.links);
  return { token, chainId, delegate, name, statement, statementHash: statementHashOf(statement), links };
}

/** The exact typed data to sign for a profile (or a withdrawal with `withdraw: true`). */
export function profileTypedDataView(deps, body = {}) {
  const issuedAt = body.issuedAt == null || body.issuedAt === '' ? now(deps) : intField(body.issuedAt, 'issuedAt');
  let typed;
  let normalized = null;
  if (body.withdraw === true || body.withdraw === 'true') {
    const { token, chainId } = hostToken(deps);
    const delegate = addressField(body.delegate ?? body.address, 'delegate');
    typed = withdrawTypedData({ chainId, delegate, token, issuedAt });
  } else {
    const f = profileFields(deps, body);
    normalized = { name: f.name, statement: f.statement, links: f.links, statementHash: f.statementHash };
    typed = profileTypedData({ ...f, issuedAt });
  }
  return { nfp: true, typedData: typed, issuedAt, normalized, ...hashesOf(typed) };
}

/**
 * Anti-spam: the address must hold the token now or have voting power at the
 * latest finalized block. A brand-new key with nothing cannot fill the directory.
 */
async function assertHasStake(deps, source, token, address) {
  const latest = await source.latestBlock();
  if ((await source.balanceAt(token, address, latest.number)) > 0n) return;
  const finalized = await source.finalizedBlock();
  if (finalized) {
    try {
      if ((await source.getPastVotes(token, address, finalized.number)) > 0n) return;
    } catch {
      /* token without checkpoints: balance is the only test */
    }
  }
  fail(400, 'this address holds no tokens and has no voting power', 'NO_BALANCE');
}

export async function publishProfile(deps, body = {}) {
  const f = profileFields(deps, body);
  const issuedAt = intField(body.issuedAt, 'issuedAt');
  checkIssuedAt(deps, issuedAt);
  const existing = deps.store.getDelegateProfile(f.delegate);
  if (issuedAt <= lastIssued(existing)) fail(409, 'a newer profile signature is already stored', 'STALE_PROFILE');
  if (!existing && deps.store.listDelegateProfiles().length >= MAX_PROFILES) fail(409, 'the delegate directory is full', 'DIRECTORY_FULL');
  const source = sourceOf(deps, f.chainId);
  const typed = profileTypedData({ ...f, issuedAt });
  const sig = String(body.signature || body.sig || '');
  const sigKind = await signatureKind(source, f.delegate, typed, sig);
  if (!sigKind) fail(400, 'signature does not match the delegate address', 'BAD_SIGNATURE');
  await assertHasStake(deps, source, f.token, f.delegate);
  const at = iso(deps);
  const profile = {
    id: existing?.id || randomUUID(),
    address: f.delegate,
    token: f.token,
    chainId: f.chainId,
    name: f.name,
    statement: f.statement,
    statementHash: f.statementHash,
    links: f.links,
    issuedAt,
    signature: sig,
    sigKind,
    digest: hashTypedData(typed),
    revision: Number(existing?.revision || 0) + 1,
    createdAt: existing?.createdAt || at,
    updatedAt: at,
    withdrawn: null,
    // Moderation survives a new revision; re-signing does not undo a hide.
    hidden: existing?.hidden || null,
  };
  await deps.store.saveDelegateProfile(profile);
  return presentProfile(profile);
}

export async function withdrawProfile(deps, address, body = {}) {
  const { token, chainId } = hostToken(deps);
  const delegate = addressField(address, 'delegate');
  const existing = deps.store.getDelegateProfile(delegate);
  if (!existing || existing.withdrawn) fail(404, 'no published profile for this address', 'NOT_FOUND');
  const issuedAt = intField(body.issuedAt, 'issuedAt');
  checkIssuedAt(deps, issuedAt);
  if (issuedAt <= lastIssued(existing)) fail(409, 'withdrawal must be signed after the profile', 'STALE_PROFILE');
  const typed = withdrawTypedData({ chainId, delegate, token, issuedAt });
  const sig = String(body.signature || body.sig || '');
  const sigKind = await signatureKind(sourceOf(deps, chainId), delegate, typed, sig);
  if (!sigKind) fail(400, 'signature does not match the delegate address', 'BAD_SIGNATURE');
  // The withdrawal removes the content; the address, revision count and signed proof stay.
  const profile = {
    ...existing,
    name: '',
    statement: '',
    statementHash: null,
    links: [],
    signature: null,
    digest: null,
    updatedAt: iso(deps),
    withdrawn: { issuedAt, signature: sig, sigKind, at: iso(deps) },
  };
  await deps.store.saveDelegateProfile(profile);
  return presentProfile(profile);
}

export async function moderateProfile(deps, actor, address, body = {}) {
  if (!isSuperAdmin(actor)) fail(403, 'only the site owner can moderate profiles', 'FORBIDDEN');
  const delegate = addressField(address, 'delegate');
  const existing = deps.store.getDelegateProfile(delegate);
  if (!existing) fail(404, 'no profile for this address', 'NOT_FOUND');
  const hide = body.hidden !== false;
  const before = existing.hidden ? { hidden: true, reason: existing.hidden.reason } : { hidden: false };
  let hidden = null;
  if (hide) {
    const reason = String(body.reason ?? '').replace(/\r\n/g, '\n').trim();
    if (reason.length < REASON_MIN) fail(400, 'reason is required: say publicly why', 'REASON_REQUIRED');
    if (reason.length > REASON_MAX) fail(400, 'reason is too long', 'BAD_REQUEST');
    hidden = { reason, at: iso(deps), by: actor?.handle || null };
  }
  const profile = { ...existing, hidden, updatedAt: iso(deps) };
  await deps.store.saveDelegateProfile(profile);
  await appendSiteAudit(deps.store, {
    actor,
    action: hide ? 'delegate.hide' : 'delegate.unhide',
    area: 'delegates',
    method: 'POST',
    path: `/api/delegates/${delegate}/moderation`,
    before,
    after: hide ? { address: delegate, hidden: true, reason: hidden.reason } : { address: delegate, hidden: false },
  });
  return presentProfile(profile, { admin: true });
}

/** Public shape. A hidden profile keeps its address and the public reason, not its text. */
export function presentProfile(profile, { admin = false } = {}) {
  if (!profile) return null;
  const hidden = profile.hidden ? { reason: profile.hidden.reason, at: profile.hidden.at } : null;
  const showText = !profile.withdrawn && (!hidden || admin);
  return {
    address: profile.address,
    token: profile.token,
    chainId: profile.chainId,
    name: showText ? profile.name : null,
    statement: showText ? profile.statement : null,
    statementHash: showText ? profile.statementHash : null,
    links: showText ? profile.links || [] : [],
    issuedAt: profile.issuedAt,
    signature: showText ? profile.signature : null,
    sigKind: showText ? profile.sigKind : null,
    revision: profile.revision,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    withdrawn: profile.withdrawn ? { issuedAt: profile.withdrawn.issuedAt, at: profile.withdrawn.at } : null,
    hidden,
    ...(admin && profile.hidden ? { hiddenBy: profile.hidden.by || null } : {}),
  };
}

/* ---------- voting power and delegator counts ---------- */

const DELEGATOR_WAIT_MS = 1500;
/** After a failed read, visitors do not start another one for this long. */
const DELEGATOR_RETRY_SECONDS = 300;

/**
 * Every delegate's power and number of delegators at the newest finalized block, replayed
 * from the token's logs like the erc20_votes snapshot. Read again when that block moves on
 * (about every six minutes on mainnet; only the new blocks are read). The list waits a
 * moment for it and otherwise shows the last answer: { block, map: address -> row }.
 */
async function delegateTotals(deps, source, token, finalized) {
  const cache = cacheFor(deps);
  const entry = cache.delegators;
  const last = entry?.map ? { block: entry.block, map: entry.map } : null;
  if (last && String(entry.block.number) === String(finalized.number)) return last;
  if (!entry?.running) {
    if (entry?.failedAt != null && Math.abs(now(deps) - entry.failedAt) < DELEGATOR_RETRY_SECONDS) return last;
    const startBlock = deps.config.votingTokenStartBlock || '0';
    const running = source
      .delegatorCountsAt(token, finalized.number, startBlock)
      .then((rows) => {
        const map = new Map(rows.map((row) => [row.address.toLowerCase(), row]));
        cache.delegators = { block: finalized, map, running: null, failedAt: null };
        return { block: finalized, map };
      })
      .catch(() => {
        cache.delegators = { ...(cache.delegators || {}), running: null, failedAt: now(deps) };
        return null;
      });
    cache.delegators = { ...(entry || {}), running };
  }
  const waited = await Promise.race([
    cache.delegators.running,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), DELEGATOR_WAIT_MS);
      timer.unref?.();
    }),
  ]);
  return waited || last;
}

async function powerAt(source, token, address, finalized) {
  if (!finalized) return null;
  try {
    return (await source.getPastVotes(token, address, finalized.number)).toString();
  } catch {
    return null;
  }
}

/** Symbol and decimals for display: from a stored poll of this token, else one cached probe. */
async function tokenMeta(deps, source, token) {
  const poll = deps.store.listPolls().find((row) => row.token === token && row.decimals != null);
  if (poll) return { symbol: poll.tokenSymbol || null, decimals: Number(poll.decimals) };
  const cache = cacheFor(deps);
  if (cache.meta?.token === token && (cache.meta.value.decimals != null || Math.abs(now(deps) - cache.meta.at) < 60)) {
    return cache.meta.value;
  }
  let value = { symbol: null, decimals: null };
  try {
    const info = await source.probeToken(token);
    value = { symbol: String(info.symbol), decimals: Number(info.decimals) };
  } catch {
    /* shown as base units; asked again in a minute */
  }
  cache.meta = { token, value, at: now(deps) };
  return value;
}

function blockView(block) {
  return block ? { number: Number(block.number), hash: block.hash, timestamp: Number(block.timestamp) } : null;
}

function pendingCounts(deps) {
  const t = now(deps);
  const counts = new Map();
  for (const row of deps.store.listDelegations()) {
    if (row.status !== 'pending' || Number(row.expiry) <= t) continue;
    const key = String(row.delegatee).toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export async function listDelegates(deps, viewer = null, { hidden } = {}) {
  const { token, chainId } = hostToken(deps);
  const admin = isSuperAdmin(viewer);
  const includeHidden = admin && (hidden === 'include' || hidden === 'only');
  let rows = deps.store.listDelegateProfiles().filter((p) => !p.withdrawn);
  if (includeHidden) rows = hidden === 'only' ? rows.filter((p) => p.hidden) : rows;
  else rows = rows.filter((p) => !p.hidden);
  let finalized = null;
  let totals = null;
  let source = null;
  try {
    source = sourceOf(deps, chainId);
    finalized = await source.finalizedBlock();
    if (finalized) totals = await delegateTotals(deps, source, token, finalized);
  } catch {
    finalized = null;
  }
  const meta = source ? await tokenMeta(deps, source, token) : { symbol: null, decimals: null };
  const pending = pendingCounts(deps);
  // One replay answers for everyone. Without it, only the first profiles are read one by one:
  // a page view must not cost a request per profile.
  const delegates = await mapLimit(rows, 4, async (profile, i) => {
    const key = profile.address.toLowerCase();
    const row = totals?.map.get(key);
    let votingPower = null;
    if (totals) votingPower = String(row?.weight ?? '0');
    else if (source && i < POWER_READS_MAX) votingPower = await powerAt(source, token, profile.address, finalized);
    return {
      ...presentProfile(profile, { admin }),
      votingPower,
      delegators: totals ? Number(row?.delegators || 0) : null,
      pendingDelegations: pending.get(key) || 0,
    };
  });
  delegates.sort((a, b) => {
    const pa = BigInt(a.votingPower ?? 0);
    const pb = BigInt(b.votingPower ?? 0);
    if (pa !== pb) return pa > pb ? -1 : 1;
    return String(a.name || '').localeCompare(String(b.name || ''), 'en');
  });
  return {
    nfp: true,
    binding: false,
    token,
    chainId,
    ...meta,
    block: blockView(totals ? totals.block : finalized),
    delegatorCounts: totals ? 'ready' : 'unavailable',
    pendingTotal: [...pending.values()].reduce((a, b) => a + b, 0),
    delegates,
  };
}

export async function getDelegate(deps, address, viewer = null) {
  const { token, chainId } = hostToken(deps);
  const delegate = addressField(address);
  const admin = isSuperAdmin(viewer);
  const profile = deps.store.getDelegateProfile(delegate);
  let finalized = null;
  let votingPower = null;
  let delegators = null;
  let meta = { symbol: null, decimals: null };
  try {
    const source = sourceOf(deps, chainId);
    meta = await tokenMeta(deps, source, token);
    finalized = await source.finalizedBlock();
    votingPower = await powerAt(source, token, delegate, finalized);
    if (finalized) {
      const totals = await delegateTotals(deps, source, token, finalized);
      if (totals) delegators = Number(totals.map.get(delegate.toLowerCase())?.delegators || 0);
    }
  } catch {
    finalized = null;
  }
  const queue = await listDelegations(deps, { delegatee: delegate, status: 'all' });
  return {
    nfp: true,
    binding: false,
    token,
    chainId,
    ...meta,
    address: delegate,
    block: blockView(finalized),
    votingPower,
    delegators,
    profile: presentProfile(profile, { admin }),
    delegations: queue.delegations,
  };
}

/* ---------- gasless delegation (delegateBySig) ---------- */

const DOMAIN_TTL_SECONDS = 3600;

const DOMAIN_WITHOUT_VERSION = keccak256(
  stringToHex('EIP712Domain(string name,uint256 chainId,address verifyingContract)'),
);

function domainHash(domain) {
  return hashDomain({ domain, types: { EIP712Domain: getTypesForEIP712Domain({ domain }) } });
}

/**
 * The token's own EIP-712 domain: ERC-5267 eip712Domain() when the token has it. Else built
 * from name(), the chain id and the token address, with version "1" (OpenZeppelin) or without
 * one (COMP, UNI), whichever the token's DOMAIN_SEPARATOR or DOMAIN_TYPEHASH confirms. A wrong
 * guess would give a signature that looks fine here and fails on chain.
 */
export async function tokenDelegationDomain(deps, source, token, chainId) {
  const cache = cacheFor(deps);
  const t = now(deps);
  if (cache.domain && cache.domain.token === token && t - cache.domain.at < DOMAIN_TTL_SECONDS) return cache.domain.value;
  let value = null;
  const info = typeof source.eip712Domain === 'function' ? await source.eip712Domain(token) : null;
  if (info) {
    const bits = Number(info.fields);
    if (info.extensions?.length) fail(400, 'token EIP-712 domain uses extensions this Node does not support', 'TOKEN_UNSUPPORTED');
    value = {};
    if (bits & 0x01) value.name = String(info.name);
    if (bits & 0x02) value.version = String(info.version);
    if (bits & 0x04) value.chainId = Number(info.chainId);
    if (bits & 0x08) value.verifyingContract = getAddress(info.verifyingContract);
    // A salted domain is rare but legal; keep it so the digest matches the token.
    if (bits & 0x10) value.salt = info.salt;
    if (value.chainId != null && value.chainId !== Number(chainId)) {
      fail(400, 'token EIP-712 domain is for another chain', 'TOKEN_UNSUPPORTED');
    }
  } else {
    let name;
    try {
      name = await source.tokenName(token);
    } catch (err) {
      if (err instanceof HttpError && err.status >= 500) throw err;
      fail(400, 'token has no name() for its EIP-712 domain', 'TOKEN_UNSUPPORTED');
    }
    const older = { name: String(name), chainId: Number(chainId), verifyingContract: token };
    value = { name: String(name), version: '1', chainId: Number(chainId), verifyingContract: token };
    const hints = typeof source.domainHints === 'function' ? await source.domainHints(token) : null;
    if (hints?.separator) {
      const match = [value, older].find((d) => domainHash(d) === String(hints.separator).toLowerCase());
      if (!match) fail(400, 'this token signs delegations in a way this site does not know', 'TOKEN_UNSUPPORTED');
      value = match;
    } else if (String(hints?.typehash || '').toLowerCase() === DOMAIN_WITHOUT_VERSION) {
      value = older;
    }
  }
  cache.domain = { token, at: t, value };
  return value;
}

export function delegationTypedData(domain, { delegatee, nonce, expiry }) {
  return {
    domain,
    types: DELEGATION_TYPES,
    primaryType: 'Delegation',
    message: { delegatee, nonce: String(nonce), expiry: String(expiry) },
  };
}

function forHashing(typed) {
  return {
    ...typed,
    message: { ...typed.message, nonce: BigInt(typed.message.nonce), expiry: BigInt(typed.message.expiry) },
  };
}

function expiryField(deps, raw) {
  const t = now(deps);
  const expiry = raw == null || raw === '' ? t + EXPIRY_DEFAULT_SECONDS : intField(raw, 'expiry');
  if (expiry < t + EXPIRY_MIN_SECONDS) fail(400, 'expiry must be at least ten minutes ahead', 'EXPIRED');
  if (expiry > t + EXPIRY_MAX_SECONDS) fail(400, 'expiry must be within a year', 'BAD_REQUEST');
  return expiry;
}

function delegateeField(raw) {
  const delegatee = addressField(raw, 'delegatee');
  if (delegatee === ZERO_ADDRESS) fail(400, 'delegatee must not be the zero address', 'BAD_ADDRESS');
  return delegatee;
}

async function readNonce(source, token, holder, blockNumber) {
  if (typeof source.nonces !== 'function') fail(400, 'token has no delegateBySig nonces', 'TOKEN_UNSUPPORTED');
  return BigInt(await source.nonces(token, holder, blockNumber));
}

/** What the holder signs. The nonce is the holder's current nonces() on the token. */
export async function delegationTypedDataView(deps, query = {}) {
  const { token, chainId } = hostToken(deps);
  const holder = addressField(query.holder, 'holder');
  const delegatee = delegateeField(query.delegatee);
  const expiry = expiryField(deps, query.expiry);
  const source = sourceOf(deps, chainId);
  const latest = await source.latestBlock();
  const nonce = await readNonce(source, token, holder, latest.number);
  const domain = await tokenDelegationDomain(deps, source, token, chainId);
  const typed = delegationTypedData(domain, { delegatee, nonce, expiry });
  return {
    nfp: true,
    token,
    chainId,
    holder,
    delegatee,
    nonce: nonce.toString(),
    expiry,
    typedData: typed,
    ...hashesOf(forHashing(typed)),
  };
}

/** 65-byte r ‖ s ‖ v. v may be 0/1 or 27/28. A high-s signature is refused like delegateBySig does. */
export function splitDelegationSignature(raw) {
  const text = String(raw ?? '').trim();
  if (!/^0x[0-9a-fA-F]{130}$/.test(text)) {
    fail(400, 'delegateBySig needs an ordinary 65-byte signature; a contract wallet must call delegate() itself', 'BAD_SIGNATURE');
  }
  let parts;
  try {
    parts = parseSignature(text);
  } catch {
    fail(400, 'signature is not valid', 'BAD_SIGNATURE');
  }
  const v = parts.v != null ? Number(parts.v) : 27 + Number(parts.yParity);
  const vv = v < 27 ? v + 27 : v;
  if (vv !== 27 && vv !== 28) fail(400, 'signature v must be 27 or 28', 'BAD_SIGNATURE');
  if (BigInt(parts.s) > HALF_N) fail(400, 'high-s signature: the token would refuse it', 'BAD_SIGNATURE');
  return { v: vv, r: parts.r, s: parts.s };
}

/**
 * Only a pending signature is shown. One the holder replaced would still work on chain until
 * its nonce is used, so handing it out would let anyone undo the newer choice.
 */
function presentDelegation(row) {
  const live = row.status === 'pending';
  return {
    id: row.id,
    holder: row.holder,
    delegatee: row.delegatee,
    token: row.token,
    chainId: row.chainId,
    nonce: row.nonce,
    expiry: row.expiry,
    v: live ? row.v : null,
    r: live ? row.r : null,
    s: live ? row.s : null,
    digest: row.digest,
    status: row.status,
    createdAt: row.createdAt,
    statusAt: row.statusAt || null,
    checkedAt: row.checkedAt || null,
  };
}

export async function submitDelegation(deps, body = {}) {
  const { token, chainId } = hostToken(deps);
  const holder = addressField(body.holder, 'holder');
  const delegatee = delegateeField(body.delegatee);
  const nonce = uintString(body.nonce, 'nonce');
  const t = now(deps);
  const expiry = intField(body.expiry, 'expiry');
  if (expiry <= t + 60) fail(400, 'this signature has expired', 'EXPIRED');
  if (expiry > t + EXPIRY_MAX_SECONDS) fail(400, 'expiry must be within a year', 'BAD_REQUEST');
  const sig = splitDelegationSignature(body.signature || body.sig);
  const source = sourceOf(deps, chainId);
  const domain = await tokenDelegationDomain(deps, source, token, chainId);
  const typed = delegationTypedData(domain, { delegatee, nonce, expiry });
  const digest = hashTypedData(forHashing(typed));
  let signer;
  try {
    signer = await recoverTypedDataAddress({ ...forHashing(typed), signature: String(body.signature || body.sig).trim() });
  } catch {
    signer = null;
  }
  if (!signer || getAddress(signer) !== holder) {
    fail(400, 'signature does not recover to the holder (delegateBySig accepts only an ordinary signature)', 'BAD_SIGNATURE');
  }
  // The digest does not name the holder, so the same message from two holders differs only by signer.
  const existing = deps.store
    .listDelegations()
    .find((row) => row.digest === digest && row.holder === holder && row.status === 'pending');
  if (existing) return { created: false, delegation: presentDelegation(existing) };
  const latest = await source.latestBlock();
  const current = await readNonce(source, token, holder, latest.number);
  if (current !== BigInt(nonce)) fail(409, `nonce is stale: the token expects ${current}`, 'STALE_NONCE');
  const currentDelegate = await source.delegatesAt(token, holder, latest.number);
  if (String(currentDelegate).toLowerCase() === delegatee.toLowerCase()) {
    fail(409, 'this holder already delegates to that address', 'ALREADY_DELEGATED');
  }
  if ((await source.balanceAt(token, holder, latest.number)) === 0n) {
    fail(400, 'this address holds no tokens', 'NO_BALANCE');
  }
  const all = deps.store.listDelegations();
  if (all.filter((row) => row.status === 'pending').length >= MAX_PENDING) fail(409, 'the delegation queue is full', 'QUEUE_FULL');
  const at = iso(deps);
  // A newer signature from the same holder for the same nonce replaces the older one:
  // only one of them can ever run on chain.
  const superseded = all
    .filter((row) => row.status === 'pending' && row.holder.toLowerCase() === holder.toLowerCase() && row.nonce === nonce)
    .map((row) => ({ ...row, status: 'superseded', statusAt: at, v: null, r: null, s: null }));
  const row = {
    id: randomUUID(),
    holder,
    delegatee,
    token,
    chainId,
    nonce,
    expiry,
    v: sig.v,
    r: sig.r,
    s: sig.s,
    digest,
    status: 'pending',
    createdAt: at,
    statusAt: null,
    checkedAt: t,
  };
  await deps.store.saveDelegations([...superseded, row]);
  return { created: true, delegation: presentDelegation(row) };
}

/**
 * Re-check pending entries against the token (read only): done when the holder
 * now delegates to the delegatee, stale when the nonce was used for something
 * else, expired after the expiry. Checked lazily on read, at most every 15 s.
 */
async function refreshPending(deps, rows) {
  const t = now(deps);
  const due = rows
    .filter((row) => row.status === 'pending' && (row.checkedAt == null || t - Number(row.checkedAt) >= RECHECK_SECONDS || t < Number(row.checkedAt)))
    .slice(0, RECHECK_BATCH);
  if (!due.length) return rows;
  let source;
  let latest;
  try {
    source = sourceOf(deps, due[0].chainId);
    latest = await source.latestBlock();
  } catch {
    return rows;
  }
  const at = iso(deps);
  const changed = [];
  await mapLimit(due, 4, async (row) => {
    let status = 'pending';
    try {
      const [nonce, current] = await Promise.all([
        readNonce(source, row.token, row.holder, latest.number),
        source.delegatesAt(row.token, row.holder, latest.number),
      ]);
      if (String(current).toLowerCase() === String(row.delegatee).toLowerCase()) status = 'done';
      else if (nonce > BigInt(row.nonce)) status = 'stale';
      else if (Number(row.expiry) <= t) status = 'expired';
    } catch {
      if (Number(row.expiry) <= t) status = 'expired';
    }
    row.checkedAt = t;
    if (status !== 'pending') {
      row.status = status;
      row.statusAt = at;
      changed.push(row);
    }
  });
  // A standby Node answers with the fresh status but does not write it.
  if (changed.length && deps.config.writerActive !== false) {
    try {
      await deps.store.saveDelegations(changed);
    } catch {
      /* the next read checks again */
    }
  }
  return rows;
}

const STATUSES = new Set(['pending', 'done', 'stale', 'expired', 'superseded']);

export async function listDelegations(deps, { delegatee, holder, status = 'pending' } = {}) {
  const { token, chainId } = hostToken(deps);
  const want = String(status || 'pending');
  if (want !== 'all' && !STATUSES.has(want)) fail(400, 'status must be pending, done, stale, expired, superseded or all', 'BAD_REQUEST');
  const d = delegatee ? addressField(delegatee, 'delegatee').toLowerCase() : null;
  const h = holder ? addressField(holder, 'holder').toLowerCase() : null;
  // Work on copies so a failed persist never leaves half-updated rows in memory.
  let rows = deps.store
    .listDelegations()
    .filter((row) => (!d || row.delegatee.toLowerCase() === d) && (!h || row.holder.toLowerCase() === h))
    .map((row) => ({ ...row }));
  rows = await refreshPending(deps, rows);
  const t = now(deps);
  const shown = rows
    .filter((row) => want === 'all' || row.status === want)
    .filter((row) => want !== 'all' || row.status === 'pending' || t - Date.parse(row.statusAt || row.createdAt) / 1000 < 30 * 86_400)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 500);
  return {
    nfp: true,
    token,
    chainId,
    note: 'The Node never sends these. Anyone may submit delegateBySig from their own wallet and pay the gas.',
    delegations: shown.map(presentDelegation),
  };
}
