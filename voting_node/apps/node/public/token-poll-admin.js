/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * ERC-20 poll administration for /admin: create, edit, schedule, cancel,
 * archive, correct, and tally. One token per deployment.
 * Times are typed in the browser's time zone and sent to the Node as UTC
 * Unix seconds.
 */

import { t } from "./i18n.js";
import { mountPollTally } from "./poll-tally-panel.js";

export { deploymentMode, deploymentSummary } from "./deployment-mode.js";

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "onClick") node.addEventListener("click", value);
    else if (key in node && key !== "list" && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function flash(kind, message) {
  const node = document.getElementById("flash-polls");
  if (!node) return;
  node.className = "flash show " + kind;
  node.textContent = message;
}

function errText(err) {
  return (err.status ? err.status + " · " : "") + (err.message || "Request failed");
}

/** datetime-local value (browser time zone) to UTC Unix seconds. */
export function toUnix(datetimeLocal) {
  const ms = new Date(datetimeLocal).getTime();
  if (Number.isNaN(ms)) throw new Error("Invalid datetime");
  return Math.floor(ms / 1000);
}

/** Unix seconds to a datetime-local value in the browser time zone. */
export function isoLocal(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    "T" +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

/** "2026-12-11 14:00" in UTC. */
export function utcLabel(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n)) return "—";
  return new Date(n * 1000).toISOString().replace("T", " ").slice(0, 16);
}

function zoneLabel() {
  let zone = "local";
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || zone;
  } catch {
    /* keep local */
  }
  const minutes = -new Date().getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  const offset = sign + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
  return { zone, offset };
}

/** Percent text ("66.67") to basis points (6667). Blank is null. */
export function percentToBps(text) {
  const raw = String(text ?? "").trim().replace(",", ".");
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 100) throw new Error(t("pollAdmin.badPercent"));
  return Math.round(n * 100);
}

export function bpsToPercent(bps) {
  if (bps == null || bps === "") return "";
  return String(Number(bps) / 100);
}

function hasOfficerRole(me, name) {
  const user = me && me.user;
  if (!user) return false;
  if (user.role === "platform_admin" || user.role === "platform_super_admin") return true;
  const grants = me.jurisdictionRoles || [];
  if (grants.some((g) => g.role === name)) return true;
  const roles = me.roles || [];
  return roles.some((r) => String(r).toLowerCase() === name);
}

function stateLabel(state) {
  const key = "pollAdmin.state." + state;
  const text = t(key);
  return text === key ? state : text;
}

/** The name of the body that holds the poll, as in the form's list; nothing where the list does not have it. */
const bodyLabel = (id) => (id && [...document.querySelectorAll("#p-jurisdiction option")].find((o) => o.value === id)?.textContent) || "";

function weightLabel(poll) {
  return poll.weightSource === "erc20_votes" ? t("pollAdmin.credentialVotes") : t("pollAdmin.credentialHold");
}

function actionLabel(action) {
  const key = "pollAdmin.actions." + action;
  const text = t(key);
  return text === key ? action : text;
}

/** The confirm text shown before a poll goes public. */
export function scheduleSummary(poll) {
  let snapshot = t("pollAdmin.confirmNoSnapshot");
  if (poll.weightSource === "erc20_votes") {
    snapshot =
      poll.snapshotTime != null
        ? t("pollAdmin.confirmSnapshotTime", { time: utcLabel(poll.snapshotTime) })
        : t("pollAdmin.confirmSnapshotNow");
  }
  return t("pollAdmin.confirmSchedule", {
    title: poll.title,
    start: utcLabel(poll.startTime),
    end: utcLabel(poll.cutoffTime),
    token: (poll.tokenSymbol ? poll.tokenSymbol + " " : "") + poll.token,
    chain: String(poll.tokenChainId),
    weight: weightLabel(poll),
    snapshot,
  });
}

const QUESTION_TYPES = ["plurality", "ranked_irv", "approval", "weighted"];

/**
 * Several questions as text. Blocks are separated by a blank line. A block's
 * first line is "prompt | type", where type is plurality, ranked_irv,
 * approval (optionally followed by the most choices, e.g. "approval 2") or
 * weighted; each further line is an option.
 */
export function parseQuestionsText(text) {
  const blocks = String(text || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((block) => block.split("\n").map((line) => line.trim()).filter(Boolean))
    .filter((lines) => lines.length);
  return blocks.map((lines, index) => {
    const [head, ...options] = lines;
    const bar = head.lastIndexOf("|");
    const prompt = (bar === -1 ? head : head.slice(0, bar)).replace(/^\?\s*/, "").trim();
    const spec = bar === -1 ? "plurality" : head.slice(bar + 1).trim().toLowerCase();
    const [type, max] = spec.split(/\s+/);
    if (!QUESTION_TYPES.includes(type)) throw new Error(`question ${index + 1}: type must be ${QUESTION_TYPES.join(", ")}`);
    const question = { id: `q${index + 1}`, prompt, pollType: type, options };
    if (type === "approval" && max) question.maxSelections = Number(max);
    return question;
  });
}

/** The same text from stored questions (Abstain is implied and left out). */
export function questionsText(questions) {
  return (questions || [])
    .map((q) => {
      const spec = q.pollType === "approval" && q.maxSelections ? `approval ${q.maxSelections}` : q.pollType;
      const options = (q.options || []).filter((o) => o.id !== "abstain").map((o) => o.label);
      return [`${q.prompt} | ${spec}`, ...options].join("\n");
    })
    .join("\n\n");
}

export async function mountTokenPolls(root, { request, me, token }) {
  if (!root || !request) return;
  const role = me && me.user && me.user.role;
  const superAdmin = role === "platform_super_admin";
  const canTally =
    superAdmin || role === "platform_admin" || role === "tally_operator" || hasOfficerRole(me, "tally_operator");
  const address = token && token.address ? token.address : "";
  const chainId = token && token.chainId != null ? String(token.chainId) : "";
  let filter = "hide";
  let editing = null;

  root.replaceChildren();
  const listHost = el("div", { id: "token-poll-list" }, el("p", { class: "empty", text: t("pollAdmin.loading") }));
  const formHost = el("div", { id: "token-poll-create" });
  const section = el(
    "div",
    { id: "token-polls" },
    el("p", { class: "field-hint", text: t("pollAdmin.intro") }),
    address ? el("p", { class: "field-hint", text: t("pollAdmin.oneToken", { token: address, chain: chainId }) }) : null,
    superAdmin ? formHost : el("p", { class: "field-hint", text: t("pollAdmin.ownerOnly") }),
    el("h3", { text: t("pollAdmin.listHeading") }),
    el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: "p-filter", text: t("pollAdmin.filterLabel") }),
      el(
        "select",
        {
          id: "p-filter",
          onchange: async (event) => {
            filter = event.target.value;
            await loadList();
          },
        },
        el("option", { value: "hide", text: t("pollAdmin.filterActive") }),
        el("option", { value: "only", text: t("pollAdmin.filterArchived") }),
        el("option", { value: "all", text: t("pollAdmin.filterAll") })
      )
    ),
    listHost,
    el("div", { class: "flash", id: "flash-polls", role: "status" })
  );
  root.append(section);

  async function act(path, options, okText) {
    try {
      const out = await request(path, options);
      if (okText) flash("ok", typeof okText === "function" ? okText(out) : okText);
      await loadList();
      return out;
    } catch (err) {
      flash("err", errText(err));
      return null;
    }
  }

  function pollPath(poll, suffix = "") {
    return "/api/polls/" + encodeURIComponent(poll.id) + suffix;
  }

  async function schedule(poll) {
    const now = Math.floor(Date.now() / 1000);
    if (!window.confirm(scheduleSummary(poll))) return;
    const body = {};
    if (Number(poll.startTime) <= now) {
      if (!window.confirm(t("pollAdmin.confirmStartNow"))) return;
      body.startNow = true;
    }
    await act(pollPath(poll, "/schedule"), { method: "POST", body }, (out) =>
      out && out.state === "ANNOUNCED"
        ? t("pollAdmin.announced", { time: utcLabel(out.snapshotTime) })
        : t("pollAdmin.scheduled")
    );
  }

  async function cancel(poll) {
    const reason = window.prompt(t("pollAdmin.promptCancel"), "");
    if (reason == null) return;
    if (reason.trim().length < 3) {
      flash("err", t("pollAdmin.reasonRequired"));
      return;
    }
    await act(pollPath(poll, "/cancel"), { method: "POST", body: { reason: reason.trim() } }, t("pollAdmin.cancelled"));
  }

  async function correct(poll) {
    const reason = window.prompt(t("pollAdmin.promptCorrection"), "");
    if (reason == null) return;
    if (reason.trim().length < 3) {
      flash("err", t("pollAdmin.reasonRequired"));
      return;
    }
    const corrected = window.prompt(t("pollAdmin.promptCorrected"), "") || "";
    await act(
      pollPath(poll, "/corrections"),
      { method: "POST", body: { reason: reason.trim(), correctedOutcome: corrected.trim() } },
      t("pollAdmin.correctionDone")
    );
  }

  function button(text, onClick, secondary = true) {
    return el("button", { type: "button", class: secondary ? "btn btn-secondary" : "btn", text, onClick });
  }

  function historyView(poll) {
    const rows = Array.isArray(poll.audit) ? poll.audit : [];
    if (!rows.length) return null;
    return el(
      "details",
      {},
      el("summary", { text: t("pollAdmin.history") }),
      el(
        "ul",
        {},
        ...rows.map((row) =>
          el("li", {
            text:
              t("pollAdmin.historyRow", {
                at: String(row.at || "").replace("T", " ").slice(0, 16) + " UTC",
                action: actionLabel(row.action),
                who: row.actorHandle === "system" || !row.actorHandle ? t("pollAdmin.system") : row.actorHandle,
              }) + (row.reason ? " · " + row.reason : ""),
          })
        )
      )
    );
  }

  function row(poll) {
    const state = poll.state;
    const now = Math.floor(Date.now() / 1000);
    const lines = [
      el("h4", {}, poll.title + " · ", el("span", { class: "status-pill", text: stateLabel(state) }), poll.archived ? el("span", { class: "status-pill", text: " " + t("pollAdmin.archivedTag") }) : null),
      el("p", {
        class: "field-hint",
        text: t("pollAdmin.window", { start: utcLabel(poll.startTime), end: utcLabel(poll.cutoffTime) }) + " UTC",
      }),
      el("p", {
        class: "field-hint",
        text: [poll.tokenSymbol || "", weightLabel(poll), bodyLabel(poll.jurisdictionId)].filter(Boolean).join(" · "),
      }),
    ];
    if (state === "ANNOUNCED" && poll.snapshotTime != null) {
      lines.push(el("p", { class: "field-hint", text: t("pollAdmin.delegateBy", { time: utcLabel(poll.snapshotTime) + " UTC" }) }));
    }
    if (state === "CANCELLED" && poll.cancelled) {
      lines.push(el("p", { class: "field-hint", text: t("pollAdmin.cancelReason", { reason: poll.cancelled.reason }) }));
    }
    const actions = [];
    if (superAdmin) {
      if (state === "DRAFT" || state === "ANNOUNCED" || state === "SCHEDULED") {
        actions.push(button(t("pollAdmin.edit"), () => startEdit(poll)));
      }
      if (state === "DRAFT") {
        actions.push(button(t("pollAdmin.schedule"), () => schedule(poll), false));
        actions.push(
          button(t("pollAdmin.delete"), async () => {
            if (!window.confirm(t("pollAdmin.confirmDelete", { title: poll.title }))) return;
            if (editing && editing.id === poll.id) stopEdit();
            await act(pollPath(poll), { method: "DELETE" }, t("pollAdmin.deleted"));
          })
        );
      }
      if (state === "ANNOUNCED" && now >= Number(poll.snapshotTime)) {
        actions.push(
          button(t("pollAdmin.snapshotNow"), () =>
            act(pollPath(poll, "/resolve-snapshot"), { method: "POST", body: {} }, (out) =>
              out && out.resolved
                ? t("pollAdmin.snapshotDone", { block: String(out.poll && out.poll.snapshotBlock) })
                : t("pollAdmin.snapshotPending")
            )
          )
        );
      }
      if (state === "ANNOUNCED" || state === "SCHEDULED" || state === "OPEN") {
        actions.push(button(t("pollAdmin.cancel"), () => cancel(poll)));
      }
      if (state === "TALLIED") actions.push(button(t("pollAdmin.correction"), () => correct(poll)));
      if (state === "TALLIED" || state === "CANCELLED") {
        actions.push(
          poll.archived
            ? button(t("pollAdmin.unarchive"), () =>
                act(pollPath(poll, "/archive"), { method: "POST", body: { archived: false } }, t("pollAdmin.unarchivedDone"))
              )
            : button(t("pollAdmin.archive"), () =>
                act(pollPath(poll, "/archive"), { method: "POST", body: {} }, t("pollAdmin.archivedDone"))
              )
        );
      }
    }
    if (state !== "DRAFT") actions.push(el("a", { href: "/polls/" + encodeURIComponent(poll.id), text: t("pollAdmin.open") }));
    const card = el(
      "article",
      { class: "election-card", "data-poll-id": poll.id, "data-state": state },
      ...lines,
      el("div", { class: "actions" }, ...actions),
      superAdmin ? historyView(poll) : null
    );
    if (canTally && ["OPEN", "CLOSED", "TALLYING", "TALLIED"].includes(state)) {
      // Tally job, progress, mismatch review and the live monitor (poll-tally-panel.js).
      mountPollTally(card, poll, { request, onChange: () => loadList() });
    }
    return card;
  }

  async function loadList() {
    try {
      const query = filter === "hide" ? "" : "?archived=" + encodeURIComponent(filter);
      const data = await request("/api/polls" + query);
      const polls = (data && data.polls) || [];
      listHost.replaceChildren(
        ...(polls.length ? polls.map(row) : [el("p", { class: "empty", text: t("pollAdmin.empty") })])
      );
    } catch (err) {
      listHost.textContent = errText(err);
    }
  }

  // ---- Create / edit form (site owner only) ----
  let form = null;
  const $ = (id) => formHost.querySelector("#" + id);

  function field(id, label, input, hint) {
    return el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: id, text: label }),
      input,
      hint ? el("p", { class: "field-hint", id: id + "-hint", text: hint }) : null
    );
  }

  function timeInput(id) {
    const preview = el("span", { class: "field-hint", id: id + "-utc" });
    const input = el("input", { id, type: "datetime-local", "aria-describedby": id + "-utc" });
    input.addEventListener("input", () => {
      try {
        preview.textContent = input.value ? t("pollAdmin.utcPreview", { time: utcLabel(toUnix(input.value)) }) : "";
      } catch {
        preview.textContent = "";
      }
    });
    return [input, preview];
  }

  function refreshPreviews() {
    for (const id of ["p-start", "p-cutoff", "p-snaptime"]) {
      const input = $(id);
      if (input) input.dispatchEvent(new Event("input"));
    }
  }

  function syncCredential() {
    const votes = $("p-weight").value === "erc20_votes";
    $("p-snapshot-fields").hidden = !votes;
    $("p-holdfrom-field").hidden = votes;
  }

  function syncQuorum() {
    const mode = $("p-quorum-mode").value;
    $("p-quorum-value-field").hidden = mode === "none";
    $("p-quorum-value").placeholder = mode === "bps_of_supply" ? "10" : "1000000000000000000";
  }

  function buildForm() {
    const { zone, offset } = zoneLabel();
    const [start, startUtc] = timeInput("p-start");
    const [cutoff, cutoffUtc] = timeInput("p-cutoff");
    const [snapTime, snapUtc] = timeInput("p-snaptime");
    form = el(
      "form",
      { id: "form-token-poll", class: "form-grid", novalidate: true },
      el("h3", { id: "p-form-heading", text: t("pollAdmin.formNew") }),
      field("p-jurisdiction", t("pollAdmin.jurisdiction"), el("select", { id: "p-jurisdiction" }), t("pollAdmin.jurisdictionHint")),
      field("p-title", t("pollAdmin.title"), el("input", { id: "p-title", maxlength: "200", required: true })),
      field("p-summary", t("pollAdmin.summary"), el("textarea", { id: "p-summary", rows: "2", maxlength: "600" })),
      field("p-body", t("pollAdmin.proposal"), el("textarea", { id: "p-body", rows: "6", maxlength: "8000" })),
      field("p-tags", t("pollAdmin.tags"), el("input", { id: "p-tags", maxlength: "200" })),
      field("p-discussion", t("pollAdmin.discussion"), el("input", { id: "p-discussion", type: "url", spellcheck: "false" })),
      field(
        "p-type",
        t("pollAdmin.ballot"),
        el(
          "select",
          { id: "p-type", onchange: syncType },
          el("option", { value: "plurality", text: t("pollAdmin.ballotSingle") }),
          el("option", { value: "ranked_irv", text: t("pollAdmin.ballotRanked") }),
          el("option", { value: "approval", text: t("pollAdmin.ballotApproval") }),
          el("option", { value: "weighted", text: t("pollAdmin.ballotWeighted") }),
          el("option", { value: "multi", text: t("pollAdmin.ballotMulti") })
        )
      ),
      el(
        "div",
        { id: "p-maxsel-field" },
        field("p-maxsel", t("pollAdmin.maxSelections"), el("input", { id: "p-maxsel", inputmode: "numeric" }), t("pollAdmin.maxSelectionsHint"))
      ),
      el(
        "div",
        { id: "p-questions-field" },
        field("p-questions", t("pollAdmin.questions"), el("textarea", { id: "p-questions", rows: "10", spellcheck: "false" }), t("pollAdmin.questionsHint"))
      ),
      field(
        "p-revote",
        t("pollAdmin.revote"),
        el("select", { id: "p-revote" }, el("option", { value: "no", text: t("pollAdmin.revoteNo") }), el("option", { value: "yes", text: t("pollAdmin.revoteYes") })),
        t("pollAdmin.revoteHint")
      ),
      field(
        "p-weighting",
        t("pollAdmin.count"),
        el(
          "select",
          { id: "p-weighting" },
          el("option", { value: "gross", text: t("pollAdmin.countGross") }),
          el("option", { value: "quadratic", text: t("pollAdmin.countQuadratic") })
        )
      ),
      field(
        "p-weight",
        t("pollAdmin.credential"),
        el(
          "select",
          { id: "p-weight", onchange: syncCredential },
          el("option", { value: "balance_hold", text: t("pollAdmin.credentialHold") }),
          el("option", { value: "erc20_votes", text: t("pollAdmin.credentialVotes") })
        )
      ),
      el(
        "div",
        { id: "p-holdfrom-field" },
        field(
          "p-holdfrom",
          t("pollAdmin.holdFrom"),
          el(
            "select",
            { id: "p-holdfrom" },
            el("option", { value: "start", text: t("pollAdmin.holdFromStart") }),
            el("option", { value: "vote", text: t("pollAdmin.holdFromVote") })
          ),
          t("pollAdmin.holdFromHint")
        )
      ),
      el(
        "div",
        { id: "p-snapshot-fields" },
        field("p-snaptime", t("pollAdmin.snapshotTime"), el("span", {}, snapTime, " ", snapUtc), t("pollAdmin.snapshotTimeHint")),
        field("p-snap", t("pollAdmin.snapshotBlock"), el("input", { id: "p-snap", inputmode: "numeric", spellcheck: "false" }))
      ),
      el("p", { class: "field-hint", id: "p-zone", text: t("pollAdmin.timeZone", { zone, offset }) }),
      el(
        "div",
        { class: "grid-2" },
        field("p-start", t("pollAdmin.start"), el("span", {}, start, " ", startUtc)),
        field("p-cutoff", t("pollAdmin.cutoff"), el("span", {}, cutoff, " ", cutoffUtc))
      ),
      el("div", { id: "p-options-field" }, field("p-options", t("pollAdmin.options"), el("textarea", { id: "p-options", rows: "4" }))),
      field("p-min", t("pollAdmin.minWeight"), el("input", { id: "p-min", value: "1", inputmode: "numeric" })),
      field(
        "p-quorum-mode",
        t("pollAdmin.quorumMode"),
        el(
          "select",
          { id: "p-quorum-mode", onchange: syncQuorum },
          el("option", { value: "none", text: t("pollAdmin.quorumNone") }),
          el("option", { value: "bps_of_supply", text: t("pollAdmin.quorumPercent") }),
          el("option", { value: "absolute", text: t("pollAdmin.quorumAbsolute") })
        ),
        t("pollAdmin.quorumHint")
      ),
      el(
        "div",
        { id: "p-quorum-value-field" },
        field("p-quorum-value", t("pollAdmin.quorumValue"), el("input", { id: "p-quorum-value", inputmode: "decimal", spellcheck: "false" }))
      ),
      field(
        "p-threshold",
        t("pollAdmin.threshold"),
        el("input", { id: "p-threshold", inputmode: "decimal", spellcheck: "false" }),
        t("pollAdmin.thresholdHint")
      ),
      el(
        "div",
        { class: "actions" },
        el("button", { class: "btn", type: "submit", id: "p-submit", text: t("pollAdmin.save") }),
        el("button", { class: "btn btn-secondary", type: "button", id: "p-stop-edit", hidden: true, text: t("pollAdmin.cancelEdit"), onClick: stopEdit })
      ),
      el("pre", { id: "p-preflight", class: "field-hint" })
    );
    formHost.replaceChildren(form);
    $("p-options").value = "Yes\nNo";
    form.addEventListener("submit", submit);
    resetTimes();
    syncCredential();
    syncQuorum();
    syncType();
  }

  function syncType() {
    const type = $("p-type").value;
    $("p-maxsel-field").hidden = type !== "approval";
    $("p-questions-field").hidden = type !== "multi";
    $("p-options-field").hidden = type === "multi";
  }

  function resetTimes() {
    $("p-start").value = isoLocal(new Date(Date.now() + 60 * 60 * 1000));
    $("p-cutoff").value = isoLocal(new Date(Date.now() + 25 * 60 * 60 * 1000));
    $("p-snaptime").value = "";
    refreshPreviews();
  }

  async function loadJurisdictions() {
    const select = $("p-jurisdiction");
    const none = '<option value="">' + escapeHtml(t("pollAdmin.jurisdictionNone")) + "</option>";
    try {
      const data = await request("/api/jurisdictions");
      const rows = Array.isArray(data) ? data : (data && (data.jurisdictions || data.items)) || [];
      select.innerHTML =
        none + rows.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name || r.id)}</option>`).join("");
    } catch {
      select.innerHTML = none;
    }
  }

  function startEdit(poll) {
    editing = poll;
    $("p-form-heading").textContent = t("pollAdmin.formEdit", { title: poll.title });
    $("p-submit").textContent = t("pollAdmin.saveChanges");
    $("p-stop-edit").hidden = false;
    $("p-jurisdiction").value = poll.jurisdictionId || "";
    $("p-title").value = poll.title || "";
    $("p-summary").value = poll.summary || "";
    $("p-body").value = poll.body || "";
    $("p-tags").value = (poll.tags || []).join(", ");
    $("p-discussion").value = poll.discussionUrl || "";
    const several = Number(poll.ballotFormat) === 2 && (poll.questions || []).length > 1;
    $("p-type").value = several ? "multi" : poll.pollType || "plurality";
    $("p-questions").value = several ? questionsText(poll.questions) : "";
    $("p-maxsel").value = poll.pollType === "approval" && poll.questions?.[0]?.maxSelections ? String(poll.questions[0].maxSelections) : "";
    $("p-revote").value = poll.allowRevote ? "yes" : "no";
    $("p-weighting").value = poll.weighting || "gross";
    $("p-weight").value = poll.weightSource || "balance_hold";
    $("p-holdfrom").value = poll.holdFrom === "vote" ? "vote" : "start";
    $("p-snaptime").value = poll.snapshotTime != null ? isoLocal(new Date(Number(poll.snapshotTime) * 1000)) : "";
    $("p-snap").value = "";
    $("p-start").value = isoLocal(new Date(Number(poll.startTime) * 1000));
    $("p-cutoff").value = isoLocal(new Date(Number(poll.cutoffTime) * 1000));
    $("p-options").value = (poll.options || [])
      .filter((o) => o.id !== "abstain")
      .map((o) => o.label)
      .join("\n");
    $("p-min").value = poll.minBallotWeight || "1";
    const quorum = poll.quorum || null;
    $("p-quorum-mode").value = quorum ? quorum.mode : "none";
    $("p-quorum-value").value = quorum ? (quorum.mode === "bps_of_supply" ? bpsToPercent(quorum.value) : quorum.value) : "";
    $("p-threshold").value = bpsToPercent(poll.passThresholdBps);
    syncCredential();
    syncQuorum();
    syncType();
    refreshPreviews();
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    $("p-title").focus();
  }

  function stopEdit() {
    editing = null;
    form.reset();
    $("p-form-heading").textContent = t("pollAdmin.formNew");
    $("p-submit").textContent = t("pollAdmin.save");
    $("p-stop-edit").hidden = true;
    $("p-options").value = "Yes\nNo";
    $("p-min").value = "1";
    $("p-questions").value = "";
    resetTimes();
    syncCredential();
    syncQuorum();
    syncType();
  }

  /** Keep option ids stable on edit; give a new label an id that is not taken. */
  function optionsBody(lines) {
    if (!editing) return lines;
    const known = new Map((editing.options || []).filter((o) => o.id !== "abstain").map((o) => [o.label, o.id]));
    const used = new Set(known.values());
    let n = 1;
    return lines.map((label) => {
      if (known.has(label)) return { id: known.get(label), label };
      while (used.has("o" + n)) n += 1;
      used.add("o" + n);
      return { id: "o" + n, label };
    });
  }

  /** pollType and options, or questions for a poll with several. */
  function ballotBody(lines) {
    const type = $("p-type").value;
    if (type === "multi") {
      const questions = parseQuestionsText($("p-questions").value);
      if (questions.length < 1) throw new Error(t("pollAdmin.questionsHint"));
      return { pollType: questions.length === 1 ? questions[0].pollType : "multi", questions };
    }
    const out = { pollType: type, options: optionsBody(lines) };
    if (type === "approval" && $("p-maxsel").value.trim()) out.maxSelections = Number($("p-maxsel").value.trim());
    return out;
  }

  function snapshotTimeBody() {
    const value = $("p-snaptime").value;
    if (!value) return null;
    // Unchanged minute: keep the stored second, so a fixed snapshot is not "moved".
    if (editing && editing.snapshotTime != null && value === isoLocal(new Date(Number(editing.snapshotTime) * 1000))) {
      return Number(editing.snapshotTime);
    }
    return toUnix(value);
  }

  function quorumBody() {
    const mode = $("p-quorum-mode").value;
    const raw = $("p-quorum-value").value.trim();
    if (mode === "none" || !raw) return null;
    if (mode === "bps_of_supply") return { mode, value: String(percentToBps(raw)) };
    return { mode, value: raw };
  }

  async function submit(event) {
    event.preventDefault();
    const missing = [];
    if (!$("p-title").value.trim()) missing.push(t("pollAdmin.fieldTitle"));
    if (!$("p-start").value || !$("p-cutoff").value) missing.push(t("pollAdmin.fieldWindow"));
    if (missing.length) {
      flash("err", t("pollAdmin.missing", { fields: missing.join(", ") }));
      return;
    }
    const lines = $("p-options")
      .value.split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    try {
      const votes = $("p-weight").value === "erc20_votes";
      const body = {
        jurisdictionId: $("p-jurisdiction").value,
        title: $("p-title").value.trim(),
        summary: $("p-summary").value.trim(),
        body: $("p-body").value,
        tags: $("p-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
        discussionUrl: $("p-discussion").value.trim() || null,
        ...ballotBody(lines),
        allowRevote: $("p-revote").value === "yes",
        weighting: $("p-weighting").value,
        weightSource: $("p-weight").value,
        ...(votes ? {} : { holdFrom: $("p-holdfrom").value }),
        snapshotTime: votes ? snapshotTimeBody() : null,
        snapshotBlock: votes ? $("p-snap").value.trim() || undefined : undefined,
        startTime: toUnix($("p-start").value),
        cutoffTime: toUnix($("p-cutoff").value),
        minBallotWeight: $("p-min").value.trim() || "1",
        quorum: quorumBody(),
        passThresholdBps: percentToBps($("p-threshold").value),
        privacyMode: "public_weighted",
      };
      const wasEditing = Boolean(editing);
      const saved = editing
        ? { poll: await request("/api/polls/" + encodeURIComponent(editing.id), { method: "PATCH", body }) }
        : await request("/api/polls", { method: "POST", body });
      const pre = saved.preflight;
      const warnings = (pre && pre.warnings) || [];
      $("p-preflight").textContent =
        (pre ? t("pollAdmin.preflight", { symbol: pre.symbol || "", decimals: String(pre.decimals ?? "") }) : "") +
        (warnings.length ? "\n" + warnings.join("\n") : "");
      flash("ok", wasEditing ? t("pollAdmin.updated") : t("pollAdmin.saved"));
      if (wasEditing) stopEdit();
      await loadList();
    } catch (err) {
      flash("err", errText(err));
    }
  }

  if (superAdmin) {
    buildForm();
    await loadJurisdictions();
  }
  await loadList();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
