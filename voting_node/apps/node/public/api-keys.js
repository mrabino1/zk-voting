/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Profile controls for personal API keys. The secret stays in memory only
 * until the person leaves this view. It is never written to storage.
 */

import { t } from "./i18n.js";

const expirations = () => [
  ["7d", t("apiKeys.days7", "7 days")],
  ["30d", t("apiKeys.days30", "30 days")],
  ["90d", t("apiKeys.days90", "90 days")],
  ["180d", t("apiKeys.days180", "180 days")],
  ["365d", t("apiKeys.days365", "365 days")],
  ["never", t("apiKeys.never", "No limit")],
];

const levels = () => [
  ["read", t("apiKeys.readOnly", "Read only")],
  ["voter", t("chrome.navVoter")],
  ["officer", t("apiKeys.officer", "Officer")],
];

let revealed = null;

function svgEl(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function copyIcon() {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    width: "22",
    height: "22",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.append(
    svgEl("rect", { x: "9", y: "9", width: "11", height: "11", rx: "2" }),
    svgEl("path", { d: "M5 15V5a2 2 0 0 1 2-2h8" })
  );
  return svg;
}

function checkIcon() {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    width: "22",
    height: "22",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.append(svgEl("path", { d: "M5 12.5 9.2 17 19 7" }));
  return svg;
}

async function copyText(value) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the selection copy */
  }
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.left = "-9999px";
  document.body.append(field);
  field.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  field.remove();
  return ok;
}

function statusLabel(row) {
  if (row.revokedAt) return t("apiKeys.revoked", "Withdrawn");
  if (row.expired || (row.expiresAt && Date.parse(row.expiresAt) <= Date.now())) return t("delegates.statusExpired");
  return t("apiKeys.active", "Active");
}

function whenLabel(row) {
  if (row.expiresIn === "never" || !row.expiresAt) return t("apiKeys.never", "No limit");
  return `${row.expiresIn} · ${row.expiresAt.slice(0, 10)}`;
}

export function renderApiKeysSection(h, { api, keys, onRefresh }) {
  const rows = Array.isArray(keys?.apiKeys) ? keys.apiKeys : [];
  const ui = { busy: false, error: "", copied: false };

  const errorNode = h("p", { class: "field-error", role: "alert" });
  const copyStatus = h("p", { class: "field-hint", role: "status" });
  const formError = () => {
    errorNode.textContent = ui.error;
  };

  async function onCopy() {
    if (!revealed?.secret) return;
    const ok = await copyText(revealed.secret);
    ui.copied = ok;
    copyStatus.textContent = ok ? t("common.copied") : t("apiKeys.copyByHand", "Mark the key and copy it yourself.");
    const button = document.getElementById("api-key-copy");
    if (button) {
      button.replaceChildren(ok ? checkIcon() : copyIcon());
      button.setAttribute("aria-label", ok ? t("apiKeys.copied", "The key is copied") : t("apiKeys.copy", "Copy the key"));
    }
  }

  const reveal =
    revealed?.secret
      ? h(
          "div",
          { class: "notice notice-warn", role: "status" },
          h("p", { text: t("apiKeys.shownOnce", "You see this key only now. Copy it and keep it in a safe place.") }),
          h(
            "div",
            { class: "secret-row" },
            h("label", { class: "visually-hidden", for: "api-key-secret", text: t("apiKeys.key", "API key") }),
            h("input", {
              id: "api-key-secret",
              type: "text",
              readonly: "readonly",
              spellcheck: "false",
              autocomplete: "off",
              value: revealed.secret,
            }),
            h(
              "button",
              {
                id: "api-key-copy",
                class: "btn btn-secondary icon-btn",
                type: "button",
                title: t("apiKeys.copy", "Copy the key"),
                "aria-label": t("apiKeys.copy", "Copy the key"),
                onClick: () => {
                  onCopy();
                },
              },
              copyIcon()
            )
          ),
          copyStatus,
          h(
            "button",
            {
              class: "btn btn-secondary",
              type: "button",
              text: t("apiKeys.saved", "I have it"),
              onClick: () => {
                revealed = null;
                onRefresh();
              },
            }
          )
        )
      : null;

  async function onCreate(event) {
    event.preventDefault();
    if (ui.busy) return;
    ui.busy = true;
    ui.error = "";
    formError();
    const form = event.currentTarget;
    const body = {
      name: form.name.value,
      level: form.level.value,
      expiresIn: form.expiresIn.value,
    };
    try {
      const created = await api("/api/me/api-keys", { method: "POST", body });
      revealed = created?.secret ? { secret: created.secret, id: created.apiKey?.id } : null;
      form.name.value = "";
      await onRefresh();
    } catch (err) {
      ui.error = err.message || t("apiKeys.notCreated", "The key could not be made.");
      formError();
    } finally {
      ui.busy = false;
    }
  }

  async function onRevoke(row) {
    if (ui.busy) return;
    if (!window.confirm(t("apiKeys.revokeConfirm", "Withdraw “{name}”? Programs that use it stop working, and it cannot be taken back.", { name: row.name }))) return;
    ui.busy = true;
    ui.error = "";
    formError();
    try {
      await api(`/api/me/api-keys/${encodeURIComponent(row.id)}`, { method: "DELETE" });
      await onRefresh();
    } catch (err) {
      ui.error = err.message || t("apiKeys.notRevoked", "The key could not be withdrawn.");
      formError();
    } finally {
      ui.busy = false;
    }
  }

  return h(
    "section",
    { "aria-labelledby": "api-keys-heading" },
    h("h2", { id: "api-keys-heading", text: t("apiKeys.title", "API keys") }),
    h("p", {
      text: t("apiKeys.help", "With a key, a program of yours can use this site for you. Choose what it may do and how long. You get an email about every new key; if one is not from you, withdraw it at once and tell whoever runs this site."),
    }),
    h("p", {
      class: "field-hint",
      text: t("apiKeys.helpOnce", "The key itself is shown only once, and is not in the email."),
    }),
    h("p", {}, h("a", { href: "/api", text: t("apiKeys.docs", "What programs can do here") })),
    reveal,
    errorNode,
    h(
      "form",
      { class: "stack", onSubmit: onCreate },
      h(
        "label",
        { class: "field", for: "api-key-name" },
        t("admin.name"),
        h("input", { id: "api-key-name", name: "name", type: "text", maxlength: "80", required: "required", autocomplete: "off" })
      ),
      h(
        "label",
        { class: "field", for: "api-key-level" },
        t("apiKeys.authorization", "What it may do"),
        h(
          "select",
          { id: "api-key-level", name: "level" },
          ...levels().map(([value, label]) => h("option", { value, text: label }))
        )
      ),
      h(
        "label",
        { class: "field", for: "api-key-expiry" },
        t("apiKeys.expiration", "How long it works"),
        h(
          "select",
          { id: "api-key-expiry", name: "expiresIn" },
          ...expirations().map(([value, label]) =>
            h("option", { value, text: label, ...(value === "30d" ? { selected: "selected" } : {}) })
          )
        )
      ),
      h("button", { class: "btn", type: "submit", text: t("apiKeys.create", "Make a key") })
    ),
    rows.length
      ? h(
          "div",
          { class: "table-wrap" },
          h(
            "table",
            {},
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                h("th", { scope: "col", text: t("admin.name") }),
                h("th", { scope: "col", text: t("apiKeys.prefix", "Starts with") }),
                h("th", { scope: "col", text: t("apiKeys.authorization", "What it may do") }),
                h("th", { scope: "col", text: t("apiKeys.expiration", "How long it works") }),
                h("th", { scope: "col", text: t("explorer.status") }),
                h("th", { scope: "col", text: t("admin.revoke") })
              )
            ),
            h(
              "tbody",
              {},
              ...rows.map((row) =>
                h(
                  "tr",
                  {},
                  h("td", { text: row.name }),
                  h("td", {}, h("code", { text: row.prefix })),
                  h("td", { text: row.levelLabel || row.level }),
                  h("td", { text: whenLabel(row) }),
                  h("td", { text: statusLabel(row) }),
                  h(
                    "td",
                    {},
                    row.revokedAt
                      ? t("apiKeys.revoked", "Withdrawn")
                      : h("button", {
                          class: "btn btn-danger",
                          type: "button",
                          text: t("admin.revoke"),
                          onClick: () => onRevoke(row),
                        })
                  )
                )
              )
            )
          )
        )
      : h("p", { class: "field-hint", text: t("apiKeys.none", "No keys yet.") })
  );
}
