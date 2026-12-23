// NOT FOR PROFIT — civic public good, not a commercial product.
// Public auditor pack: roots, disclosed ballot hashes, tally, contract
// addresses. Never reads clerk identity files or choice plaintext.

import { brandName } from './branding.mjs';
import { publicRoots } from './civicRoll.mjs';
import { electionState, presentElection } from './electionState.mjs';
import { sealedResultsBody } from './electionType.mjs';
import { electionDisclosurePolicy, publicExclusion, publicVoteRecord } from './store.mjs';

export const AUDITOR_SCHEMA = 'zk-voting.auditor.v1';
export const POLL_AUDITOR_SCHEMA = 'zk-voting.auditor.poll.v1';

/** The contract that a vote is on: a site can have votes on the first rollup and on the second. */
export const rollupOf = (deps, election) => (deps.rollup?.of ? deps.rollup.of(election) : deps.rollup)?.client ?? null;

/**
 * Build a JSON bundle an independent verifier can check without the Node
 * private DB. Uses only public election fields and already-disclosed votes.
 */
export function buildAuditorPack(election, deps) {
  const dto = presentElection(election, deps);
  const now = deps.config.nowFn();
  const policy = electionDisclosurePolicy(election, deps.config, now);
  const sealed = Boolean(policy.resultsSealed || dto?.resultsSealed);
  const seal = sealed ? sealedResultsBody(election, now) : null;
  const tallied = !sealed && electionState(election, now) >= 4;
  const disclosed = deps.store
    .listPublishedVotes(election.id, now, policy.intervalSeconds, policy)
    .map((vote) => publicVoteRecord(vote));
  const disclosedCount = typeof dto.acceptedBallots === 'number' ? dto.acceptedBallots : disclosed.length;
  return {
    schema: AUDITOR_SCHEMA,
    nfp: true,
    product: brandName(),
    chainId: deps.config.chainId,
    electionId: String(election.id),
    title: election.title,
    electionType: dto.electionType,
    electionTypeName: dto.electionTypeName,
    resultsSealed: sealed,
    ...(seal || {}),
    rollup: {
      address: rollupOf(deps, election)?.address || null,
      chainId: rollupOf(deps, election)?.chainId || null,
      ...(rollupOf(deps, election)?.l2Id ? { l2Id: rollupOf(deps, election).l2Id } : {}),
      electionId: election.rollup?.electionId != null ? String(election.rollup.electionId) : null,
    },
    roots: {
      eligibleRoot: publicRoots(election).eligibleRoot,
      disqualificationRoot: publicRoots(election).disqualificationRoot,
      ballotSpecHash: election.ballotSpecHash,
    },
    window: {
      startTime: election.startTime,
      cutoffTime: election.cutoffTime,
    },
    rollFrozen: Boolean(election.rollFrozen),
    participantCount: election.participantCount,
    publicAcceptedBallots: disclosedCount,
    acceptedBallots: sealed ? disclosedCount : tallied ? election.acceptedBallots : dto.acceptedBallots,
    disclosedBallots: disclosed,
    questions: dto.questions,
    tallyPubKey: dto.tallyPubKey,
    votePassKeyHash: dto.votePassKeyHash,
    excluded: sealed ? null : publicExclusion(election),
    tally: sealed ? null : dto.tally,
    disclosure: dto.disclosure,
    coercion: {
      policy: 'one-ballot-per-nullifier',
      receiptsProveChoice: false,
      allowRevote: deps.config?.allowRevote === true,
      note: deps.config?.allowRevote
        ? 'One ballot per nullifier. A later ballot before the deadline updates the final tally only. Published blocks keep the original ballot. acceptedBallots does not increase. A receipt lists hashes only and cannot prove which option was marked. The inbox still accepts a nullifier once, so the node does not submit the replacement again. This is not MACI.'
        : 'One ballot per nullifier. A second ballot is rejected until the inbox can store the latest ballot. A receipt lists hashes only and cannot prove which option was marked. This is not MACI.',
    },
  };
}

/** Public token-poll bundle. Choices are included because phase 1 is public weighted. No userId. */
export function assemblePollAuditorPack({
  pollView,
  params,
  pollParamsHash,
  closeBlock,
  ballots,
  result,
  snapshotLeaves = null,
  ballotCount = null,
  pendingDisclosure = null,
}) {
  const total = ballotCount == null ? ballots.length : Number(ballotCount);
  return {
    schema: POLL_AUDITOR_SCHEMA,
    nfp: true,
    binding: false,
    signal: 'Signal only · non-binding · NOT FOR PROFIT',
    product: brandName(),
    zkVotingChainId: 27427,
    poll: pollView,
    params,
    pollParamsHash: pollParamsHash || null,
    closeBlock: closeBlock ?? null,
    snapshotLeaves,
    // complete:false means some ballots are still inside their disclosure hour;
    // an auditor reports "pending disclosure" rather than a failure.
    complete: !pendingDisclosure && ballots.length === total,
    ballotCount: total,
    pendingDisclosure: pendingDisclosure || null,
    ballots,
    result: result || null,
  };
}
