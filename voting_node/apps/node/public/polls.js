/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * Token polls use the same contest layout as civic elections.
 * Holding or delegating the token is the credential. The choice is public
 * after the disclosure hour. A civic election is the secret ballot.
 */

import {
  contestCard,
  contestFacts,
  contestGrid,
  contestMeter,
  contestPanel,
  contestSplit,
  contestStats,
  contestTabs,
  contestTags,
  shortContestId,
  windowPercent,
} from "./contests.js";
import { t } from "./i18n.js";
import {
  connectWithPicker,
  ensurePollChain,
  otherDevicePanel,
  phonePanel,
  pollDelegationTools,
  richReceiptView,
  sendDelegate,
  signWithWallet,
  wrapperPanel,
} from "./poll-voter-tools.js";

function banner(h) {
  if (typeof document !== "undefined" && document.documentElement?.dataset?.clientHost === "1") return null;
  return h(
    "p",
    { class: "poll-signal", role: "note", "data-testid": "poll-signal" },
    h("strong", { text: t("polls.signal") }),
    " · ",
    t("polls.nfpFooter")
  );
}

function formatUnits(raw, decimals) {
  let n;
  try {
    n = BigInt(raw ?? "0");
  } catch {
    return String(raw ?? "0");
  }
  const d = Number(decimals || 0);
  if (!Number.isInteger(d) || d <= 0) return n.toString();
  const base = 10n ** BigInt(d);
  const whole = n / base;
  const frac = (n % base).toString().padStart(d, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

function weightLabel(raw, poll) {
  const shown = formatUnits(raw, poll?.decimals);
  const symbol = poll?.tokenSymbol ? ` ${poll.tokenSymbol}` : "";
  return `${shown}${symbol}`;
}

function weightWithUnits(raw, poll) {
  return `${weightLabel(raw, poll)} (${raw} ${t("polls.baseUnits")})`;
}

function countedLabel(raw, poll) {
  if ((poll?.weighting || "gross") === "quadratic") return String(raw ?? "0");
  return weightLabel(raw, poll);
}

function sharePercent(weight, total) {
  let w;
  let sum;
  try {
    w = BigInt(weight || "0");
    sum = BigInt(total || "0");
  } catch {
    return 0;
  }
  if (sum <= 0n) return 0;
  const bps = (w * 10000n) / sum;
  return Number(bps) / 100;
}

function optionLabel(poll, id) {
  const row = (poll?.options || []).find((o) => o.id === id);
  if (row) return row.id === "abstain" ? t("polls.abstain") : row.label;
  return id === "abstain" ? t("polls.abstain") : String(id);
}

/** A question's options in the shape optionLabel and countBars expect. */
function questionView(poll, q) {
  return { ...poll, options: q?.options || [] };
}

function questionTypeLabel(q) {
  if (q.pollType === "approval") return t("polls.typeApproval", { max: String(q.maxSelections ?? "") });
  if (q.pollType === "weighted") return t("polls.typeWeighted");
  if (q.pollType === "ranked_irv") return t("polls.typeIrv");
  return t("polls.typePlurality");
}

function isFormat2(poll) {
  return Number(poll?.ballotFormat) === 2 && Array.isArray(poll.questions);
}

function weightingLabel(poll) {
  return poll?.weighting === "quadratic" ? t("polls.weightQuadratic") : t("polls.weightGross");
}

function ruleLabel(poll) {
  if (poll?.pollType === "ranked_irv" || poll?.decisionRule === "ranked_irv") return t("polls.typeIrv");
  if (poll?.decisionRule === "plurality") return t("polls.ruleMost");
  if (poll?.decisionRule === "per_question") return t("polls.perQuestion");
  if (poll?.decisionRule === "approval") return t("polls.typeApproval", { max: String(poll.questions?.[0]?.maxSelections ?? "") });
  return t("polls.ruleMajority");
}

function weightModeLabel(poll) {
  return poll?.weightSource === "erc20_votes" ? t("polls.weightVotes") : t("polls.weightHold");
}

function votesMode(poll) {
  return poll?.weightSource === "erc20_votes";
}

function hPage(h, children) {
  return h("div", { class: "poll-page contest-page" }, ...children);
}

// EIP-6963 wallet discovery with a picker, then window.ethereum (poll-voter-tools.js).
async function connectWallet(h, pickerMount, session) {
  return connectWithPicker(h, pickerMount, session);
}

/**
 * Ranking: the options you accept, best first. Nothing is ranked for you, because the order
 * of the list is not your order, and leaving an option out is a choice too.
 */
function rankPicker(h, poll, order, redraw) {
  const left = (poll.options || []).map((o) => o.id).filter((id) => id !== "abstain" && !order.includes(id));
  function move(from, to) {
    if (to < 0 || to >= order.length || from === to) return;
    const [row] = order.splice(from, 1);
    order.splice(to, 0, row);
    redraw();
  }
  const button = (key, label, attrs) =>
    h("button", { type: "button", class: "btn btn-secondary rank-btn", text: t(key), "aria-label": `${t(key)}: ${label}`, ...attrs });
  return h(
    "div",
    { class: "poll-rank", "data-testid": "poll-rank" },
    order.length
      ? h(
          "ol",
          { class: "rank-list" },
          ...order.map((id, index) =>
            h(
              "li",
              {
                class: "rank-row",
                draggable: "true",
                onDragstart: (ev) => {
                  ev.dataTransfer.setData("text/plain", String(index));
                  ev.dataTransfer.effectAllowed = "move";
                },
                onDragover: (ev) => ev.preventDefault(),
                onDrop: (ev) => {
                  ev.preventDefault();
                  const from = Number(ev.dataTransfer.getData("text/plain"));
                  if (Number.isInteger(from)) move(from, index);
                },
              },
              h("span", { class: "rank-handle", "aria-hidden": "true", text: "⋮⋮" }),
              h("span", { class: "rank-label", text: `${index + 1}. ${optionLabel(poll, id)}` }),
              h(
                "span",
                { class: "rank-move" },
                button("polls.up", optionLabel(poll, id), { disabled: index === 0, onClick: () => move(index, index - 1) }),
                button("polls.down", optionLabel(poll, id), { disabled: index === order.length - 1, onClick: () => move(index, index + 1) }),
                button("polls.rankRemove", optionLabel(poll, id), {
                  onClick: () => {
                    order.splice(index, 1);
                    redraw();
                  },
                })
              )
            )
          )
        )
      : h("p", { class: "field-hint", text: t("polls.rankNone") }),
    left.length ? h("p", { class: "field-hint", text: t("polls.rankLeft") }) : null,
    left.length
      ? h(
          "ul",
          { class: "unranked-list" },
          ...left.map((id) =>
            h(
              "li",
              { class: "rank-row unranked" },
              h("span", { class: "rank-label", text: optionLabel(poll, id) }),
              h(
                "span",
                { class: "rank-move" },
                button("polls.rankAdd", optionLabel(poll, id), {
                  "data-rank-add": id,
                  onClick: () => {
                    order.push(id);
                    redraw();
                  },
                })
              )
            )
          )
        )
      : null
  );
}

/** Receipt lines: the flat choice ids, or "question: labels" per answer. */
export function receiptChoices(poll, picked) {
  if (!isFormat2(poll)) return picked;
  return picked.map((a) => {
    const q = poll.questions.find((row) => row.id === a.questionId) || { options: [], prompt: a.questionId };
    const view = questionView(poll, q);
    const labels = a.choices.map((id, i) =>
      a.shares && a.shares.length ? `${optionLabel(view, id)} (${a.shares[i]})` : optionLabel(view, id)
    );
    return `${q.prompt}: ${labels.join(q.pollType === "ranked_irv" ? " → " : ", ")}`;
  });
}

function receiptView(h, poll, cast, signed) {
  return richReceiptView(h, { poll, receipt: cast?.receipt || {}, cast, ...signed });
}

function lookupPanel(h, ctx, poll) {
  const input = h("input", {
    id: "poll-lookup-address",
    name: "address",
    spellcheck: "false",
    autocomplete: "off",
    placeholder: "0x…",
  });
  const out = h("div", { "data-testid": "poll-lookup-result" });
  return h(
    "section",
    { class: "contest-panel", id: "poll-lookup" },
    h("h2", { text: t("polls.lookup") }),
    h(
      "form",
      {
        class: "form-grid",
        onSubmit: async (ev) => {
          ev.preventDefault();
          out.replaceChildren(h("p", { text: t("common.loading") }));
          try {
            const data = await ctx.api(
              `/api/polls/${encodeURIComponent(poll.id)}/weight?address=${encodeURIComponent(input.value.trim())}`
            );
            const lines = [data.voted ? t("polls.voted") : t("polls.notVoted")];
            const held = data.heldSinceStart ?? data.currentBalance;
            if (held != null) lines.push(`${t("polls.yourWeight")}: ${weightWithUnits(held, poll)}`);
            if (data.countedWeight != null && data.weighting === "quadratic") {
              lines.push(`${t("polls.countedWeight")}: ${data.countedWeight}`);
            }
            if (data.provisionalWeight != null) lines.push(`${t("polls.provisional")}: ${weightWithUnits(data.provisionalWeight, poll)}`);
            if (data.finalWeight != null) lines.push(`${t("polls.finalWeight")}: ${weightWithUnits(data.finalWeight, poll)}`);
            if (data.reduced) lines.push(t("polls.reduced"));
            if (data.status === "withdrawn_by_transfer") lines.push(t("polls.withdrawnStatus"));
            if (data.voted && !data.disclosed) lines.push(t("polls.sealed"));
            if (data.choices) lines.push(data.choices.map((id) => optionLabel(poll, id)).join(" → "));
            out.replaceChildren(...lines.map((line) => h("p", { text: line })));
          } catch (err) {
            out.replaceChildren(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
          }
        },
      },
      h("label", { class: "field-label", for: "poll-lookup-address", text: t("polls.address") }),
      input,
      h("button", { class: "btn", type: "submit", text: t("polls.lookupSubmit") })
    ),
    out
  );
}

function shortAddress(addr) {
  const text = String(addr || "");
  if (text.length < 16) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

function pollFacts(ctx, poll) {
  const token = [poll.tokenSymbol, shortAddress(poll.token)].filter(Boolean).join(" ");
  return [
    { label: t("polls.opens"), value: ctx.formatTime(poll.startTime) },
    { label: t("polls.closes"), value: ctx.formatTime(poll.cutoffTime) },
    { label: t("polls.countLabel"), value: weightingLabel(poll) },
    { label: t("polls.winsBy"), value: ruleLabel(poll) },
    { label: t("polls.credential"), value: weightModeLabel(poll) },
    { label: t("polls.token"), value: token || "—" },
    { label: t("polls.chain"), value: String(poll.tokenChainId ?? "—") },
  ];
}

/** What a poll does now, in a word. */
function stateWord(state) {
  const words = {
    DRAFT: () => t("polls.stateDraft", "Draft"),
    ANNOUNCED: () => t("polls.tabScheduled"),
    SCHEDULED: () => t("polls.tabScheduled"),
    OPEN: () => t("polls.tabOpen"),
    CLOSED: () => t("polls.tabClosed"),
    TALLYING: () => t("polls.stateTallying", "Being counted"),
    TALLIED: () => t("polls.tabTallied"),
    CANCELLED: () => t("polls.stateCancelled"),
  };
  return words[state]?.() ?? "";
}

function pollTags(poll) {
  const seen = new Set();
  const tags = [
    { text: stateWord(poll.state), accent: poll.state === "OPEN" || poll.state === "TALLIED" },
    { text: weightingLabel(poll), accent: true },
    { text: ruleLabel(poll) },
    poll.tokenSymbol ? { text: poll.tokenSymbol } : null,
    ...(poll.tags || []).map((tag) => ({ text: tag })),
  ];
  return tags.filter((tag) => {
    const key = String(tag?.text || "").trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function nonAbstainTotal(counts) {
  let total = 0n;
  for (const [id, weight] of Object.entries(counts || {})) {
    if (id === "abstain") continue;
    try {
      total += BigInt(weight || "0");
    } catch {
      /* display only */
    }
  }
  return total;
}

function resultFoot(poll, result) {
  if (poll.state === "CANCELLED") return t("polls.stateCancelled");
  if (!result && poll.state === "ANNOUNCED") return t("polls.stateAnnounced");
  if (!result) return stateWord(poll.state);
  const winner = result.winner;
  if (result.outcome === "WINNER" && winner) {
    const quadratic = (result.weighting || poll.weighting) === "quadratic";
    const counted = countedLabel(result.counts?.[winner], { ...poll, weighting: quadratic ? "quadratic" : "gross" });
    const weight =
      quadratic && result.grossCounts
        ? t("polls.countedAndGross", "{counted} after the square root, {gross} before", { counted, gross: weightLabel(result.grossCounts[winner], poll) })
        : counted;
    return t("polls.winningLine", { option: optionLabel(poll, winner), weight });
  }
  if (result.outcome === "NO_MAJORITY") {
    const lead = result.leader ? ` ${t("polls.leadingLine", { option: optionLabel(poll, result.leader) })}` : "";
    return `${t("polls.noMajorityLine")}${lead}`;
  }
  if (result.outcome === "TIE" || (result.flags || []).includes("TIE")) return t("polls.tieLine");
  if ((result.flags || []).includes("QUORUM_NOT_MET") || result.outcome === "QUORUM_NOT_MET") return t("polls.quorumMiss");
  return outcomeWord(result.outcome);
}

/** How a poll ended, in a word or two. */
function outcomeWord(outcome) {
  const words = {
    WINNER: () => t("polls.decided", "Decided"),
    DECIDED: () => t("polls.decided", "Decided"),
    TIE: () => t("polls.tie"),
    NO_MAJORITY: () => t("polls.noMajorityLine"),
    NO_BALLOTS: () => t("polls.noBallots"),
    QUORUM_NOT_MET: () => t("polls.quorumMiss"),
    THRESHOLD_NOT_MET: () => t("polls.thresholdMiss"),
  };
  return words[outcome]?.() ?? "—";
}

function matchesTab(poll, tab) {
  if (tab === "open") return poll.state === "OPEN";
  if (tab === "scheduled") return poll.state === "SCHEDULED" || poll.state === "ANNOUNCED";
  if (tab === "closed") return poll.state === "CLOSED" || poll.state === "TALLYING" || poll.state === "CANCELLED";
  if (tab === "tallied") return poll.state === "TALLIED";
  return true;
}

export async function renderPollsIndex(main, ctx) {
  ctx.setTitle(t("polls.listTitle"));
  const data = await ctx.api("/api/polls");
  const polls = Array.isArray(data.polls) ? data.polls : [];
  let holdersPropose = false;
  try {
    holdersPropose = Boolean((await ctx.api("/api/config"))?.pollProposals?.holders);
  } catch {
    holdersPropose = false;
  }
  let tab = "all";

  function paint() {
    const open = polls.filter((poll) => poll.state === "OPEN");
    const tallied = polls.filter((poll) => poll.state === "TALLIED");
    const next = open
      .map((poll) => Number(poll.cutoffTime))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b)[0];
    const shown = polls.filter((poll) => matchesTab(poll, tab));
    const cards = shown.map((poll) => {
      const pct = windowPercent(poll.startTime, poll.cutoffTime);
      return contestCard(ctx.h, {
        href: `/polls/${encodeURIComponent(poll.id)}`,
        kicker: t("polls.posted", { when: ctx.formatTime(poll.createdAt || poll.startTime) }),
        idLabel: t("polls.pollId", { id: shortContestId(poll.id) }),
        title: poll.title,
        summary: poll.summary || "",
        tags: pollTags(poll),
        facts: [
          { label: t("polls.opens"), value: ctx.formatTime(poll.startTime) },
          { label: t("polls.closes"), value: ctx.formatTime(poll.cutoffTime) },
          { label: t("polls.countLabel"), value: weightingLabel(poll) },
          { label: t("polls.winsBy"), value: ruleLabel(poll) },
        ],
        meter: pct == null ? null : { label: t("polls.windowMeter", { pct: String(pct) }), pct },
        foot: resultFoot(poll, poll.result),
      });
    });
    main.replaceChildren(
      hPage(ctx.h, [
        banner(ctx.h),
        ctx.h(
          "header",
          { class: "page-head" },
          ctx.h("h1", { text: t("polls.listTitle") }),
          ctx.h("p", { class: "lede", text: t("polls.listLede") }),
          ctx.h("p", {}, ctx.h("a", { href: "/elections", "data-nav": "", text: t("polls.civicLink") })),
          holdersPropose
            ? ctx.h(
                "p",
                {},
                ctx.h("a", { class: "btn", href: "/polls/propose", "data-nav": "", "data-testid": "poll-propose-link", text: t("polls.proposeTitle") })
              )
            : null
        ),
        contestStats(ctx.h, [
          { label: t("polls.statOpen"), value: String(open.length), hint: open.length ? t("polls.voteLink") : t("polls.empty") },
          {
            label: t("polls.statNext"),
            value: next ? ctx.formatTime(next) : "—",
            hint: next ? t("polls.closes") : t("polls.statNone"),
          },
          { label: t("polls.statTallied"), value: String(tallied.length) },
        ]),
        contestTabs(ctx.h, {
          label: t("polls.listTitle"),
          current: tab,
          onChange: (id) => {
            tab = id;
            paint();
          },
          tabs: [
            { id: "all", label: t("polls.tabAll") },
            { id: "open", label: t("polls.tabOpen") },
            { id: "scheduled", label: t("polls.tabScheduled") },
            { id: "closed", label: t("polls.tabClosed") },
            { id: "tallied", label: t("polls.tabTallied") },
          ],
        }),
        shown.length
          ? contestGrid(ctx.h, cards, { "data-testid": "polls-list" })
          : ctx.h("p", { class: "notice", text: polls.length ? t("polls.emptyFilter") : t("polls.empty") }),
      ])
    );
  }
  paint();
}

function holdCopy(poll) {
  return poll?.holdFrom === "start" ? t("polls.holdStart") : t("polls.hold");
}

function countCopy(poll) {
  if (poll.pollType === "ranked_irv") return `${poll.weighting === "quadratic" ? t("polls.countQuadraticBody") : t("polls.countGrossBody")} ${t("polls.countIrvBody")}`;
  return poll.weighting === "quadratic" ? t("polls.countQuadraticBody") : t("polls.countGrossBody");
}

function storyPanel(h, ctx, poll) {
  const paragraphs = String(poll.body || "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  return contestPanel(
    h,
    t("polls.proposal"),
    poll.summary ? h("p", { class: "contest-summary is-open", text: poll.summary }) : null,
    ...paragraphs.map((block) => h("p", { class: "contest-copy", text: block })),
    h("h3", { text: t("polls.howToVote") }),
    h("p", { text: poll.pollType === "ranked_irv" ? t("polls.howRanked") : t("polls.howSingle") }),
    h("h3", { text: t("polls.countLabel") }),
    h("p", { text: countCopy(poll) }),
    poll.weighting === "quadratic" ? h("p", { class: "notice", "data-testid": "poll-quadratic", text: t("polls.quadraticWarn") }) : null,
    h("h3", { text: t("polls.outcomeHeading") }),
    h("p", { text: poll.pollType === "ranked_irv" ? t("polls.outcomeIrvBody") : t("polls.outcomeBody") }),
    poll.discussionUrl
      ? h("p", {}, h("a", { href: poll.discussionUrl, target: "_blank", rel: "noopener noreferrer", text: t("polls.discussion") }))
      : null,
    h("p", { class: "notice", text: votesMode(poll) ? t("polls.snapshotInactive") : holdCopy(poll) }),
    votesMode(poll) ? h("p", { class: "notice", "data-testid": "poll-zk", text: t("polls.zkNote") }) : null,
    h("p", { class: "notice", text: t("polls.custody") }),
    h("p", { class: "notice", "data-testid": "poll-privacy", text: t("polls.privacy") })
  );
}

/** Announced (delegate before the snapshot) and cancelled notices. Shared by the stage and vote panels. */
function lifecycleNotice(h, ctx, poll) {
  if (poll.state === "ANNOUNCED" && poll.snapshotTime != null) {
    return h("p", {
      class: "notice",
      "data-testid": "poll-announced",
      text: t("polls.announcedLine", { time: ctx.formatTime(poll.snapshotTime) }),
    });
  }
  if (poll.state === "CANCELLED" && poll.cancelled) {
    return h("p", {
      class: "notice notice-error",
      "data-testid": "poll-cancelled",
      text: t("polls.cancelledLine", {
        time: poll.cancelled.at != null ? ctx.formatTime(poll.cancelled.at) : "—",
        reason: poll.cancelled.reason || "—",
      }),
    });
  }
  return null;
}

/** A correction never edits the result: it is a notice that names the hash it supersedes. */
function correctionNotices(h, ctx, poll) {
  const rows = Array.isArray(poll.corrections) ? poll.corrections : [];
  if (!rows.length) return null;
  return h(
    "div",
    { "data-testid": "poll-corrections" },
    ...rows.map((row) =>
      h(
        "article",
        { class: "notice" },
        h("h3", { text: t("polls.correctionTitle") }),
        h("p", { text: t("polls.correctionLine", { time: row.at, hash: row.supersedes }) }),
        h("p", { text: `${t("polls.correctionReason")}: ${row.reason}` }),
        row.correctedOutcome ? h("p", { text: `${t("polls.correctionOutcome")}: ${row.correctedOutcome}` }) : null
      )
    )
  );
}

function stagePanel(h, ctx, poll) {
  const pct = windowPercent(poll.startTime, poll.cutoffTime);
  return contestPanel(
    h,
    t("polls.stage"),
    lifecycleNotice(h, ctx, poll),
    contestTags(h, pollTags(poll)),
    contestFacts(h, pollFacts(ctx, poll)),
    votesMode(poll) && poll.snapshotBlock != null
      ? h("p", { class: "field-hint", text: t("polls.snapshotLine", { block: String(poll.snapshotBlock) }) })
      : null,
    pct == null ? null : contestMeter(h, { label: t("polls.windowMeter", { pct: String(pct) }), pct })
  );
}

function flagBadges(h, result) {
  const flags = result.flags || [];
  const badges = [];
  if (flags.includes("QUORUM_NOT_MET")) badges.push(t("polls.quorumMiss"));
  if (flags.includes("THRESHOLD_NOT_MET")) badges.push(t("polls.thresholdMiss"));
  if (flags.includes("NO_MAJORITY") || result.outcome === "NO_MAJORITY") badges.push(t("polls.noMajorityLine"));
  if (flags.includes("TIE") || result.outcome === "TIE") badges.push(t("polls.tie"));
  if (result.outcome === "NO_BALLOTS") badges.push(t("polls.noBallots"));
  if (!badges.length && result.outcome) badges.push(outcomeWord(result.outcome));
  return h(
    "p",
    { class: "cluster" },
    ...badges.map((text) => h("span", { class: "status-pill", text }))
  );
}

function countBars(h, poll, counts, grossCounts, denominator = null) {
  const entries = Object.entries(counts || {});
  // Approval: each bar is a share of the voters' weight, not of all approvals.
  const total = denominator != null ? BigInt(denominator) : nonAbstainTotal(counts);
  return h(
    "ul",
    { class: "poll-bars", "data-testid": "poll-bars" },
    ...entries.map(([id, weight]) => {
      const pct = id === "abstain" ? sharePercent(weight, total + BigInt(weight || "0")) : sharePercent(weight, total);
      const quadratic = poll?.weighting === "quadratic" || (grossCounts && grossCounts[id] != null);
      const shown = quadratic ? countedLabel(weight, { weighting: "quadratic" }) : weightLabel(weight, poll);
      const gross = grossCounts && grossCounts[id] != null ? ` · ${t("polls.grossSupport")} ${weightLabel(grossCounts[id], poll)}` : "";
      return h(
        "li",
        {},
        h("span", { class: "poll-bar-label", text: `${optionLabel(poll, id)} · ${shown}${gross}` }),
        h("div", { class: "poll-bar contest-meter", role: "presentation" }, h("span", { style: { width: `${pct}%` } }))
      );
    })
  );
}

function questionResult(h, poll, qr, participation) {
  const q = poll.questions.find((row) => row.id === qr.questionId) || { options: [] };
  const view = questionView(poll, q);
  return h(
    "section",
    { class: "poll-question-result", "data-testid": `poll-question-result-${qr.questionId}` },
    h("h3", { text: q.prompt || qr.questionId }),
    h("p", { class: "field-hint", text: questionTypeLabel(q) }),
    flagBadges(h, qr),
    contestFacts(h, [
      { label: t("polls.outcome"), value: outcomeWord(qr.outcome) },
      { label: t("polls.winner"), value: qr.winner ? optionLabel(view, qr.winner) : "—" },
    ]),
    countBars(h, view, qr.counts, qr.grossCounts, q.pollType === "approval" ? participation : null)
  );
}

function resultPanel(h, ctx, poll, result) {
  if (!result || result.official === false) {
    return contestPanel(
      h,
      t("polls.resultsLink"),
      h("p", { class: "notice", "data-testid": "poll-unofficial", text: t("polls.unofficial") }),
      h("p", {}, h("a", { href: `/polls/${encodeURIComponent(poll.id)}/results`, "data-nav": "", text: t("polls.resultsLink") }))
    );
  }
  const turnout = result.turnoutBps != null ? `${Number(result.turnoutBps) / 100}%` : "—";
  return contestPanel(
    h,
    t("polls.resultsLink"),
    correctionNotices(h, ctx, poll),
    flagBadges(h, result),
    h("p", { class: "contest-foot", text: resultFoot(poll, result) }),
    contestFacts(h, [
      { label: t("polls.outcome"), value: outcomeWord(result.outcome) },
      { label: t("polls.winner"), value: result.winner ? optionLabel(poll, result.winner) : "—" },
      { label: t("polls.participation"), value: weightWithUnits(result.participation, poll) },
      { label: t("polls.turnout"), value: turnout },
      { label: t("polls.countLabel"), value: weightingLabel(result.weighting ? result : poll) },
    ]),
    ...(Array.isArray(result.questions) && isFormat2(poll)
      ? result.questions.map((qr) => questionResult(h, poll, qr, result.participation))
      : [countBars(h, poll, result.counts, result.grossCounts)]),
    h(
      "p",
      {},
      h("a", { href: `/api/polls/${encodeURIComponent(poll.id)}/outcome.pdf`, text: "PDF" }),
      " · ",
      h("a", { href: `/api/polls/${encodeURIComponent(poll.id)}/artifacts`, text: "auditor" })
    )
  );
}

/**
 * Format 2 ballot: one block per question. Each block keeps its own state and
 * returns its answer: { questionId, choices, shares }.
 */
function questionBlock(h, poll, q, redraw) {
  const view = questionView(poll, q);
  const real = q.options.filter((o) => o.id !== "abstain");
  const state = {
    abstain: false,
    single: null,
    picked: new Set(),
    order: [],
    shares: Object.fromEntries(real.map((o) => [o.id, 0])),
  };
  const mount = h("div", { class: "poll-question-body" });
  const name = `poll-q-${q.id}`;

  function body() {
    if (state.abstain) return [h("p", { class: "field-hint", text: t("polls.abstainQuestion") })];
    if (q.pollType === "ranked_irv") {
      return [h("p", { text: t("polls.rankHintQuestion") }), rankPicker(h, view, state.order, paint)];
    }
    if (q.pollType === "weighted") {
      return [
        h("p", { class: "field-hint", text: t("polls.weightedHint") }),
        ...real.map((opt) =>
          h(
            "label",
            { class: "poll-option" },
            h("span", { text: opt.label }),
            h("input", {
              type: "number",
              min: "0",
              max: "100",
              step: "1",
              class: "poll-share-input",
              style: { width: "6rem", marginLeft: "auto" },
              value: String(state.shares[opt.id]),
              "aria-label": t("polls.shareFor", { option: opt.label }),
              onInput: (ev) => {
                state.shares[opt.id] = Math.max(0, Math.floor(Number(ev.target.value) || 0));
              },
            })
          )
        ),
      ];
    }
    const multi = q.pollType === "approval";
    return [
      multi ? h("p", { class: "field-hint", text: t("polls.approvalHint", { max: String(q.maxSelections) }) }) : null,
      ...real.map((opt) =>
        h(
          "label",
          { class: "poll-option" },
          h("input", {
            type: multi ? "checkbox" : "radio",
            name,
            value: opt.id,
            checked: multi ? state.picked.has(opt.id) : state.single === opt.id,
            onChange: (ev) => {
              if (!multi) {
                state.single = opt.id;
                return;
              }
              if (ev.target.checked) {
                if (state.picked.size >= Number(q.maxSelections)) {
                  ev.target.checked = false;
                  return;
                }
                state.picked.add(opt.id);
              } else state.picked.delete(opt.id);
            },
          }),
          h("span", { text: opt.label })
        )
      ),
    ];
  }

  function paint() {
    mount.replaceChildren(...body().filter(Boolean));
    if (redraw) redraw();
  }

  function answer() {
    if (state.abstain) return { questionId: q.id, choices: ["abstain"] };
    if (q.pollType === "ranked_irv") {
      if (!state.order.length) throw new Error(t("polls.answerMissing", { question: q.prompt }));
      return { questionId: q.id, choices: [...state.order] };
    }
    if (q.pollType === "weighted") {
      const rows = real.filter((o) => state.shares[o.id] > 0);
      if (!rows.length) throw new Error(t("polls.answerMissing", { question: q.prompt }));
      return { questionId: q.id, choices: rows.map((o) => o.id), shares: rows.map((o) => state.shares[o.id]) };
    }
    if (q.pollType === "approval") {
      if (!state.picked.size) throw new Error(t("polls.answerMissing", { question: q.prompt }));
      return { questionId: q.id, choices: real.map((o) => o.id).filter((id) => state.picked.has(id)) };
    }
    if (!state.single) throw new Error(t("polls.answerMissing", { question: q.prompt }));
    return { questionId: q.id, choices: [state.single] };
  }

  paint();
  const el = h(
    "fieldset",
    { class: "poll-question", "data-testid": `poll-question-${q.id}` },
    h("legend", { text: q.prompt }),
    h("p", { class: "field-hint", text: questionTypeLabel(q) }),
    h(
      "label",
      { class: "poll-option poll-abstain" },
      h("input", {
        type: "checkbox",
        onChange: (ev) => {
          state.abstain = ev.target.checked;
          paint();
        },
      }),
      h("span", { text: t("polls.abstainOn") })
    ),
    mount
  );
  return { el, answer };
}

function votePanel(h, ctx, poll) {
  const blocks = isFormat2(poll) ? poll.questions.map((q) => questionBlock(h, poll, q)) : null;
  // A ranked poll of the first format is one question, so it uses the same block.
  const ranked =
    !blocks && poll.pollType === "ranked_irv"
      ? questionBlock(h, poll, { id: "q1", prompt: poll.title, pollType: "ranked_irv", options: poll.options || [] })
      : null;
  let selected = null;
  let address = "";
  const session = {};
  const picker = h("div", { "data-testid": "poll-wallet-picker-mount" });
  const wrapper = wrapperPanel(h, poll, session, { onDelegate: () => delegateClick() });
  const status = h("div", { "data-testid": "poll-vote-status" });
  const ballotMount = h("div", { id: "poll-ballot" });
  const weightLine = h("p", { "data-testid": "poll-provisional", text: "" });

  function paintBallot() {
    if (poll.state !== "OPEN") {
      ballotMount.replaceChildren();
      return;
    }
    if (blocks) {
      ballotMount.replaceChildren(...blocks.map((b) => b.el));
      return;
    }
    if (ranked) {
      ballotMount.replaceChildren(ranked.el);
      return;
    }
    ballotMount.replaceChildren(
      h(
        "fieldset",
        { class: "poll-options" },
        h("legend", { class: "sr-only", text: poll.title }),
        ...(poll.options || []).map((opt) =>
          h(
            "label",
            { class: "poll-option" },
            h("input", {
              type: "radio",
              name: "poll-choice",
              value: opt.id,
              checked: selected === opt.id,
              onChange: () => {
                selected = opt.id;
              },
            }),
            h("span", { text: optionLabel(poll, opt.id) })
          )
        )
      )
    );
  }

  async function refreshWeight() {
    if (!address) {
      weightLine.textContent = "";
      return;
    }
    try {
      const data = await ctx.api(
        `/api/polls/${encodeURIComponent(poll.id)}/weight?address=${encodeURIComponent(address)}`
      );
      const gross = votesMode(poll) ? data.votingPower : data.heldSinceStart ?? data.currentBalance;
      const counted = data.countedWeight;
      const parts = [];
      if (gross != null) parts.push(`${t("polls.yourWeight")}: ${weightWithUnits(gross, poll)}`);
      if (counted != null && poll.weighting === "quadratic") {
        parts.push(`${t("polls.countedWeight")}: ${counted}`);
      }
      if (votesMode(poll) && gross === "0") parts.push(t("polls.noPower"));
      weightLine.textContent = parts.join(" · ");
    } catch (err) {
      weightLine.textContent = err.message;
    }
  }

  function choices() {
    if (blocks) return blocks.map((b) => b.answer());
    if (ranked) return ranked.answer().choices;
    if (!selected) throw new Error(t("polls.answerMissing", { question: poll.title }));
    return [selected];
  }

  /** Typed data for either format: a flat choice list, or one answer per question. */
  async function typedFor(voter, picked) {
    if (blocks) {
      return ctx.api(`/api/polls/${encodeURIComponent(poll.id)}/typed-data`, {
        method: "POST",
        body: { address: voter, answers: picked },
      });
    }
    return ctx.api(
      `/api/polls/${encodeURIComponent(poll.id)}/typed-data?address=${encodeURIComponent(voter)}&choices=${encodeURIComponent(picked.join(","))}`
    );
  }

  // Network check right after connecting, so the wallet is on the token's chain before anything is signed.
  async function checkNetwork() {
    try {
      await ensurePollChain(session, poll, (msg) => status.append(h("p", { text: msg })));
    } catch (err) {
      status.append(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
      return;
    }
    await wrapper.refresh();
  }

  async function delegateClick() {
    try {
      if (!address) address = await connectWallet(h, picker, session);
      const hash = await sendDelegate(h, session, poll, status);
      status.replaceChildren(h("p", { text: `${t("polls.delegateNote")} ${hash}` }));
    } catch (err) {
      status.replaceChildren(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
    }
  }

  paintBallot();
  return contestPanel(
    h,
    t("polls.yourVote"),
    poll.state === "OPEN"
      ? h("p", {
          class: "notice",
          "data-testid": "poll-hold",
          text: votesMode(poll) ? t("polls.snapshotLine", { block: String(poll.snapshotBlock ?? "—") }) : holdCopy(poll),
        })
      : lifecycleNotice(h, ctx, poll) ||
        h("p", {
          class: "notice",
          "data-testid": "poll-hold",
          text: poll.state === "TALLIED" ? t("polls.closedVote") : t("polls.unofficial"),
        }),
    poll.state === "OPEN"
      ? h("p", { class: "notice", "data-testid": "poll-custody", text: t("polls.custody") })
      : null,
    poll.state === "OPEN"
      ? h("p", {
          class: "field-hint",
          "data-testid": "poll-revote-rule",
          text: poll.allowRevote ? t("polls.revoteAllowed") : t("polls.revoteOff"),
        })
      : null,
    poll.state === "OPEN"
      ? h(
      "p",
      {},
      h("button", {
        type: "button",
        class: "btn",
        "data-testid": "poll-connect",
        text: t("polls.connect"),
        onClick: async () => {
          try {
            address = await connectWallet(h, picker, session);
            status.replaceChildren(h("p", { text: t("polls.connected", { address }) }));
            await refreshWeight();
            await checkNetwork();
          } catch (err) {
            status.replaceChildren(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
          }
        },
      })
    )
      : null,
    poll.state === "OPEN" ? picker : null,
    // Shown from the announcement window on. Delegation only counts for a snapshot taken after it.
    votesMode(poll) && Number(poll.tokenChainId) === 1 && poll.state !== "CANCELLED" && poll.state !== "TALLIED"
      ? h(
          "p",
          {},
          h("button", {
            type: "button",
            class: "btn btn-secondary",
            "data-testid": "poll-delegate",
            text: t("polls.delegateSelf"),
            onClick: () => delegateClick(),
          })
        )
      : null,
    pollDelegationTools(h, ctx, poll, session),
    status,
    poll.state === "OPEN" ? wrapper.el : null,
    poll.state === "OPEN" ? weightLine : null,
    ballotMount,
    poll.state === "OPEN" && Number(poll.signatureFormat) === 3
      ? h("p", { class: "field-hint", "data-testid": "poll-sign-check", text: t("polls.signCheck") })
      : null,
    poll.state === "OPEN"
      ? h("button", {
      type: "button",
      class: "btn",
      "data-testid": "poll-sign",
      text: t("polls.sign"),
      disabled: poll.state !== "OPEN",
      onClick: async () => {
        status.replaceChildren(h("p", { text: t("common.loading") }));
        try {
          const picked = choices();
          if (!address) address = await connectWallet(h, picker, session);
          const typed = await typedFor(address, picked);
          const sig = await signWithWallet(h, session, poll, typed.typedData, status);
          const selection = blocks ? { answers: picked } : { choices: picked };
          const cast = await ctx.api(`/api/polls/${encodeURIComponent(poll.id)}/ballots`, {
            method: "POST",
            body: { voter: address, ...selection, sig, issuedAt: typed.issuedAt },
          });
          status.replaceChildren(
            receiptView(h, poll, cast, { choices: receiptChoices(poll, picked), sig, typed: typed.typedData, digest: typed.digest })
          );
        } catch (err) {
          status.replaceChildren(h("p", { class: "notice notice-error", role: "alert", text: err.message }));
        }
      },
    })
      : null,
    poll.state === "OPEN"
      ? otherDevicePanel(h, ctx, poll, {
          getChoices: choices,
          session,
          onCast: ({ cast, ...signed }) => status.replaceChildren(receiptView(h, poll, cast, signed)),
        })
      : null,
    poll.state === "OPEN" ? phonePanel(h, poll) : null
  );
}

function detailShell(h, ctx, poll, extra) {
  return hPage(h, [
    banner(h),
    h(
      "nav",
      { class: "crumbs", "aria-label": t("polls.trail", "Where you are") },
      h("a", { href: "/polls", "data-nav": "", text: t("polls.back") }),
      h("span", { "aria-hidden": "true", text: " / " }),
      h("span", { text: poll.title })
    ),
    h(
      "header",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("polls.posted", { when: ctx.formatTime(poll.createdAt || poll.startTime) }) }),
      h("h1", { text: poll.title }),
      h("p", { class: "contest-id", text: t("polls.pollId", { id: shortContestId(poll.id) }) }),
      contestTags(h, pollTags(poll)),
      poll.summary ? h("p", { class: "lede", text: poll.summary }) : h("p", { class: "lede", text: t("polls.listLede") }),
      poll.proposer ? h("p", { class: "field-hint", "data-testid": "poll-proposer", text: t("polls.proposedBy", { address: poll.proposer }) }) : null
    ),
    ...extra,
  ]);
}

export async function renderPollDetail(main, ctx) {
  const { h } = ctx;
  const poll = await ctx.api(`/api/polls/${encodeURIComponent(ctx.route.params.id)}`);
  ctx.setTitle(poll.title || t("polls.listTitle"));
  let result = poll.result || null;
  if (!result) {
    try {
      result = await ctx.api(`/api/polls/${encodeURIComponent(poll.id)}/results`);
    } catch {
      result = null;
    }
  }
  main.replaceChildren(
    detailShell(h, ctx, poll, [
      contestSplit(h, storyPanel(h, ctx, poll), stagePanel(h, ctx, poll)),
      contestSplit(h, votePanel(h, ctx, poll), resultPanel(h, ctx, poll, result)),
      lookupPanel(h, ctx, poll),
    ])
  );
}

export async function renderPollVote(main, ctx) {
  const { h } = ctx;
  const poll = await ctx.api(`/api/polls/${encodeURIComponent(ctx.route.params.id)}`);
  ctx.setTitle(poll.title || t("polls.voteLink"));
  main.replaceChildren(
    detailShell(h, ctx, poll, [
      contestSplit(h, votePanel(h, ctx, poll), stagePanel(h, ctx, poll)),
      lookupPanel(h, ctx, poll),
    ])
  );
}

export async function renderPollResults(main, ctx) {
  const { h } = ctx;
  const id = ctx.route.params.id;
  const [poll, result] = await Promise.all([
    ctx.api(`/api/polls/${encodeURIComponent(id)}`),
    ctx.api(`/api/polls/${encodeURIComponent(id)}/results`),
  ]);
  ctx.setTitle(poll.title || t("polls.resultsLink"));
  const rounds =
    result.official && result.irvRounds
      ? h(
          "section",
          { class: "contest-panel" },
          h("h2", { text: t("polls.rounds") }),
          ...result.irvRounds.map((round) =>
            h(
              "article",
              { class: "contest-round" },
              h("h3", { text: t("polls.round", { n: round.round }) }),
              round.eliminated ? h("p", { text: `${t("polls.eliminated")}: ${optionLabel(poll, round.eliminated)}` }) : null,
              countBars(h, poll, round.counts)
            )
          )
        )
      : null;
  main.replaceChildren(
    detailShell(h, ctx, poll, [contestSplit(h, resultPanel(h, ctx, poll, result), stagePanel(h, ctx, poll)), rounds])
  );
}
