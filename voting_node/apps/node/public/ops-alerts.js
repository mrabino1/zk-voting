/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Operator alert banner (back office and /admin), node status (L1 balance, L2),
 * the super admin's alert-delivery settings, and each person's notification
 * settings. Server: src/routes/alerts.mjs. Copy: locales `notify.*`.
 */

import { LOCALE_EVENT, getLocale, t } from "./i18n.js";

const REFRESH_MS = 60_000;

async function api(path, opts = {}) {
  const headers = { Accept: "application/json" };
  if (opts.body != null) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    credentials: "include",
    method: opts.method || "GET",
    headers,
    body: opts.body == null ? undefined : JSON.stringify(opts.body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || res.statusText || "error");
    err.status = res.status;
    throw err;
  }
  return data;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function when(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  return new Date(n).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function flash(node, text, kind) {
  node.textContent = text;
  node.className = `flash show ${kind}`;
}

function alertText(alert) {
  const key = `notify.msg.${alert.messageKey}`;
  const text = t(key, alert.vars || {});
  return text === key ? alert.message : text;
}

// ------------------------------------------------------------------ banner

function renderAlerts(root, data, reload) {
  root.replaceChildren();
  const open = (data.alerts || []).filter((a) => !a.resolvedAt);
  const status = data.status || {};
  const section = el("section", { class: "panel ops-alerts", "aria-labelledby": "ops-alerts-heading" });
  section.append(el("header", {}, el("h2", { id: "ops-alerts-heading", text: t("notify.alertsHeading") })));

  if (!open.length) {
    section.append(el("p", { class: "field-hint", text: t("notify.alertsNone") }));
  } else {
    const list = el("ul", { class: "ops-alert-list", role: "list" });
    for (const alert of open) {
      const kind = alert.severity === "critical" ? "err" : alert.severity === "warning" ? "warn" : "ok";
      const item = el(
        "li",
        { class: `flash show ${kind}`, role: alert.severity === "critical" ? "alert" : "status" },
        el("strong", { text: `${t(`notify.severity.${alert.severity}`)}: ` }),
        alertText(alert),
        el("br"),
        el("small", {
          text: t("notify.alertSeen", { first: when(alert.firstSeenAt), last: when(alert.lastSeenAt), count: alert.count }),
        }),
      );
      if (data.canResolve) {
        const btn = el("button", { class: "btn btn-secondary btn-sm", type: "button", text: t("notify.alertResolve") });
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          try {
            await api(`/api/ops/alerts/${encodeURIComponent(alert.id)}/resolve`, { method: "POST" });
          } finally {
            reload();
          }
        });
        item.append(" ", btn);
      }
      list.append(item);
    }
    section.append(list);
  }

  if (status.rollupEnabled || status.balance || status.l2) {
    const dl = el("dl", { class: "stat-grid" });
    const bal = status.balance;
    dl.append(
      el(
        "div",
        {},
        el("dt", { text: t("notify.balanceLabel") }),
        el("dd", {
          text: bal ? t("notify.balanceValue", { eth: bal.eth, calls: bal.callsLeft ?? "?" }) : t("notify.balanceUnknown"),
        }),
      ),
    );
    if (status.l2) {
      dl.append(el("div", {}, el("dt", { text: t("notify.l2Label") }), el("dd", { text: status.l2.reason || status.l2.status })));
    }
    section.append(el("h3", { text: t("notify.nodeStatus") }), dl);
    if (status.checkedAt) section.append(el("p", { class: "field-hint", text: t("notify.checkedAt", { when: when(status.checkedAt) }) }));
  }

  if (data.settings) section.append(settingsForm(data.settings, reload));
  root.append(section);
  root.hidden = false;
}

function settingsForm(settings, reload) {
  const wrap = el("div", { class: "ops-alert-settings" });
  wrap.append(el("h3", { text: t("notify.settingsHeading") }));
  const form = el("form", { class: "form-grid" });
  const url = el("input", {
    id: "ops-webhook-url",
    type: "url",
    inputmode: "url",
    placeholder: "https://",
    disabled: settings.webhookFromEnv,
  });
  url.value = settings.webhookUrl || "";
  const min = el("input", { id: "ops-min-balance", inputmode: "decimal", placeholder: "0.05" });
  min.value = settings.minBalanceEth || "";
  const msg = el("div", { class: "flash", role: "status" });
  form.append(
    el("label", { for: "ops-webhook-url", text: t("notify.webhookLabel") }),
    url,
    el("p", { class: "field-hint", text: settings.webhookFromEnv ? t("notify.webhookFromEnv") : t("notify.webhookHint") }),
    el("label", { for: "ops-min-balance", text: t("notify.minBalanceLabel") }),
    min,
    el("p", { class: "field-hint", text: t("notify.minBalanceHint") }),
  );
  const save = el("button", { class: "btn", type: "submit", text: t("notify.settingsSave") });
  const test = el("button", { class: "btn btn-secondary", type: "button", text: t("notify.webhookTest") });
  const check = el("button", { class: "btn btn-secondary", type: "button", text: t("notify.checkNow") });
  form.append(el("div", { class: "form-actions" }, save, " ", test, " ", check), msg);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const body = { minBalanceEth: min.value };
      if (!settings.webhookFromEnv) body.webhookUrl = url.value;
      await api("/api/ops/alert-settings", { method: "PUT", body });
      flash(msg, t("notify.settingsSaved"), "ok");
    } catch (err) {
      flash(msg, t("notify.failed", { error: err.message }), "err");
    }
  });
  test.addEventListener("click", async () => {
    try {
      await api("/api/ops/alert-settings/test", { method: "POST" });
      flash(msg, t("notify.webhookTestOk"), "ok");
    } catch (err) {
      flash(msg, t("notify.failed", { error: err.message }), "err");
    }
  });
  check.addEventListener("click", async () => {
    check.disabled = true;
    try {
      await api("/api/ops/alerts/check", { method: "POST" });
      reload();
    } catch (err) {
      flash(msg, t("notify.failed", { error: err.message }), "err");
      check.disabled = false;
    }
  });
  wrap.append(form);
  return wrap;
}

async function mountAlerts(root) {
  const reload = async () => {
    try {
      renderAlerts(root, await api("/api/ops/alerts"), reload);
    } catch {
      // Not signed in, or not someone who runs elections: no banner.
      root.hidden = true;
      root.replaceChildren();
    }
  };
  await reload();
  const timer = setInterval(reload, REFRESH_MS);
  window.addEventListener(LOCALE_EVENT, reload);
  return () => clearInterval(timer);
}

// ---------------------------------------------------------- notification prefs

async function mountPrefs(root) {
  let data;
  try {
    data = await api("/api/me/notification-prefs");
  } catch {
    root.hidden = true;
    return;
  }
  // Notices and emails are written in the language this person reads the site in.
  if (data.prefs && data.prefs.locale !== getLocale()) {
    api("/api/me/notification-prefs", { method: "PUT", body: { locale: getLocale() } }).catch(() => {});
  }
  const render = () => {
    root.replaceChildren();
    const form = el("form", { class: "form-grid notify-prefs" });
    form.append(el("h3", { text: t("notify.prefsHeading") }), el("p", { class: "field-hint", text: t("notify.prefsLede") }));
    if (!data.mailEnabled) form.append(el("p", { class: "flash show warn", text: t("notify.prefsMailOff") }));
    else if (!data.hasEmail) form.append(el("p", { class: "flash show warn", text: t("notify.prefsNoEmail") }));
    const cats = [
      ["voting", "notify.prefsVoting"],
      ["duties", "notify.prefsDuties"],
    ];
    if (data.superAdmin) cats.push(["alerts", "notify.prefsAlerts"]);
    const selects = {};
    for (const [cat, label] of cats) {
      const id = `notify-pref-${cat}`;
      const select = el(
        "select",
        { id, name: cat },
        el("option", { value: "email", text: t("notify.prefsEmail") }),
        el("option", { value: "inapp", text: t("notify.prefsInapp") }),
      );
      select.value = data.prefs?.[cat] || "email";
      selects[cat] = select;
      form.append(el("label", { for: id, text: t(label) }), select);
    }
    const msg = el("div", { class: "flash", role: "status" });
    form.append(el("div", { class: "form-actions" }, el("button", { class: "btn", type: "submit", text: t("notify.prefsSave") })), msg);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const body = { locale: getLocale() };
      for (const [cat, select] of Object.entries(selects)) body[cat] = select.value;
      try {
        const saved = await api("/api/me/notification-prefs", { method: "PUT", body });
        data.prefs = saved.prefs;
        flash(msg, t("notify.prefsSaved"), "ok");
      } catch (err) {
        flash(msg, t("notify.failed", { error: err.message }), "err");
      }
    });
    root.append(form);
    root.hidden = false;
  };
  render();
  window.addEventListener(LOCALE_EVENT, () => {
    render();
    api("/api/me/notification-prefs", { method: "PUT", body: { locale: getLocale() } }).catch(() => {});
  });
}

export function mountOpsAlerts(doc = document) {
  const banner = doc.getElementById("ops-alerts");
  const prefs = doc.getElementById("notify-prefs");
  if (banner) mountAlerts(banner);
  if (prefs) mountPrefs(prefs);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => mountOpsAlerts());
  else mountOpsAlerts();
}
