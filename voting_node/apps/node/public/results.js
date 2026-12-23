/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Final tally: per-option counts after a tally, plurality
 * winners and ties. A poll may also show almost-live hourly choice sums.
 */

import { civicContestCard, contestPhaseStrip, practiceNotice } from "./contests.js";
import { electionTypeLabel, resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { t } from "./i18n.js";
import { cancelledNotice } from "./civic-roll.js";
import { listOf, outcomeText } from "./outcome-text.js";
import { renderRollupResults } from "./rollup-results.js";
import { isRollupVote } from "./rollup-vote.js";
import { verifyTallyProof } from "./tally-proof.js";
import { present } from "./nodes.js";

/** The reader's own check, in this browser, that the counts are what the encrypted ballots add up to. */
function tallyProofNote(h, election, electionId) {
  const { tally } = election;
  const note = h("p", { class: "notice", role: "status", "data-tally-proof": "", text: t("results.proofChecking") });
  verifyTallyProof({ electionId, tallyPubKey: election.tallyPubKey, counts: tally?.counts, proof: tally?.proof }).then((check) => {
    note.className = check.ok ? "notice" : "notice notice-error";
    note.dataset.tallyProof = check.ok ? "ok" : "failed";
    note.textContent = check.ok
      ? t("results.proofOk", { ballots: String(tally.proof.ballots) })
      : tally?.proof
        ? t("results.proofBad", { error: check.error })
        : t("results.proofNone");
  });
  return note;
}

function percent(share) {
  if (share == null || !Number.isFinite(Number(share))) return "—";
  return `${Math.round(Number(share) * 1000) / 10}%`;
}

function emptyCopy(status) {
  if (status === "open") {
    return {
      title: t("results.votingOpen"),
      body: t("results.emptyOpenBody"),
    };
  }
  if (status === "awaiting_tally" || status === "closed") {
    return {
      title: t("results.emptyClosedTitle"),
      body: t("results.emptyClosedBody"),
    };
  }
  if (status === "roll_frozen") {
    return {
      title: t("results.rollFrozen"),
      body: t("results.emptySoonBody"),
    };
  }
  return {
    title: t("results.notPosted"),
    body: t("results.emptyGeneric"),
  };
}

function outcomeBanner(question, h) {
  const outcome = question.outcome;
  if (!outcome) return null;
  if (outcome.status === "not_computed") {
    return h(
      "div",
      { class: "notice notice-warn", role: "status" },
      h("p", { text: outcomeText(outcome) })
    );
  }
  if (outcome.status === "tie") {
    return h(
      "div",
      { class: "notice notice-warn results-tie", role: "status" },
      h("p", { class: "results-kicker", text: t("results.tie") }),
      h("p", { text: outcomeText(outcome) })
    );
  }
  if (outcome.status === "winner") {
    const irv = outcome.method === "irv" || question.method === "irv";
    return h(
      "div",
      { class: "notice notice-ok results-winner", role: "status" },
      h("p", { class: "results-kicker", text: irv ? t("results.irvWinner", "Winner by order of choice") : t("results.pluralityWinner") }),
      h("p", { text: outcomeText(outcome) }),
      outcome.tieBroken
        ? h("p", { class: "field-hint", text: t("results.lexTie") })
        : null
    );
  }
  if (outcome.status === "no_votes") {
    return h(
      "div",
      { class: "notice", role: "status" },
      h("p", { text: outcomeText(outcome) })
    );
  }
  return null;
}

function optionRow(opt, question, h) {
  const count = opt.count;
  const winnerIds = new Set((question.outcome?.winners || []).map((w) => String(w.id)));
  const tiedIds = new Set((question.outcome?.tied || []).map((w) => String(w.id)));
  const isWinner = winnerIds.has(String(opt.id));
  const isTie = tiedIds.has(String(opt.id));
  const width = opt.share != null ? Math.max(0, Math.min(100, Number(opt.share) * 100)) : 0;
  const cls = ["results-option", isWinner ? "is-winner" : null, isTie ? "is-tie" : null]
    .filter(Boolean)
    .join(" ");
  return h(
    "tr",
    { class: cls },
    h("th", { scope: "row", text: opt.label }),
    h("td", { class: "num", text: count == null ? "—" : String(count) }),
    h("td", { class: "num", text: percent(opt.share) }),
    h(
      "td",
      {},
      h(
        "div",
        { class: "tally-bar", "aria-hidden": "true" },
        h("span", { style: { width: `${width}%` } })
      )
    )
  );
}

function irvRoundsTable(question, h) {
  const rounds = question.rounds || question.outcome?.rounds;
  if (!Array.isArray(rounds) || !rounds.length) return null;
  const label = (id) => question.options.find((o) => String(o.id) === String(id))?.label || String(id);
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "irv-rounds" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { text: t("results.round") }),
          h("th", { text: t("results.continuing") }),
          h("th", { text: t("results.exhausted") }),
          h("th", { text: t("results.eliminated") }),
          h("th", { text: t("results.counts") })
        )
      ),
      h(
        "tbody",
        {},
        ...rounds.map((round) =>
          h(
            "tr",
            {},
            h("td", { text: String(round.round) }),
            h("td", { text: String(round.continuing ?? "—") }),
            h("td", { text: String(round.exhausted ?? "—") }),
            h("td", { text: round.eliminated ? label(round.eliminated) : "—" }),
            h("td", { text: round.counts ? Object.entries(round.counts).map(([id, count]) => `${label(id)}: ${count}`).join(" · ") : "—" })
          )
        )
      )
    )
  );
}

function questionBlock(question, h) {
  const ranked = question.method === "ranked_choice_not_computed" || question.method === "irv";
  const irv = question.method === "irv";
  return h(
    "section",
    { class: "question results-question", "aria-labelledby": `results-q-${question.id}` },
    h("h2", { id: `results-q-${question.id}`, text: question.prompt || t("results.questionFallback") }),
    h(
      "p",
      {
        class: "field-hint",
        text: irv
          ? t("results.irvMethod")
          : ranked
            ? t("results.irvMissing")
            : question.seats > 1
              ? t("results.pluralitySeats", { count: question.seats })
              : t("results.plurality"),
      }
    ),
    outcomeBanner(question, h),
    irvRoundsTable(question, h),
    h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        { class: "results-table" },
        h(
          "thead",
          {},
          h("tr", {}, h("th", { text: t("results.option") }), h("th", { text: t("results.count") }), h("th", { text: t("results.share") }), h("th", { class: "visually-hidden", text: t("results.shareBar") }))
        ),
        h("tbody", {}, ...question.options.map((opt) => optionRow(opt, question, h)))
      )
    )
  );
}

export async function renderResults(main, ctx) {
  const {
    h,
    api,
    loadElection,
    formatTime,
    electionStateInfo,
    electionId,
    SAMPLE_QUESTIONS,
  } = ctx;

  let payload = null;
  let source = "api";
  try {
    payload = await api(`/api/elections/${encodeURIComponent(electionId)}/results`);
  } catch (err) {
    if (err.status && err.status !== 404) {
      throw err;
    }
    const loaded = await loadElection(electionId);
    if (!loaded.election) {
      main.replaceChildren(
        h("div", { class: "page-head" }, h("h1", { text: t("common.electionNotFound") }), h("p", { text: t("common.noElectionOnNode", { id: electionId }) })),
        h("p", {}, h("a", { class: "btn", href: "/", "data-nav": "", text: t("common.backToElections") }))
      );
      return;
    }
    source = loaded.source;
    const election = loaded.election;
    const st = electionStateInfo(election.state);
    const status =
      election.state === 4 ? "tallied" : election.state === 3 ? "awaiting_tally" : election.state === 2 ? "open" : election.state === 1 ? "roll_frozen" : "created";
    payload = {
      ...election,
      electionId: election.id,
      results: {
        available: false,
        status,
        message:
          source === "sample"
            ? t("results.sampleApi")
            : emptyCopy(status).body,
        questions: (election.questions || SAMPLE_QUESTIONS).map((q) => ({
          id: q.id,
          type: q.type,
          prompt: q.prompt,
          seats: q.maxSelections || 1,
          method: "plurality",
          options: (q.options || []).map((o) => ({ ...o, count: null, share: null })),
          outcome: null,
        })),
      },
    };
  }

  const election = payload;
  // A cancelled election says so above whatever the page shows (L1 may still close it empty).
  const showCancelled = () => {
    if (election.cancelled) main.prepend(cancelledNotice(h, election));
  };
  // A civic vote on the rollup has no node tally: its result is the L1 record.
  if (isRollupVote(election)) {
    await renderRollupResults(main, ctx, { ...election, id: election.id || election.electionId || electionId });
    showCancelled();
    return;
  }
  const results = payload.results || {};
  const st = electionStateInfo(election.state);
  const sealed = resultsAreSealed(election) || resultsAreSealed(results);
  if (sealed) {
    const endText = sealedUntilLabel(election.sealedUntil ? election : { ...election, sealedUntil: election.cutoffTime }, formatTime);
    main.replaceChildren(
      h(
        "div",
        { class: "page-head" },
        h("p", { class: "kicker", text: election.jurisdiction || election.jurisdictionId || t("results.observers") }),
        h("h1", { text: election.title || t("sample.electionFallback", { id: electionId }) }),
        h(
          "p",
          { class: "cluster" },
          h("span", { class: `status-pill ${st.className}`, text: st.label }),
          h("span", { class: "status-pill status-created", text: electionTypeLabel(election) })
        ),
        contestPhaseStrip(h, election, { tabs: true }),
        practiceNotice(h, election),
        h(
          "ul",
          { class: "meta-list" },
          h("li", {}, h("span", { class: "lbl", text: t("results.electionId") }), h("span", { text: String(election.id || election.electionId || electionId) })),
          h("li", {}, h("span", { class: "lbl", text: t("results.cutoff") }), h("span", { text: formatTime(election.cutoffTime || election.sealedUntil) })),
          h("li", {}, h("span", { class: "lbl", text: t("results.publishedBallots") }), h("span", { text: String(election.acceptedBallots ?? results.publishedAcceptedBallots ?? "—") }))
        )
      ),
      h(
        "div",
        { class: "notice notice-warn empty-results", role: "status" },
        h("h2", { text: endText }),
        h("p", { text: t("results.sealedBody") })
      ),
      h(
        "div",
        { class: "toolbar" },
        h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: t("chrome.navElections") }),
        h("a", { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id || electionId)}`, "data-nav": "", text: t("results.ballot") })
      )
    );
    showCancelled();
    return;
  }
  const available = Boolean(results.available);
  const empty = emptyCopy(results.status);

  const children = [
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: election.jurisdiction || election.jurisdictionId || t("results.title") }),
      h("h1", { text: election.title || t("sample.electionFallback", { id: electionId }) }),
      h(
        "p",
        { class: "cluster" },
        h("span", { class: `status-pill ${st.className}`, text: st.label }),
        available
          ? h("span", { class: "status-pill status-tallied", text: t("results.certified") })
          : h("span", { class: "status-pill status-created", text: t("results.noTally") }),
        source === "sample" ? h("span", { class: "status-pill status-created", text: t("common.sample") }) : null
      ),
      contestPhaseStrip(h, election, { tabs: true }),
        practiceNotice(h, election),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: t("results.electionId") }), h("span", { text: String(election.id || election.electionId) })),
        h("li", {}, h("span", { class: "lbl", text: t("results.opens") }), h("span", { text: formatTime(election.startTime) })),
        h("li", {}, h("span", { class: "lbl", text: t("results.cutoff") }), h("span", { text: formatTime(election.cutoffTime) })),
        h(
          "li",
          {},
          h("span", { class: "lbl", text: t("results.publishedBallots") }),
          h("span", { text: String(election.acceptedBallots ?? results.publishedAcceptedBallots ?? "—") })
        ),
        available
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("results.tallyPosted") }),
              h("span", { text: formatTime(results.tallyPostedAt || election.tally?.postedAt) })
            )
          : null,
        Number(results.excludedCount) > 0
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("results.excluded", "Ballots that do not count") }),
              h("span", { text: t("results.notCounted", "{count} do not count", { count: results.excludedCount }) })
            )
          : null
      ),
      h(
        "p",
        {
          class: "field-hint",
          text: t("results.privacy"),
        }
      )
    ),
  ];

  if (Number(results.excludedCount) > 0) {
    // "excluded" says nothing that the sentence does not say already.
    const reasons = listOf((results.excludedReasons || []).filter((row) => row.reason !== "excluded").map((row) => `${row.reason}: ${row.count}`));
    children.push(
      h(
        "div",
        { class: "notice", role: "status" },
        h("h2", { text: t("results.excluded", "Ballots that do not count") }),
        h(
          "p",
          {
            text: Number(results.excludedCount) === 1
              ? t("results.oneExcluded", "One accepted ballot does not count. {reasons}", { reasons })
              : t("results.manyExcluded", "Accepted ballots that do not count: {count}. {reasons}", { count: results.excludedCount, reasons }),
          }
        )
      )
    );
  }

  if (source === "sample") {
    children.push(
      h(
        "div",
        { class: "notice notice-warn", role: "status" },
        h("p", { text: t("results.sampleApi") })
      )
    );
  } else if (!available) {
    children.push(
      h(
        "div",
        { class: "notice notice-warn empty-results", role: "status" },
        h("h2", { text: empty.title }),
        h("p", { text: results.hiddenUntil ? t("results.gate", "The numbers for each answer stay hidden until {count} people have voted, or until the poll ends.", { count: results.hiddenUntil }) : empty.body })
      )
    );
  } else {
    children.push(h("p", { class: "lede", text: t("results.countedLede", "This is the count of all ballots, made after the end. It never shows who chose what. Ballots that do not count are left out.") }));
    children.push(tallyProofNote(h, election, String(election.electionId || election.id)));
  }

  if (payload.choiceBlocks) {
    children.push(choiceBlocksSection(payload.choiceBlocks, h, formatTime, available));
  }

  if (available && Array.isArray(results.questions)) {
    children.push(...results.questions.map((q) => questionBlock(questionWithDefaults(q), h)));
  } else if (Array.isArray(results.questions) && results.questions.length) {
    children.push(
      h("h2", { text: t("results.questions") }),
      ...results.questions.map((q) =>
        h(
          "section",
          { class: "question" },
          h("h3", { text: q.prompt || q.id }),
          h(
            "ul",
            { class: "meta-list" },
            ...(q.options || []).map((o) => h("li", {}, h("span", { text: o.label || o.id })))
          )
        )
      )
    );
  }

  children.push(
    h(
      "div",
      { class: "toolbar" },
      h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: t("common.allElections") }),
      h(
        "a",
        {
          class: "btn btn-secondary",
          href: `/outcomes/${encodeURIComponent(election.id || electionId)}`,
          "data-nav": "",
          text: t("outcomes.monitor", "Results that were checked"),
        }
      ),
      h(
        "a",
        { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id || electionId)}`, "data-nav": "", text: t("results.ballot") }
      ),
      h(
        "a",
        {
          class: "btn btn-secondary",
          href: `/elections/${encodeURIComponent(election.id || electionId)}/info`,
          "data-nav": "",
          text: t("results.candidateInfo"),
        }
      ),
      h("a", { class: "btn btn-secondary", href: payload.explorerPath || `/explorer#/election/${encodeURIComponent(election.id || electionId)}`, text: t("results.explorer") })
    )
  );

  main.replaceChildren(...present(children));
  showCancelled();
}

function questionWithDefaults(q) {
  return {
    ...q,
    options: q.options || [],
    outcome: q.outcome || null,
  };
}

function choiceBlocksSection(choiceBlocks, h, formatTime, final) {
  if (!choiceBlocks || !Array.isArray(choiceBlocks.blocks)) return null;
  // Once the final count is there, sums that were not opened before stay closed: nobody waits for them.
  const blocks = final ? choiceBlocks.blocks.filter((block) => block.questions?.length) : choiceBlocks.blocks;
  if (final && !blocks.length) return null;
  const rows = blocks.map((block) => {
    const start = formatTime(block.hourStart);
    const end = formatTime(block.hourEnd);
    const questions =
      Array.isArray(block.questions) && block.questions.length
        ? block.questions.map((q) => questionBlock(questionWithDefaults({ ...q, id: `${block.id}-${q.id}` }), h))
        : [
            h("p", {
              text:
                block.decryption === "unavailable" || block.decryption === "decrypt_failed"
                  ? t("results.blockUnavailable")
                  : t("results.blockAwaiting"),
            }),
          ];
    return h(
      "section",
      { class: "choice-block" },
      // A site that does not publish by the hour has one block, without hours.
      block.hourEnd ? h("h3", { text: `${start} – ${end}` }) : null,
      h("p", { class: "field-hint", text: t("results.blockBallots", { count: block.ballots }) }),
      ...questions
    );
  });
  return h(
    "section",
    { class: "almost-live", "aria-labelledby": "almost-live-heading" },
    h("h2", { id: "almost-live-heading", text: t("results.almostLive") }),
    h(
      "details",
      { class: "how-counted" },
      h("summary", { text: t("results.howBlocksWork") }),
      h("p", { text: t("results.almostLiveBody") }),
      h("p", { class: "field-hint", text: t("results.trailingHelp") }),
      h("p", { class: "field-hint", text: t("results.certifiedSeparate") })
    ),
    ...rows
  );
}

export async function renderResultsIndex(main, ctx) {
  const { h, loadElections, formatTime, electionStateInfo } = ctx;
  // Archived elections are hidden by default; ?archived=1 lists only those.
  const showArchived = ctx.route?.query?.get?.("archived") === "1";
  const { elections, source } = showArchived ? await loadArchivedElections(ctx) : await loadElections();
  const list =
    elections.length === 0
      ? h("div", { class: "notice notice-warn" }, h("p", { text: source === "unavailable" ? t("elections.notLoaded", "The list of votes could not be loaded.") : t("elections.none", "There are no votes here yet.") }))
      : h(
          "div",
          { class: "contest-grid", role: "list" },
          ...elections.map((election) => {
            const st = electionStateInfo(election.state);
            return civicContestCard(h, election, {
              formatTime,
              state: st,
              typeLabel: electionTypeLabel(election),
              href: `/elections/${encodeURIComponent(election.id)}/results`,
              sealedText: resultsAreSealed(election) ? sealedUntilLabel(election, formatTime) : "",
              foot: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? t("results.certifiedResults") : t("results.resultsStatus"),
              actions: [
                h("a", {
                  class: election.state >= 4 ? "btn" : "btn btn-secondary",
                  href: `/elections/${encodeURIComponent(election.id)}/results`,
                  "data-nav": "",
                  text: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? t("results.certifiedResults") : t("results.resultsStatus"),
                }),
              ],
            });
          })
        );

  main.replaceChildren(
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("results.observers") }),
      h("h1", { text: t("results.title") }),
      h(
        "p",
        {
          class: "lede",
          text: t("results.lede"),
        }
      ),
      ctx.pollsEnabled
        ? h("p", {}, h("a", { href: "/polls", "data-nav": "", text: t("results.tokenPolls", "Polls among token holders are on the same page.") }))
        : null,
      source === "sample"
        ? h("div", { class: "notice notice-warn" }, h("p", { text: t("results.sampleNote") }))
        : null,
      source === "sample"
        ? null
        : h(
            "p",
            {},
            h("a", {
              href: showArchived ? "/elections" : "/elections?archived=1",
              "data-nav": "",
              "data-archived-toggle": "",
              text: showArchived ? t("civicRoll.hideArchived") : t("civicRoll.showArchived"),
            })
          )
    ),
    list
  );
}

async function loadArchivedElections(ctx) {
  try {
    const data = await ctx.api("/api/elections?archived=1");
    const rows = Array.isArray(data?.elections) ? data.elections : [];
    return { elections: rows.map((row) => ctx.normalizeElection(row)).filter(Boolean), source: "api" };
  } catch {
    return { elections: [], source: "unavailable" };
  }
}
