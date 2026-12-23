/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Public portal: paste a vote receipt to confirm it counted. Hourly turnout
 * metrics only — never a candidate or option.
 */

import { resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { t } from "./i18n.js";
import { isCounted, readReceipt } from "./device-vote.js";

function proofFromQuery(query) {
  const raw = query?.get?.("proof") || query?.get?.("receipt") || "";
  return String(raw || "").trim();
}

function storedProof() {
  try {
    return sessionStorage.getItem("zk-voting.receipt.proof") || "";
  } catch {
    return "";
  }
}

function rememberProof(text) {
  try {
    if (text) sessionStorage.setItem("zk-voting.receipt.proof", text);
  } catch {
    /* ignore quota */
  }
}

/** What the site says about a receipt. A receipt stays good after a new ballot of the same person (receipts.mjs). */
function receiptSays(r) {
  if (!r.counted) return t("receipt.fixed.noMatch", "There is no accepted ballot with this receipt.");
  if (r.replacement) {
    return r.inFinalTally
      ? t("receipt.care.newCounted", "Your new ballot is in the final count. The receipt does not show what you chose.")
      : t("receipt.care.newArrived", "Your new ballot has arrived. It goes into the final count, not into the numbers by the hour.");
  }
  if (!r.published) return t("receipt.care.waitsForHour", "This ballot has arrived. It appears in the public record when this hour is over, so that nobody can tell from the time whose it is.");
  return t("receipt.care.onlyThere", "A receipt shows that a ballot is there. It does not show how somebody voted, and nobody can find that out with it.");
}

function fmtTime(ts) {
  if (ts == null || ts === "") return "—";
  const n = Number(ts);
  const d = Number.isFinite(n) ? new Date(n > 1e12 ? n : n * 1000) : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

async function copyText(text, announce) {
  const value = String(text || "");
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    announce?.(t("receipt.copied", "Copied. It does not say how you voted."));
  } catch {
    announce?.(t("receipt.copyFailed", "That did not work. Mark the text and copy it yourself."));
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error(t("receipt.pdfUnreadable", "Could not read that PDF.")));
    reader.readAsDataURL(file);
  });
}

export async function renderReceiptPortal(main, ctx) {
  const { h, api, fill, announce, setTitle, formatTime } = ctx;
  setTitle(t("receipt.title", "Check a receipt"));
  const state = {
    busy: false,
    error: "",
    info: "",
    proof: storedProof() || proofFromQuery(ctx.route?.query) || "",
    pdfFile: null,
    result: null,
    metrics: null,
    electionId: "",
    elections: [],
  };

  try {
    const data = await api("/api/elections");
    state.elections = Array.isArray(data?.elections) ? data.elections : [];
  } catch {
    state.elections = [];
  }

  async function loadMetrics(electionId) {
    const q = electionId ? `?electionId=${encodeURIComponent(electionId)}` : "";
    try {
      state.metrics = await api(`/api/receipts/metrics${q}`);
    } catch (err) {
      state.metrics = null;
      if (electionId) state.error = err.message || t("receipt.metricsNotLoaded", "The numbers of voters could not be loaded.");
    }
  }

  async function onVerify(event) {
    event.preventDefault();
    if (state.busy) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    state.result = null;
    paint();
    const proof = String(event.target.proof?.value || state.proof || "").trim();
    state.proof = proof;
    rememberProof(proof);
    if (!proof && !state.pdfFile) {
      state.busy = false;
      state.error = t("receipt.pasteFirst", "Paste a receipt first, or choose the PDF from your email.");
      paint();
      return;
    }
    // A ballot that somebody's own device made: this device looks for it on Ethereum itself.
    const device = readReceipt(proof);
    if (device) {
      try {
        state.info = t((await isCounted(api, device)) ? "vote.device.checkFound" : "vote.device.checkMissing");
        announce(state.info);
      } catch (err) {
        state.error = err.message;
        announce(state.error);
      }
      state.busy = false;
      paint();
      return;
    }
    const body = { proof };
    if (state.pdfFile) {
      try {
        body.pdf = await fileToBase64(state.pdfFile);
      } catch (err) {
        state.busy = false;
        state.error = err.message || t("receipt.pdfUnreadable", "Could not read that PDF.");
        paint();
        return;
      }
    }
    try {
      const result = await api("/api/receipts/verify", { method: "POST", body });
      state.result = result;
      state.electionId = result.electionId || state.electionId;
      await loadMetrics(state.electionId);
      state.info = result.counted
        ? result.pdfUnmodified === false
          ? t("receipt.fixed.pdfDiffers", "This ballot was accepted, but the PDF is not the one that the site made.")
          : receiptSays(result)
        : t("receipt.fixed.noMatch", "There is no accepted ballot with this receipt.");
      announce(state.info);
    } catch (err) {
      state.error = err.message || t("receipt.unknown", "There is no such receipt.");
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  function metricsPanel() {
    const m = state.metrics;
    if (!m) {
      return h(
        "p",
        {
          class: "field-hint",
          text: t("receipt.chooseElection", "Choose a vote or paste a receipt to see how many have voted. It never shows how."),
        }
      );
    }
    const hours = Array.isArray(m.hours) ? m.hours : [];
    return h(
      "div",
      { class: "stack" },
      resultsAreSealed(m) ? null : h("p", { text: t("receipt.metricsNote", "Counted once an hour. It never shows who chose what.") }),
      resultsAreSealed(m) ? h("p", { text: sealedUntilLabel(m, formatTime) }) : null,
      resultsAreSealed(m) ? h("p", { class: "field-hint", text: t("results.sealedBody") }) : null,
      h(
        "ul",
        { class: "meta-list" },
        m.electionTitle
          ? h("li", {}, h("span", { class: "lbl", text: t("explorer.election") }), h("span", { text: m.electionTitle }))
          : null,
        h(
          "li",
          {},
          h("span", { class: "lbl", text: t("disclosure.ballots") }),
          h("span", { text: String(m.acceptedBallotsDisclosed ?? "—") })
        ),
        m.participantCount != null
          ? h("li", {}, h("span", { class: "lbl", text: t("receipt.onRoll", "Registered") }), h("span", { text: String(m.participantCount) }))
          : null,
        m.disclosure?.lastClosedHourAt != null
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("disclosure.lastClosed") }),
              h("span", { text: formatTime ? formatTime(m.disclosure.lastClosedHourAt) : fmtTime(m.disclosure.lastClosedHourAt) })
            )
          : null,
        m.disclosure?.nextPublishAt != null
          ? h(
              "li",
              {},
              h("span", { class: "lbl", text: t("disclosure.next") }),
              h("span", { text: formatTime ? formatTime(m.disclosure.nextPublishAt) : fmtTime(m.disclosure.nextPublishAt) })
            )
          : null
      ),
      hours.length
        ? h(
            "table",
            { class: "receipt-hours" },
            h("caption", { text: t("receipt.hoursCaption", "When ballots became public (end of the hour, UTC). When exactly within the hour is not published.") }),
            h(
              "thead",
              {},
              h("tr", {}, h("th", { text: t("receipt.hourClosed", "End of the hour") }), h("th", { text: t("receipt.ballots", "Ballots") }))
            ),
            h(
              "tbody",
              {},
              ...hours.map((row) =>
                h(
                  "tr",
                  {},
                  h("td", { text: row.hourClosedAtIso || fmtTime(row.hourClosedAt) }),
                  h("td", { class: "num", text: String(row.ballots) })
                )
              )
            )
          )
        : h("p", { class: "field-hint", text: t("receipt.noneDisclosed", "No ballots have been made public for this vote yet.") })
    );
  }

  function resultPanel() {
    const r = state.result;
    if (!r) return null;
    return h(
      "section",
      { class: "receipt", "aria-labelledby": "verify-result-heading" },
      h("h2", { id: "verify-result-heading", text: r.counted ? t("receipt.fixed.countedTitle", "This ballot counts") : t("receipt.fixed.notFound", "Not found") }),
      h("p", {
        text: receiptSays(r),
      }),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.counted", "Counted") }), h("span", { text: r.counted ? t("common.fixed.yes", "Yes") : t("common.fixed.no", "No") })),
        h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.disclosed", "Made public") }), h("span", { text: r.published ? t("common.fixed.yes", "Yes") : t("receipt.fixed.hourOpen", "After the end of this hour") })),
        r.electionTitle
          ? h("li", {}, h("span", { class: "lbl", text: t("explorer.election") }), h("span", { text: r.electionTitle }))
          : null,
        h("li", {}, h("span", { class: "lbl", text: t("vote.ballotHash") }), h("span", { class: "hex", text: r.ballotHash || "—" })),
        h("li", {}, h("span", { class: "lbl", text: t("vote.nullifier") }), h("span", { class: "hex", text: r.nullifier || "—" })),
        r.acceptedAtIso
          ? h("li", {}, h("span", { class: "lbl", text: t("receipt.accepted", "Accepted (from your receipt)") }), h("span", { text: r.acceptedAtIso }))
          : null,
        r.disclosureHourClosedAtIso
          ? h("li", {}, h("span", { class: "lbl", text: t("receipt.disclosureHour", "Made public at the end of the hour") }), h("span", { text: r.disclosureHourClosedAtIso }))
          : null,
        r.pdfProtected
          ? h("li", {}, h("span", { class: "lbl", text: "PDF" }), h("span", { text: t("receipt.fixed.locked", "Protected against changes") }))
          : null,
        r.pdfUnmodified === true
          ? h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.pdfBytes", "The file") }), h("span", { text: t("receipt.fixed.unmodified", "Unchanged: it is the one that the site made") }))
          : r.pdfUnmodified === false
            ? h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.pdfBytes", "The file") }), h("span", { text: t("receipt.fixed.changed", "Changed: this is not the file that the site made") }))
            : null,
        r.pdfSha256
          ? h("li", {}, h("span", { class: "lbl", text: "PDF SHA-256" }), h("span", { class: "hex", text: r.pdfSha256 }))
          : null
      ),
      r.explorerUrl
        ? h("p", {}, h("a", { href: r.explorerUrl, text: t("receipt.openExplorer", "See it in the public record") }))
        : null
    );
  }

  function paint() {
    fill(
      main,
      h(
        "div",
        { class: "page-head" },
        h("p", { class: "kicker", text: t("common.publicRecord", "Public record") }),
        h("h1", { text: t("receipt.title", "Check a receipt") }),
        h("p", {
          class: "lede",
          text: t("receipt.lede", "Paste the receipt from the ballot page or from your email, or choose the PDF. {brand} then says whether that ballot counts. It never says how you voted."),
        })
      ),
      state.error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.error })) : null,
      state.info
        ? h(
            "div",
            {
              class:
                state.result && state.result.counted && state.result.pdfUnmodified === false
                  ? "notice notice-warn"
                  : "notice notice-ok",
              role: "status",
            },
            h("p", { text: state.info })
          )
        : null,
      h(
        "form",
        { class: "stack receipt-verify-form", onSubmit: onVerify },
        h(
          "label",
          { class: "field", for: "receipt-proof" },
          t("receipt.proof", "Receipt"),
          h("span", {
            class: "field-hint",
            text: t("receipt.proofHelp", "Copy everything from BEGIN ZK-VOTING VOTE RECEIPT to the end. Never paste a picture of your ballot."),
          })
        ),
        h("textarea", {
          id: "receipt-proof",
          name: "proof",
          class: "proof-paste",
          rows: 12,
          spellcheck: "false",
          autocomplete: "off",
          value: state.proof,
          onInput: (event) => {
            state.proof = event.target.value;
          },
        }),
        h(
          "label",
          { class: "field", for: "receipt-pdf-file" },
          t("receipt.pdf", "PDF (if you have it)"),
          h("span", {
            class: "field-hint",
            text: t("receipt.pdfHelp", "The PDF of your receipt. The site compares it with the one that it made."),
          }),
          h("input", {
            id: "receipt-pdf-file",
            name: "pdf",
            type: "file",
            class: "receipt-pdf-file",
            accept: "application/pdf,.pdf",
            onChange: (event) => {
              state.pdfFile = event.target.files && event.target.files[0] ? event.target.files[0] : null;
            },
          })
        ),
        h(
          "div",
          { class: "cluster" },
          h("button", { class: "btn", type: "submit", disabled: state.busy, text: state.busy ? t("common.checking") : t("receipt.check", "Check it") }),
          h("button", {
            class: "btn btn-secondary",
            type: "button",
            text: t("receipt.copyBox", "Copy it from here"),
            onClick: () => copyText(state.proof, announce),
          })
        )
      ),
      resultPanel(),
      h(
        "section",
        { class: "panel", "aria-labelledby": "turnout-heading" },
        h("h2", { id: "turnout-heading", text: t("receipt.turnout", "When and how many people voted") }),
        h("p", {
          text: t("receipt.turnoutHelp", "How many have voted is published when an hour is over. So nobody who sees somebody leave can tell which ballot is theirs. These numbers do not say what people chose."),
        }),
        state.elections.length
          ? h(
              "label",
              { class: "field", for: "receipt-election" },
              t("explorer.election"),
                  h(
                    "select",
                    {
                      id: "receipt-election",
                      onChange: async (event) => {
                        state.electionId = event.target.value;
                        state.error = "";
                        await loadMetrics(state.electionId);
                        paint();
                      },
                    },
                    h("option", { value: "", selected: !state.electionId, text: t("receipt.allBallots", "All ballots on this site that are public") }),
                    ...state.elections.map((el) =>
                      h("option", {
                        value: String(el.id),
                        selected: String(el.id) === String(state.electionId),
                        text: el.title || String(el.id),
                      })
                    )
                  )
            )
          : null,
        metricsPanel()
      )
    );
  }

  await loadMetrics(state.electionId);
  if (state.proof && !readReceipt(state.proof)) {
    try {
      state.result = await api("/api/receipts/verify", { method: "POST", body: { proof: state.proof } });
      state.electionId = state.result.electionId || state.electionId;
      await loadMetrics(state.electionId);
    } catch {
      /* wait for submit */
    }
  }
  paint();
}

export { copyText, rememberProof };
