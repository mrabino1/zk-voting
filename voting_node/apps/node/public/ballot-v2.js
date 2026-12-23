/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * Small helpers for votes on ZkVotingRollupV2 that need no program for proofs: for the pages and
 * for the server.
 */

import { t } from "./i18n.js";

/** True when voters' own devices make the ballots of this vote. */
export const isDeviceVote = (election) => Number(election?.rollupVersion ?? election?.rollup?.version) === 2;

const optionsOf = (q) => (q?.options?.length ? q.options.map((o) => String(o.label ?? o.text ?? o.id)) : ["Yes", "No"]);

/**
 * Are the questions that this site shows the ones that every guardian has signed, in the same
 * order? If not, a voter would mark one thing and vote for another.
 */
export function sameQuestions(manifest, election) {
  const [signed, shown] = [manifest?.questions || [], election?.questions || []];
  return (
    signed.length > 0 &&
    signed.length === shown.length &&
    signed.every((q, i) => {
      const [a, b] = [q.options, optionsOf(shown[i])];
      return q.text === String(shown[i].prompt || shown[i].text || "Question") && a.length === b.length && a.every((o, k) => o === b[k]);
    })
  );
}

/** The questions and options of a vote as they go to the guardians. `sameQuestions` compares them. */
export const questionsToSign = (election) =>
  (election.questions || []).map((q) => ({ text: String(q.prompt || q.text || "Question"), options: optionsOf(q) }));

/** One choice per question, as positions from 0; throws with what is missing. */
export function choicesOf(answers, questions) {
  const byId = new Map((answers || []).map((a) => [String(a.questionId), a]));
  return questions.map((q, i) => {
    const a = byId.get(String(q.id)) || answers?.[i] || {};
    const chosen = a.optionIds ?? (a.optionId != null ? [a.optionId] : a.ranking) ?? [];
    const several = questions.length > 1;
    const n = i + 1;
    if (chosen.length > 1) throw new Error(several ? t("vote.oneOptionFor", "Choose one answer to question {n}.", { n }) : t("vote.oneOption", "Choose one answer."));
    if (!chosen.length) throw new Error(several ? t("vote.anOptionFor", "Choose an answer to question {n} first.", { n }) : t("vote.anOption", "Choose an answer first."));
    const at = q.options.findIndex((o) => String(o.id) === String(chosen[0]));
    if (at < 0) throw new Error(several ? t("vote.noOptionFor", "That answer is not on this ballot, in question {n}.", { n }) : t("vote.noOption", "That answer is not on this ballot."));
    return at;
  });
}
