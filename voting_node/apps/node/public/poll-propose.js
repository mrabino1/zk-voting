/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * Propose a token poll as an ERC-20 holder (POLL_PROPOSERS=holders or both).
 * The holder signs the exact poll parameters with the address that holds the
 * tokens. The Node checks the holding at a finalized block and schedules it.
 */

import { contestPanel } from "./contests.js";
import { t } from "./i18n.js";
import { connectWithPicker, signWithWallet } from "./poll-voter-tools.js";
import { parseQuestionsText, percentToBps, toUnix, isoLocal } from "./token-poll-admin.js";

function thresholdText(rules) {
  const th = rules?.threshold;
  if (!th) return "—";
  if (th.kind === "bps_of_supply") return t("polls.proposeThresholdPct", { pct: String(Number(th.value) / 100) });
  return t("polls.proposeThresholdUnits", { units: th.value });
}

function hours(seconds) {
  return String(Math.round((Number(seconds) / 3600) * 10) / 10);
}

/** The body the API takes, from the form fields. Exported for tests. */
export function proposalParams(fields) {
  const type = fields.type;
  const out = {
    title: fields.title.trim(),
    summary: fields.summary.trim(),
    body: fields.body,
    discussionUrl: fields.discussionUrl.trim() || null,
    weightSource: fields.weightSource,
    startTime: toUnix(fields.start),
    cutoffTime: toUnix(fields.cutoff),
    allowRevote: Boolean(fields.allowRevote),
    passThresholdBps: percentToBps(fields.threshold),
    quorum: fields.quorum.trim() ? { mode: "bps_of_supply", value: String(percentToBps(fields.quorum)) } : null,
  };
  if (fields.weightSource === "erc20_votes" && fields.snapshot) out.snapshotTime = toUnix(fields.snapshot);
  if (fields.weightSource !== "erc20_votes" && fields.holdFrom) out.holdFrom = fields.holdFrom;
  if (type === "multi") {
    const questions = parseQuestionsText(fields.questions);
    out.pollType = questions.length === 1 ? questions[0].pollType : "multi";
    out.questions = questions;
  } else {
    out.pollType = type;
    out.options = fields.options
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (type === "approval" && String(fields.maxSelections || "").trim()) out.maxSelections = Number(fields.maxSelections);
  }
  return out;
}

export async function renderPollPropose(main, ctx) {
  const { h } = ctx;
  ctx.setTitle(t("polls.proposeTitle"));
  const config = await ctx.api("/api/config");
  const rules = config.pollProposals || {};
  if (!rules.holders) {
    main.replaceChildren(
      h(
        "section",
        { class: "page" },
        h("h1", { text: t("polls.proposeTitle") }),
        h("p", { class: "notice", "data-testid": "propose-off", text: t("polls.proposeOff") }),
        h("p", {}, h("a", { href: "/polls", "data-nav": "", text: t("polls.back") }))
      )
    );
    return;
  }
  const token = { tokenChainId: config.votingToken?.chainId || 1 };
  const session = {};
  let address = "";
  const picker = h("div", {});
  const status = h("div", { "data-testid": "propose-status", "aria-live": "polite" });

  function field(id, label, input, hint) {
    return h(
      "div",
      { class: "field" },
      h("label", { class: "field-label", for: id, text: label }),
      input,
      hint ? h("p", { class: "field-hint", text: hint }) : null
    );
  }
  const input = (id, attrs = {}) => h("input", { id, ...attrs });
  const area = (id, rows, attrs = {}) => h("textarea", { id, rows: String(rows), ...attrs });
  const startDefault = new Date(Date.now() + (Number(rules.minDelaySeconds || 0) + 3600) * 1000);
  const cutoffDefault = new Date(startDefault.getTime() + Math.max(Number(rules.minDurationSeconds || 86400), 86400) * 1000);

  const typeSelect = h(
    "select",
    { id: "pp-type", onChange: () => syncType() },
    h("option", { value: "plurality", text: t("pollAdmin.ballotSingle") }),
    h("option", { value: "ranked_irv", text: t("pollAdmin.ballotRanked") }),
    h("option", { value: "approval", text: t("pollAdmin.ballotApproval") }),
    h("option", { value: "weighted", text: t("pollAdmin.ballotWeighted") }),
    h("option", { value: "multi", text: t("pollAdmin.ballotMulti") })
  );
  const optionsField = field("pp-options", t("pollAdmin.options"), area("pp-options", 4, { value: "Yes\nNo" }));
  const maxField = field("pp-maxsel", t("pollAdmin.maxSelections"), input("pp-maxsel", { inputmode: "numeric" }), t("pollAdmin.maxSelectionsHint"));
  const questionsField = field(
    "pp-questions",
    t("pollAdmin.questions"),
    area("pp-questions", 10, { spellcheck: "false" }),
    t("pollAdmin.questionsHint")
  );
  const weightSelect = h(
    "select",
    { id: "pp-weight", onChange: () => syncType() },
    h("option", { value: "balance_hold", text: t("pollAdmin.credentialHold") }),
    h("option", { value: "erc20_votes", text: t("pollAdmin.credentialVotes") })
  );
  const snapshotField = field("pp-snapshot", t("pollAdmin.snapshotTime"), input("pp-snapshot", { type: "datetime-local" }), t("pollAdmin.snapshotTimeHint"));

  const holdField = field(
    "pp-holdfrom",
    t("pollAdmin.holdFrom"),
    h(
      "select",
      { id: "pp-holdfrom" },
      h("option", { value: "start", text: t("pollAdmin.holdFromStart") }),
      h("option", { value: "vote", text: t("pollAdmin.holdFromVote") })
    ),
    t("pollAdmin.holdFromHint")
  );

  function syncType() {
    const type = typeSelect.value;
    optionsField.hidden = type === "multi";
    maxField.hidden = type !== "approval";
    questionsField.hidden = type !== "multi";
    snapshotField.hidden = weightSelect.value !== "erc20_votes";
    holdField.hidden = weightSelect.value === "erc20_votes";
  }

  const form = h(
    "form",
    { class: "form-grid", novalidate: true, "data-testid": "propose-form" },
    field("pp-title", t("pollAdmin.title"), input("pp-title", { maxlength: "200", required: true })),
    field("pp-summary", t("pollAdmin.summary"), area("pp-summary", 2, { maxlength: "600" })),
    field("pp-body", t("pollAdmin.proposal"), area("pp-body", 6, { maxlength: "8000" })),
    field("pp-discussion", t("pollAdmin.discussion"), input("pp-discussion", { type: "url", spellcheck: "false" })),
    field("pp-type", t("pollAdmin.ballot"), typeSelect),
    optionsField,
    maxField,
    questionsField,
    field("pp-weight", t("pollAdmin.credential"), weightSelect),
    snapshotField,
    holdField,
    field("pp-start", t("pollAdmin.start"), input("pp-start", { type: "datetime-local", value: isoLocal(startDefault) })),
    field("pp-cutoff", t("pollAdmin.cutoff"), input("pp-cutoff", { type: "datetime-local", value: isoLocal(cutoffDefault) })),
    field("pp-quorum", t("polls.proposeQuorum"), input("pp-quorum", { inputmode: "decimal" })),
    field("pp-threshold", t("pollAdmin.threshold"), input("pp-threshold", { inputmode: "decimal" }), t("pollAdmin.thresholdHint")),
    field(
      "pp-revote",
      t("pollAdmin.revote"),
      h("select", { id: "pp-revote" }, h("option", { value: "no", text: t("pollAdmin.revoteNo") }), h("option", { value: "yes", text: t("pollAdmin.revoteYes") }))
    ),
    h("button", { type: "submit", class: "btn", "data-testid": "propose-sign", text: t("polls.proposeSign") })
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.replaceChildren(h("p", { text: t("common.loading") }));
    try {
      const value = (id) => form.querySelector(`#${id}`).value;
      const params = proposalParams({
        type: typeSelect.value,
        title: value("pp-title"),
        summary: value("pp-summary"),
        body: value("pp-body"),
        discussionUrl: value("pp-discussion"),
        options: value("pp-options"),
        maxSelections: value("pp-maxsel"),
        questions: value("pp-questions"),
        weightSource: weightSelect.value,
        holdFrom: value("pp-holdfrom"),
        snapshot: value("pp-snapshot"),
        start: value("pp-start"),
        cutoff: value("pp-cutoff"),
        quorum: value("pp-quorum"),
        threshold: value("pp-threshold"),
        allowRevote: value("pp-revote") === "yes",
      });
      if (!address) address = await connectWithPicker(h, picker, session);
      const typed = await ctx.api("/api/polls/proposals/typed-data", {
        method: "POST",
        body: { proposer: address, params },
      });
      const sig = await signWithWallet(h, session, token, typed.typedData, status);
      const out = await ctx.api("/api/polls/proposals", {
        method: "POST",
        body: { proposer: address, params, issuedAt: typed.issuedAt, sig },
      });
      status.replaceChildren(
        h("p", { class: "notice", role: "status", text: t("polls.proposeDone") }),
        h("p", {}, h("a", { class: "btn", href: `/polls/${encodeURIComponent(out.poll.id)}`, "data-nav": "", text: out.poll.title }))
      );
    } catch (err) {
      status.replaceChildren(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
    }
  });

  syncType();
  main.replaceChildren(
    h(
      "section",
      { class: "page" },
      h("nav", { class: "crumbs", "aria-label": t("polls.trail", "Where you are") }, h("a", { href: "/polls", "data-nav": "", text: t("polls.back") })),
      h("h1", { text: t("polls.proposeTitle") }),
      h("p", { class: "lede", text: t("polls.proposeLede") }),
      contestPanel(
        h,
        t("polls.proposeRules"),
        h(
          "ul",
          { "data-testid": "propose-rules" },
          h("li", { text: `${t("polls.proposeThreshold")}: ${thresholdText(rules)} (${rules.weight === "votes" ? t("pollAdmin.credentialVotes") : t("pollAdmin.credentialHold")})` }),
          h("li", { text: t("polls.proposeTiming", { delay: hours(rules.minDelaySeconds), min: hours(rules.minDurationSeconds), max: hours(rules.maxDurationSeconds) }) }),
          h("li", { text: t("polls.proposeLimit", { n: String(rules.maxActivePerProposer) }) }),
          rules.maxActive ? h("li", { text: t("polls.proposeSiteLimit", { n: String(rules.maxActive) }) }) : null,
          h("li", { text: t("polls.proposeModeration") })
        )
      ),
      form,
      picker,
      status
    )
  );
}
