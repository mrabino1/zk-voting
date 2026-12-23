/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Public portal: drop an official outcome PDF (or paste its report id) to
 * confirm the locked file is authentic.
 */

import { t } from "./i18n.js";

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

function reportIdFromQuery(query) {
  return String(query?.get?.("id") || query?.get?.("report") || query?.get?.("r") || "").trim();
}

export async function renderOutcomeVerify(main, ctx) {
  const { h, api, fill, announce, setTitle, formatTime, route } = ctx;
  setTitle(t("outcomeVerify.title", "Check an official result"));
  const state = {
    busy: false,
    error: "",
    info: "",
    reportId: reportIdFromQuery(route?.query),
    pdfFile: null,
    result: null,
    meta: null,
  };

  async function loadMeta(id) {
    if (!id) {
      state.meta = null;
      return;
    }
    try {
      state.meta = await api(`/api/outcomes/reports/${encodeURIComponent(id)}`);
    } catch {
      state.meta = null;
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
    const reportId = String(event.target.reportId?.value || state.reportId || "").trim();
    state.reportId = reportId;
    if (!reportId && !state.pdfFile) {
      state.busy = false;
      state.error = t("outcomeVerify.dropFirst", "Choose the PDF first, or paste the number of the report.");
      paint();
      return;
    }
    const body = { reportId };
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
      const result = await api("/api/outcomes/verify", { method: "POST", body });
      state.result = result;
      state.info =
        result.pdfUnmodified === false
          ? t("outcomeVerify.fixed.otherBytes", "This is not the official PDF: something in it is different.")
          : result.authentic
            ? t("outcomeVerify.fixed.official", "This is the official PDF, unchanged.")
            : t("outcomeVerify.fixed.notConfirmed", "The site could not confirm this file.");
      announce(state.info);
    } catch (err) {
      state.error = err.message || t("outcomeVerify.unknown", "There is no such report.");
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  function resultPanel() {
    const r = state.result;
    if (!r) return null;
    return h(
      "section",
      { class: "receipt", "aria-labelledby": "outcome-verify-result" },
      h("h2", { id: "outcome-verify-result", text: r.authentic ? t("outcomeVerify.fixed.authenticTitle", "It is genuine") : t("outcomeVerify.fixed.notAuthentic", "Not genuine") }),
      h("p", {
        text: r.authentic
          ? t("outcomeVerify.fixed.genuine", "This site made this report after the vote had ended. A copy that somebody has changed does not pass this check.")
          : t("outcomeVerify.fixed.otherFile", "This file is not the report that this site made: its fingerprint is another one."),
      }),
      h(
        "ul",
        { class: "meta-list" },
        h("li", {}, h("span", { class: "lbl", text: t("outcomeVerify.fixed.authentic", "Genuine") }), h("span", { text: r.authentic ? t("common.fixed.yes", "Yes") : t("common.fixed.no", "No") })),
        r.electionTitle
          ? h("li", {}, h("span", { class: "lbl", text: t("explorer.election") }), h("span", { text: r.electionTitle }))
          : null,
        r.startTimeIso
          ? h("li", {}, h("span", { class: "lbl", text: t("outcomeVerify.started", "Started") }), h("span", { text: formatTime ? formatTime(r.startTime) : r.startTimeIso }))
          : null,
        r.cutoffTimeIso
          ? h("li", {}, h("span", { class: "lbl", text: t("outcomeVerify.ended", "Ended") }), h("span", { text: formatTime ? formatTime(r.cutoffTime) : r.cutoffTimeIso }))
          : null,
        r.acceptedBallots != null
          ? h("li", {}, h("span", { class: "lbl", text: t("outcomeVerify.accepted", "Ballots accepted") }), h("span", { text: String(r.acceptedBallots) }))
          : null,
        h("li", {}, h("span", { class: "lbl", text: "PDF" }), h("span", { text: t("receipt.fixed.locked", "Protected against changes") })),
        r.pdfUnmodified === true
          ? h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.pdfBytes", "The file") }), h("span", { text: t("receipt.fixed.unmodified", "Unchanged: it is the one that the site made") }))
          : r.pdfUnmodified === false
            ? h("li", {}, h("span", { class: "lbl", text: t("receipt.fixed.pdfBytes", "The file") }), h("span", { text: t("outcomeVerify.fixed.changed", "Changed: not genuine") }))
            : null,
        r.pdfSha256
          ? h("li", {}, h("span", { class: "lbl", text: "PDF SHA-256" }), h("span", { class: "hex", text: r.pdfSha256 }))
          : null,
        r.integrity
          ? h("li", {}, h("span", { class: "lbl", text: t("outcomeVerify.integrity", "Seal of the site (HMAC)") }), h("span", { class: "hex", text: r.integrity }))
          : null
      ),
      r.electionId
        ? h("p", {}, h("a", { href: `/outcomes/${encodeURIComponent(r.electionId)}`, "data-nav": "", text: t("outcomeVerify.openMonitor", "See all results") }))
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
        h("h1", { text: t("outcomeVerify.title", "Check an official result") }),
        h("p", {
          class: "lede",
          text: t("outcomeVerify.lede", "When a vote is counted, {brand} sends the official result as a PDF to everybody who has asked for it. Choose the file here, or paste the number under its QR code, to see whether it is genuine."),
        })
      ),
      state.error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.error })) : null,
      state.info ? h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: state.info })) : null,
      h(
        "form",
        { class: "stack receipt-verify-form", onSubmit: onVerify },
        h(
          "label",
          { class: "field", for: "outcome-report-id" },
          t("outcomeVerify.reportId", "Number of the report (from the QR code or the email)"),
          h("input", {
            id: "outcome-report-id",
            name: "reportId",
            type: "text",
            value: state.reportId,
            autocomplete: "off",
            spellcheck: "false",
            onInput: (event) => {
              state.reportId = event.target.value;
            },
          })
        ),
        h(
          "label",
          { class: "field", for: "outcome-pdf-file" },
          t("outcomeVerify.pdf", "Official PDF"),
          h("span", {
            class: "field-hint",
            text: t("outcomeVerify.pdfHelp", "The site compares the file with the one that it made. A changed file does not fit."),
          }),
          h("input", {
            id: "outcome-pdf-file",
            name: "pdf",
            type: "file",
            class: "receipt-pdf-file",
            accept: "application/pdf,.pdf",
            onChange: (event) => {
              state.pdfFile = event.target.files && event.target.files[0] ? event.target.files[0] : null;
            },
          })
        ),
        h("button", { class: "btn", type: "submit", disabled: state.busy, text: state.busy ? t("common.checking") : t("outcomeVerify.check", "Check this report") })
      ),
      resultPanel(),
      state.meta
        ? h(
            "section",
            { class: "panel" },
            h("h2", { text: t("outcomeVerify.fingerprint", "Fingerprint") }),
            h("p", { text: t("outcomeVerify.fingerprintText", "Everybody can compare the SHA-256 of their copy with this one.") }),
            h(
              "ul",
              { class: "meta-list" },
              h("li", {}, h("span", { class: "lbl", text: t("explorer.election") }), h("span", { text: state.meta.electionTitle || state.meta.electionId })),
              h("li", {}, h("span", { class: "lbl", text: "SHA-256" }), h("span", { class: "hex", text: state.meta.pdfSha256 || "—" })),
              state.meta.issuedAt
                ? h("li", {}, h("span", { class: "lbl", text: t("outcomes.issued", "Issued") }), h("span", { text: state.meta.issuedAt }))
                : null
            ),
            state.meta.electionId
              ? h("p", {}, h("a", { class: "btn btn-secondary", href: `/api/outcomes/reports/${encodeURIComponent(state.meta.electionId)}/pdf`, text: t("outcomeVerify.download", "Download the official PDF") }))
              : null
          )
        : null
    );
  }

  await loadMeta(state.reportId);
  if (state.reportId && !state.pdfFile) {
    try {
      state.result = await api("/api/outcomes/verify", { method: "POST", body: { reportId: state.reportId } });
    } catch {
      /* wait for submit / PDF */
    }
  }
  paint();
}
