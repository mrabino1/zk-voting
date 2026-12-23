/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Back-office roll tools (src/routes/civicRoll.mjs), localized:
 *   - registrar: eligibility list import (preview, then save) and email invitations,
 *     copy a roll from an earlier election, bulk approve / deny with filters;
 *   - clerk: cancel a vote with a public reason, archive / unarchive finished elections;
 *   - tally: warn before voting opens when approvals are not on L1 yet, and offer to move
 *     a passed start time before publishing.
 * Works next to back-office.js; it exposes helpers on globalThis.ZkVotingCivicRoll.
 */

import { t } from "./i18n.js";

const $ = (id) => document.getElementById(id);

async function request(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "include",
    headers: { Accept: "application/json", ...(body != null ? { "Content-Type": "application/json" } : {}) },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || res.statusText);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "text") node.textContent = v;
    else if (k === "class") node.className = v;
    else if (k === "for") node.htmlFor = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return node;
}

const short = (hex) => {
  const s = String(hex || "");
  return s.length > 14 ? `${s.slice(0, 8)}…${s.slice(-4)}` : s;
};
const when = (unix) => (unix ? new Date(Number(unix) * 1000).toLocaleString() : "");
const errorText = (err) => {
  const code = err?.data?.code;
  return `${err.message}${code ? ` [${code}]` : ""}`;
};

function show(out, kind, text) {
  out.className = `flash show ${kind}`;
  out.textContent = text;
}

/** The election chosen in the registrar's request list. */
const requestElection = () => ($("rr-election") && $("rr-election").value) || ($("r-election") && $("r-election").value) || "";

function reloadRequests() {
  const sel = $("rr-election");
  if (sel) sel.dispatchEvent(new Event("change", { bubbles: true }));
}

// ------------------------------------------------------------- registrar tools

function field(id, label, input, hint) {
  return el("div", { class: "field" }, el("label", { class: "field-label", for: id, text: label }), input, hint ? el("span", { class: "field-hint", text: hint }) : null);
}

function buildRegistrarTools(host) {
  const listOut = el("div", { class: "flash", role: "status", id: "crl-list-out" });
  const listText = el("textarea", { id: "crl-list", rows: "6", spellcheck: "false", placeholder: "voter@example.org\nA-1029-77" });
  const replace = el("input", { id: "crl-replace", type: "checkbox" });
  const list = async (dryRun) => {
    const id = requestElection();
    if (!id) return show(listOut, "err", t("civicRoll.office.pickElection"));
    try {
      const res = await request(`/api/elections/${encodeURIComponent(id)}/roll/eligibility-list`, {
        method: "POST",
        body: { list: listText.value, dryRun, replace: replace.checked },
      });
      const p = res.preview;
      const summary = t("civicRoll.office.previewResult", {
        valid: p.valid,
        emails: p.emails,
        voterIds: p.voterIds,
        duplicates: p.duplicates,
        invalid: p.invalidCount,
        approve: p.wouldApprove,
      });
      const bad = p.invalid.length ? ` ${t("civicRoll.office.invalidLines", { lines: p.invalid.map((i) => i.line).join(", ") })}` : "";
      show(
        listOut,
        "ok",
        dryRun ? summary + bad : t("civicRoll.office.listSaved", { added: res.added, total: res.total, approved: res.approved })
      );
      if (!dryRun) reloadRequests();
    } catch (err) {
      show(listOut, "err", errorText(err));
    }
  };
  const invite = async () => {
    const id = requestElection();
    if (!id) return show(listOut, "err", t("civicRoll.office.pickElection"));
    try {
      const preview = await request(`/api/elections/${encodeURIComponent(id)}/roll/eligibility-list/invite`, { method: "POST", body: { dryRun: true } });
      if (!window.confirm(t("civicRoll.office.inviteConfirm", { count: preview.wouldInvite }))) return;
      const res = await request(`/api/elections/${encodeURIComponent(id)}/roll/eligibility-list/invite`, { method: "POST", body: {} });
      show(listOut, res.failed.length ? "warn" : "ok", t("civicRoll.office.inviteResult", { sent: res.sent, failed: res.failed.length }));
    } catch (err) {
      show(listOut, "err", errorText(err));
    }
  };

  const copyOut = el("div", { class: "flash", role: "status", id: "crl-copy-out" });
  const copySource = el("select", { id: "crl-copy-source" });
  const fillSources = async () => {
    try {
      const data = await request("/api/elections?archived=all");
      const target = requestElection();
      const rows = (data.elections || []).filter((e) => String(e.id) !== String(target));
      copySource.replaceChildren(
        el("option", { value: "", text: t("civicRoll.office.copyPick") }),
        ...rows.map((e) => el("option", { value: e.id, text: e.title }))
      );
    } catch {
      /* the list stays empty */
    }
  };
  const copy = async (dryRun) => {
    const id = requestElection();
    if (!id || !copySource.value) return show(copyOut, "err", t("civicRoll.office.pickElection"));
    try {
      const res = await request(`/api/elections/${encodeURIComponent(id)}/roll/copy-from`, {
        method: "POST",
        body: { sourceElectionId: copySource.value, dryRun },
      });
      show(
        copyOut,
        "ok",
        dryRun
          ? t("civicRoll.office.copyPreview", {
              planned: res.planned,
              optIn: res.byBasis.optIn,
              list: res.byBasis.eligibilityList,
              noConsent: res.skipped.noConsent,
              disqualified: res.skipped.disqualified,
              already: res.skipped.already,
              pending: res.skipped.pendingRequest,
            })
          : t("civicRoll.office.copied", { added: res.added })
      );
    } catch (err) {
      show(copyOut, "err", errorText(err));
    }
  };

  const bulkOut = el("div", { class: "flash", role: "status", id: "crl-bulk-out" });
  const tri = (id) =>
    el(
      "select",
      { id },
      el("option", { value: "", text: t("civicRoll.office.any") }),
      el("option", { value: "yes", text: t("civicRoll.office.yes") }),
      el("option", { value: "no", text: t("civicRoll.office.no") })
    );
  const onList = tri("crl-bulk-list");
  const hasCred = tri("crl-bulk-cred");
  const before = el("input", { id: "crl-bulk-before", type: "date" });
  const reason = el("input", { id: "crl-bulk-reason", type: "text", maxlength: "500" });
  const filter = () => ({
    ...(onList.value ? { onEligibilityList: onList.value === "yes" } : {}),
    ...(hasCred.value ? { hasCredential: hasCred.value === "yes" } : {}),
    ...(before.value ? { requestedBefore: new Date(before.value).toISOString() } : {}),
  });
  const bulk = async (action) => {
    const id = requestElection();
    if (!id) return show(bulkOut, "err", t("civicRoll.office.pickElection"));
    try {
      const url = `/api/elections/${encodeURIComponent(id)}/roll/bulk`;
      const preview = await request(url, { method: "POST", body: { action, filter: filter(), dryRun: true } });
      if (!preview.matched) return show(bulkOut, "warn", t("civicRoll.office.bulkNone"));
      const question = t(action === "approve" ? "civicRoll.office.bulkConfirmApprove" : "civicRoll.office.bulkConfirmDeny", { count: preview.matched });
      if (!window.confirm(question)) return;
      const res = await request(url, {
        method: "POST",
        body: { action, filter: filter(), requestIds: preview.requestIds, reason: reason.value || undefined, dryRun: false },
      });
      show(bulkOut, res.failed.length ? "warn" : "ok", t("civicRoll.office.bulkDone", { done: res.done, failed: res.failed.length }));
      reloadRequests();
    } catch (err) {
      show(bulkOut, "err", errorText(err));
    }
  };

  host.replaceChildren(
    el("hr", { class: "hr-office" }),
    el("h3", { text: t("civicRoll.office.listHeading") }),
    el("p", { class: "field-hint", text: t("civicRoll.office.listHint") }),
    field("crl-list", t("civicRoll.office.listLabel"), listText),
    el("label", { class: "choice", for: "crl-replace" }, replace, el("span", { text: t("civicRoll.office.replace") })),
    el(
      "div",
      { class: "actions" },
      el("button", { class: "btn btn-secondary", type: "button", id: "crl-preview", text: t("civicRoll.office.preview"), onClick: () => list(true) }),
      el("button", { class: "btn", type: "button", id: "crl-commit", text: t("civicRoll.office.save"), onClick: () => list(false) }),
      el("button", { class: "btn btn-secondary", type: "button", id: "crl-invite", text: t("civicRoll.office.invite"), onClick: invite })
    ),
    listOut,
    el("hr", { class: "hr-office" }),
    el("h3", { text: t("civicRoll.office.copyHeading") }),
    el("p", { class: "field-hint", text: t("civicRoll.office.copyHint") }),
    field("crl-copy-source", t("civicRoll.office.copySource"), copySource),
    el(
      "div",
      { class: "actions" },
      el("button", { class: "btn btn-secondary", type: "button", text: t("civicRoll.office.preview"), onClick: () => copy(true) }),
      el("button", { class: "btn", type: "button", text: t("civicRoll.office.copyCommit"), onClick: () => copy(false) })
    ),
    copyOut,
    el("hr", { class: "hr-office" }),
    el("h3", { text: t("civicRoll.office.bulkHeading") }),
    el("p", { class: "field-hint", text: t("civicRoll.office.bulkHint") }),
    el(
      "div",
      { class: "grid-2" },
      field("crl-bulk-list", t("civicRoll.office.bulkOnList"), onList),
      field("crl-bulk-cred", t("civicRoll.office.bulkHasCred"), hasCred),
      field("crl-bulk-before", t("civicRoll.office.bulkBefore"), before),
      field("crl-bulk-reason", t("civicRoll.office.bulkReason"), reason)
    ),
    el(
      "div",
      { class: "actions" },
      el("button", { class: "btn", type: "button", text: t("civicRoll.office.bulkApprove"), onClick: () => bulk("approve") }),
      el("button", { class: "btn btn-secondary", type: "button", text: t("civicRoll.office.bulkDeny"), onClick: () => bulk("deny") })
    ),
    bulkOut
  );
  fillSources();
  if ($("rr-election")) $("rr-election").addEventListener("change", fillSources);
}

// ------------------------------------------------------------ proxy appointments

/** Officers' list of proxy appointments (src/proxyVoting.mjs) with revoke-with-reason. */
function buildProxyOffice(host) {
  const out = el("div", { class: "flash", role: "status", id: "proxy-office-out" });
  const list = el("div", { id: "proxy-office-list" });
  const load = async () => {
    const id = requestElection();
    if (!id) return show(out, "err", t("civicRoll.office.pickElection"));
    try {
      const view = await request(`/api/elections/${encodeURIComponent(id)}/proxies`);
      if (!view.proxyVoting) {
        list.replaceChildren();
        return show(out, "warn", t("proxy.office.off"));
      }
      out.className = "flash";
      out.textContent = "";
      const rows = view.appointments || [];
      list.replaceChildren(
        el("p", { class: "field-hint", text: t("proxy.office.counts", view.counts) }),
        rows.length
          ? el(
              "table",
              { class: "table" },
              el(
                "thead",
                {},
                el("tr", {}, ...["grantor", "proxy", "status"].map((k) => el("th", { text: t(`proxy.office.${k}`) })), el("th", { text: "" }))
              ),
              el(
                "tbody",
                {},
                ...rows.map((row) =>
                  el(
                    "tr",
                    { "data-proxy-status": row.status },
                    el("td", { text: row.grantor }),
                    el("td", { text: row.proxy }),
                    el("td", { text: `${t(`proxy.status.${row.status}`)}${row.revokeReason ? ` — ${row.revokeReason}` : ""}` }),
                    el(
                      "td",
                      {},
                      ["pending", "accepted"].includes(row.status)
                        ? el("button", {
                            class: "btn btn-secondary",
                            type: "button",
                            text: t("proxy.office.revoke"),
                            onClick: async () => {
                              const reason = window.prompt(t("proxy.office.reasonPrompt"), "");
                              if (!reason) return;
                              try {
                                await request(`/api/elections/${encodeURIComponent(id)}/proxies/${encodeURIComponent(row.id)}/office-revoke`, {
                                  method: "POST",
                                  body: { reason },
                                });
                                show(out, "ok", t("proxy.office.revokedDone"));
                                await load();
                              } catch (err) {
                                show(out, "err", errorText(err));
                              }
                            },
                          })
                        : null
                    )
                  )
                )
              )
            )
          : el("p", { class: "field-hint", text: t("proxy.office.empty") })
      );
    } catch (err) {
      show(out, "err", errorText(err));
    }
  };
  host.replaceChildren(
    el("hr", { class: "hr-office" }),
    el("h3", { text: t("proxy.office.heading") }),
    el("p", { class: "field-hint", text: t("proxy.office.hint") }),
    el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "button", id: "proxy-office-load", text: t("proxy.office.load"), onClick: load })),
    out,
    list
  );
  if ($("rr-election")) $("rr-election").addEventListener("change", () => list.replaceChildren());
}

// ---------------------------------------------------------------- clerk tools

function buildLifecycle(host) {
  const out = el("div", { class: "flash", role: "status", id: "crl-life-out" });
  const pick = el("select", { id: "crl-life-election" });
  const reason = el("textarea", { id: "crl-cancel-reason", rows: "3", maxlength: "1000" });
  const fill = async () => {
    try {
      const data = await request("/api/elections?archived=all");
      pick.replaceChildren(
        el("option", { value: "", text: t("civicRoll.office.copyPick") }),
        ...(data.elections || []).map((e) =>
          el("option", {
            value: e.id,
            text: `${e.title}${e.cancelled ? ` — ${t("civicRoll.office.cancelledTag")}` : ""}${e.archived ? ` — ${t("civicRoll.archived")}` : ""}`,
          })
        )
      );
    } catch {
      /* stays empty */
    }
  };
  const act = async (path, body, okKey) => {
    if (!pick.value) return show(out, "err", t("civicRoll.office.pickElection"));
    try {
      const res = await request(`/api/elections/${encodeURIComponent(pick.value)}/${path}`, { method: "POST", body: body || {} });
      show(out, "ok", t(okKey, { notified: res.notified ?? 0 }));
      await fill();
    } catch (err) {
      show(out, "err", errorText(err));
    }
  };
  host.replaceChildren(
    el("hr", { class: "hr-office" }),
    el("h3", { text: t("civicRoll.office.lifeHeading") }),
    el("p", { class: "field-hint", text: t("civicRoll.office.cancelHint") }),
    field("crl-life-election", t("civicRoll.office.election"), pick),
    field("crl-cancel-reason", t("civicRoll.office.cancelReason"), reason),
    el(
      "div",
      { class: "actions" },
      el("button", {
        class: "btn btn-danger",
        type: "button",
        id: "crl-cancel",
        text: t("civicRoll.office.cancelButton"),
        onClick: () => {
          if (!window.confirm(t("civicRoll.office.cancelConfirm"))) return;
          act("cancel", { reason: reason.value }, "civicRoll.office.cancelled");
        },
      }),
      el("button", { class: "btn btn-secondary", type: "button", id: "crl-archive", text: t("civicRoll.office.archive"), onClick: () => act("archive", {}, "civicRoll.office.archivedDone") }),
      el("button", { class: "btn btn-secondary", type: "button", id: "crl-unarchive", text: t("civicRoll.office.unarchive"), onClick: () => act("unarchive", {}, "civicRoll.office.unarchivedDone") })
    ),
    out
  );
  fill();
}

// ----------------------------------------------------------------- tally tools

/** Warn before voting opens while approvals are not on L1 or requests still wait. */
export function rollWarningText(view) {
  const roll = view?.roll;
  // A vote on ZkVotingRollupV2 says so itself (civic-office.js).
  if (!roll || view.version === 2) return "";
  if (roll.closed) return t("civicRoll.office.rollClosedNote", { when: when(roll.closesAt) });
  if (!roll.warn) return "";
  return t("civicRoll.office.rollWarn", { when: when(roll.closesAt), unsynced: roll.unsynced, pending: roll.pendingRequests });
}

async function refreshWarning() {
  const host = $("civic-roll-warning");
  const id = $("t-election") && $("t-election").value;
  if (!host || !id) return;
  try {
    const view = await request(`/api/elections/${encodeURIComponent(id)}/rollup`);
    const text = rollWarningText(view);
    host.className = text ? "notice notice-warn" : "";
    host.textContent = text;
  } catch {
    host.textContent = "";
    host.className = "";
  }
}

/** START_PASSED on publish: move the start N minutes out (default 30) and say so. */
export async function offerMoveStart(electionId) {
  const answer = window.prompt(t("civicRoll.office.startPassed"), "30");
  if (answer == null) return false;
  const minutes = Math.max(5, Math.floor(Number(answer) || 30));
  const startTime = Math.floor(Date.now() / 1000) + minutes * 60;
  try {
    await request(`/api/elections/${encodeURIComponent(electionId)}`, { method: "PATCH", body: { startTime } });
    const flash = $("flash-rollup");
    if (flash) show(flash, "ok", t("civicRoll.office.movedStart", { when: when(startTime) }));
    return true;
  } catch (err) {
    const flash = $("flash-rollup");
    if (flash) show(flash, "err", errorText(err));
    return false;
  }
}

export function recoveryLabel(row) {
  return t("civicRoll.office.recoveryLabel", { old: short(row?.previousCommitment) });
}

export function lockedText() {
  return t("civicRoll.office.locked");
}

globalThis.ZkVotingCivicRoll = { offerMoveStart, recoveryLabel, lockedText, rollWarningText };

if (typeof document !== "undefined" && document.getElementById) {
  const tools = $("civic-roll-tools");
  if (tools) buildRegistrarTools(tools);
  const proxyOffice = $("proxy-office");
  if (proxyOffice) buildProxyOffice(proxyOffice);
  const life = $("civic-roll-lifecycle");
  if (life) buildLifecycle(life);
  if ($("t-election")) $("t-election").addEventListener("change", refreshWarning);
  if ($("ru-refresh")) $("ru-refresh").addEventListener("click", refreshWarning);
  refreshWarning();
}
