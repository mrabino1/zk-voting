// NOT FOR PROFIT — civic public good, not a commercial product.
// Public election-outcomes monitor. Separate from /elections results and
// /receipt. Phases follow election state: before, during, after.
// Verification reuses the auditor pack. During never publishes unofficial
// option counts.

import { brandName } from './branding.mjs';
import { presentAspects } from './ballot.mjs';
import { publicIdFields, publicIdMatchesScope } from './electionIds.mjs';
import {
  STATE_NAMES,
  electionChainMode,
  presentElection,
  rollFixed,
} from './electionState.mjs';
import { buildAuditorPack, rollupOf } from './auditorPack.mjs';
import { publicRoots } from './civicRoll.mjs';
import { sealedResultsBody, voteResultsSealed } from './electionType.mjs';
import { buildResults } from './results.mjs';
import { verifyAuditorBundle } from '../../../tools/auditor/verify.mjs';
import { OUTCOME_VERIFY_PATH } from './outcomeReports.mjs';

export const OUTCOMES_SCHEMA = 'zk-voting.outcomes.v1';

export const PHASE_BEFORE = 'before';
export const PHASE_DURING = 'during';
export const PHASE_AFTER = 'after';

export const PHASE_LABELS = {
  before: 'Before voting',
  during: 'During voting',
  after: 'After voting',
};

export const PHASE_NOTES = {
  before:
    'The roll is still forming, or it is frozen and polls have not opened. Verification covers the published window, Merkle roots, and whether this contest is mapped on chain.',
  during:
    'Voting is open. Public turnout is the last closed hour, not a live precinct tick. Option counts are not published until a final tally is posted.',
  after:
    'Polls are closed. Option counts appear only after the final tally is posted. Excluded ballots are not counted. When L1 is configured, the tally hash may be mirrored on Ethereum.',
};

/**
 * Map election state (0–4) onto the public monitor phases.
 * 0 Created / 1 RollFrozen → before; 2 Open → during; 3 Closed / 4 Tallied → after.
 * @param {number} state
 */
export function outcomePhase(state) {
  const n = Number(state);
  if (n >= 3) return PHASE_AFTER;
  if (n === 2) return PHASE_DURING;
  return PHASE_BEFORE;
}

export function hexNorm(value) {
  if (value == null || value === '') return '';
  return String(value)
    .toLowerCase()
    .replace(/^0x/, '')
    .padStart(64, '0');
}

export function hexEq(a, b) {
  const na = hexNorm(a);
  const nb = hexNorm(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  return na === nb;
}

function checkBag() {
  const errors = [];
  const checks = {};
  function check(name, cond, message) {
    checks[name] = Boolean(cond);
    if (!cond) errors.push(message || name);
  }
  return { errors, checks, check };
}

/**
 * Chain-clock and freeze/L1 invariants for the outcomes monitor.
 * Independent of the auditor pack (unique nullifiers / tally sum).
 */
export function verifyChainStatus(election, deps, now, state, phase) {
  const { errors, checks, check } = checkBag();
  const start = Number(election.startTime);
  const cutoff = Number(election.cutoffTime);
  const expected = outcomePhase(state);

  check('phaseMatchesState', phase === expected, `phase ${phase} does not match election state ${state}`);
  check(
    'windowOrder',
    Number.isFinite(start) && Number.isFinite(cutoff) && start < cutoff,
    'startTime must be before cutoffTime',
  );

  if (state === 0) {
    check('createdNotFrozen', !election.rollFrozen, 'Created elections must not be frozen');
    check('createdNotTallied', !election.tally, 'Created elections have no tally');
  } else if (state === 1) {
    check('rollFrozen', rollFixed(election), 'RollFrozen requires a fixed roll (node freeze or L1)');
    check('beforeStart', now < start, 'RollFrozen requires now < startTime');
    check('frozenNotTallied', !election.tally, 'RollFrozen elections have no tally');
  } else if (state === 2) {
    check('openFrozen', rollFixed(election), 'Open requires a fixed roll (node freeze or L1)');
    check('inWindow', now >= start && now < cutoff, 'Open requires now in [startTime, cutoffTime)');
    check('openNotTallied', !election.tally, 'Open elections have no tally');
  } else if (state === 3) {
    check('closedPastCutoff', now >= cutoff, 'Closed requires cutoffTime to have passed');
    check('closedNoTally', !election.tally, 'Closed (awaiting tally) has no posted tally');
  } else if (state === 4) {
    check('talliedHasTally', Boolean(election.tally), 'Tallied requires a posted tally');
  }

  const mode = electionChainMode(election);
  check(
    'rollupModeConsistent',
    (mode === 'rollup') === Boolean(election.rollup?.electionId),
    'chainMode rollup must match a published rollup election id',
  );

  if (election.rollFrozen && !election.lateUpdateAllowed) {
    check(
      'frozenEligibleRoot',
      Boolean(election.frozenEligibleRoot) && hexEq(election.frozenEligibleRoot, election.eligibleRoot),
      'frozen eligible root must match the live eligible root',
    );
    check(
      'frozenDisqualificationRoot',
      election.frozenDisqualificationRoot != null &&
        hexEq(election.frozenDisqualificationRoot, election.disqualificationRoot),
      'frozen disqualification root must match the live disqualification root',
    );
  } else {
    checks.frozenEligibleRoot = true;
    checks.frozenDisqualificationRoot = true;
  }

  const scope = {
    localElectionId: election.localElectionId,
    jurisdictionId: election.jurisdictionId,
    nodeId: deps.store?.data?.meta?.nodeId || '',
  };
  check(
    'publicIdMatchesScope',
    publicIdMatchesScope(election.id, scope),
    'public UUID must be bound to this Node, its jurisdiction, and its local id (a copied UUID fails)',
  );

  return { ok: errors.length === 0, errors, checks };
}

function chainStatusView(election, deps) {
  return {
    mode: electionChainMode(election),
    rollup: election.rollup?.electionId
      ? {
          electionId: election.rollup.electionId,
          address: rollupOf(deps, election)?.address || null,
          chainId: rollupOf(deps, election)?.chainId || null,
        }
      : null,
  };
}

function freezeView(election) {
  return {
    rollFrozen: Boolean(election.rollFrozen),
    frozenAt: election.frozenAt || null,
    lateUpdateAllowed: Boolean(election.lateUpdateAllowed),
    frozenEligibleRoot: publicRoots(election).frozenEligibleRoot,
    frozenDisqualificationRoot: publicRoots(election).frozenDisqualificationRoot,
  };
}

function rootsView(election) {
  return {
    eligibleRoot: publicRoots(election).eligibleRoot || null,
    disqualificationRoot: publicRoots(election).disqualificationRoot || null,
    ballotSpecHash: election.ballotSpecHash || null,
  };
}

function verifyOutcome(election, deps, now, state, phase) {
  const pack = buildAuditorPack(election, deps);
  const auditor = verifyAuditorBundle(pack);
  if (pack.resultsSealed && auditor.summary) {
    auditor.summary.resultsSealed = true;
    auditor.summary.tallied = false;
  }
  const chain = verifyChainStatus(election, deps, now, state, phase);
  const errors = [...auditor.errors, ...chain.errors];
  return {
    ok: auditor.ok && chain.ok,
    errors,
    auditor: {
      ok: auditor.ok,
      errors: auditor.errors,
      checks: auditor.checks,
      summary: auditor.summary,
    },
    chain: {
      ok: chain.ok,
      errors: chain.errors,
      checks: chain.checks,
    },
  };
}

function linksFor(election, { tallied } = {}) {
  const id = String(election.id);
  const enc = encodeURIComponent(id);
  return {
    portal: `/outcomes/${enc}`,
    artifacts: `/api/elections/${enc}/artifacts`,
    explorer: `/explorer#/election/${enc}`,
    results: tallied ? `/elections/${enc}/results` : null,
    rollup: election.rollup?.electionId ? `/api/elections/${enc}/rollup` : null,
    receipt: '/receipt',
    vote: `/vote/${enc}`,
    officialReport: `/api/outcomes/reports/${enc}`,
    officialPdf: `/api/outcomes/reports/${enc}/pdf`,
    verify: OUTCOME_VERIFY_PATH,
  };
}

/**
 * Compact public card for the before/during/after board.
 * Never includes option counts.
 */
export function presentOutcomeSummary(election, deps, opts = {}) {
  const now = opts.now ?? deps.config.nowFn();
  const dto = presentElection(election, deps, { now });
  const state = dto.state;
  const phase = outcomePhase(state);
  const verification = verifyOutcome(election, deps, now, state, phase);
  const tallied = Boolean(election.tally);
  const official = deps.store.getOutcomeReportForElection?.(election.id) || null;
  return {
    nfp: true,
    ...publicIdFields(election),
    title: election.title,
    jurisdictionId: election.jurisdictionId,
    jurisdictionName: dto.jurisdictionName,
    phase,
    phaseLabel: PHASE_LABELS[phase],
    state,
    stateName: dto.stateName || STATE_NAMES[state],
    chainMode: dto.chainMode,
    rollupElectionId: dto.rollupElectionId,
    startTime: election.startTime,
    cutoffTime: election.cutoffTime,
    rollFrozen: Boolean(election.rollFrozen),
    tallied: dto.resultsSealed ? false : tallied,
    cancelled: dto.cancelled ?? null,
    electionType: dto.electionType,
    electionTypeName: dto.electionTypeName,
    resultsSealed: Boolean(dto.resultsSealed),
    sealedUntil: dto.sealedUntil,
    resultsMessage: dto.resultsMessage,
    acceptedBallots: dto.acceptedBallots,
    participantCount: election.participantCount,
    eligibleCount:
      typeof election.eligibleCount === 'number' ? election.eligibleCount : election.participantCount,
    verificationOk: verification.ok,
    onRollup: Boolean(election.rollup?.electionId),
    officialReport: official
      ? {
          id: official.id,
          pdfSha256: official.pdfSha256,
          issuedAt: official.issuedAt,
          verifyPath: OUTCOME_VERIFY_PATH,
        }
      : null,
    href: `/outcomes/${encodeURIComponent(String(election.id))}`,
  };
}

/**
 * Full public monitor for one election. Final tally option counts only after a
 * posted tally (phase after). During and before never include unofficial totals.
 */
export function presentOutcomeDetail(election, deps, opts = {}) {
  const now = opts.now ?? deps.config.nowFn();
  const dto = presentElection(election, deps, { now });
  const state = dto.state;
  const phase = outcomePhase(state);
  const verification = verifyOutcome(election, deps, now, state, phase);
  const tallied = Boolean(election.tally);
  const official = deps.store.getOutcomeReportForElection?.(election.id) || null;
  const sealed = Boolean(dto.resultsSealed) || voteResultsSealed(election, now);
  const publishedAcceptedBallots = dto.acceptedBallots;
  const certified =
    !sealed && phase === PHASE_AFTER && tallied
      ? buildResults(election, { now, publishedAcceptedBallots })
      : null;
  const seal = sealed ? sealedResultsBody(election, now) : null;

  return {
    nfp: true,
    schema: OUTCOMES_SCHEMA,
    product: brandName(),
    electionId: String(election.id),
    ...publicIdFields(election),
    title: election.title,
    jurisdictionId: election.jurisdictionId,
    jurisdictionName: dto.jurisdictionName,
    phase,
    phaseLabel: PHASE_LABELS[phase],
    phaseNote: PHASE_NOTES[phase],
    state,
    stateName: dto.stateName || STATE_NAMES[state],
    cancelled: dto.cancelled ?? null,
    electionType: dto.electionType,
    electionTypeName: dto.electionTypeName,
    resultsSealed: sealed,
    sealedUntil: seal?.sealedUntil ?? null,
    resultsMessage: seal?.message ?? null,
    code: seal?.code ?? null,
    window: {
      startTime: election.startTime,
      cutoffTime: election.cutoffTime,
    },
    chain: chainStatusView(election, deps),
    freeze: freezeView(election),
    roots: rootsView(election),
    turnout: {
      acceptedBallots: publishedAcceptedBallots,
      participantCount: election.participantCount,
      eligibleCount:
        typeof election.eligibleCount === 'number' ? election.eligibleCount : election.participantCount,
      disclosure: dto.disclosure,
      ...(sealed ? { resultsSealed: true } : {}),
    },
    questions: presentAspects(election),
    verification,
    certified,
    tallyPostedAt: sealed ? null : election.tally?.postedAt || null,
    ...(sealed ? {} : { countsHash: election.tally?.countsHash || null }),
    officialReport: official
      ? {
          id: official.id,
          pdfSha256: official.pdfSha256,
          integrity: official.integrity,
          issuedAt: official.issuedAt,
          pdfProtected: true,
          pdfModify: false,
          verifyPath: OUTCOME_VERIFY_PATH,
        }
      : null,
    links: linksFor(election, { tallied }),
    coercion: {
      policy: 'one-ballot-per-nullifier',
      receiptsProveChoice: false,
      note:
        'This portal verifies process and the final tally. It never shows how any person voted. During voting it does not invent unofficial option counts.',
    },
  };
}

export function presentOutcomesIndex(deps, opts = {}) {
  const now = opts.now ?? deps.config.nowFn();
  const elections = deps.store.listPublicElections().map((election) => presentOutcomeSummary(election, deps, { now }));
  const phases = {
    before: elections.filter((e) => e.phase === PHASE_BEFORE),
    during: elections.filter((e) => e.phase === PHASE_DURING),
    after: elections.filter((e) => e.phase === PHASE_AFTER),
  };
  return {
    nfp: true,
    schema: OUTCOMES_SCHEMA,
    product: brandName(),
    portal: '/outcomes',
    now,
    rollup: {
      configured: Boolean(deps.rollup?.enabled),
      address: deps.rollup?.client?.address || null,
      chainId: deps.rollup?.client?.chainId || null,
    },
    disclosure: deps.explorer?.publicDisclosure
      ? deps.explorer.publicDisclosure(now, deps.config.disclosureIntervalSeconds)
      : undefined,
    phases,
    counts: {
      before: phases.before.length,
      during: phases.during.length,
      after: phases.after.length,
      total: elections.length,
    },
    elections,
    coercion: {
      policy: 'one-ballot-per-nullifier',
      receiptsProveChoice: false,
    },
  };
}
