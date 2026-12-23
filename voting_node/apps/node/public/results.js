/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Final tally: per-option counts after a tally, plurality
 * winners and ties. A poll may also show almost-live hourly choice sums.
 */

import { civicContestCard, contestPhaseStrip } from "./contests.js";
import { electionTypeLabel, resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { t } from "./i18n.js";
import { cancelledNotice } from "./civic-roll.js";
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
      title: "Voting is open",
      body: "Option counts in the final tally appear after a tally is posted. Public turnout is the last hourly snapshot, so a person leaving a voting office cannot be matched to a live jurisdiction tick.",
    };
  }
  if (status === "awaiting_tally" || status === "closed") {
    return {
      title: "Awaiting final tally",
      body: "Polls are closed. Option counts and a declared winner are published when the tally operator posts a valid tally.",
    };
  }
  if (status === "roll_frozen") {
    return {
      title: "Roll frozen",
      body: "Voting has not opened. The final tally appears after the poll closes and a tally is posted.",
    };
  }
  return {
    title: "Results not posted",
    body: "This election has no final tally yet. Option counts are not estimated from live ballots.",
  };
}

function outcomeBanner(question, h) {
  const outcome = question.outcome;
  if (!outcome) return null;
  if (outcome.status === "not_computed") {
    return h(
      "div",
      { class: "notice notice-warn", role: "status" },
      h("p", { text: outcome.note || "Ranked-choice winner is not computed on this page." })
    );
  }
  if (outcome.status === "tie") {
    return h(
      "div",
      { class: "notice notice-warn results-tie", role: "status" },
      h("p", { class: "results-kicker", text: "Tie" }),
      h("p", { text: outcome.note })
    );
  }
  if (outcome.status === "winner") {
    const names = (outcome.winners || []).map((w) => w.label).join(", ") || outcome.winner?.label;
    const irv = outcome.method === "irv" || question.method === "irv";
    return h(
      "div",
      { class: "notice notice-ok results-winner", role: "status" },
      h("p", { class: "results-kicker", text: irv ? "IRV winner" : outcome.winners?.length > 1 ? "Plurality winners" : "Plurality winner" }),
      h("p", { text: outcome.note || `${names} declared.` }),
      outcome.tieBroken
        ? h("p", { class: "field-hint", text: "First-place tie broken by lexicographic option id." })
        : null
    );
  }
  if (outcome.status === "no_votes") {
    return h(
      "div",
      { class: "notice", role: "status" },
      h("p", { text: outcome.note || "No votes were counted for any option." })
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
          h("th", { text: "Round" }),
          h("th", { text: "Continuing" }),
          h("th", { text: "Exhausted" }),
          h("th", { text: "Eliminated" }),
          h("th", { text: "Counts" })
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
            h("td", { text: round.eliminated || "—" }),
            h("td", { text: round.counts ? JSON.stringify(round.counts) : "—" })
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
    h("h2", { id: `results-q-${question.id}`, text: question.prompt || "Question" }),
    h(
      "p",
      {
        class: "field-hint",
        text: irv
          ? "Instant-runoff (ranked choice)."
          : ranked
            ? "Ranked-choice / IRV is not computed here."
            : question.seats > 1
              ? `Plurality, ${question.seats} seats.`
              : "Plurality (most votes).",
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
          h("tr", {}, h("th", { text: "Option" }), h("th", { text: "Count" }), h("th", { text: "Share" }), h("th", { class: "visually-hidden", text: "Share bar" }))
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
        h("div", { class: "page-head" }, h("h1", { text: "Election not found" }), h("p", { text: `No election ${electionId} on this Node.` })),
        h("p", {}, h("a", { class: "btn", href: "/", "data-nav": "", text: "Back to elections" }))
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
            ? "This is the built-in sample roll. The final tally loads from the Node at GET /api/elections/:id/results."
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
        h("h1", { text: election.title || `Election ${electionId}` }),
        h(
          "p",
          { class: "cluster" },
          h("span", { class: `status-pill ${st.className}`, text: st.label }),
          h("span", { class: "status-pill status-created", text: electionTypeLabel(election) })
        ),
        contestPhaseStrip(h, election, { tabs: true }),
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
      h("p", { class: "kicker", text: election.jurisdiction || election.jurisdictionId || "Election results" }),
      h("h1", { text: election.title || `Election ${electionId}` }),
      h(
        "p",
        { class: "cluster" },
        h("span", { class: `status-pill ${st.className}`, text: st.label }),
        available
          ? h("span", { class: "status-pill status-tallied", text: "Final tally" })
          : h("span", { class: "status-pill status-created", text: "No tally yet" }),
        source === "sample" ? h("span", { class: "status-pill status-created", text: "Sample" }) : null
      ),
      contestPhaseStrip(h, election, { tabs: true }),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: "Election id" }), h("span", { text: String(election.id || election.electionId) })),
        h("li", {}, h("span", { class: "lbl", text: "Opens" }), h("span", { text: formatTime(election.startTime) })),
        h("li", {}, h("span", { class: "lbl", text: "Cutoff" }), h("span", { text: formatTime(election.cutoffTime) })),
        h(
          "li",
          {},
          h("span", { class: "lbl", text: "Published ballots" }),
          h("span", { text: String(election.acceptedBallots ?? results.publishedAcceptedBallots ?? "—") })
        ),
        available
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: "Tally posted" }),
              h("span", { text: formatTime(results.tallyPostedAt || election.tally?.postedAt) })
            )
          : null,
        Number(results.excludedCount) > 0
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: "Excluded ballots" }),
              h("span", { text: `${results.excludedCount} not counted` })
            )
          : null
      ),
      h(
        "p",
        {
          class: "field-hint",
          text: "Choice-level data is never shown here. Explorer vote proofs wait until the hour closes and the disclosure delay elapses.",
        }
      )
    ),
  ];

  if (Number(results.excludedCount) > 0) {
    const reasons = (results.excludedReasons || [])
      .map((row) => `${row.count} — ${row.reason}`)
      .join("; ");
    children.push(
      h(
        "div",
        { class: "notice", role: "status" },
        h("h2", { text: "Excluded ballots" }),
        h(
          "p",
          {
            text: `${results.excludedCount} accepted ballot${Number(results.excludedCount) === 1 ? "" : "s"} not counted. ${Number(results.excludedCount) === 1 ? "It was" : "They were"} not posted to the chain. ${reasons}`,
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
        h("p", { text: results.message })
      )
    );
  } else if (!available) {
    children.push(
      h(
        "div",
        { class: "notice notice-warn empty-results", role: "status" },
        h("h2", { text: empty.title }),
        h("p", { text: results.message || empty.body })
      )
    );
  } else {
    children.push(h("p", { class: "lede", text: results.message }));
    children.push(tallyProofNote(h, election, String(election.electionId || election.id)));
  }

  if (payload.choiceBlocks) {
    children.push(choiceBlocksSection(payload.choiceBlocks, h, formatTime, available));
  }

  if (available && Array.isArray(results.questions)) {
    children.push(...results.questions.map((q) => questionBlock(questionWithDefaults(q), h)));
  } else if (Array.isArray(results.questions) && results.questions.length) {
    children.push(
      h("h2", { text: "Questions on this ballot" }),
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
      h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: "All elections" }),
      h(
        "a",
        {
          class: "btn btn-secondary",
          href: `/outcomes/${encodeURIComponent(election.id || electionId)}`,
          "data-nav": "",
          text: "Outcomes monitor",
        }
      ),
      h(
        "a",
        { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id || electionId)}`, "data-nav": "", text: "Ballot" }
      ),
      h(
        "a",
        {
          class: "btn btn-secondary",
          href: `/elections/${encodeURIComponent(election.id || electionId)}/info`,
          "data-nav": "",
          text: "Candidate / measure info",
        }
      ),
      h("a", { class: "btn btn-secondary", href: payload.explorerPath || `/explorer#/election/${encodeURIComponent(election.id || electionId)}`, text: "Explorer" })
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
      ? h("div", { class: "notice notice-warn" }, h("p", { text: source === "unavailable" ? "The election list could not be loaded." : "No elections are published on this Node yet." }))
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
              foot: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? "Final tally" : "Results status",
              actions: [
                h("a", {
                  class: election.state >= 4 ? "btn" : "btn btn-secondary",
                  href: `/elections/${encodeURIComponent(election.id)}/results`,
                  "data-nav": "",
                  text: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? "Final tally" : "Results status",
                }),
              ],
            });
          })
        );

  main.replaceChildren(
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: "Observers" }),
      h("h1", { text: "Election results" }),
      h(
        "p",
        {
          class: "lede",
          text: t("results.lede"),
        }
      ),
      ctx.pollsEnabled
        ? h("p", {}, h("a", { href: "/polls", "data-nav": "", text: "Token polls use the same board." }))
        : null,
      source === "sample"
        ? h("div", { class: "notice notice-warn" }, h("p", { text: "Showing the built-in sample roll because /api/elections is not available." }))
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
