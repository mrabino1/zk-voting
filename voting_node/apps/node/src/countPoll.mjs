// NOT FOR PROFIT — civic public good, not a commercial product.
// Counts a poll whose voting has ended: opens the sum of its closed ballots, never a single one,
// and publishes the counts with the proof that they are what was in the sum. The office can ask
// for it (POST /api/elections/:id/tally); a poll that runs by itself is counted by office.mjs.

import { electionHasRanked, parseTallyCounts, payloadsFromEnvelopes, tallyBallots } from './ballot.mjs';
import { electionState } from './electionState.mjs';
import { HttpError } from './http.mjs';
import { dispatchOfficialOutcomeReports } from './outcomeReports.mjs';
import { assertSealedRankingAllowed, firstChoiceMatches, openRankedTally, RANKED_VERIFICATION, rankingSetHash, roundsHash } from './rankedTally.mjs';
import { tallyCountsHash } from './results.mjs';
import { siteHeld } from './siteTally.mjs';
import { tallyAllowedAt } from './supplementaryBatch.mjs';
import { isOpensBallots, openBallots, rejectInventedCounts, withoutExcludedEnvelopes } from './tallyOpen.mjs';

/**
 * @param {object} deps of the server
 * @param {object} election a poll; votes on the rollup are counted there
 * @param {{ counts?: number[] }} [body] what somebody believes the counts are: refused when they are not
 * @returns {Promise<{ election: object, counts: number[], source: string, openedBallots: object | null }>}
 */
export async function countPoll(deps, election, body = {}) {
  const { store, explorer, config, siteTally } = deps;
  const now = config.nowFn();
  const state = electionState(election, now);
  const countFrom = tallyAllowedAt(election, config.tallyChallengeSeconds);
  if (now < countFrom) {
    const from = new Date(countFrom * 1000).toISOString();
    const why = now < Number(election.cutoffTime) ? 'election still open' : 'voting has ended, but objections come before the count';
    throw new HttpError(400, `${why}; it can be counted from ${from} on`, { code: 'NOT_CLOSED', state, countFrom });
  }
  let nums;
  let source = 'sum_only';
  let openedBallots = null;
  let opened = null;
  let irv = null;
  const countedBallots = Math.max(
    0,
    Number(election.acceptedBallots) - store.hiddenVoteCount(election.id) - store.liveExcludedCount(election.id),
  );

  if (isOpensBallots(election)) {
    assertSealedRankingAllowed(election);
    const bucket = store.guardianMaterial(election.id);
    const listed = store.listEnvelopes(election.id, { includeDeleted: true });
    const split = withoutExcludedEnvelopes(listed, store.excludedNullifiers(election.id));
    // A poll without guardians: this node is the one key holder, and proves its share too.
    const site = siteHeld(election) ? await siteTally.partials(election, split.envelopes) : null;
    opened = await openBallots(
      election,
      split.envelopes,
      site?.sum || bucket?.partials || [],
      election.questions,
      split.excludedLive,
    );
    if (Array.isArray(body?.counts) && body.counts.length > 0) {
      const submitted = body.counts.map((n) => Number(n));
      if (submitted.some((n) => !Number.isInteger(n) || n < 0)) {
        throw new HttpError(400, 'counts must be non-negative integers');
      }
      rejectInventedCounts(submitted, opened.counts);
    }
    nums = opened.counts;
    source = 'opens_ballots';
    openedBallots = null;
    if (electionHasRanked(election)) {
      // Sealed ranked-choice: guardians opened each ranking envelope; IRV
      // runs here and is recomputable from the published ranking set.
      // Ranking hashes were already bound at cast time (AG tag).
      irv = await openRankedTally(election, split.envelopes.filter((env) => env?.is_deleted !== true), site?.rankings || bucket?.rankingPartials || []);
      irv.aggregateFirstRoundMatches = firstChoiceMatches(election, nums, irv.counts);
    }
  } else if (!config.allowMockProofs) {
    // Counts come from the ballots or not at all: nobody types a result in.
    throw new HttpError(409, 'this poll has no tally key, so its ballots cannot be counted', {
      code: 'TALLY_SCHEME_UNVERIFIABLE',
    });
  } else {
    if (!electionHasRanked(election)) {
      nums = parseTallyCounts(
        body || {},
        election.questions || [],
        countedBallots,
        election.ballotMethod,
      );
    } else {
      // Fixture / sum-only ranked elections: rankings were validated as
      // plaintext payloads at intake, so IRV runs on them directly.
      const listed = store.listEnvelopes(election.id);
      const live = withoutExcludedEnvelopes(listed, store.excludedNullifiers(election.id)).envelopes;
      const ballots = payloadsFromEnvelopes(live);
      const ran = tallyBallots(election, ballots);
      const rankedQuestions = ran.questions.filter((q) => q.ballotMethod === 'ranked_choice');
      irv = {
        ...ran,
        rankedBallots: ballots.length,
        invalidRankings: 0,
        rankingSetHash: rankingSetHash(ballots),
        roundsHash: roundsHash(rankedQuestions),
        verification: RANKED_VERIFICATION,
      };
      // Counts are derived from the rankings (first-round for ranked
      // questions), never typed in by the operator.
      nums = ran.counts;
    }
  }

  const countsHash = tallyCountsHash(nums);
  const extras = {
    countsHash,
    ballotMethod: irv?.ballotMethod || (source === 'opens_ballots' ? 'plurality' : election.ballotMethod || 'plurality'),
    source,
    openedBallots,
    aggregation: opened?.aggregation || null,
    guardianThreshold: election.tallyCeremony?.threshold ?? null,
    proof: opened?.proof || null,
  };
  if (irv?.questions?.length) extras.questions = irv.questions;
  if (irv?.rankingSetHash) {
    extras.ranked = {
      rankingSetHash: irv.rankingSetHash,
      roundsHash: irv.roundsHash,
      rankedBallots: irv.rankedBallots,
      invalidRankings: irv.invalidRankings,
      swappedRankings: irv.swappedRankings ?? 0,
      firstChoiceMismatches: irv.firstChoiceMismatches ?? 0,
      unboundRankings: irv.unboundRankings ?? 0,
      firstChoiceConsistent: irv.firstChoiceConsistent,
      aggregateFirstRoundMatches: irv.aggregateFirstRoundMatches ?? null,
      openedRankings: irv.openedRankings || null,
      rankingHashes: irv.rankingHashes || null,
      verification: irv.verification,
    };
  }
  const tallied = await store.setTally(election.id, nums, extras);
  await explorer.append('tally', {
    electionId: String(tallied.id),
    counts: nums,
    acceptedBallots: tallied.acceptedBallots,
    countedBallots,
    source,
    production: false,
    countsHash,
    ballotMethod: tallied.tally?.ballotMethod,
    winners: (tallied.tally?.questions || []).map((q) => q.winner).filter(Boolean),
    ...(extras.ranked ? { ranked: extras.ranked } : {}),
  });
  const fresh = store.requireElection(tallied.id);
  await dispatchOfficialOutcomeReports(deps, { electionId: fresh.id });
  return { election: fresh, counts: nums, source, openedBallots };
}
