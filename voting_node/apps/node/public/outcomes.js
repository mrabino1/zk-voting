/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Public monitor: every election, verified, in before / during / after columns
 * from chain and election state. Final tally option counts only after a tally.
 * Never shows how a person voted.
 */

import { contestPlace } from "./contests.js";
import { resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { parts, t } from "./i18n.js";
import { present } from "./nodes.js";
import { outcomeText } from "./outcome-text.js";

const PHASE_ORDER = ["before", "during", "after"];

const phaseCopy = () => ({
  before: {
    title: t("outcomes.before", "Before voting"),
    body: t("outcomes.beforeText", "Voting has not started. The roll and the rules can be checked already."),
  },
  during: {
    title: t("outcomes.during", "While people vote"),
    body: t("outcomes.duringText", "How many have voted is shown for hours that are over. How it stands is shown after the count."),
  },
  after: {
    title: t("outcomes.after", "After voting"),
    body: t("outcomes.afterText", "Voting has ended. The numbers are here as soon as they are counted."),
  },
});

function hexShort(value) {
  const s = String(value || "");
  if (!s) return "—";
  if (s.length <= 18) return s;
  return `${s.slice(0, 10)}…${s.slice(-6)}`;
}

function checkEntries(verification) {
  const rows = [];
  const auditor = verification?.auditor?.checks || {};
  const chain = verification?.chain?.checks || {};
  for (const [name, ok] of Object.entries(auditor)) {
    const informational = name === "addressesPresent" && !ok;
    rows.push({
      group: t("outcomes.fixed.groupAuditor", "Check of the public files"),
      name,
      ok: informational ? true : Boolean(ok),
      result: informational ? t("outcomes.fixed.demo", "Not on this site") : ok ? t("outcomes.fixed.pass", "In order") : t("outcomes.fixed.fail", "Not in order"),
    });
  }
  for (const [name, ok] of Object.entries(chain)) {
    rows.push({ group: t("outcomes.fixed.groupChain", "State of the roll"), name, ok: Boolean(ok), result: ok ? t("outcomes.fixed.pass", "In order") : t("outcomes.fixed.fail", "Not in order") });
  }
  for (const [name, ok] of Object.entries(verification?.tally?.checks || {})) {
    rows.push({ group: t("outcomes.fixed.groupTally", "Count"), name, ok: Boolean(ok), result: ok ? t("outcomes.fixed.pass", "In order") : t("outcomes.fixed.fail", "Not in order") });
  }
  // Civic votes: the same checks as `verify-rollup`, read from L1.
  const l1 = verification?.l1;
  if (l1?.checks) {
    for (const [name, ok] of Object.entries(l1.checks)) {
      rows.push({ group: t("outcomes.fixed.groupL1", "Check on Ethereum"), name, ok: Boolean(ok), result: ok ? t("outcomes.fixed.pass", "In order") : t("outcomes.fixed.fail", "Not in order") });
    }
  } else if (l1?.error) {
    rows.push({ group: t("outcomes.fixed.groupL1", "Check on Ethereum"), name: "unavailable", ok: true, result: l1.error });
  }
  return rows;
}

function verifyPill(ok, h) {
  return h(
    "span",
    {
      class: `status-pill ${ok ? "status-open" : "status-error"}`,
      text: ok ? t("outcomes.fixed.verified", "In order") : t("outcomes.fixed.failed", "Not everything is in order"),
    }
  );
}

function chainPill(mode, h) {
  const rollup = mode === "rollup";
  return h(
    "span",
    {
      class: `status-pill ${rollup ? "status-tallied" : "status-created"}`,
      text: rollup ? t("results.civicOnL1", "Civic vote on Ethereum") : t("outcomes.onNode", "On this site"),
    }
  );
}

function outcomeCard(row, ctx) {
  const { h, formatTime, electionStateInfo } = ctx;
  const st = electionStateInfo(row.state, row.cancelled);
  return h(
    "article",
    { class: "election-card outcomes-card", role: "listitem" },
    h("p", { class: "kicker", text: contestPlace(row) }),
    h("h3", { text: row.title }),
    h(
      "p",
      { class: "cluster" },
      h("span", { class: `status-pill ${st.className}`, text: st.label }),
      chainPill(row.chainMode, h),
      verifyPill(row.verificationOk, h)
    ),
    h(
      "ul",
      { class: "meta-list" },
      h("li", {}, h("span", { class: "lbl", text: t("results.opens") }), h("span", { text: formatTime(row.startTime) })),
      h("li", {}, h("span", { class: "lbl", text: t("results.cutoff") }), h("span", { text: formatTime(row.cutoffTime) })),
      resultsAreSealed(row)
        ? h("li", {}, h("span", { text: sealedUntilLabel(row, formatTime) }))
        : null,
      h(
        "li",
        {},
        h("span", { class: "lbl", text: t("outcomes.ballots", "Ballots made public") }),
        h("span", { class: "num", text: String(row.acceptedBallots ?? 0) })
      )
    ),
    h(
      "div",
      { class: "cluster" },
      h("a", { class: "btn", href: row.href || `/outcomes/${encodeURIComponent(row.id)}`, "data-nav": "", text: t("outcomes.verify", "See the check") })
    )
  );
}

function phaseColumn(phase, rows, ctx) {
  const { h } = ctx;
  const copy = phaseCopy()[phase];
  return h(
    "section",
    { class: `outcomes-column phase-${phase}`, "aria-labelledby": `phase-${phase}-heading` },
    h("p", { class: "kicker", text: rows.length === 1 ? t("outcomes.oneContest", "1 vote") : t("outcomes.contests", "{count} votes", { count: rows.length }) }),
    h("h2", { id: `phase-${phase}-heading`, text: copy.title }),
    h("p", { class: "field-hint", text: copy.body }),
    rows.length
      ? h("div", { class: "outcomes-stack", role: "list" }, ...rows.map((row) => outcomeCard(row, ctx)))
      : h("p", { class: "field-hint", text: t("outcomes.noneInPhase", "None now.") })
  );
}

export async function renderOutcomesIndex(main, ctx) {
  const { h, api, fill, setTitle } = ctx;
  setTitle(t("outcomes.title", "Results that were checked"));
  let payload = { phases: { before: [], during: [], after: [] }, counts: { total: 0 }, rollup: {} };
  let error = "";
  try {
    payload = await api("/api/outcomes");
  } catch (err) {
    error = err.message || t("outcomes.notLoaded", "The results could not be loaded.");
  }
  const phases = payload.phases || {};
  fill(
    main,
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("outcomes.kicker", "For everybody who wants to check") }),
      h("h1", { text: t("outcomes.title", "Results that were checked") }),
      h("p", {
        class: "lede",
        text: t("outcomes.lede", "Every vote of this site, and what a check of it says. The check uses only what is public."),
      }),
      h(
        "p",
        { class: "field-hint" },
        payload.rollup?.configured
          ? t("outcomes.settleOnL1", "Civic votes are counted on Ethereum.")
          : t("outcomes.noRollup", "Civic votes are not set up on this site."),
        " ",
        payload.counts?.total === 1
          ? t("outcomes.oneElection", "1 vote.")
          : t("outcomes.electionCount", "{count} votes.", { count: payload.counts?.total || 0 })
      )
    ),
    error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: error })) : null,
    h(
      "div",
      { class: "outcomes-board", role: "region", "aria-label": t("outcomes.board", "All votes, by how far they are") },
      ...PHASE_ORDER.map((phase) => phaseColumn(phase, phases[phase] || [], ctx))
    ),
    h(
      "p",
      { class: "field-hint" },
      parts(t("outcomes.receiptAt", "You can check your own receipt at {link}."), { link: h("a", { href: "/receipt", "data-nav": "", text: "/receipt" }) }),
      " ",
      parts(t("outcomes.talliesAt", "The results are at {link}."), { link: h("a", { href: "/elections", "data-nav": "", text: "/elections" }) })
    )
  );
}

function checksTable(verification, h) {
  const rows = checkEntries(verification);
  if (!rows.length) {
    return h("p", { class: "field-hint", text: t("outcomes.noChecks", "The check gave no answer.") });
  }
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "outcomes-checks" },
      h(
        "thead",
        {},
        h("tr", {}, h("th", { text: t("outcomes.group", "What") }), h("th", { text: t("outcomes.check", "Check") }), h("th", { text: t("civicOffice.part.result") }))
      ),
      h(
        "tbody",
        {},
        ...rows.map((row) =>
          h(
            "tr",
            { class: row.ok ? "check-ok" : "check-fail" },
            h("td", { text: row.group }),
            h("td", {}, h("code", { text: row.name })),
            h("td", { text: row.result || (row.ok ? t("outcomes.fixed.pass", "In order") : t("outcomes.fixed.fail", "Not in order")) })
          )
        )
      )
    )
  );
}

function officialReportBlock(detail, ctx) {
  const { h } = ctx;
  const report = detail.officialReport;
  if (!report) {
    if (detail.phase !== "after") return null;
    return h(
      "div",
      { class: "notice", role: "status" },
      h("h2", { text: t("outcomes.officialPdf", "Official PDF") }),
      h("p", {
        text: t("outcomes.officialPdfLater", "The official PDF is made when the vote is counted. At /outcomes/verify you can check that nobody has changed your copy."),
      })
    );
  }
  return h(
    "section",
    { class: "panel", "aria-labelledby": "official-pdf-heading" },
    h("h2", { id: "official-pdf-heading", text: t("outcomes.officialReport", "Official result as a PDF") }),
    h("p", {
      text: t("outcomes.officialReportText", "The PDF is protected against changes. You can check your copy with “Check this PDF”."),
    }),
    h(
      "ul",
      { class: "meta-list" },
      h("li", {}, h("span", { class: "lbl", text: "SHA-256" }), h("span", { class: "hex", text: report.pdfSha256 || "—" })),
      report.issuedAt
        ? h("li", {}, h("span", { class: "lbl", text: t("outcomes.issued", "Issued") }), h("span", { text: report.issuedAt }))
        : null
    ),
    h(
      "div",
      { class: "cluster" },
      h("a", {
        class: "btn",
        href: `/api/outcomes/reports/${encodeURIComponent(detail.electionId)}/pdf`,
        text: t("outcomes.downloadPdf", "Download the official PDF"),
      }),
      h("a", {
        class: "btn btn-secondary",
        href: `/outcomes/verify?id=${encodeURIComponent(report.id)}`,
        "data-nav": "",
        text: t("outcomes.verifyThisPdf", "Check this PDF"),
      })
    )
  );
}

function certifiedBlock(detail, ctx) {
  const { h } = ctx;
  const certified = detail.certified;
  if (detail.phase !== "after") {
    return h(
      "div",
      { class: "notice", role: "status" },
      h("h2", { text: t("outcomes.notPublished", "No result yet") }),
      h("p", {
        text: t("outcomes.notPublishedText", "How people voted is shown here after the count. Below is how many have voted, for hours that are over."),
      })
    );
  }
  if (!certified || !certified.available) {
    return h(
      "div",
      { class: "notice notice-warn", role: "status" },
      h("h2", { text: t("results.emptyClosedTitle") }),
      h("p", { text: t("outcomes.awaiting", "Voting has ended. It is not counted yet.") })
    );
  }
  return h(
    "section",
    { class: "outcomes-certified", "aria-labelledby": "certified-heading" },
    h("h2", { id: "certified-heading", text: t("results.certifiedResults") }),
    h("p", { text: t("results.countedLede", "This is the count of all ballots, made after the end. It never shows who chose what. Ballots that do not count are left out.") }),
    ...(certified.questions || []).map((q) =>
      h(
        "section",
        { class: "question" },
        h("h3", { text: q.prompt || q.id }),
        q.outcome ? h("p", { class: "field-hint", text: outcomeText(q.outcome) }) : null,
        h(
          "div",
          { class: "table-wrap" },
          h(
            "table",
            { class: "results-table" },
            h(
              "thead",
              {},
              h("tr", {}, h("th", { text: t("results.option") }), h("th", { class: "num", text: t("results.count") }))
            ),
            h(
              "tbody",
              {},
              ...(q.options || []).map((opt) =>
                h(
                  "tr",
                  {},
                  h("th", { scope: "row", text: opt.label || opt.id }),
                  h("td", { class: "num", text: opt.count == null ? "—" : String(opt.count) })
                )
              )
            )
          )
        )
      )
    )
  );
}

export async function renderOutcomesDetail(main, ctx) {
  const { h, api, setTitle, formatTime, electionStateInfo, electionId } = ctx;
  setTitle(t("outcomes.oneTitle", "Result of a vote"));
  let detail = null;
  let error = "";
  try {
    detail = await api(`/api/outcomes/${encodeURIComponent(electionId)}`);
  } catch (err) {
    error = err.message || t("outcomes.electionUnknown", "There is no such vote.");
  }

  if (!detail) {
    main.replaceChildren(
      h("div", { class: "page-head" }, h("h1", { text: t("outcomes.notFound", "Nothing found") })),
      h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: error || t("outcomes.notHere", "That vote is not on this site.") })),
      h("p", {}, h("a", { class: "btn", href: "/outcomes", "data-nav": "", text: t("outcomes.all", "All results") }))
    );
    return;
  }

  setTitle(t("outcomes.titleOf", "{title}: result", { title: detail.title }));
  const st = electionStateInfo(detail.state, detail.cancelled);
  const v = detail.verification || {};
  const chain = detail.chain || {};
  const freeze = detail.freeze || {};
  const roots = detail.roots || {};
  const turnout = detail.turnout || {};
  const errors = Array.isArray(v.errors) ? v.errors : [];
  const phase = phaseCopy()[detail.phase];

  main.replaceChildren(...present(
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: phase?.title }),
      h("h1", { text: detail.title }),
      h("p", { class: "lede", text: phase?.body }),
      h(
        "p",
        { class: "cluster" },
        h("span", { class: `status-pill ${st.className}`, text: st.label }),
        chainPill(chain.mode, h),
        verifyPill(v.ok, h)
      )
    ),
    errors.length
      ? h(
          "div",
          { class: "notice notice-error", role: "alert" },
          h("p", { text: t("outcomes.fixed.problems", "The check found problems:") }),
          h(
            "ul",
            {},
            // From the auditor's program, which speaks English (tools/auditor).
            ...errors.map((msg) => h("li", { lang: "en", text: String(msg) }))
          )
        )
      : h(
          "div",
          { class: "notice notice-ok", role: "status" },
          h("p", {
            text: t("outcomes.fixed.passed", "The check found nothing wrong in what is public about this vote."),
          })
        ),
    h(
      "section",
      { "aria-labelledby": "chain-heading" },
      h("h2", { id: "chain-heading", text: t("outcomes.settlement", "Where it is counted") }),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: t("outcomes.runsOn", "Counted on") }), h("span", { text: chain.mode === "rollup" ? t("outcomes.rollupOnL1", "Ethereum") : t("outcomes.thisNode", "this site") })),
        chain.rollup
          ? h("li", {}, h("span", { class: "lbl", text: t("results.l1Election", "Number on Ethereum") }), h("span", { text: String(chain.rollup.electionId) }))
          : null,
        chain.rollup
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("results.contract", "Contract") }),
              h("span", { class: "hex", title: chain.rollup.address || "", text: hexShort(chain.rollup.address) })
            )
          : null,
        chain.rollup ? h("li", {}, h("span", { class: "lbl", text: t("outcomes.l1Chain", "Network number") }), h("span", { text: String(chain.rollup.chainId ?? "—") })) : null
      )
    ),
    h(
      "section",
      { "aria-labelledby": "freeze-heading" },
      h("h2", { id: "freeze-heading", text: t("outcomes.window", "Times and roll") }),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: t("results.opens") }), h("span", { text: formatTime(detail.window?.startTime) })),
        h("li", {}, h("span", { class: "lbl", text: t("results.cutoff") }), h("span", { text: formatTime(detail.window?.cutoffTime) })),
        h("li", {}, h("span", { class: "lbl", text: t("results.rollFrozen") }), h("span", { text: freeze.rollFrozen ? t("common.yes") : t("common.no") })),
        freeze.frozenAt
          ? h("li", {}, h("span", { class: "lbl", text: t("outcomes.frozenAt", "Roll closed") }), h("span", { text: freeze.frozenAt }))
          : null,
        // A civic vote has its roll on Ethereum, and no fingerprints of this site's.
        roots.eligibleRoot
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("explorer.eligibleRoot") }),
              h("span", { class: "hex", title: roots.eligibleRoot, text: hexShort(roots.eligibleRoot) })
            )
          : null,
        roots.disqualificationRoot
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("outcomes.disqualificationRoot", "Fingerprint of the refusals") }),
              h("span", { class: "hex", title: roots.disqualificationRoot, text: hexShort(roots.disqualificationRoot) })
            )
          : null,
        h(
          "li",
          {},
          h("span", { class: "lbl", text: t("vote.ballotSpec") }),
          h("span", { class: "hex", title: roots.ballotSpecHash || "", text: hexShort(roots.ballotSpecHash) })
        )
      )
    ),
    h(
      "section",
      { "aria-labelledby": "turnout-heading" },
      h("h2", { id: "turnout-heading", text: resultsAreSealed(detail) ? sealedUntilLabel(detail, formatTime) : t("outcomes.turnout", "How many have voted") }),
      h("p", {
        class: "field-hint",
        text: resultsAreSealed(detail)
          ? t("results.sealedBody")
          : t("outcomes.turnoutText", "Counted once an hour, when the hour is over. It does not say what people chose."),
      }),
      h(
        "ul",
        { class: "meta-list" },
        h(
          "li",
          {},
          h("span", { class: "lbl", text: t("outcomes.ballots", "Ballots made public") }),
          h("span", { class: "num", text: String(turnout.acceptedBallots ?? 0) })
        ),
        h(
          "li",
          {},
          h("span", { class: "lbl", text: t("outcomes.eligible", "People on the roll") }),
          h("span", { class: "num", text: String(turnout.eligibleCount ?? turnout.participantCount ?? 0) })
        )
      )
    ),
    h(
      "section",
      { "aria-labelledby": "verify-heading" },
      h("h2", { id: "verify-heading", text: t("outcomes.verification", "The check") }),
      h("p", {
        class: "field-hint",
        text: t("outcomes.verificationText", "This site checks the public files with the program tools/auditor, and compares roll and result with Ethereum. Everybody can load the same files and check them without this site."),
      }),
      checksTable(v, h)
    ),
    certifiedBlock(detail, ctx),
    officialReportBlock(detail, ctx),
    h(
      "div",
      { class: "toolbar" },
      h("a", { class: "btn", href: "/outcomes", "data-nav": "", text: t("outcomes.all", "All results") }),
      h("a", { class: "btn btn-secondary", href: detail.links?.artifacts || "#", text: t("outcomes.auditorPack", "Files for auditors") }),
      detail.links?.results
        ? h("a", { class: "btn btn-secondary", href: detail.links.results, "data-nav": "", text: t("outcomes.resultsPage", "Result") })
        : null,
      h("a", { class: "btn btn-secondary", href: detail.links?.explorer || "/explorer", text: t("results.explorer") }),
      h("a", { class: "btn btn-secondary", href: "/outcomes/verify", "data-nav": "", text: t("outcomes.verifyOfficialPdf", "Check an official PDF") }),
      h("a", { class: "btn btn-secondary", href: "/receipt", "data-nav": "", text: t("home.checkReceipt", "Check a receipt") })
    )
  ));
}
