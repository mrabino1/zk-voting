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
    throw new Error("The node did not return a ballot context for this vote.");
  }
  if (ctx.status !== "scheduled") {
    throw new Error(`This vote is ${ctx.status} on L1 and does not take ballots.`);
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
    throw new Error("The ballot and the L1 election disagree on the questions.");
  }
  if (list.length !== questions.length) {
    throw new Error(`Answer every question (this ballot has ${questions.length}).`);
  }
  const byId = new Map(list.filter((a) => a?.questionId != null).map((a) => [String(a.questionId), a]));
  return questions.map((q, i) => {
    const a = (byId.size ? byId.get(String(q.id)) : list[i]) || {};
    const which = questions.length > 1 ? ` for question ${i + 1}` : "";
    if (Array.isArray(a.ranking) && a.ranking.length > 1) throw new Error(`Choose exactly one option${which}.`);
    if (Array.isArray(a.optionIds) && a.optionIds.length > 1) throw new Error(`Choose exactly one option${which}.`);
    const selected = a.ranking?.[0] ?? a.optionIds?.[0] ?? a.optionId ?? a.choice;
    if (selected == null || selected === "") throw new Error(`Choose an option${which} before casting your ballot.`);
    const index = q.options.findIndex((o) => String(o.id) === String(selected));
    if (index < 0) throw new Error(`That option is not on this ballot${which}.`);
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
  if (!r) return "The operator has no record of this ballot yet.";
  switch (r.status) {
    case "pending":
      return "Received by the operator. It goes into the next batch on L1; batches are grouped to save gas, so this can take up to about ten minutes, and always happens before the vote closes.";
    case "committed":
      return `In batch ${r.batchNumber}, committed to L1${r.l1Tx ? ` (transaction ${short(r.l1Tx)})` : ""}. Awaiting execution.`;
    case "executed":
    case "settled":
      return `Settled on L1 in batch ${r.batchNumber}. It is in the encrypted sum.`;
    case "rejected":
      return `Rejected by the batch: ${r.reason || "no reason given"}. This ballot is not counted. You can cast your ballot again.`;
    default:
      return `Status: ${r.status}.`;
  }
}

function short(hex) {
  const s = String(hex);
  return s.length > 14 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s;
}
