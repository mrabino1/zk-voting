// NOT FOR PROFIT — civic public good, not a commercial product.
// Weighted plurality and weighted IRV. Weights are uint256 base units.
// Tie breaks match irv.mjs: lexicographically first id wins a first-place
// tie; lexicographically last id is eliminated from a last-place tie.

import { compareText } from './compareText.mjs';
import { ABSTAIN_ID, SIGNAL_LABEL, pollBallotFormat, pollDecisionRule, pollQuestions, pollWeighting } from './pollTypedData.mjs';
import { firstPlaceTieWinner, lastPlaceTieEliminated } from './irv.mjs';

function asBig(value) {
  if (typeof value === 'bigint') return value;
  if (value == null) return 0n;
  return BigInt(value);
}

function decStr(value) {
  return asBig(value).toString();
}

/** Counts by option id. No prototype, so an id can never name something else than a count. */
function emptyCounts(ids) {
  const counts = Object.create(null);
  for (const id of ids || []) counts[id] = 0n;
  return counts;
}

/**
 * Floor of the square root. Quadratic counting uses this on the gross
 * token weight so a larger holding still counts for more, but not in
 * proportion to the full balance. No floating point.
 */
export function integerSquareRoot(value) {
  const n = asBig(value);
  if (n < 0n) throw new Error('square root of a negative weight');
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/**
 * Quadratic count is the square root of the whole tokens, rounded down.
 * `decimals` 0 means the gross value is already in whole tokens.
 * Dust below one token counts as zero.
 */
export function quadraticVotes(gross, decimals = 0) {
  const scale = 10n ** BigInt(decimals || 0);
  const whole = asBig(gross) / scale;
  return integerSquareRoot(whole);
}

export function countedWeight(gross, weighting, decimals = 0) {
  const n = asBig(gross);
  return weighting === 'quadratic' ? quadraticVotes(n, decimals) : n;
}

export function hasWeightedMajority(votes, continuing) {
  return continuing > 0n && votes * 2n > continuing;
}

function sortIds(ids) {
  return [...ids].sort(compareText);
}

/**
 * @param {string[]} optionIds continuing candidates (abstain excluded)
 * @param {Array<{ choices: string[], weight: bigint }>} ballots
 */
export function computeWeightedIrv(optionIds, ballots) {
  const ids = sortIds((optionIds || []).map(String).filter((id) => id !== ABSTAIN_ID));
  const lists = [];
  for (const ballot of ballots || []) {
    const weight = asBig(ballot.weight);
    if (weight <= 0n) continue;
    const choices = (ballot.choices || []).map(String).filter((id) => id !== ABSTAIN_ID && ids.includes(id));
    if (!choices.length) continue;
    lists.push({ choices, weight });
  }
  const remaining = new Set(ids);
  const rounds = [];
  let tieBroken = false;
  let lastExhausted = 0n;
  if (!ids.length) {
    return { winner: null, tieBroken: false, exhausted: 0n, rounds };
  }
  const limit = ids.length + 2;
  for (let n = 1; n <= limit && remaining.size > 0; n += 1) {
    const counts = emptyCounts(remaining);
    let exhausted = 0n;
    for (const ballot of lists) {
      const pick = ballot.choices.find((id) => remaining.has(id));
      if (pick) counts[pick] += ballot.weight;
      else exhausted += ballot.weight;
    }
    lastExhausted = exhausted;
    let continuing = 0n;
    for (const id of remaining) continuing += counts[id];
    const remainingIds = sortIds([...remaining]);
    const byVotesDesc = [...remainingIds].sort((a, b) => {
      if (counts[a] === counts[b]) return compareText(a, b);
      return counts[a] > counts[b] ? -1 : 1;
    });
    const top = byVotesDesc[0];
    const second = byVotesDesc[1];
    const topVotes = top ? counts[top] : 0n;
    const majority = top ? hasWeightedMajority(topVotes, continuing) : false;
    const firstPlaceTie = Boolean(top && second && counts[top] === counts[second]);
    const done =
      remaining.size === 1 || continuing === 0n || majority || (remaining.size === 2 && firstPlaceTie);
    if (done) {
      let winner = null;
      let roundTie = false;
      if (continuing === 0n) {
        winner = null;
      } else if (remaining.size === 1) {
        winner = remainingIds[0];
      } else if (firstPlaceTie) {
        winner = firstPlaceTieWinner(top, second);
        roundTie = true;
        tieBroken = true;
      } else {
        winner = top;
      }
      rounds.push({
        round: n,
        counts,
        continuing,
        exhausted,
        remaining: remainingIds,
        eliminated: null,
        winner,
        ...(roundTie ? { tieBroken: true } : {}),
      });
      return { winner, tieBroken, exhausted, rounds };
    }
    const byVotesAsc = [...remainingIds].sort((a, b) => {
      if (counts[a] === counts[b]) return compareText(b, a);
      return counts[a] < counts[b] ? -1 : 1;
    });
    const low = byVotesAsc[0];
    const lowTie = byVotesAsc.find((id) => id !== low && counts[id] === counts[low]);
    const eliminated = lowTie ? lastPlaceTieEliminated(low, lowTie) : low;
    remaining.delete(eliminated);
    rounds.push({
      round: n,
      counts,
      continuing,
      exhausted,
      remaining: remainingIds,
      eliminated,
      winner: null,
    });
  }
  return { winner: null, tieBroken, exhausted: lastExhausted, rounds };
}

export function tallyWeightedPlurality(optionIds, ballots) {
  return tallyWeightedByType('plurality', optionIds, ballots);
}

/** Largest share of a weighted ballot. Shares are positive integers; the split is shares[i] / sum. */
const MAX_SHARE = 1_000_000;

/**
 * One count for plurality, approval and weighted (split) ballots.
 * - plurality: the whole weight goes to the first choice.
 * - approval: the whole weight goes to every approved option.
 * - weighted: the weight is split by `shares`, rounded down per option (the
 *   rounding remainder of each ballot, at most one base unit per option, is dropped).
 * `nonAbstain` is the weight of ballots that chose something other than Abstain
 * (for approval: the voters, not the sum of approvals).
 */
export function tallyWeightedByType(pollType, optionIds, ballots) {
  const ids = (optionIds || []).map(String);
  const counts = emptyCounts(ids);
  let nonAbstain = 0n;
  let roundingDust = 0n;
  for (const ballot of ballots || []) {
    const weight = asBig(ballot.weight);
    if (weight <= 0n) continue;
    const picks = (ballot.choices || []).map(String).filter((id) => Object.prototype.hasOwnProperty.call(counts, id));
    if (!picks.length) continue;
    if (pollType === 'approval') {
      const real = [...new Set(picks.filter((id) => id !== ABSTAIN_ID))];
      if (!real.length) {
        counts[ABSTAIN_ID] = (counts[ABSTAIN_ID] || 0n) + weight;
        continue;
      }
      for (const id of real) counts[id] += weight;
      nonAbstain += weight;
      continue;
    }
    if (pollType === 'weighted') {
      const shares = (ballot.shares || []).map((n) => asBig(n));
      const total = shares.reduce((sum, n) => sum + n, 0n);
      if (picks.length === 1 || total <= 0n || shares.length !== (ballot.choices || []).length) {
        counts[picks[0]] += weight;
        if (picks[0] !== ABSTAIN_ID) nonAbstain += weight;
        continue;
      }
      let given = 0n;
      (ballot.choices || []).map(String).forEach((id, i) => {
        if (!Object.prototype.hasOwnProperty.call(counts, id)) return;
        const part = (weight * shares[i]) / total;
        counts[id] += part;
        given += part;
        if (id !== ABSTAIN_ID) nonAbstain += part;
      });
      roundingDust += weight - given;
      continue;
    }
    const choice = picks[0];
    counts[choice] += weight;
    if (choice !== ABSTAIN_ID) nonAbstain += weight;
  }
  const contenders = ids.filter((id) => id !== ABSTAIN_ID);
  let top = null;
  let topWeight = null;
  let tie = false;
  for (const id of contenders) {
    const weight = counts[id];
    if (top == null || weight > topWeight) {
      top = id;
      topWeight = weight;
      tie = false;
    } else if (weight === topWeight) {
      tie = true;
      top = firstPlaceTieWinner(top, id);
    }
  }
  if (nonAbstain === 0n || topWeight === 0n) {
    return { counts, winner: null, tie: false, nonAbstain, roundingDust };
  }
  return { counts, winner: top, tie, nonAbstain, roundingDust };
}

export { MAX_SHARE };

export function quorumMet(quorum, participation, totalSupply) {
  if (!quorum) return true;
  const value = asBig(quorum.value);
  const part = asBig(participation);
  if (quorum.mode === 'absolute') return part >= value;
  const supply = asBig(totalSupply);
  return part * 10000n >= value * supply;
}

export function thresholdMet(passThresholdBps, winnerWeight, denominator) {
  if (passThresholdBps == null) return true;
  const bps = asBig(passThresholdBps);
  const num = asBig(winnerWeight);
  const den = asBig(denominator);
  if (den === 0n) return false;
  return num * 10000n >= bps * den;
}

/**
 * Counted ballots only. Weights are bigints. Abstain counts in participation.
 * `weighting` `quadratic` replaces each ballot weight with the square root of
 * the whole tokens before the count. Participation stays the gross sum, so turnout is
 * still a share of token supply. `decisionRule` `simple_majority` (plurality
 * polls) elects an option only when its counted weight is more than half of
 * the non-abstain counted weight. Omitted, plurality keeps most-votes.
 */
export function evaluateWeightedPoll({
  pollType,
  optionIds,
  ballots,
  quorum,
  passThresholdBps,
  totalSupply,
  weighting = 'gross',
  decisionRule = 'plurality',
  decimals = 0,
}) {
  const mode = weighting === 'quadratic' ? 'quadratic' : 'gross';
  const raw = (ballots || []).filter((b) => asBig(b.weight) > 0n);
  let participation = 0n;
  for (const ballot of raw) participation += asBig(ballot.weight);
  const countType = pollType === 'approval' || pollType === 'weighted' ? pollType : 'plurality';
  const grossCounts = tallyWeightedByType(countType, optionIds, raw).counts;
  const counted = raw.map((ballot) => ({
    choices: ballot.choices,
    shares: ballot.shares,
    weight: countedWeight(ballot.weight, mode, decimals),
  }));
  const supply = asBig(totalSupply);
  const turnoutBps = supply === 0n ? 0n : (participation * 10000n) / supply;
  const flags = [];
  if (!quorumMet(quorum, participation, supply)) flags.push('QUORUM_NOT_MET');

  if (participation === 0n) {
    return {
      participation,
      turnoutBps,
      counts: emptyCounts(optionIds),
      grossCounts,
      irv: null,
      winner: null,
      leader: null,
      tie: false,
      flags,
      outcome: 'NO_BALLOTS',
    };
  }

  if (pollType === 'ranked_irv') {
    const irv = computeWeightedIrv(optionIds, counted);
    const last = irv.rounds[irv.rounds.length - 1];
    const counts = emptyCounts(optionIds);
    if (last) {
      for (const [id, weight] of Object.entries(last.counts)) counts[id] = weight;
    }
    let abstain = 0n;
    for (const ballot of counted) {
      const prefs = (ballot.choices || []).map(String).filter((id) => id !== ABSTAIN_ID);
      if (!prefs.length) abstain += asBig(ballot.weight);
    }
    counts[ABSTAIN_ID] = abstain;
    if (irv.tieBroken) flags.push('TIE');
    const winnerWeight = irv.winner && last ? last.counts[irv.winner] || 0n : 0n;
    const denominator = last ? last.continuing : 0n;
    if (irv.winner && !thresholdMet(passThresholdBps, winnerWeight, denominator)) {
      flags.push('THRESHOLD_NOT_MET');
    }
    let outcome = 'WINNER';
    if (flags.includes('QUORUM_NOT_MET')) outcome = 'QUORUM_NOT_MET';
    else if (!irv.winner) outcome = 'NO_BALLOTS';
    else if (flags.includes('TIE')) outcome = 'TIE';
    else if (flags.includes('THRESHOLD_NOT_MET')) outcome = 'THRESHOLD_NOT_MET';
    return {
      participation,
      turnoutBps,
      counts,
      grossCounts,
      irv,
      winner: irv.winner,
      leader: irv.winner,
      tie: irv.tieBroken,
      flags,
      outcome,
    };
  }

  const plurality = tallyWeightedByType(countType, optionIds, counted);
  if (plurality.tie) flags.push('TIE');
  let winner = plurality.winner;
  let leader = plurality.tie ? null : plurality.winner;
  if (decisionRule === 'simple_majority') {
    if (plurality.tie) {
      winner = null;
    } else if (
      plurality.winner &&
      plurality.nonAbstain > 0n &&
      plurality.counts[plurality.winner] * 2n <= plurality.nonAbstain
    ) {
      flags.push('NO_MAJORITY');
      leader = plurality.winner;
      winner = null;
    }
  }
  const winnerWeight = winner ? plurality.counts[winner] : 0n;
  if (winner && !thresholdMet(passThresholdBps, winnerWeight, plurality.nonAbstain)) {
    flags.push('THRESHOLD_NOT_MET');
  }
  let outcome = 'WINNER';
  if (flags.includes('QUORUM_NOT_MET')) outcome = 'QUORUM_NOT_MET';
  else if (plurality.tie) outcome = 'TIE';
  else if (flags.includes('NO_MAJORITY')) outcome = 'NO_MAJORITY';
  else if (!winner) outcome = 'NO_BALLOTS';
  else if (flags.includes('THRESHOLD_NOT_MET')) outcome = 'THRESHOLD_NOT_MET';
  return {
    participation,
    turnoutBps,
    counts: plurality.counts,
    grossCounts,
    irv: null,
    winner,
    leader,
    tie: plurality.tie,
    flags,
    outcome,
    ...(countType === 'weighted' ? { roundingDust: plurality.roundingDust } : {}),
  };
}

/** The decision rule each format-2 question type uses. */
export function questionDecisionRule(pollType) {
  if (pollType === 'ranked_irv') return 'ranked_irv';
  if (pollType === 'approval') return 'approval';
  return 'simple_majority';
}

/**
 * Count a format-2 poll: every ballot answers every question, so participation,
 * turnout and quorum are the poll's; each question gets its own count and outcome.
 * ballots: [{ answers: [{ questionId, choices, shares }], weight }]
 */
export function evaluatePollQuestions({
  questions,
  ballots,
  quorum,
  passThresholdBps,
  totalSupply,
  weighting = 'gross',
  decimals = 0,
}) {
  const perQuestion = (questions || []).map((q) => {
    const rows = (ballots || []).map((ballot) => {
      const answer = (ballot.answers || []).find((a) => a.questionId === q.id) || null;
      return { choices: answer ? answer.choices : [], shares: answer ? answer.shares : [], weight: ballot.weight };
    });
    const decisionRule = questionDecisionRule(q.pollType);
    const math = evaluateWeightedPoll({
      pollType: q.pollType,
      optionIds: (q.options || []).map((o) => o.id),
      ballots: rows,
      quorum,
      passThresholdBps,
      totalSupply,
      weighting,
      decisionRule,
      decimals,
    });
    return { questionId: q.id, pollType: q.pollType, decisionRule, math };
  });
  let participation = 0n;
  for (const ballot of ballots || []) if (asBig(ballot.weight) > 0n) participation += asBig(ballot.weight);
  const supply = asBig(totalSupply);
  const turnoutBps = supply === 0n ? 0n : (participation * 10000n) / supply;
  const flags = [];
  if (!quorumMet(quorum, participation, supply)) flags.push('QUORUM_NOT_MET');
  let outcome;
  if (perQuestion.length === 1) outcome = perQuestion[0].math.outcome;
  else if (flags.includes('QUORUM_NOT_MET')) outcome = 'QUORUM_NOT_MET';
  else if (participation === 0n) outcome = 'NO_BALLOTS';
  else outcome = 'DECIDED';
  const single = perQuestion.length === 1 ? perQuestion[0].math : null;
  return {
    participation,
    turnoutBps,
    counts: single ? single.counts : {},
    grossCounts: single ? single.grossCounts : {},
    irv: single ? single.irv : null,
    winner: single ? single.winner : null,
    leader: single ? single.leader : null,
    tie: single ? single.tie : false,
    flags: single ? single.flags : flags,
    outcome,
    questions: perQuestion,
  };
}

function mapDec(counts) {
  return Object.fromEntries(Object.entries(counts || {}).map(([key, value]) => [key, decStr(value)]));
}

function serializeRounds(irv) {
  if (!irv) return null;
  return irv.rounds.map((round) => ({
    round: round.round,
    counts: mapDec(round.counts),
    continuing: decStr(round.continuing),
    exhausted: decStr(round.exhausted),
    remaining: round.remaining,
    eliminated: round.eliminated,
    winner: round.winner,
    ...(round.tieBroken ? { tieBroken: true } : {}),
  }));
}

/** Public tally body. Caller sets resultHash. Omit tally metadata. */
export function publicPollTally({
  pollId,
  closeBlock,
  math,
  withdrawnWeight,
  ballotsRoot,
  weighting = 'gross',
  decisionRule = 'plurality',
  snapshotRoot = null,
  snapshotBlock = null,
}) {
  const mode = weighting === 'quadratic' ? 'quadratic' : 'gross';
  const body = {
    pollId,
    closeBlock,
    participation: decStr(math.participation),
    withdrawnWeight: decStr(withdrawnWeight),
    turnoutBps: decStr(math.turnoutBps),
    weighting: mode,
    decisionRule,
    counts: mapDec(math.counts),
    irvRounds: serializeRounds(math.irv),
    outcome: math.outcome,
    flags: math.flags || [],
    winner: math.winner ?? null,
    ballotsRoot,
    binding: false,
    nfp: true,
    signal: SIGNAL_LABEL,
  };
  if (mode === 'quadratic') body.grossCounts = mapDec(math.grossCounts);
  if (math.outcome === 'NO_MAJORITY' && math.leader) body.leader = math.leader;
  if (Array.isArray(math.questions)) {
    body.ballotFormat = 2;
    body.questions = math.questions.map(({ questionId, pollType, decisionRule: rule, math: q }) => ({
      questionId,
      pollType,
      decisionRule: rule,
      counts: mapDec(q.counts),
      ...(mode === 'quadratic' ? { grossCounts: mapDec(q.grossCounts) } : {}),
      irvRounds: serializeRounds(q.irv),
      outcome: q.outcome,
      flags: q.flags || [],
      winner: q.winner ?? null,
      ...(q.outcome === 'NO_MAJORITY' && q.leader ? { leader: q.leader } : {}),
      ...(q.roundingDust != null ? { roundingDust: decStr(q.roundingDust) } : {}),
    }));
  }
  if (snapshotRoot) {
    body.snapshotRoot = snapshotRoot;
    body.snapshotBlock = Number(snapshotBlock);
  }
  return body;
}

/**
 * Count a poll's counted ballots, either format. Used by the Node's tally and
 * by the independent auditor, so both run the same arithmetic.
 * counted: [{ choices, answers?, weight }]
 */
export function evaluatePoll(poll, counted, totalSupply) {
  if (pollBallotFormat(poll) === 2) {
    return evaluatePollQuestions({
      questions: pollQuestions(poll),
      ballots: counted.map((b) => ({ answers: b.answers || [], weight: b.weight })),
      quorum: poll.quorum,
      passThresholdBps: poll.passThresholdBps,
      totalSupply,
      weighting: pollWeighting(poll),
      decimals: Number(poll.decimals || 0),
    });
  }
  return evaluateWeightedPoll({
    pollType: poll.pollType,
    optionIds: (poll.options || []).map((o) => o.id),
    ballots: counted,
    quorum: poll.quorum,
    passThresholdBps: poll.passThresholdBps,
    totalSupply,
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    decimals: Number(poll.decimals || 0),
  });
}
