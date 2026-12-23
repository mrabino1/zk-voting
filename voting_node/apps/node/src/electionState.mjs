// NOT FOR PROFIT — civic public good, not a commercial product.
// 0=Created 1=RollFrozen 2=Open 3=Closed 4=Tallied
// Public acceptedBallots is the last hourly snapshot, never a live tick.

import { bodyOfVote } from './bodies.mjs';
import { presentAspects, presentTally, withQuestionMethods } from './ballot.mjs';
import { disclosureSettings, publicDisclosureView, sealDisclosureView, withDisclosedCount } from './disclosure.mjs';
import { electionDisclosurePolicy } from './store.mjs';
import { publicIdFields } from './electionIds.mjs';
import { publicCancellation, publicRoots, rollCloseTime } from './civicRoll.mjs';
import { publicProxySettings } from './proxyVoting.mjs';
import {
  electionTypeName,
  electionTypeOf,
  sealedResultsMessage,
  voteResultsSealed,
} from './electionType.mjs';


export const STATE_NAMES = ['Created', 'RollFrozen', 'Open', 'Closed', 'Tallied'];

/**
 * The roll is fixed: frozen on the node, or, for a civic vote published to the rollup,
 * held on L1 (which takes new voters only until startTime). The node freeze is not used then.
 * On ZkVotingRollupV2 people register for some time after the vote is on L1.
 */
export function rollFixed(election, now = Infinity) {
  if (election?.rollFrozen) return true;
  if (!election?.rollup?.electionId) return false;
  return election.rollup.version !== 2 || now >= rollCloseTime(election);
}

export function electionState(election, now = Math.floor(Date.now() / 1000)) {
  if (election.tally) return 4;
  if (now >= election.cutoffTime) return 3;
  if (now >= election.startTime && rollFixed(election, now)) return 2;
  if (rollFixed(election, now)) return 1;
  return 0;
}

/** Demo still allocates a uint256 circuit id; onchain means factory mapping exists. */
/** `rollup` once a civic vote is on L1 (ZkVotingRollup); `node` for everything else. */
export function electionChainMode(election) {
  return election?.rollup?.electionId ? 'rollup' : 'node';
}

/**
 * Who opens the result of a civic vote, by the names that the office has given them, and how many of
 * them together. Voters should know whom they trust with it. Null before the office has fixed the vote.
 */
function publicGuardians(rollup) {
  if (!rollup?.guardians?.length || !(rollup.plan || rollup.electionId)) return null;
  return { total: rollup.guardians.length, needed: Number(rollup.threshold) || null, names: rollup.guardians.map((g) => String(g.label || '').trim()).filter(Boolean) };
}

/**
 * @param {object} election
 * @param {number} [now]
 * @param {{ intervalSeconds?: number, publishedAcceptedBallots?: number }} [disclosure]
 */
export function publicElection(election, now = Math.floor(Date.now() / 1000), disclosure = {}) {
  if (!election) return null;
  const state = electionState(election, now);
  const interval = Number(disclosure.intervalSeconds ?? 0);
  const delay = Number(disclosure.delaySeconds) || 0;
  const sealed = Boolean(disclosure.resultsSealed) || voteResultsSealed(election, now);
  let acceptedBallots = election.acceptedBallots;
  if (typeof disclosure.publishedAcceptedBallots === 'number') {
    acceptedBallots = disclosure.publishedAcceptedBallots;
  } else if (sealed || interval > 0) {
    // Disclosed snapshot only. Never the live accept counter.
    acceptedBallots = 0;
  }
  const type = electionTypeOf(election);
  const disclosureView = publicDisclosureView(now, interval, {
    delaySeconds: delay,
    resultsMinVotes: sealed && type === 1 ? undefined : disclosure.resultsMinVotes,
    minBlockVotes: disclosure.minBlockVotes,
    acceptedBallotsDisclosed: acceptedBallots,
  });
  if (sealed) {
    disclosureView.resultsSealed = true;
    disclosureView.sealedUntil = Number.isFinite(Number(election?.cutoffTime)) ? Number(election.cutoffTime) : null;
    disclosureView.note = sealedResultsMessage(election);
  }
  return {
    ...publicIdFields(election),
    title: election.title,
    metadataURI: election.metadataURI,
    startTime: election.startTime,
    cutoffTime: election.cutoffTime,
    maxParticipants: election.maxParticipants,
    treeDepth: election.treeDepth,
    ballotSpecHash: election.ballotSpecHash,
    ballotMethod: election.ballotMethod || 'plurality',
    electionType: type,
    electionTypeName: electionTypeName(election),
    resultsSealed: sealed,
    sealedUntil: sealed ? election.cutoffTime ?? null : null,
    resultsMessage: sealed ? sealedResultsMessage(election) : null,
    questionCount: election.questionCount ?? (election.questions || []).length,
    questions: withQuestionMethods(election.questions, election.ballotMethod || 'plurality'),
    aspects: presentAspects(election),
    jurisdictionId: election.jurisdictionId,
    clerk: election.clerk,
    registrar: election.registrar,
    disqualificationOfficer: election.disqualificationOfficer,
    tallyOperator: election.tallyOperator,
    verifier: election.verifier,
    tallyScheme: election.tallyScheme || 'sum_only',
    tallyPubKey: election.tallyPubKey || null,
    tallyPubKeyX: election.tallyPubKeyX || null,
    tallyPubKeyY: election.tallyPubKeyY || null,
    tallyCeremony: election.tallyCeremony
      ? {
          scheme: election.tallyCeremony.scheme,
          threshold: election.tallyCeremony.threshold,
          guardians: election.tallyCeremony.guardians,
          production: false,
          status: election.tallyCeremony.status || null,
          // This site holds the only key (src/siteTally.mjs); otherwise guardians do.
          siteHeld: election.tallyCeremony.siteHeld === true,
          aggregation: election.tallyCeremony.aggregation || null,
          warning: election.tallyCeremony.warning,
          publicKey: election.tallyCeremony.publicKey || election.tallyPubKey || null,
          verificationKeys: election.tallyCeremony.verificationKeys || null,
          roster: Array.isArray(election.tallyCeremony.roster)
            ? election.tallyCeremony.roster.map((g) => ({
                index: g.index,
                guardianId: g.guardianId,
                label: g.label || '',
                transportPublicKey: g.transportPublicKey || null,
                commitments: g.commitments || null,
              }))
            : [],
        }
      : null,
    lateUpdateAllowed: election.lateUpdateAllowed,
    sealedRankedChoice: election.sealedRankedChoice === true,
    // Proxy voting settings and the "not secret from the proxy" notice; null when off.
    proxyVoting: publicProxySettings(election),
    localElectionId: election.localElectionId != null ? String(election.localElectionId) : null,
    chainMode: electionChainMode(election),
    rollupElectionId: election.rollup?.electionId != null ? String(election.rollup.electionId) : null,
    guardians: publicGuardians(election.rollup),
    // 2: voters' own devices make their entry for the roll, their ballot and its proof.
    rollupVersion: election.rollup ? election.rollup.version || 1 : null,
    // Published to L1, or being signed by its guardians: title, options and times are fixed
    // (PATCH answers BALLOT_LOCKED).
    ballotLocked: Boolean(election.rollup?.electionId || election.rollup?.plan) || Boolean(election.rollFrozen),
    rollClosesAt: rollCloseTime(election),
    cancelled: publicCancellation(election),
    archived: Boolean(election.archivedAt),
    archivedAt: election.archivedAt || null,
    // Fingerprint of this election's vote-pass key (src/votePass.mjs). Everyone must see the same.
    votePassKeyHash: election.votePassKeyHash || null,
    rollFrozen: election.rollFrozen,
    frozenAt: election.frozenAt,
    ...publicRoots(election),
    participantCount: election.participantCount,
    eligibleCount:
      typeof election.eligibleCount === 'number'
        ? election.eligibleCount
        : election.participantCount,
    acceptedBallots,
    state,
    stateName: STATE_NAMES[state],
    tally: sealed
      ? null
      : presentTally(election, election.acceptedBallots)
        ? {
            ...presentTally(election, election.acceptedBallots),
            source: election.tally.source || 'sum_only',
            production: false,
            aggregation: election.tally.aggregation || null,
            openedBallots: election.tally.openedBallots ?? null,
            proof: election.tally.proof || null,
          }
        : null,
    createdAt: election.createdAt,
    disclosure: disclosureView,
    nfp: true,
  };
}

export async function publishDue(deps) {
  const now = deps.config.nowFn();
  const settings = disclosureSettings(deps.config);
  const interval = settings.intervalSeconds;
  const standby = deps.writer && deps.writer.enabled !== false && !deps.writer.acceptingWrites();
  if (!standby && deps.explorer?.disclose) await deps.explorer.disclose(now, interval);
  const view = deps.explorer?.publicDisclosure
    ? deps.explorer.publicDisclosure(now, interval)
    : publicDisclosureView(now, interval, {
        delaySeconds: settings.delaySeconds,
        resultsMinVotes: settings.minVotes,
        minBlockVotes: settings.minBlockVotes,
      });
  return { now, interval, view, settings };
}

export function electionDisclosure(election, deps, view) {
  const now = deps.config.nowFn();
  const policy = electionDisclosurePolicy(election, deps.config, now);
  const acceptedBallotsDisclosed = deps.store.publishedAcceptedBallots(
    election.id,
    now,
    policy.intervalSeconds,
    policy,
  );
  if (policy.resultsSealed) {
    const base =
      view ||
      publicDisclosureView(now, policy.intervalSeconds, {
        delaySeconds: policy.delaySeconds,
        minBlockVotes: policy.minBlockVotes,
        acceptedBallotsDisclosed,
      });
    return withDisclosedCount(sealDisclosureView(base, election), acceptedBallotsDisclosed);
  }
  const base =
    view ||
    publicDisclosureView(now, policy.intervalSeconds, {
      delaySeconds: policy.delaySeconds,
      resultsMinVotes: policy.minVotes,
      minBlockVotes: policy.minBlockVotes,
    });
  return withDisclosedCount(base, acceptedBallotsDisclosed);
}

export function presentElection(election, deps, opts = {}) {
  if (!election) return null;
  const now = opts.now ?? deps.config.nowFn();
  const policy = electionDisclosurePolicy(election, deps.config, now);
  const publishedAcceptedBallots = deps.store.publishedAcceptedBallots(
    election.id,
    now,
    policy.intervalSeconds,
    policy,
  );
  const dto = publicElection(election, now, {
    intervalSeconds: policy.intervalSeconds,
    delaySeconds: policy.delaySeconds,
    resultsMinVotes: policy.minVotes,
    minBlockVotes: policy.minBlockVotes,
    publishedAcceptedBallots,
    resultsSealed: policy.resultsSealed,
  });
  dto.disclosure = withDisclosedCount(dto.disclosure, publishedAcceptedBallots);
  dto.practice = Boolean(deps.rollup?.practiceOf?.(election));
  dto.jurisdictionName = bodyOfVote(deps.store, election);
  if (
    !dto.resultsSealed &&
    opts.user &&
    deps.store.userHasJurisdictionRole(opts.user, 'tally_operator', election.jurisdictionId) &&
    electionState(election, now) >= 3
  ) {
    dto.operatorInbox = { acceptedBallots: deps.store.visibleAcceptedBallots(election) };
  }
  return dto;
}

export function presentResults(election, deps, opts = {}) {
  const dto = presentElection(election, deps, opts);
  if (dto?.resultsSealed) {
    return {
      nfp: true,
      electionId: String(election.id),
      title: election.title,
      jurisdictionId: election.jurisdictionId,
      jurisdictionName: dto.jurisdictionName,
      state: dto.state,
      stateName: dto.stateName,
      acceptedBallots: dto.acceptedBallots,
      questionCount: dto.questionCount,
      aspects: dto.aspects,
      questions: dto.questions,
      tally: null,
      ballotSpecHash: election.ballotSpecHash,
      cutoffTime: election.cutoffTime,
      ballotMethod: election.ballotMethod || 'plurality',
      electionType: dto.electionType,
      electionTypeName: dto.electionTypeName,
      practice: dto.practice,
      resultsSealed: true,
      sealed: true,
      sealedUntil: dto.sealedUntil,
      code: 'RESULTS_SEALED',
      message: dto.resultsMessage,
    };
  }
  return {
    nfp: true,
    electionId: String(election.id),
    title: election.title,
    jurisdictionId: election.jurisdictionId,
    state: dto.state,
    stateName: dto.stateName,
    acceptedBallots: dto.acceptedBallots,
    questionCount: dto.questionCount,
    aspects: dto.aspects,
    questions: dto.questions,
    tally: presentTally(election, election.acceptedBallots),
    ballotSpecHash: election.ballotSpecHash,
    cutoffTime: election.cutoffTime,
    ballotMethod: election.ballotMethod || 'plurality',
    electionType: dto.electionType,
    electionTypeName: dto.electionTypeName,
    practice: dto.practice,
    resultsSealed: false,
  };
}
