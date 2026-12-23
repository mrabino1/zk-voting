/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Civic vote on the rollup (smart-contracts/docs/ROLLUP.md), the browser's part:
 *   1. GET /api/elections/:id/rollup/ballot-context: L1 election id, chain, rollup, joint key, and
 *      the questions with their options (the layout L1 stored: options per question).
 *   2. The passkey wallet gives the nullifier Poseidon(nullifierSecret, l1ElectionId).
 *   3. encryptBallot: one exponential-ElGamal ciphertext per option under the guardians' joint key,
 *      with proofs that each is 0 or 1 and that each question's options sum to 1 (one choice per
 *      question; a voter skips a question by choosing its "Abstain" option, if the ballot has one).
 *      Only the final sums are ever decrypted.
 *   4. POST /vote with the vote pass and no cookies; the node relays to the L2 operator.
 *   5. POST /rollup/receipts, also without cookies: pending → committed (batch, L1 tx) → executed.
 * Nothing here returns or stores the choice.
 */

import * as bc from "./ballot-crypto.js";
import { t } from "./i18n.js";

/** True when this election's ballots go to the rollup instead of the node. */
export function isRollupVote(election) {
  return election?.chainMode === "rollup" && election?.rollupElectionId != null;
}

export const ROLLUP_MAX_OPTIONS = bc.MAX_OPTIONS;
export const ROLLUP_MAX_QUESTIONS = bc.MAX_QUESTIONS;

/** Options a question will have once normalized (the Node fills Yes / No for a bare YES_NO). */
export function rollupOptionCount(question) {
  const given = Array.isArray(question?.options) ? question.options.length : 0;
  return given === 0 && String(question?.type || "YES_NO").toUpperCase() === "YES_NO" ? 2 : given;
}

/**
 * Why `questions` cannot run as a civic vote on the rollup (empty when they can): 1 to 4
 * questions, each with at least 2 options and one choice, at most 8 options in all
 * (smart-contracts/src/libraries/BallotLayout.sol). A question voters may skip needs an
 * explicit option such as "Abstain".
 */
export function rollupBallotProblems(questions) {
  const qs = Array.isArray(questions) ? questions : [];
  const problems = [];
  if (qs.length < 1 || qs.length > ROLLUP_MAX_QUESTIONS) {
    problems.push(`A civic vote has 1 to ${ROLLUP_MAX_QUESTIONS} questions (it has ${qs.length}).`);
  }
  let total = 0;
  qs.forEach((q, i) => {
    const n = rollupOptionCount(q);
    total += n;
    const name = qs.length > 1 ? `Question ${i + 1}` : "The question";
    if (n < 2) problems.push(`${name} needs at least 2 options (it has ${n}).`);
    const type = String(q?.type || "").toUpperCase();
    if (type === "RANKED") problems.push(`${name} is ranked; a civic vote counts one choice per question.`);
    if (type === "MULTI_CHOICE" && Number(q?.maxSelections ?? 2) > 1) {
      problems.push(`${name} lets voters pick several options; a civic vote counts one choice per question.`);
    }
  });
  if (total > ROLLUP_MAX_OPTIONS) {
    problems.push(`A civic vote has at most ${ROLLUP_MAX_OPTIONS} options over all its questions (it has ${total}).`);
  }
  return problems;
}

/** Options per question of a civic vote; throws with the problems when it cannot run on the rollup. */
export function rollupQuestionSizes(questions) {
  const problems = rollupBallotProblems(questions);
  if (problems.length) throw new Error(problems.join(" "));
  return questions.map(rollupOptionCount);
}

export async function loadBallotContext(api, electionId) {
  const ctx = await api(`/api/elections/${encodeURIComponent(electionId)}/rollup/ballot-context`);
  if (!ctx || ctx.electionId == null || !Array.isArray(ctx.questions) || !ctx.questions.length) {
    throw new Error(t("vote.noContext", "The site did not say what your ballot needs. Load the page again."));
  }
  if (ctx.status !== "scheduled") {
    throw new Error(t("vote.statusOnL1", "On Ethereum this vote is “{status}”, and it takes no ballots now.", { status: ctx.status }));
  }
  return ctx;
}

/**
 * One choice per question: the selected option's position within its question, in the
 * context's question order. Answers match questions by `questionId` (or by position when they
 * carry none). A question with no selection is refused rather than counted for its first
 * option: a voter who wants to skip one chooses its "Abstain" option.
 */
export function rollupChoices(answers, context) {
  const list = Array.isArray(answers) ? answers : [];
  const questions = context.questions;
  const sizes = (context.questionSizes || []).map(Number);
  if (sizes.length !== questions.length || questions.some((q, i) => q.options.length !== sizes[i])) {
    throw new Error(t("vote.fixed.otherLayout", "The questions here are not the ones on Ethereum. Do not vote; tell the election office."));
  }
  if (list.length !== questions.length) {
    throw new Error(t("vote.answerEvery", "Answer every question. This ballot has {count}.", { count: questions.length }));
  }
  const byId = new Map(list.filter((a) => a?.questionId != null).map((a) => [String(a.questionId), a]));
  return questions.map((q, i) => {
    const a = (byId.size ? byId.get(String(q.id)) : list[i]) || {};
    const several = questions.length > 1;
    const n = i + 1;
    if ([a.ranking, a.optionIds].some((picked) => Array.isArray(picked) && picked.length > 1)) {
      throw new Error(several ? t("vote.oneOptionFor", "Choose one answer to question {n}.", { n }) : t("vote.oneOption", "Choose one answer."));
    }
    const selected = a.ranking?.[0] ?? a.optionIds?.[0] ?? a.optionId ?? a.choice;
    if (selected == null || selected === "") {
      throw new Error(several ? t("vote.anOptionFor", "Choose an answer to question {n} first.", { n }) : t("vote.anOption", "Choose an answer first."));
    }
    const index = q.options.findIndex((o) => String(o.id) === String(selected));
    if (index < 0) throw new Error(several ? t("vote.noOptionFor", "That answer is not on this ballot, in question {n}.", { n }) : t("vote.noOption", "That answer is not on this ballot."));
    return index;
  });
}

/** Encrypt and prove the ballot. Returns the JSON body fields for POST /vote (no vote pass). */
export function encryptRollupBallot({ context, choices, nullifier }) {
  const ctx = bc.contextOf({ chainId: BigInt(context.chainId), rollup: context.rollup });
  const ballot = bc.encryptBallot({
    ctx,
    electionId: BigInt(context.electionId),
    nullifier: BigInt(nullifier),
    jointKey: bc.fromJSONSafe(context.jointKey),
    questionSizes: context.questionSizes.map(Number),
    choices,
  });
  return bc.toJSONSafe({ nullifier: BigInt(nullifier), ciphertexts: ballot.ciphertexts, proof: ballot.proof });
}

/** What L1 will record for this ballot. Computed here, so the receipt does not depend on the node. */
export const rollupBallotCommitment = (ballot) => bc.ballotCommitment(bc.fromJSONSafe(ballot.ciphertexts)).toString();

/**
 * Look a ballot up by its nullifier. Without cookies, and with the nullifier in the body rather
 * than the address: a request that carried both would tell the node who cast that ballot.
 */
export async function fetchRollupReceipt(api, electionId, nullifier) {
  try {
    return await api(`/api/elections/${encodeURIComponent(electionId)}/rollup/receipts`, {
      method: "POST",
      credentials: "omit",
      body: { nullifier: String(nullifier) },
    });
  } catch (err) {
    if (err?.status === 404) return null;
    throw err;
  }
}

/** Plain-language status of a rollup receipt. Never mentions the choice. */
export function describeRollupReceipt(r) {
  if (!r) return t("vote.care.noRecord", "Nothing is known about this ballot yet.");
  switch (r.status) {
    case "pending":
      return t("vote.care.pending", "Your ballot has arrived. It goes to Ethereum together with others, which can take about ten minutes, and always happens before the vote closes.");
    case "committed":
      return r.l1Tx
        ? t("vote.care.committedIn", "Your ballot is on Ethereum, in batch {batch} (transaction {transaction}). It still has to be processed.", { batch: r.batchNumber, transaction: short(r.l1Tx) })
        : t("vote.care.committed", "Your ballot is on Ethereum, in batch {batch}. It still has to be processed.", { batch: r.batchNumber });
    case "executed":
    case "settled":
      return t("vote.care.settled", "Your ballot counts. It is on Ethereum, in batch {batch}.", { batch: r.batchNumber });
    case "rejected":
      return t("civicRoll.recast.rejected", { reason: r.reason || t("civicRoll.recast.noReason") });
    default:
      return t("vote.care.status", "It stands at: {status}.", { status: r.status });
  }
}

function short(hex) {
  const s = String(hex);
  return s.length > 14 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s;
}
