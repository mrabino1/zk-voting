// NOT FOR PROFIT — civic public good, not a commercial product.
// Token polls are signal-only. Holding the token is the only credential.
// This module does not import voteGate, PIN checks, or assertCanVote.

import { randomUUID } from 'node:crypto';

import { getAddress, getTypesForEIP712Domain, hashDomain, hashStruct, hashTypedData, isAddress, verifyTypedData } from 'viem';

import { assemblePollAuditorPack } from './auditorPack.mjs';
import { isSuperAdmin } from './roles.mjs';
import { appendSiteAudit } from './siteAudit.mjs';
import { hashBallotSpec } from './ballotSpec.mjs';
import { hourBucket, isDisclosed } from './disclosure.mjs';
import { relayTokenPollBallot } from './relay.mjs';
import { finalWeight } from './holdWeight.mjs';
import { HttpError } from './http.mjs';
import {
  WEIGHT_VOTES,
  normalizeWeightSource,
  proofForAddress,
  snapshotRootOf,
  verifySnapshotProof,
} from './snapshotTree.mjs';
import { tokenChainAllowed } from './tokenSource.mjs';
import { buildVoteSnapshot } from './voteSnapshot.mjs';
import { buildDeterministicPdf } from './pdf.mjs';
import {
  ABSTAIN_ID,
  SIGNAL_LABEL,
  ballotsRootOf,
  canonicalPollParams,
  choicesHashOf,
  dec,
  hashCanonical,
  pollDecisionRule,
  pollDomainOf,
  pollWeighting,
  resultHashOf,
  tokenPollTypedData,
} from './pollTypedData.mjs';
import { buildPollReceipt } from './receipts.mjs';
import { tokenPollResultsDto } from './results.mjs';
import { evaluateWeightedPoll, publicPollTally, quadraticVotes } from './weightedTally.mjs';

export const ZK_VOTING_L2_CHAIN_ID = 27427;
const MAX_OPTIONS_DEFAULT = 32;

function fail(status, message, code) {
  throw new HttpError(status, message, { code });
}

function intField(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n)) fail(400, `${field} must be an integer`, 'INVALID_CHOICES');
  return n;
}

function decimalString(value, field, { allowZero = false } = {}) {
  const s = String(value ?? '').trim();
  if (!/^\d+$/.test(s)) fail(400, `${field} must be a base-unit integer`, 'INVALID_CHOICES');
  if (!allowZero && s === '0') fail(400, `${field} must be positive`, 'INVALID_CHOICES');
  return BigInt(s).toString();
}

export function pollPhase(poll, now) {
  if (poll.state === 'CANCELLED') return 'CANCELLED';
  if (poll.resultHash || poll.state === 'TALLIED') return 'TALLIED';
  if (poll.state === 'TALLYING') return 'TALLYING';
  if (!poll.pollParamsHash) return 'DRAFT';
  // erc20_votes with a future snapshot time: holders are told to delegate first.
  if (poll.weightSource === WEIGHT_VOTES && poll.snapshotTime != null && !poll.snapshotRoot) return 'ANNOUNCED';
  if (now < Number(poll.startTime)) return 'SCHEDULED';
  if (now < Number(poll.cutoffTime)) return 'OPEN';
  return 'CLOSED';
}

function publicCorrection(row) {
  return {
    id: row.id,
    supersedes: row.supersedes,
    replacementResultHash: row.replacementResultHash || null,
    reason: row.reason,
    correctedOutcome: row.correctedOutcome || '',
    at: row.at,
    noticeHash: row.noticeHash,
  };
}

export function presentPoll(poll, now, { admin = false } = {}) {
  const phase = pollPhase(poll, now);
  const view = {
    id: poll.id,
    kind: 'token_poll',
    jurisdictionId: poll.jurisdictionId,
    title: poll.title,
    summary: poll.summary || '',
    body: poll.body || '',
    tags: Array.isArray(poll.tags) ? poll.tags : [],
    discussionUrl: poll.discussionUrl || null,
    options: poll.options,
    includeAbstain: true,
    pollType: poll.pollType,
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    token: poll.token,
    tokenChainId: poll.tokenChainId,
    tokenSymbol: poll.tokenSymbol,
    decimals: poll.decimals,
    quorum: poll.quorum,
    passThresholdBps: poll.passThresholdBps,
    minBallotWeight: poll.minBallotWeight,
    weightSource: poll.weightSource || 'balance_hold',
    weightProof: poll.weightSource === WEIGHT_VOTES ? 'poseidon_snapshot_v1' : null,
    snapshotBlock: poll.snapshotBlock ?? null,
    snapshotBlockHash: poll.snapshotBlockHash ?? null,
    snapshotRoot: poll.snapshotRoot ?? null,
    snapshotScheme: poll.snapshotScheme ?? null,
    snapshotLeafCount: poll.snapshotLeafCount ?? 0,
    snapshotTime: poll.snapshotTime ?? null,
    snapshotResolvedAt: poll.snapshotResolvedAt ?? null,
    announcedParamsHash: poll.announcedParamsHash ?? null,
    privacyMode: 'public_weighted',
    startTime: poll.startTime,
    cutoffTime: poll.cutoffTime,
    closeBlock: poll.closeBlock ?? null,
    closeBlockHash: poll.closeBlockHash ?? null,
    totalSupplyAtClose: poll.totalSupplyAtClose ?? null,
    ballotSpecHash: poll.ballotSpecHash,
    pollDomain: poll.pollDomain,
    pollParamsHash: poll.pollParamsHash || null,
    state: phase,
    createdBy: poll.createdBy,
    createdAt: poll.createdAt,
    updatedAt: poll.updatedAt ?? null,
    cancelled:
      phase === 'CANCELLED'
        ? { reason: poll.cancelReason || '', at: poll.cancelledAt ?? null, fromState: poll.cancelledFromPhase || null }
        : null,
    archived: poll.archived === true,
    archivedAt: poll.archivedAt ?? null,
    corrections: Array.isArray(poll.corrections) ? poll.corrections.map(publicCorrection) : [],
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    custodyNote:
      'Tokens held in staking contracts or liquidity pools cannot vote unless that contract signs the ballot.',
  };
  // Who did what is shown to the site owner only. Public pages see the state, not the handles.
  if (admin) view.audit = Array.isArray(poll.audit) ? poll.audit.map((row) => ({ ...row })) : [];
  return view;
}

function normalizeQuorum(raw) {
  if (raw == null || raw === '' || raw === false) return null;
  if (typeof raw !== 'object') fail(400, 'quorum must be { mode, value } or null', 'INVALID_CHOICES');
  const mode = String(raw.mode || '');
  if (mode !== 'absolute' && mode !== 'bps_of_supply') {
    fail(400, 'quorum.mode must be absolute or bps_of_supply', 'INVALID_CHOICES');
  }
  const value = decimalString(raw.value, 'quorum.value', { allowZero: false });
  if (mode === 'bps_of_supply') {
    const n = BigInt(value);
    if (n < 1n || n > 10000n) fail(400, 'quorum bps must be 1..10000', 'INVALID_CHOICES');
  }
  return { mode, value };
}

const SUMMARY_MAX = 600;
const BODY_MAX = 8000;
const TAG_MAX = 8;
const TAG_LEN = 40;

function normalizeBlurb(raw, field, max) {
  if (raw == null) return '';
  const text = String(raw).replace(/\r\n/g, '\n').trim();
  if (text.length > max) fail(400, `${field} is too long`, 'INVALID_CHOICES');
  return text;
}

function normalizeTags(raw) {
  if (raw == null || raw === '') return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  if (list.length > TAG_MAX) fail(400, `at most ${TAG_MAX} tags`, 'INVALID_CHOICES');
  const tags = [];
  for (const item of list) {
    const tag = String(item || '').trim().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (tag.length > TAG_LEN) fail(400, `each tag is at most ${TAG_LEN} characters`, 'INVALID_CHOICES');
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

function normalizeDiscussion(raw) {
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  if (text.length > 500) fail(400, 'discussionUrl is too long', 'INVALID_CHOICES');
  let url;
  try {
    url = new URL(text);
  } catch {
    fail(400, 'discussionUrl must be an http(s) URL', 'INVALID_CHOICES');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(400, 'discussionUrl must be an http(s) URL', 'INVALID_CHOICES');
  }
  if (url.username || url.password) fail(400, 'discussionUrl must not include a password', 'INVALID_CHOICES');
  return url.toString();
}

function normalizeWeighting(raw) {
  if (raw == null || raw === '') return 'gross';
  const value = String(raw);
  if (value !== 'gross' && value !== 'quadratic') {
    fail(400, 'weighting must be gross or quadratic', 'INVALID_CHOICES');
  }
  return value;
}

function normalizeThreshold(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 10000) {
    fail(400, 'passThresholdBps must be 1..10000 or omitted', 'INVALID_CHOICES');
  }
  return n;
}

function normalizeOptions(raw, maxOptions) {
  if (!Array.isArray(raw)) fail(400, 'options must be an array', 'INVALID_CHOICES');
  const options = [];
  const seen = new Set();
  raw.forEach((item, index) => {
    const obj = typeof item === 'string' ? { label: item } : item;
    if (!obj || typeof obj !== 'object') fail(400, `options[${index}] is invalid`, 'INVALID_CHOICES');
    const id = String(obj.id || `o${index + 1}`).trim();
    const label = String(obj.label || obj.name || '').trim();
    if (!id || !label) fail(400, `options[${index}] needs an id and a label`, 'INVALID_CHOICES');
    if (id.toLowerCase() === ABSTAIN_ID) return;
    if (seen.has(id)) fail(400, `duplicate option id ${id}`, 'INVALID_CHOICES');
    seen.add(id);
    options.push({ id, label });
  });
  if (options.length < 2) fail(400, 'a poll needs at least 2 options', 'INVALID_CHOICES');
  if (options.length > maxOptions) fail(400, `at most ${maxOptions} options`, 'INVALID_CHOICES');
  options.push({ id: ABSTAIN_ID, label: 'Abstain' });
  return options;
}

function ballotSpecFor(poll) {
  const type = poll.pollType === 'ranked_irv' ? 'RANKED' : 'SINGLE_CHOICE';
  return hashBallotSpec({
    title: poll.title,
    questions: [
      {
        id: 'q1',
        type,
        prompt: poll.title,
        options: poll.options.map((o) => ({ id: o.id, label: o.label })),
      },
    ],
  });
}

function applyParams(poll, body, config) {
  const title = String(body.title ?? poll.title ?? '').trim();
  if (!title) fail(400, 'title required', 'INVALID_CHOICES');
  const pollType = String(body.pollType ?? poll.pollType ?? '');
  if (pollType !== 'plurality' && pollType !== 'ranked_irv') {
    fail(400, 'pollType must be plurality or ranked_irv', 'INVALID_CHOICES');
  }
  if (body.privacyMode && body.privacyMode !== 'public_weighted') {
    fail(400, 'phase 1 privacyMode is public_weighted', 'INVALID_CHOICES');
  }
  let weightSource;
  try {
    weightSource = normalizeWeightSource(body.weightSource ?? poll.weightSource);
  } catch (err) {
    fail(400, err.message, 'INVALID_CHOICES');
  }
  if (body.snapshotBlock != null && body.snapshotBlock !== '') {
    if (weightSource !== WEIGHT_VOTES) fail(400, 'snapshotBlock is only used for erc20_votes', 'INVALID_CHOICES');
    poll.requestedSnapshotBlock = intField(body.snapshotBlock, 'snapshotBlock');
  }
  const rawSnapshotTime = body.snapshotTime === undefined ? poll.snapshotTime : body.snapshotTime;
  const snapshotTime =
    rawSnapshotTime == null || rawSnapshotTime === '' ? null : intField(rawSnapshotTime, 'snapshotTime');
  if (poll.snapshotResolvedAt && snapshotTime !== poll.snapshotTime) {
    fail(409, 'the snapshot was already taken; its time cannot change', 'POLL_NOT_OPEN');
  }
  if (snapshotTime != null) {
    if (weightSource !== WEIGHT_VOTES) fail(400, 'snapshotTime is only used for erc20_votes', 'INVALID_CHOICES');
    if (body.snapshotBlock != null && body.snapshotBlock !== '' && poll.snapshotTime == null) {
      fail(400, 'choose a snapshot time or a snapshot block, not both', 'INVALID_CHOICES');
    }
  }
  const token = config.votingToken;
  if (!token?.configured || !isAddress(String(token.address || ''))) {
    fail(503, 'token polls are disabled until VOTING_TOKEN_ADDRESS is a valid address', 'POLLS_DISABLED');
  }
  if (!tokenChainAllowed(token.chainId, { production: Boolean(config.production) })) {
    fail(503, 'token polls read Ethereum mainnet (chain id 1) only', 'POLLS_DISABLED');
  }
  const startTime = intField(body.startTime ?? poll.startTime, 'startTime');
  const cutoffTime = intField(body.cutoffTime ?? poll.cutoffTime, 'cutoffTime');
  if (startTime >= cutoffTime) fail(400, 'startTime must be before cutoffTime', 'INVALID_CHOICES');
  if (snapshotTime != null && startTime <= snapshotTime) {
    fail(400, 'voting must start after the snapshot time', 'INVALID_CHOICES');
  }
  const maxOptions = Number(config.pollMaxOptions || MAX_OPTIONS_DEFAULT);
  const options = body.options ? normalizeOptions(body.options, maxOptions) : poll.options;
  if (!options || options.length < 3) fail(400, 'a poll needs at least 2 options', 'INVALID_CHOICES');
  // A label only. A token poll has no roll, so the jurisdiction is optional.
  const jurisdictionId = String(body.jurisdictionId ?? poll.jurisdictionId ?? '').trim() || null;
  const minBallotWeight = decimalString(
    body.minBallotWeight ?? poll.minBallotWeight ?? '1',
    'minBallotWeight',
    { allowZero: false },
  );
  poll.title = title;
  poll.summary = normalizeBlurb(
    body.summary === undefined ? poll.summary : body.summary,
    'summary',
    SUMMARY_MAX,
  );
  poll.body = normalizeBlurb(body.body === undefined ? poll.body : body.body, 'body', BODY_MAX);
  poll.tags = body.tags === undefined && Array.isArray(poll.tags) ? poll.tags : normalizeTags(body.tags);
  poll.discussionUrl =
    body.discussionUrl === undefined && poll.discussionUrl !== undefined
      ? poll.discussionUrl
      : normalizeDiscussion(body.discussionUrl);
  poll.pollType = pollType;
  poll.weighting = normalizeWeighting(body.weighting === undefined ? poll.weighting : body.weighting);
  poll.decisionRule = pollType === 'ranked_irv' ? 'ranked_irv' : 'simple_majority';
  poll.token = getAddress(token.address);
  poll.tokenChainId = token.chainId;
  poll.startTime = startTime;
  poll.cutoffTime = cutoffTime;
  poll.options = options;
  poll.includeAbstain = true;
  poll.jurisdictionId = jurisdictionId;
  poll.quorum = body.quorum === undefined && poll.quorum !== undefined ? poll.quorum : normalizeQuorum(body.quorum);
  poll.passThresholdBps =
    body.passThresholdBps === undefined && poll.passThresholdBps !== undefined
      ? poll.passThresholdBps
      : normalizeThreshold(body.passThresholdBps);
  poll.minBallotWeight = minBallotWeight;
  poll.weightSource = weightSource;
  poll.snapshotTime = snapshotTime;
  poll.privacyMode = 'public_weighted';
  poll.ballotSpecHash = ballotSpecFor(poll);
  return poll;
}

async function probe(deps, poll) {
  let source;
  try {
    source = deps.tokenRegistry.get(poll.tokenChainId);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
  }
  const info = await source.probeToken(poll.token);
  poll.tokenSymbol = info.symbol;
  poll.decimals = info.decimals;
  poll.supplyAtCreate = dec(info.totalSupply);
  if (poll.weightSource === WEIGHT_VOTES) {
    let mode;
    try {
      mode = await source.clockMode(poll.token);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(400, 'token has no block-number vote checkpoints', 'TOKEN_UNSUPPORTED');
    }
    if (!String(mode).includes('mode=blocknumber')) {
      fail(400, 'token checkpoints must use Ethereum block numbers', 'TOKEN_UNSUPPORTED');
    }
    poll.clockMode = String(mode);
    poll.preflightWarnings = [
      'Undelegated balances have zero voting power until the holder delegates, including to themselves.',
      'Delegation is a transaction on the token. This node never sends it. Signing a ballot does not.',
      'Weight is fixed at a finalized Ethereum block. Later transfers do not change this poll.',
    ];
  } else {
    poll.preflightWarnings = info.warnings || [];
  }
  return { ...info, warnings: poll.preflightWarnings };
}

function clearSnapshot(poll) {
  poll.snapshotBlock = null;
  poll.snapshotBlockHash = null;
  poll.snapshotRoot = null;
  poll.snapshotScheme = null;
  poll.snapshotDepth = null;
  poll.snapshotLeafCount = 0;
  poll.snapshotLeaves = null;
}

async function syncSnapshot(deps, poll, { force }) {
  if (poll.weightSource === WEIGHT_VOTES && poll.snapshotTime != null && !poll.snapshotResolvedAt) {
    // Announced: the block is resolved from snapshotTime once it is finalized.
    clearSnapshot(poll);
    return;
  }
  if (poll.weightSource !== WEIGHT_VOTES) {
    poll.snapshotBlock = null;
    poll.snapshotBlockHash = null;
    poll.snapshotRoot = null;
    poll.snapshotScheme = null;
    poll.snapshotDepth = null;
    poll.snapshotLeafCount = 0;
    poll.snapshotLeaves = null;
    return;
  }
  const requested = poll.requestedSnapshotBlock == null ? null : Number(poll.requestedSnapshotBlock);
  if (!force && poll.snapshotRoot && requested != null && requested === Number(poll.snapshotBlock)) return;
  const source = sourceFor(deps, poll);
  const start = BigInt(deps.config.votingTokenStartBlock || '0');
  if (source.kind !== 'memory' && start <= 0n) {
    fail(503, 'Set VOTING_TOKEN_START_BLOCK to the token deployment block on Ethereum mainnet', 'POLLS_DISABLED');
  }
  const finalized = await source.finalizedBlock();
  if (!finalized) fail(409, 'finalized Ethereum block unavailable', 'CLOSE_NOT_FINAL');
  let blockNumber = BigInt(finalized.number);
  if (requested != null) {
    if (BigInt(requested) > blockNumber) fail(400, 'snapshot block is not finalized', 'CLOSE_NOT_FINAL');
    blockNumber = BigInt(requested);
  }
  const built = await buildVoteSnapshot(source, poll.token, {
    snapshotBlock: blockNumber,
    startBlock: start,
  });
  Object.assign(poll, built);
}

export async function createPoll(deps, actor, body) {
  if (!actor || actor.role !== 'platform_super_admin') {
    fail(403, 'only the platform super admin can create token polls', 'FORBIDDEN');
  }
  const store = deps.store;
  const poll = {
    id: randomUUID(),
    kind: 'token_poll',
    state: 'DRAFT',
    createdBy: actor.id,
    createdAt: new Date().toISOString(),
    pollParamsHash: null,
    pollDomain: null,
  };
  applyParams(poll, body || {}, deps.config);
  checkJurisdiction(store, poll);
  poll.pollDomain = pollDomainOf(store.nodeId(), poll.id);
  const info = await probe(deps, poll);
  await noteAdminAction(deps, poll, actor, 'create');
  await store.savePoll(poll);
  return { poll: presentPoll(poll, deps.config.nowFn(), { admin: true }), preflight: publicPreflight(info) };
}

function checkJurisdiction(store, poll) {
  if (poll.jurisdictionId != null && !store.getJurisdiction(poll.jurisdictionId)) {
    fail(400, 'unknown jurisdictionId', 'INVALID_CHOICES');
  }
}

function requireOwner(actor, verb) {
  if (!actor || actor.role !== 'platform_super_admin') {
    fail(403, `only the platform super admin can ${verb} token polls`, 'FORBIDDEN');
  }
}

function pollLog(deps, fields) {
  if (deps.config?.quiet) return;
  // One JSON line per admin action. Handles and ids only, never an email or an IP.
  console.info(`[zk-voting] ${JSON.stringify({ event: 'token_poll.admin', ...fields })}`);
}

/**
 * Record who did what on the poll row (shown on /admin to the site owner), in the
 * hash-chained site audit log, and as one structured log line.
 */
async function noteAdminAction(deps, poll, actor, action, detail = {}) {
  const now = deps.config.nowFn();
  const at = new Date(Number(now) * 1000).toISOString();
  const entry = {
    action,
    actorId: actor?.id ?? null,
    actorHandle: actor?.handle ?? (actor ? null : 'system'),
    at,
    ...detail,
  };
  poll.audit = [...(Array.isArray(poll.audit) ? poll.audit : []), entry];
  poll.updatedAt = at;
  pollLog(deps, { action, pollId: poll.id, actorId: entry.actorId, actorHandle: entry.actorHandle, at, ...detail });
  if (actor && deps.store?.data) {
    try {
      await appendSiteAudit(deps.store, {
        actor,
        action: `poll.${action}`,
        area: 'polls',
        path: `/api/polls/${poll.id}`,
        after: { pollId: poll.id, ...detail },
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      pollLog(deps, { action: 'audit_failed', pollId: poll.id, error: String(err?.message || err) });
    }
  }
  return entry;
}

function publicPreflight(info) {
  return {
    symbol: info.symbol,
    decimals: info.decimals,
    totalSupply: dec(info.totalSupply),
    warnings: info.warnings || [],
    nfp: true,
    binding: false,
  };
}

export async function updatePoll(deps, actor, id, body) {
  requireOwner(actor, 'edit');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const phase = pollPhase(poll, now);
  if (phase !== 'DRAFT' && phase !== 'SCHEDULED' && phase !== 'ANNOUNCED') {
    fail(409, 'poll params are frozen', 'POLL_NOT_OPEN');
  }
  const input = body || {};
  const { token: _ignoredToken, tokenChainId: _ignoredChain, ...editable } = input;
  applyParams(poll, { ...poll, ...editable, options: input.options || poll.options }, deps.config);
  checkJurisdiction(deps.store, poll);
  await probe(deps, poll);
  if (phase === 'SCHEDULED' || phase === 'ANNOUNCED') {
    await syncSnapshot(deps, poll, { force: false });
    poll.pollParamsHash = hashCanonical(canonicalPollParams(poll));
    if (pollPhase(poll, now) === 'ANNOUNCED') poll.announcedParamsHash = poll.pollParamsHash;
    if (poll.weightSource !== WEIGHT_VOTES) await postL2(deps, 'poll_params', paramsTx(poll));
  }
  await noteAdminAction(deps, poll, actor, 'edit', { state: phase });
  await deps.store.savePoll(poll);
  return presentPoll(poll, now, { admin: true });
}

function paramsTx(poll) {
  return {
    pollId: poll.id,
    pollParamsHash: poll.pollParamsHash,
    token: poll.token,
    tokenChainId: poll.tokenChainId,
    startTime: poll.startTime,
    cutoffTime: poll.cutoffTime,
  };
}

/**
 * Schedule a draft. A start time in the past is refused unless the caller sends
 * startNow: true, which moves the start to now (no silent backdating).
 * erc20_votes with a future snapshotTime becomes ANNOUNCED: pollParamsHash commits
 * snapshotTime with no block, and is recomputed once the block is resolved.
 */
export async function schedulePoll(deps, actor, id, body = {}) {
  requireOwner(actor, 'schedule');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const phase = pollPhase(poll, now);
  if (phase !== 'DRAFT' && phase !== 'SCHEDULED' && phase !== 'ANNOUNCED') {
    fail(409, 'poll cannot be scheduled', 'POLL_NOT_OPEN');
  }
  applyParams(poll, poll, deps.config);
  if (Number(poll.cutoffTime) <= now) fail(409, 'the cutoff time is in the past', 'WINDOW_IN_PAST');
  const startNow = body?.startNow === true;
  if (Number(poll.startTime) <= now) {
    if (!startNow) {
      fail(409, 'the start time is in the past. Pick a later start, or confirm startNow to open voting now', 'START_IN_PAST');
    }
    if (poll.snapshotTime != null && !poll.snapshotResolvedAt && now <= Number(poll.snapshotTime)) {
      fail(409, 'voting cannot start before the snapshot time', 'START_IN_PAST');
    }
    poll.startTime = now;
  }
  await probe(deps, poll);
  await syncSnapshot(deps, poll, { force: poll.requestedSnapshotBlock == null || !poll.snapshotRoot });
  poll.pollParamsHash = hashCanonical(canonicalPollParams(poll));
  poll.state = 'SCHEDULED';
  const announced = pollPhase(poll, now) === 'ANNOUNCED';
  if (announced) {
    poll.announcedParamsHash = poll.pollParamsHash;
    poll.announcedAt = now;
  }
  await noteAdminAction(deps, poll, actor, phase === 'DRAFT' ? 'schedule' : 'reschedule', {
    startTime: poll.startTime,
    cutoffTime: poll.cutoffTime,
    ...(poll.snapshotTime != null ? { snapshotTime: poll.snapshotTime } : {}),
    ...(startNow ? { startNow: true } : {}),
  });
  await deps.store.savePoll(poll);
  const l2 = poll.weightSource === WEIGHT_VOTES ? null : await postL2(deps, 'poll_params', paramsTx(poll));
  poll.l2ParamsTx = l2?.tx?.hash || l2?.hash || null;
  await deps.store.savePoll(poll);
  if (announced && now >= Number(poll.snapshotTime)) await resolveAnnouncedSnapshot(deps, poll);
  return presentPoll(poll, now, { admin: true });
}

/**
 * Resolve an announced snapshot: the last block with timestamp <= snapshotTime,
 * once a finalized block is past that time. Returns true when the block was fixed.
 */
const resolving = new Set();

export async function resolveAnnouncedSnapshot(deps, poll) {
  if (resolving.has(poll.id)) return false;
  resolving.add(poll.id);
  try {
    return await resolveOnce(deps, poll);
  } finally {
    resolving.delete(poll.id);
  }
}

async function resolveOnce(deps, poll) {
  const now = deps.config.nowFn();
  if (pollPhase(poll, now) !== 'ANNOUNCED' || now < Number(poll.snapshotTime)) return false;
  const source = sourceFor(deps, poll);
  const finalized = await source.finalizedBlock();
  if (!finalized || BigInt(finalized.timestamp) <= BigInt(poll.snapshotTime)) return false;
  const block = await source.blockBeforeTimestamp(BigInt(poll.snapshotTime) + 1n);
  if (!block || BigInt(block.number) > BigInt(finalized.number)) return false;
  poll.requestedSnapshotBlock = Number(block.number);
  poll.snapshotResolvedAt = now;
  try {
    await syncSnapshot(deps, poll, { force: true });
  } catch (err) {
    poll.snapshotResolvedAt = null;
    poll.requestedSnapshotBlock = null;
    clearSnapshot(poll);
    throw err;
  }
  poll.pollParamsHash = hashCanonical(canonicalPollParams(poll));
  await noteAdminAction(deps, poll, null, 'snapshot_resolved', {
    snapshotTime: poll.snapshotTime,
    snapshotBlock: poll.snapshotBlock,
    announcedParamsHash: poll.announcedParamsHash || null,
    pollParamsHash: poll.pollParamsHash,
  });
  await deps.store.savePoll(poll);
  return true;
}

const resolveState = { running: null, lastTry: new Map() };
const RESOLVE_RETRY_SECONDS = 30;

/**
 * Background pass over announced polls whose snapshot time has passed. Safe to call
 * on every read: one pass at a time, each poll retried at most every 30 seconds,
 * and only on the active writer.
 */
export function resolveDueSnapshots(deps) {
  if (deps.config?.writerActive === false) return Promise.resolve(0);
  if (resolveState.running) return resolveState.running;
  const now = deps.config.nowFn();
  const due = deps.store
    .listPolls()
    .filter((poll) => !poll.is_deleted && pollPhase(poll, now) === 'ANNOUNCED' && now >= Number(poll.snapshotTime))
    .filter((poll) => {
      const last = resolveState.lastTry.get(poll.id);
      return last == null || now - last >= RESOLVE_RETRY_SECONDS || now < last;
    });
  if (!due.length) return Promise.resolve(0);
  resolveState.running = (async () => {
    let fixed = 0;
    for (const poll of due) {
      resolveState.lastTry.set(poll.id, now);
      try {
        if (await resolveAnnouncedSnapshot(deps, poll)) fixed += 1;
      } catch (err) {
        pollLog(deps, { action: 'snapshot_resolve_failed', pollId: poll.id, error: String(err?.message || err) });
      }
    }
    return fixed;
  })().finally(() => {
    resolveState.running = null;
  });
  return resolveState.running;
}

const REASON_MIN = 3;
const REASON_MAX = 500;

function reasonField(raw, field = 'reason') {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (text.length < REASON_MIN) fail(400, `${field} is required: say publicly why`, 'REASON_REQUIRED');
  if (text.length > REASON_MAX) fail(400, `${field} is too long`, 'INVALID_CHOICES');
  return text;
}

/** Delete a draft. A draft was never public, so nothing else needs a record. */
export async function deleteDraftPoll(deps, actor, id) {
  requireOwner(actor, 'delete');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  if (pollPhase(poll, deps.config.nowFn()) !== 'DRAFT') {
    fail(409, 'only a draft can be deleted. Cancel a scheduled or open poll instead', 'POLL_NOT_DRAFT');
  }
  await noteAdminAction(deps, poll, actor, 'delete_draft', { title: poll.title });
  await deps.store.deletePoll(poll.id);
  return { ok: true, nfp: true, deleted: poll.id };
}

/**
 * Cancel an announced, scheduled or open poll. The reason is public. Ballots already
 * accepted are kept as evidence and are never tallied.
 */
export async function cancelPoll(deps, actor, id, body = {}) {
  requireOwner(actor, 'cancel');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const phase = pollPhase(poll, now);
  if (phase !== 'ANNOUNCED' && phase !== 'SCHEDULED' && phase !== 'OPEN') {
    fail(409, 'only an announced, scheduled or open poll can be cancelled', 'POLL_NOT_OPEN');
  }
  const reason = reasonField(body?.reason);
  poll.state = 'CANCELLED';
  poll.cancelReason = reason;
  poll.cancelledAt = now;
  poll.cancelledBy = actor.id;
  poll.cancelledFromPhase = phase;
  const ballots = deps.store.listPollBallots(poll.id).length;
  await noteAdminAction(deps, poll, actor, 'cancel', { fromState: phase, reason, ballotsKept: ballots });
  await deps.store.savePoll(poll);
  if (poll.weightSource !== WEIGHT_VOTES) {
    await postL2(deps, 'poll_status', { pollId: poll.id, status: 'CANCELLED', fromState: phase, reason, at: now });
  }
  return presentPoll(poll, now, { admin: true });
}

/** Archive hides a finished poll from the default list. It stays reachable by id. */
export async function archivePoll(deps, actor, id, body = {}) {
  requireOwner(actor, 'archive');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const phase = pollPhase(poll, now);
  if (phase !== 'TALLIED' && phase !== 'CANCELLED') {
    fail(409, 'only a tallied or cancelled poll can be archived', 'POLL_NOT_OPEN');
  }
  const archived = body?.archived !== false;
  if (Boolean(poll.archived) === archived) return presentPoll(poll, now, { admin: true });
  poll.archived = archived;
  poll.archivedAt = archived ? now : null;
  await noteAdminAction(deps, poll, actor, archived ? 'archive' : 'unarchive');
  await deps.store.savePoll(poll);
  if (poll.weightSource !== WEIGHT_VOTES) {
    await postL2(deps, 'poll_status', { pollId: poll.id, status: archived ? 'ARCHIVED' : 'UNARCHIVED', at: now });
  }
  return presentPoll(poll, now, { admin: true });
}

/**
 * Publish a correction notice for a tallied poll. The stored result is not edited:
 * the notice names the resultHash it supersedes and says why, in public.
 */
export async function correctPollResult(deps, actor, id, body = {}) {
  requireOwner(actor, 'correct');
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  if (pollPhase(poll, now) !== 'TALLIED' || !poll.resultHash) {
    fail(409, 'only a tallied poll can carry a correction notice', 'CLOSE_NOT_FINAL');
  }
  const reason = reasonField(body?.reason);
  const correctedOutcome = normalizeBlurb(body?.correctedOutcome, 'correctedOutcome', 2000);
  const replacement = body?.replacementResultHash == null || body.replacementResultHash === ''
    ? null
    : String(body.replacementResultHash).trim().toLowerCase();
  if (replacement != null && !/^0x[0-9a-f]{64}$/.test(replacement)) {
    fail(400, 'replacementResultHash must be a 32-byte hex hash', 'INVALID_CHOICES');
  }
  const previous = Array.isArray(poll.corrections) ? poll.corrections : [];
  // Each notice supersedes the newest published hash: the tally, or the last replacement.
  const supersedes = previous.reduce((hash, row) => row.replacementResultHash || hash, poll.resultHash);
  const at = new Date(Number(now) * 1000).toISOString();
  const notice = {
    pollId: poll.id,
    supersedes,
    replacementResultHash: replacement,
    reason,
    correctedOutcome,
    at,
  };
  const row = { id: randomUUID(), ...notice, noticeHash: hashCanonical(notice), by: actor.id };
  poll.corrections = [...previous, row];
  await noteAdminAction(deps, poll, actor, 'correction', { supersedes, noticeHash: row.noticeHash, reason });
  await deps.store.savePoll(poll);
  if (poll.weightSource !== WEIGHT_VOTES) {
    await postL2(deps, 'poll_correction', {
      pollId: poll.id,
      supersedes,
      replacementResultHash: replacement,
      noticeHash: row.noticeHash,
      reason,
    });
  }
  return presentPoll(poll, now, { admin: true });
}

/** Per process. Two Node processes can hand out the same sequence. postedAt still orders a later clock. */
function nextPollParamsSequence(explorer) {
  let max = Number(explorer?.pollParamsSequence) || 0;
  const txs = explorer?.chain?.txs && typeof explorer.chain.txs === 'object' ? Object.values(explorer.chain.txs) : [];
  for (const tx of txs) {
    if (String(tx?.type || '').toLowerCase() !== 'poll_params') continue;
    const n = Number(tx.payload?.sequence);
    if (Number.isFinite(n) && n > max) max = n;
  }
  const orders = explorer?.chain?.sourceOrder;
  if (orders && typeof orders === 'object') {
    for (const order of Object.values(orders)) {
      const n = Number(order?.sequence);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  const next = max + 1;
  if (explorer) explorer.pollParamsSequence = next;
  return next;
}

async function postL2(deps, type, payload) {
  if (!deps.explorer?.append) return null;
  if (type === 'poll_vote' && deps.explorer.recordPollVote) {
    return deps.explorer.recordPollVote(payload, deps.config.nowFn(), deps.config.disclosureIntervalSeconds);
  }
  let body = payload;
  if (type === 'poll_params' && payload && typeof payload === 'object') {
    const postedAt = Number(deps.config?.nowFn?.());
    body = {
      ...payload,
      sequence: nextPollParamsSequence(deps.explorer),
      ...(Number.isFinite(postedAt) ? { postedAt } : {}),
    };
  }
  return deps.explorer.append(type, body, { timestamp: deps.config.nowFn() });
}

function compactResult(result, poll) {
  if (!result) return null;
  return {
    official: true,
    outcome: result.outcome,
    winner: result.winner ?? null,
    leader: result.leader ?? null,
    counts: result.counts,
    grossCounts: result.grossCounts ?? null,
    weighting: result.weighting || pollWeighting(poll),
    decisionRule: result.decisionRule || pollDecisionRule(poll),
    participation: result.participation,
    turnoutBps: result.turnoutBps,
  };
}

function attachResult(deps, poll, view, { full }) {
  if (view.state !== 'TALLIED') return view;
  const stored = deps.store.getPollResult(poll.id);
  if (!stored) return view;
  return { ...view, result: full ? presentResult(stored, poll) : compactResult(stored, poll) };
}

/** Drafts are private to the site owner. Everyone else gets 404, as if it did not exist. */
export function canSeePoll(poll, viewer, now) {
  if (!poll) return false;
  return pollPhase(poll, now) !== 'DRAFT' || isSuperAdmin(viewer);
}

/**
 * archived: omitted hides archived polls; "only" lists just those; "all" lists both.
 */
export function listPolls(deps, viewer = null, { archived } = {}) {
  const now = deps.config.nowFn();
  const admin = isSuperAdmin(viewer);
  const mode = archived === 'only' || archived === '1' || archived === 'true' ? 'only' : archived === 'all' ? 'all' : 'hide';
  return deps.store
    .listPolls()
    .filter((poll) => canSeePoll(poll, viewer, now))
    .filter((poll) => (mode === 'all' ? true : mode === 'only' ? poll.archived === true : poll.archived !== true))
    .map((poll) => attachResult(deps, poll, presentPoll(poll, now, { admin }), { full: false }))
    .sort((a, b) => Number(b.startTime) - Number(a.startTime) || String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function getPollView(deps, id, viewer = null) {
  const poll = deps.store.getPoll(id);
  const now = deps.config.nowFn();
  if (!canSeePoll(poll, viewer, now)) fail(404, 'poll not found', 'NOT_FOUND');
  return attachResult(deps, poll, presentPoll(poll, now, { admin: isSuperAdmin(viewer) }), { full: true });
}

function sourceFor(deps, poll) {
  try {
    return deps.tokenRegistry.get(poll.tokenChainId);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
  }
}

export async function weightView(deps, id, address) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  if (!isAddress(String(address || ''))) fail(400, 'address required', 'INVALID_CHOICES');
  const voter = getAddress(address);
  const now = deps.config.nowFn();
  const phase = pollPhase(poll, now);
  const ballot = deps.store.getPollBallot(poll.id, voter);
  const disclosed = ballot
    ? isDisclosed(ballot.acceptedAt, now, deps.config.disclosureIntervalSeconds)
    : false;
  let current = null;
  let votingPower = null;
  let delegate = null;
  if (poll.weightSource === WEIGHT_VOTES && poll.snapshotBlock != null) {
    try {
      const source = sourceFor(deps, poll);
      const power = await source.getPastVotes(poll.token, voter, poll.snapshotBlock);
      const balance = await source.balanceAt(poll.token, voter, poll.snapshotBlock);
      delegate = await source.delegatesAt(poll.token, voter, poll.snapshotBlock);
      votingPower = dec(power);
      current = dec(balance);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
    }
  } else if (phase === 'ANNOUNCED') {
    // Before the snapshot: show the balance and today's delegate so a holder can fix it in time.
    try {
      const source = sourceFor(deps, poll);
      const latest = await source.latestBlock();
      current = dec(await source.balanceAt(poll.token, voter, latest.number));
      delegate = await source.delegatesAt(poll.token, voter, latest.number);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
    }
  } else if (phase === 'OPEN' || phase === 'SCHEDULED' || phase === 'DRAFT') {
    try {
      const source = sourceFor(deps, poll);
      const latest = await source.latestBlock();
      current = dec(await source.balanceAt(poll.token, voter, latest.number));
    } catch (err) {
      if (err instanceof HttpError) throw err;
      fail(503, 'token RPC unavailable', 'RPC_UNAVAILABLE');
    }
  }
  const votesMode = poll.weightSource === WEIGHT_VOTES;
  const gross = votesMode ? votingPower : current;
  const counted =
    gross == null ? null : dec(pollWeighting(poll) === 'quadratic' ? quadraticVotes(gross, poll.decimals || 0) : gross);
  return {
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    pollId: poll.id,
    address: voter,
    state: phase,
    weightSource: poll.weightSource || 'balance_hold',
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    currentBalance: current,
    votingPower,
    countedWeight: counted,
    delegate,
    snapshotBlock: poll.snapshotBlock ?? null,
    snapshotRoot: poll.snapshotRoot ?? null,
    snapshotTime: poll.snapshotTime ?? null,
    voted: Boolean(ballot),
    provisionalWeight: ballot ? ballot.provisionalWeight : null,
    finalWeight: phase === 'TALLIED' && ballot ? ballot.finalWeight : null,
    status: ballot ? ballot.status : null,
    disclosed,
    choices: disclosed && ballot ? ballot.choices : null,
    reduced:
      !votesMode &&
      phase === 'TALLIED' &&
      ballot &&
      ballot.finalWeight != null &&
      BigInt(ballot.finalWeight) < BigInt(ballot.provisionalWeight),
    note: votesMode
      ? 'Voting power is getPastVotes at the snapshot block, including tokens delegated to this address. A balance that was never delegated is zero. Later delegation does not change this poll.'
      : 'Final weight is the lowest end-of-block balance from the vote block through close. Tokens added later do not increase it.',
  };
}

function choiceIndexesFrom(poll, choices) {
  if (!Array.isArray(choices) || !choices.length) fail(400, 'choices required', 'INVALID_CHOICES');
  const indexes = choices.map((choice) => {
    if (typeof choice === 'number' || (typeof choice === 'string' && /^\d+$/.test(choice))) {
      const n = Number(choice);
      if (!Number.isInteger(n) || n < 0 || n >= poll.options.length) {
        fail(400, 'choice index out of range', 'INVALID_CHOICES');
      }
      return n;
    }
    const id = String(choice);
    const index = poll.options.findIndex((o) => o.id === id);
    if (index < 0) fail(400, `unknown option ${id}`, 'INVALID_CHOICES');
    return index;
  });
  const unique = new Set(indexes);
  if (unique.size !== indexes.length) fail(400, 'choices must not repeat', 'INVALID_CHOICES');
  if (poll.pollType === 'plurality' && indexes.length !== 1) {
    fail(400, 'plurality accepts one choice', 'INVALID_CHOICES');
  }
  if (poll.pollType === 'ranked_irv' && indexes.length > poll.options.length) {
    fail(400, 'too many ranks', 'INVALID_CHOICES');
  }
  return indexes;
}

export function typedDataFor(deps, id, address, choices, issuedAt) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  if (!poll.pollDomain || !poll.ballotSpecHash) fail(409, 'poll is not scheduled', 'POLL_NOT_OPEN');
  if (poll.weightSource === WEIGHT_VOTES && !poll.snapshotRoot) fail(409, 'the snapshot is not taken yet', 'POLL_NOT_OPEN');
  if (!isAddress(String(address || ''))) fail(400, 'address required', 'INVALID_CHOICES');
  const voter = getAddress(address);
  const indexes = choiceIndexesFrom(poll, choices);
  const at = issuedAt == null ? deps.config.nowFn() : intField(issuedAt, 'issuedAt');
  const typed = tokenPollTypedData({
    tokenChainId: poll.tokenChainId,
    pollDomain: poll.pollDomain,
    token: poll.token,
    voter,
    choiceIndexes: indexes,
    ballotSpecHash: poll.ballotSpecHash,
    issuedAt: at,
    weightSource: poll.weightSource,
    snapshotRoot: poll.snapshotRoot,
  });
  return {
    nfp: true,
    binding: false,
    typedData: {
      domain: typed.domain,
      types: typed.types,
      primaryType: typed.primaryType,
      message: {
        ...typed.message,
        zkVotingChainId: typed.message.zkVotingChainId.toString(),
        issuedAt: typed.message.issuedAt.toString(),
      },
    },
    choiceIndexes: indexes,
    issuedAt: at,
    // The EIP-712 hash the Node checks. A Safe (ERC-1271) signs over this
    // digest; a hardware wallet in blind-signing mode shows the two parts.
    digest: hashTypedData(typed),
    domainHash: hashDomain({ domain: typed.domain, types: { EIP712Domain: getTypesForEIP712Domain({ domain: typed.domain }) } }),
    messageHash: hashStruct({ data: typed.message, primaryType: typed.primaryType, types: typed.types }),
  };
}

export async function castBallot(deps, rawBody) {
  const body = relayTokenPollBallot(rawBody);
  const poll = deps.store.getPoll(body.pollId || rawBody.pollId);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  if (pollPhase(poll, now) !== 'OPEN') fail(409, 'poll is not open', 'POLL_NOT_OPEN');
  if (!isAddress(String(body.voter || ''))) fail(400, 'voter address required', 'BAD_SIGNATURE');
  const voter = getAddress(body.voter);
  if (deps.store.getPollBallot(poll.id, voter)) fail(409, 'address already voted', 'ALREADY_VOTED');
  const issuedAt = intField(body.issuedAt, 'issuedAt');
  if (issuedAt < poll.startTime || issuedAt >= poll.cutoffTime) fail(409, 'ballot is outside the window', 'POLL_NOT_OPEN');
  if (now < poll.startTime || now >= poll.cutoffTime) fail(409, 'poll is not open', 'POLL_NOT_OPEN');
  const indexes = choiceIndexesFrom(poll, body.choices);
  const sig = String(body.sig || body.signature || '');
  if (!sig.startsWith('0x')) fail(400, 'signature required', 'BAD_SIGNATURE');
  const votesMode = poll.weightSource === WEIGHT_VOTES;
  const typed = tokenPollTypedData({
    tokenChainId: poll.tokenChainId,
    pollDomain: poll.pollDomain,
    token: poll.token,
    voter,
    choiceIndexes: indexes,
    ballotSpecHash: poll.ballotSpecHash,
    issuedAt,
    weightSource: poll.weightSource,
    snapshotRoot: poll.snapshotRoot,
  });
  const source = sourceFor(deps, poll);
  let sigKind = null;
  try {
    const ok = await verifyTypedData({ address: voter, ...typed, signature: sig });
    if (ok) sigKind = 'eoa';
  } catch {
    sigKind = null;
  }
  if (!sigKind) {
    const digest = hashTypedData(typed);
    const magic = await source.isValidSignature(voter, digest, sig);
    if (magic) sigKind = 'erc1271';
  }
  if (!sigKind) fail(400, 'signature does not match the holding address', 'BAD_SIGNATURE');
  const floor = BigInt(poll.minBallotWeight || '1');
  let provisional;
  let voteBlock;
  let voteBlockHash;
  let snapshotProof = null;
  if (votesMode) {
    if (!poll.snapshotRoot || poll.snapshotBlock == null) fail(409, 'poll snapshot is missing', 'POLL_NOT_OPEN');
    const snap = await source.getBlock(poll.snapshotBlock);
    if (snap.hash !== poll.snapshotBlockHash) fail(409, 'snapshot block hash changed', 'SNAPSHOT_REORG');
    provisional = await source.getPastVotes(poll.token, voter, poll.snapshotBlock);
    if (provisional === 0n || provisional < floor) {
      fail(400, 'no delegated voting power at the snapshot', 'NO_POWER');
    }
    snapshotProof = proofForAddress(poll.snapshotLeaves || [], voter);
    if (!snapshotProof || BigInt(snapshotProof.weight) !== provisional || !verifySnapshotProof(snapshotProof)) {
      fail(409, 'snapshot proof does not match the token checkpoint', 'SNAPSHOT_MISMATCH');
    }
    voteBlock = Number(poll.snapshotBlock);
    voteBlockHash = poll.snapshotBlockHash;
  } else {
    const latest = await source.latestBlock();
    provisional = await source.balanceAt(poll.token, voter, latest.number);
    if (provisional === 0n || provisional < floor) fail(400, 'zero balance cannot vote', 'NO_BALANCE');
    voteBlock = Number(latest.number);
    voteBlockHash = latest.hash;
  }
  const digest = hashTypedData(typed);
  const acceptedAt = now;
  const ballot = {
    pollId: poll.id,
    voter,
    choices: indexes.map((i) => poll.options[i].id),
    choiceIndexes: indexes,
    sig,
    sigKind,
    ballotDigest: digest,
    voteBlock,
    voteBlockHash,
    weightSource: votesMode ? WEIGHT_VOTES : 'balance_hold',
    snapshotRoot: votesMode ? poll.snapshotRoot : null,
    snapshotProof,
    provisionalWeight: dec(provisional),
    finalWeight: null,
    minBlock: null,
    touchedBlocks: null,
    closeBalance: null,
    consistent: null,
    status: 'pending',
    acceptedAt,
    disclosureHour: hourBucket(acceptedAt, deps.config.disclosureIntervalSeconds),
    issuedAt,
    l2TxHash: null,
  };
  if (Object.prototype.hasOwnProperty.call(ballot, 'userId')) delete ballot.userId;
  await deps.store.insertPollBallot(ballot);
  const l2 = votesMode
    ? null
    : await postL2(deps, 'poll_vote', {
    pollId: poll.id,
    voter,
    voteBlock: ballot.voteBlock,
    provisionalWeight: ballot.provisionalWeight,
    choicesHash: choicesHashOf(indexes),
    ballotDigest: digest,
  });
  ballot.l2TxHash = l2?.tx?.hash || l2?.hash || null;
  await deps.store.savePollBallot(ballot);
  return {
    ok: true,
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    receipt: buildPollReceipt(ballot),
  };
}

export function disclosedBallots(deps, id) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const interval = deps.config.disclosureIntervalSeconds;
  const rows = deps.store.listPollBallots(poll.id).filter((ballot) =>
    isDisclosed(ballot.acceptedAt, now, interval),
  );
  return {
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    pollId: poll.id,
    ballots: rows.map(publicBallot),
  };
}

function publicBallot(ballot) {
  return {
    pollId: ballot.pollId,
    voter: ballot.voter,
    choices: ballot.choices,
    choiceIndexes: ballot.choiceIndexes,
    sig: ballot.sig,
    sigKind: ballot.sigKind,
    ballotDigest: ballot.ballotDigest,
    voteBlock: ballot.voteBlock,
    voteBlockHash: ballot.voteBlockHash,
    provisionalWeight: ballot.provisionalWeight,
    finalWeight: ballot.finalWeight,
    minBlock: ballot.minBlock,
    touchedBlocks: ballot.touchedBlocks,
    status: ballot.status,
    acceptedAt: ballot.acceptedAt,
    disclosureHour: ballot.disclosureHour,
    issuedAt: ballot.issuedAt,
    weightSource: ballot.weightSource || null,
    snapshotRoot: ballot.snapshotRoot || null,
    snapshotProof: ballot.snapshotProof || null,
  };
}

export function canTally(user, poll, store) {
  if (!user) return false;
  if (user.role === 'platform_super_admin' || user.role === 'platform_admin') return true;
  if (user.role === 'tally_operator') return true;
  return store.userHasJurisdictionRole(user, ['tally_operator'], poll.jurisdictionId);
}

/** Run `fn` over `items` with at most `limit` calls in flight. Keeps input order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const width = Math.max(1, Math.min(Number(limit) || 1, items.length || 1));
  async function worker() {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: width }, worker));
  return out;
}

export const EXCLUDED_STATUS = 'excluded_checkpoint_mismatch';
const EXCLUSION_REASON_MAX = 500;

/** Explicit operator exclusions: [{ voter, reason }]. Anything else is refused. */
export function normalizeExclusions(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) fail(400, 'exclude must be a list of { voter, reason }', 'INVALID_CHOICES');
  const seen = new Set();
  return raw.map((row) => {
    const voter = String(row?.voter || '');
    if (!isAddress(voter)) fail(400, 'exclude[].voter must be an address', 'INVALID_CHOICES');
    const reason = String(row?.reason || '').trim();
    if (!reason) fail(400, 'every exclusion needs a written reason; it is published with the result', 'INVALID_CHOICES');
    if (reason.length > EXCLUSION_REASON_MAX) fail(400, 'exclusion reason is too long', 'INVALID_CHOICES');
    const key = voter.toLowerCase();
    if (seen.has(key)) fail(400, 'exclude lists an address twice', 'INVALID_CHOICES');
    seen.add(key);
    return { voter: getAddress(voter), reason };
  });
}

function progress(opts, phase, processed, total) {
  if (typeof opts.onProgress === 'function') opts.onProgress({ phase, processed, total });
}

async function closeBlockFor(source, poll) {
  const close = await source.blockBeforeTimestamp(poll.cutoffTime);
  if (!close) fail(409, 'close block is not available', 'CLOSE_NOT_FINAL');
  const finalized = await source.finalizedBlock();
  if (!finalized || BigInt(finalized.number) < BigInt(close.number)) {
    fail(409, 'close block is not finalized', 'CLOSE_NOT_FINAL');
  }
  return close;
}

async function tallySnapshot(deps, actor, poll, ballots, source, now, opts) {
  if (!poll.snapshotRoot || poll.snapshotBlock == null) fail(409, 'poll snapshot is missing', 'POLL_NOT_OPEN');
  progress(opts, 'close_block', 0, ballots.length);
  const snap = await source.getBlock(poll.snapshotBlock);
  if (snap.hash !== poll.snapshotBlockHash) fail(409, 'snapshot block hash changed', 'SNAPSHOT_REORG');
  const close = await closeBlockFor(source, poll);
  const rebuilt = snapshotRootOf(poll.snapshotLeaves || []);
  if (rebuilt !== poll.snapshotRoot) fail(409, 'stored snapshot leaves do not match the root', 'SNAPSHOT_MISMATCH');
  poll.state = 'TALLYING';
  poll.closeBlock = Number(close.number);
  poll.closeBlockHash = close.hash;
  progress(opts, 'supply', 0, ballots.length);
  const supply = await source.totalSupplyAt(poll.token, poll.snapshotBlock);
  poll.totalSupplyAtClose = dec(supply);
  poll.supplyReference = 'snapshot';
  const floor = BigInt(poll.minBallotWeight || '1');
  const exclude = new Map((opts.exclude || []).map((row) => [row.voter.toLowerCase(), row]));
  // Replay every checkpoint before deciding anything, so the operator sees every
  // mismatch at once instead of the first one.
  let done = 0;
  progress(opts, 'weights', 0, ballots.length);
  const replays = await mapLimit(ballots, opts.concurrency, async (ballot) => {
    const power = await source.getPastVotes(poll.token, ballot.voter, poll.snapshotBlock);
    done += 1;
    progress(opts, 'weights', done, ballots.length);
    return power;
  });
  const mismatches = [];
  ballots.forEach((ballot, i) => {
    const power = replays[i];
    const proof = ballot.snapshotProof;
    const proofOk = Boolean(proof && verifySnapshotProof(proof) && proof.root === poll.snapshotRoot);
    const checkpointOk = power === BigInt(ballot.provisionalWeight);
    if (checkpointOk && proofOk) return;
    mismatches.push({
      voter: ballot.voter,
      expectedWeight: String(ballot.provisionalWeight),
      replayedWeight: dec(power),
      proofWeight: proof?.weight != null ? String(proof.weight) : null,
      proofOk,
      checkpointOk,
      voteBlock: Number(ballot.voteBlock),
    });
  });
  const unresolved = mismatches.filter((m) => !exclude.has(m.voter.toLowerCase()));
  if (unresolved.length) {
    throw new HttpError(
      409,
      `${unresolved.length} ballot(s) no longer match the snapshot checkpoint; nothing was counted`,
      {
        code: 'SNAPSHOT_MISMATCH',
        diagnostics: {
          kind: 'checkpoint_mismatch',
          snapshotBlock: Number(poll.snapshotBlock),
          rpc: opts.rpc || 'default',
          checked: ballots.length,
          mismatches,
        },
      },
    );
  }
  const exclusions = [];
  ballots.forEach((ballot, i) => {
    const power = replays[i];
    const mismatch = mismatches.find((m) => m.voter.toLowerCase() === ballot.voter.toLowerCase());
    ballot.minBlock = Number(poll.snapshotBlock);
    ballot.touchedBlocks = [];
    ballot.closeBalance = null;
    if (mismatch) {
      const decision = exclude.get(ballot.voter.toLowerCase());
      ballot.finalWeight = '0';
      ballot.consistent = false;
      ballot.status = EXCLUDED_STATUS;
      exclusions.push({
        voter: ballot.voter,
        expectedWeight: mismatch.expectedWeight,
        replayedWeight: mismatch.replayedWeight,
        proofOk: mismatch.proofOk,
        reason: decision.reason,
      });
      return;
    }
    ballot.finalWeight = dec(power);
    ballot.consistent = true;
    ballot.status = power < floor ? 'below_min_weight' : 'counted';
  });
  const counted = ballots
    .filter((b) => b.status === 'counted')
    .map((b) => ({ choices: b.choices, weight: BigInt(b.finalWeight) }));
  const math = evaluateWeightedPoll({
    pollType: poll.pollType,
    optionIds: poll.options.map((o) => o.id),
    ballots: counted,
    quorum: poll.quorum,
    passThresholdBps: poll.passThresholdBps,
    totalSupply: supply,
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    decimals: Number(poll.decimals || 0),
  });
  if (exclusions.length) math.flags = [...math.flags, 'BALLOTS_EXCLUDED'];
  progress(opts, 'commit', ballots.length, ballots.length);
  return finishTally(deps, actor, poll, ballots, math, 0n, now, { ...opts, exclusions });
}

async function finishTally(deps, actor, poll, ballots, math, withdrawnWeight, now, opts = {}) {
  const votesMode = poll.weightSource === WEIGHT_VOTES;
  const exclusions = opts.exclusions || [];
  const publicResult = publicPollTally({
    pollId: poll.id,
    closeBlock: poll.closeBlock,
    math,
    withdrawnWeight,
    ballotsRoot: ballotsRootOf(ballots),
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    snapshotRoot: votesMode ? poll.snapshotRoot : null,
    snapshotBlock: votesMode ? poll.snapshotBlock : null,
  });
  // An operator's exclusion is part of the hashed public result, never a silent drop.
  if (exclusions.length) publicResult.exclusions = exclusions;
  publicResult.resultHash = resultHashOf(publicResult);
  const stored = {
    ...publicResult,
    tallyAt: new Date(now * 1000).toISOString(),
    tallyBy: actor.id,
    tallyRpc: opts.rpc || 'default',
    ...(exclusions.length
      ? { exclusionDecision: { decidedBy: actor.id, decidedAt: new Date(now * 1000).toISOString() } }
      : {}),
    l1TxHash: null,
    l1Mirror: 'skipped',
    l1MirrorNote:
      poll.weightSource === WEIGHT_VOTES
        ? 'erc20_votes is checked against Ethereum mainnet. It is not anchored on L1.'
        : 'Token poll results are not anchored on L1; ZkVotingRollup certifies civic votes only.',
  };
  const live = deps.store.getPoll(poll.id);
  if (live && live !== poll) {
    const livePhase = pollPhase(live, now);
    if (livePhase === 'TALLIED') fail(409, 'poll was tallied by another job', 'ALREADY_TALLIED');
    if (livePhase !== 'CLOSED' && livePhase !== 'TALLYING') fail(409, 'poll changed during the tally', 'POLL_NOT_OPEN');
    if (live.tallyJob) poll.tallyJob = live.tallyJob;
  }
  poll.state = 'TALLIED';
  poll.resultHash = stored.resultHash;
  await deps.store.commitPollTally(poll, ballots, stored);
  if (poll.weightSource !== WEIGHT_VOTES) {
    await postL2(deps, 'poll_tally', {
      pollId: poll.id,
      closeBlock: stored.closeBlock,
      ballotsRoot: stored.ballotsRoot,
      resultHash: stored.resultHash,
      participation: stored.participation,
      outcome: stored.outcome,
    });
  }
  return stored;
}

/**
 * Count a closed poll. Works on copies of the poll and its ballots and writes
 * nothing until the final commit, so a failed or interrupted run can simply be
 * started again. Usually run by the tally job (src/pollTally.mjs).
 *
 * opts: { source, concurrency, onProgress({ phase, processed, total }), rpc, exclude }
 */
export async function tallyPoll(deps, actor, id, opts = {}) {
  const live = deps.store.getPoll(id);
  if (!live) fail(404, 'poll not found', 'NOT_FOUND');
  if (!actor?.system && !canTally(actor, live, deps.store)) fail(403, 'tally_operator required', 'FORBIDDEN');
  const now = deps.config.nowFn();
  const phase = pollPhase(live, now);
  if (phase === 'TALLIED') return presentResult(deps.store.getPollResult(live.id), live);
  if (phase !== 'CLOSED' && phase !== 'TALLYING') fail(409, 'poll is not closed', 'CLOSE_NOT_FINAL');
  const poll = structuredClone(live);
  const ballots = deps.store.listPollBallots(poll.id).map((ballot) => structuredClone(ballot));
  const source = opts.source || sourceFor(deps, poll);
  const run = { concurrency: 4, ...opts, exclude: opts.exclude || [] };
  if (poll.weightSource === WEIGHT_VOTES) {
    const stored = await tallySnapshot(deps, actor, poll, ballots, source, now, run);
    return presentResult(stored, poll);
  }
  if (run.exclude.length) fail(400, 'exclusions apply to erc20_votes checkpoint mismatches only', 'INVALID_CHOICES');
  progress(run, 'close_block', 0, ballots.length);
  const close = await closeBlockFor(source, poll);
  poll.state = 'TALLYING';
  poll.closeBlock = Number(close.number);
  poll.closeBlockHash = close.hash;
  progress(run, 'supply', 0, ballots.length);
  const supply = await source.totalSupplyAt(poll.token, close.number);
  poll.totalSupplyAtClose = dec(supply);
  const floor = BigInt(poll.minBallotWeight || '1');
  let withdrawnWeight = 0n;
  let drift = false;
  let done = 0;
  progress(run, 'weights', 0, ballots.length);
  const evidences = await mapLimit(ballots, run.concurrency, async (ballot) => {
    const voteBlock = await source.getBlock(ballot.voteBlock);
    const evidence = await finalWeight({
      source,
      token: poll.token,
      voter: ballot.voter,
      voteBlock: ballot.voteBlock,
      closeBlock: close.number,
    });
    done += 1;
    progress(run, 'weights', done, ballots.length);
    return { voteBlock, evidence };
  });
  ballots.forEach((ballot, i) => {
    const { voteBlock, evidence } = evidences[i];
    if (voteBlock.hash !== ballot.voteBlockHash) {
      ballot.voteBlockHash = voteBlock.hash;
      ballot.voteBlockReorg = true;
    }
    const fin = evidence.finalWeight;
    const prov = BigInt(ballot.provisionalWeight);
    ballot.finalWeight = dec(fin);
    ballot.minBlock = Number(evidence.minBlock);
    ballot.touchedBlocks = evidence.touchedBlocks.map((n) => Number(n));
    ballot.closeBalance = dec(evidence.closeBalance);
    ballot.consistent = evidence.consistent;
    if (!evidence.consistent) drift = true;
    if (fin < floor) {
      ballot.status = 'withdrawn_by_transfer';
      withdrawnWeight += prov;
    } else {
      ballot.status = 'counted';
      if (prov > fin) withdrawnWeight += prov - fin;
    }
  });
  const counted = ballots
    .filter((b) => b.status === 'counted')
    .map((b) => ({ choices: b.choices, weight: BigInt(b.finalWeight) }));
  const math = evaluateWeightedPoll({
    pollType: poll.pollType,
    optionIds: poll.options.map((o) => o.id),
    ballots: counted,
    quorum: poll.quorum,
    passThresholdBps: poll.passThresholdBps,
    totalSupply: supply,
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    decimals: Number(poll.decimals || 0),
  });
  if (drift) math.flags = [...math.flags, 'TOKEN_DRIFT'];
  progress(run, 'commit', ballots.length, ballots.length);
  const stored = await finishTally(deps, actor, poll, ballots, math, withdrawnWeight, now, run);
  return presentResult(stored, poll);
}

export function presentResult(result, poll) {
  if (!result) {
    return {
      nfp: true,
      binding: false,
      official: false,
      signal: SIGNAL_LABEL,
      pollId: poll?.id || null,
      state: poll ? pollPhase(poll, 0) : null,
      note: 'Official results publish after the poll closes. There is no live provisional tally.',
    };
  }
  return {
    ...result,
    official: true,
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    decimals: poll?.decimals,
    tokenSymbol: poll?.tokenSymbol,
  };
}

export function delegatesView(deps, id) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  if (poll.weightSource !== WEIGHT_VOTES) fail(404, 'this poll has no delegate snapshot', 'NOT_FOUND');
  return {
    nfp: true,
    binding: false,
    signal: SIGNAL_LABEL,
    pollId: poll.id,
    snapshotBlock: poll.snapshotBlock ?? null,
    snapshotBlockHash: poll.snapshotBlockHash ?? null,
    snapshotRoot: poll.snapshotRoot ?? null,
    snapshotScheme: poll.snapshotScheme ?? null,
    delegates: poll.snapshotLeaves || [],
  };
}

export function snapshotProofView(deps, id, address) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  if (poll.weightSource !== WEIGHT_VOTES || !poll.snapshotRoot) fail(404, 'this poll has no snapshot', 'NOT_FOUND');
  if (!isAddress(String(address || ''))) fail(400, 'address required', 'INVALID_CHOICES');
  const proof = proofForAddress(poll.snapshotLeaves || [], getAddress(address));
  if (!proof) fail(404, 'address has no voting power in the snapshot', 'NO_POWER');
  return { nfp: true, binding: false, signal: SIGNAL_LABEL, pollId: poll.id, proof };
}

export function resultsView(deps, id) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const phase = pollPhase(poll, deps.config.nowFn());
  if (phase !== 'TALLIED') {
    return tokenPollResultsDto(null, { tallied: false, pollId: poll.id, state: phase });
  }
  return tokenPollResultsDto(presentResult(deps.store.getPollResult(poll.id), poll), {
    tallied: true,
    pollId: poll.id,
    state: phase,
  });
}

export function buildPollAuditorPack(deps, id) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const now = deps.config.nowFn();
  const interval = deps.config.disclosureIntervalSeconds;
  const phase = pollPhase(poll, now);
  const all = deps.store.listPollBallots(poll.id);
  const ballots = all.filter((ballot) => isDisclosed(ballot.acceptedAt, now, interval)).map(publicBallot);
  const result = phase === 'TALLIED' ? deps.store.getPollResult(poll.id) : null;
  // The result's ballotsRoot covers every ballot. A ballot still inside its
  // disclosure hour is withheld (choices are not public yet), so the pack says it
  // is incomplete and when it will be complete instead of failing an auditor.
  const undisclosed = all.length - ballots.length;
  let pendingDisclosure = null;
  if (undisclosed > 0) {
    const last = Math.max(...all.map((b) => Number(b.acceptedAt) || 0));
    pendingDisclosure = {
      undisclosedBallots: undisclosed,
      completeAfter: interval > 0 ? hourBucket(last, interval) + Number(interval) : now,
      reason:
        'Some ballots are still inside their disclosure hour. Their choices are not public yet, so the ballots root and the tally cannot be re-derived from this pack. Download it again after completeAfter.',
    };
  }
  return assemblePollAuditorPack({
    pollView: presentPoll(poll, now),
    params: canonicalPollParams(poll),
    pollParamsHash: poll.pollParamsHash,
    closeBlock: poll.closeBlock ?? null,
    ballots,
    result,
    snapshotLeaves: poll.snapshotLeaves || null,
    ballotCount: all.length,
    pendingDisclosure,
  });
}

export function pollOutcomePdf(deps, id) {
  const poll = deps.store.getPoll(id);
  if (!poll) fail(404, 'poll not found', 'NOT_FOUND');
  const result = deps.store.getPollResult(poll.id);
  if (!result) fail(409, 'poll is not tallied', 'CLOSE_NOT_FINAL');
  const lines = [
    SIGNAL_LABEL,
    'This result triggers no on-chain action.',
    `Poll: ${poll.title}`,
    `Token: ${poll.tokenSymbol || ''} ${poll.token} chain ${poll.tokenChainId}`,
    `Count: ${poll.weighting === 'quadratic' ? 'quadratic (integer square root of gross)' : 'gross'}`,
    `Decision: ${poll.decisionRule || pollDecisionRule(poll)}`,
    `Outcome: ${result.outcome}`,
    `Winner: ${result.winner || 'none'}`,
    result.leader ? `Leading option: ${result.leader}` : '',
    `Flags: ${(result.flags || []).join(', ') || 'none'}`,
    `Participation (base units): ${result.participation}`,
    `Withdrawn by transfer (base units): ${result.withdrawnWeight}`,
    `Turnout bps of supply at close: ${result.turnoutBps}`,
    `Close block: ${result.closeBlock}`,
    `Result hash: ${result.resultHash}`,
  ];
  for (const row of result.exclusions || []) {
    lines.push(
      `Excluded by operator decision: ${row.voter} expected ${row.expectedWeight} replayed ${row.replayedWeight}. Reason: ${row.reason}`,
    );
  }
  for (const [optionId, weight] of Object.entries(result.counts || {})) {
    lines.push(`Count ${optionId}: ${weight}`);
  }
  if (result.grossCounts) {
    for (const [optionId, weight] of Object.entries(result.grossCounts)) {
      lines.push(`Gross ${optionId}: ${weight}`);
    }
  }
  const printable = lines.filter((line) => line);
  return buildDeterministicPdf({
    title: `Token poll ${poll.title}`,
    lines: printable,
    created: '2026-09-27',
  });
}
