/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Results of a civic vote on the rollup, read from GET /api/elections/:id/rollup (which reads
 * ZkVotingRollup on L1). There is no node tally: after the cutoff the guardians each post a
 * decryption share of the final encrypted sum, and L1 checks the totals in finalizeResult.
 * A vote below its anonymity floor (minBallots) is Withheld: no totals are ever published.
 * L1 certifies one flat list of counts in option order; a vote with several questions is
 * split by the layout L1 stored (options per question), and each question's counts add up to
 * the ballot count (every ballot chooses one option per question).
 */

import { contestPhaseStrip, contestPlace, guardiansText, practiceNotice } from "./contests.js";
import { t } from "./i18n.js";
import { present } from "./nodes.js";

/** Rows, winners and headline of one question's slice of the certified counts. */
function questionModel(question, counts) {
  const options = Array.isArray(question?.options) ? question.options : [];
  const total = counts.reduce((a, b) => a + b, 0);
  const rows = counts.map((count, i) => ({
    id: options[i]?.id ?? String(i),
    label: options[i]?.label ?? options[i]?.text ?? t("info.optionFallback", { n: i + 1 }),
    count,
    share: total > 0 ? count / total : null,
  }));
  const top = Math.max(0, ...counts);
  const winners = top > 0 ? rows.filter((r) => r.count === top).map((r) => r.label) : [];
  const headline = winners.length > 1
    ? t("results.tieBetween", "Tie: {names}", { names: winners.join(", ") })
    : winners[0]
      ? t("results.wins", "{name} wins", { name: winners[0] })
      : t("results.nobodyVoted", "No votes");
  return { id: question?.id ?? null, prompt: question?.prompt || question?.text || "", rows, winners, headline };
}

/** Plain view model from the /rollup payload and the election's questions. Pure; tested. */
export function rollupResultsModel(view, election) {
  const l1 = view?.l1 || null;
  const status = l1?.status || (view?.published ? "unknown" : "draft");
  const allQuestions = Array.isArray(election?.questions) ? election.questions : [];
  const question = allQuestions[0] || {};
  const threshold = Number(l1?.threshold ?? view?.threshold ?? 0) || null;
  const guardians = Array.isArray(view?.guardians) ? view.guardians : [];
  const sharesPosted = guardians.filter((g) => g.sharesPosted).length;
  const closedOrLater = ["closed", "finalized", "withheld"].includes(status);
  const model = {
    status,
    // One question: its prompt heads the page. Several: each table carries its own.
    prompt: allQuestions.length > 1 ? "" : question.prompt || question.text || "",
    l1ElectionId: l1?.electionId ?? null,
    rollup: l1?.rollup ?? null,
    chainId: l1?.chainId ?? null,
    threshold,
    guardianCount: guardians.length,
    guardianNames: guardians.map((g) => String(g.label || "").trim()).filter(Boolean),
    sharesPosted,
    minBallots: Number(l1?.minBallots ?? view?.minBallots ?? 0) || null,
    // Turnout only once voting is over; never a live count.
    ballotCount: closedOrLater ? Number(l1?.ballotCount ?? 0) : null,
    /** Per question, once certified: `{ id, prompt, rows, winners, headline }`. */
    questions: null,
    /** The single question's rows and winners (null / empty for several questions). */
    rows: null,
    winners: [],
    resultHash: view?.result?.resultHash ?? null,
    headline: "",
    detail: "",
  };

  switch (status) {
    case "draft":
      model.headline = t("results.care.draft", "Being prepared");
      model.detail = t("results.care.draftDetail", "The election office is still preparing this vote.");
      break;
    case "keygen":
      model.headline = t("results.care.keygen", "The guardians make the key");
      model.detail = t("results.care.keygenDetail", "Each of the {total} guardians makes a part of the key. {needed} of them together can open the total, and no fewer.", { total: model.guardianCount, needed: threshold ?? "k" });
      break;
    case "scheduled":
      model.headline = t("civicOffice.part.voting");
      model.detail = t("results.care.votingDetail", "Ballots are closed in the voters’ browsers and added up while they are closed. Nothing is opened before the end, and then only the total.");
      break;
    case "closing":
      model.headline = t("results.care.closing", "Ending");
      model.detail = t("results.care.closingDetail", "The last ballots are on their way to Ethereum.");
      break;
    case "closed":
      model.headline = t("results.care.opening", "Waiting for the guardians");
      model.detail = t("results.care.openingDetail", "{done} of the {needed} guardians that are needed have opened their part of the total.", { done: sharesPosted, needed: threshold ?? "?" });
      break;
    case "finalized": {
      const counts = (view?.result?.counts || []).map(Number);
      // The layout L1 stored; without it (an older payload), one question of every option.
      const sizes = Array.isArray(l1?.questionSizes) && l1.questionSizes.length ? l1.questionSizes.map(Number) : [counts.length];
      let at = 0;
      model.questions = sizes.map((size, q) => {
        const slice = counts.slice(at, at + size);
        at += size;
        return questionModel(allQuestions[q], slice);
      });
      if (model.questions.length === 1) {
        model.rows = model.questions[0].rows;
        model.winners = model.questions[0].winners;
        model.headline = model.questions[0].headline;
      } else {
        model.headline = t("results.care.manyQuestions", "Results of {count} questions", { count: model.questions.length });
      }
      model.detail = t("results.care.certified", "Checked by Ethereum: the guardians opened only the total, and these are its numbers.");
      break;
    }
    case "withheld":
      model.headline = t("results.care.withheld", "No result");
      model.detail = model.minBallots == null
        ? t("results.care.withheldFew", "Too few people voted. A total of so few ballots could show how somebody voted, so it stays closed.")
        : t("results.care.withheldDetail", "Fewer than {least} people voted. A total of so few ballots could show how somebody voted, so it stays closed.", { least: model.minBallots });
      break;
    case "halted":
      model.headline = t("results.care.halted", "Stopped");
      model.detail = t("results.care.haltedDetail", "This vote was stopped on Ethereum. There will be no result.");
      break;
    default:
      model.headline = t("results.care.unknown", "Not known");
      model.detail = t("results.care.unknownDetail", "This site could not ask Ethereum about this vote.");
  }
  if (view?.version === 2) {
    // A vote on ZkVotingRollupV2 goes other ways, and L1 checks more of it.
    const key = { dealing: "signing", creating: "signing", closing: "closing" }[view.stage] || view.stage;
    const vars = { done: view.stage === "opening" ? sharesPosted : guardians.filter((g) => g.signed).length, total: model.guardianCount, needed: threshold, least: model.minBallots };
    if (key !== "counted") model.headline = t(`results.device.${key}`);
    model.detail = t(`results.device.${key}Detail`, vars);
    if (key === "counted" && view.believed) model.detail = t("results.care.believed", "These are the sums that this site gave. The contract on this network believed it without a proof. That is good enough for practice, and for nothing else.");
    if (view.late) model.detail = t("results.device.lateDetail");
  }
  return model;
}

function percent(share) {
  return share == null ? "—" : `${Math.round(share * 1000) / 10}%`;
}

export async function renderRollupResults(main, ctx, election) {
  const { h, api, formatTime, electionStateInfo } = ctx;
  let view = null;
  let error = "";
  try {
    view = await api(`/api/elections/${encodeURIComponent(election.id)}/rollup`);
  } catch (err) {
    error = err.message || t("results.care.unreadable", "This site could not ask Ethereum about this vote.");
  }
  const m = rollupResultsModel(view, election);
  const st = electionStateInfo(election.state, election.cancelled);
  const row = (label, value, hex) =>
    value == null || value === "" ? null : h("li", {}, h("span", { class: "lbl", text: label }), h("span", { class: hex ? "hex" : "", text: String(value) }));

  main.replaceChildren(...present(
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: contestPlace(election) }),
      h("h1", { text: election.title || t("results.title") }),
      h(
        "p",
        { class: "cluster" },
        h("span", { class: `status-pill ${st.className}`, text: st.label }),
        h("span", { class: "status-pill status-created", text: t("results.civicOnL1", "Civic vote on Ethereum") })
      ),
      contestPhaseStrip(h, election, { tabs: true, l1: view?.l1 || (view && !view.published ? { status: "draft" } : null) }),
      practiceNotice(h, { practice: view?.practice ?? election.practice }),
      m.prompt ? h("p", { class: "lede", text: m.prompt }) : null
    ),
    error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: error })) : null,
    h(
      "section",
      { class: `panel results-rollup results-${m.status}`, "aria-labelledby": "rollup-result-h" },
      h("h2", { id: "rollup-result-h", text: m.headline }),
      h("p", { text: m.detail }),
      view?.tooLate ? h("p", { class: "notice notice-warn", id: "results-too-late", text: t("results.device.tooLate", { count: view.tooLate }) }) : null,
      ...(m.questions || []).map((q, i) =>
        h(
          "table",
          { class: "results-table" },
          m.questions.length > 1 ? h("caption", { text: `${i + 1}. ${q.prompt || t("info.questionFallback", { n: i + 1 })}: ${q.headline}` }) : null,
          h("thead", {}, h("tr", {}, h("th", { scope: "col", text: t("results.option") }), h("th", { scope: "col", text: t("results.votes", "Votes") }), h("th", { scope: "col", text: t("results.share") }))),
          h(
            "tbody",
            {},
            ...q.rows.map((r) =>
              h(
                "tr",
                { class: q.winners.includes(r.label) ? "is-winner" : "" },
                h("th", { scope: "row", text: r.label }),
                h("td", { text: String(r.count) }),
                h("td", { text: percent(r.share) })
              )
            )
          )
        )
      )
    ),
    h(
      "section",
      { class: "panel", "aria-labelledby": "rollup-record-h" },
      h("h2", { id: "rollup-record-h", text: t("common.publicRecord", "Public record") }),
      h(
        "ul",
        { class: "meta-list" },
        row(t("guardian.v2.closes"), election.cutoffTime ? formatTime(election.cutoffTime) : null),
        row(t("results.cast", "Ballots"), m.ballotCount),
        row(t("results.floor", "Ballots needed for a result"), m.minBallots != null ? t("results.blockBallots", { count: m.minBallots }) : null),
        row(t("guardian.v2.guardians"), m.guardianCount ? guardiansText({ total: m.guardianCount, needed: m.threshold, names: m.guardianNames }) : null),
        row(t("results.l1Election", "Number on Ethereum"), m.l1ElectionId),
        row(
          t("results.contract", "Contract"),
          !m.rollup
            ? null
            : view?.l1?.l2Id
              ? t("results.contractOnL2", "{address} (network {chain}, L2 {l2})", { address: m.rollup, chain: m.chainId, l2: view.l1.l2Id })
              : t("results.contractOnChain", "{address} (network {chain})", { address: m.rollup, chain: m.chainId }),
          true
        ),
        row(view?.version === 2 ? t("results.device.transaction") : t("results.hash", "Fingerprint of the result"), m.resultHash, true)
      )
    ),
    h(
      "div",
      { class: "toolbar" },
      h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: t("chrome.navElections") }),
      h("a", { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id)}`, "data-nav": "", text: t("results.ballot") })
    )
  ));
}
