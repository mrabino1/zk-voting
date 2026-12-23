/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * "Messages" on My desk: what this site has told the reader about their registrations and votes, and
 * which of it also comes by email (src/notify.mjs). A message is written anew from its key, so it is
 * in the language that the page is read in now. It never says how somebody voted.
 */

import { getLocale, regionTag, t } from "./i18n.js";

const SHOWN = 10;

/** @param {{ key?: string, vars?: object, title: string, body: string }} n @param {"Title" | "Body"} part */
export function messageText(n, part) {
  const written = part === "Title" ? n.title : n.body;
  if (!n.key) return written;
  const vars = Object.fromEntries(Object.entries(n.vars || {}).map(([k, v]) => (k.endsWith("Key") ? [k.slice(0, -3), t(v)] : [k, v])));
  const text = t(`notify.${n.key}${part}`, vars);
  return text === `notify.${n.key}${part}` ? written : text;
}

const when = (iso) => new Intl.DateTimeFormat(regionTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/**
 * @param {Function} h
 * @param {{ api: Function, notices: object[], prefs: object | null, onRefresh: () => Promise<void> }} what
 * @returns {HTMLElement | null}
 */
export function renderMessages(h, { api, notices = [], prefs = null, onRefresh }) {
  const fresh = notices.filter((n) => !n.read);
  const old = notices.filter((n) => n.read);
  if (!notices.length && !prefs?.mailEnabled) return null;
  const item = (n) =>
    h(
      "li",
      { class: n.read ? "message" : "message is-new" },
      h("p", {}, h("strong", { text: messageText(n, "Title") }), h("span", { class: "field-hint", text: ` ${when(n.createdAt)}` })),
      h("p", { text: messageText(n, "Body") }),
      h(
        "div",
        { class: "cluster" },
        // Only addresses of this site, however a message came to be.
        /^\/(?!\/)/.test(n.link || "") ? h("a", { class: "btn btn-secondary btn-inline", href: n.link, text: t("messages.open", "Go there") }) : null,
        n.read
          ? null
          : h("button", {
              type: "button",
              class: "btn btn-secondary btn-inline",
              text: t("messages.read", "I have read it"),
              onClick: async () => {
                await api(`/api/notifications/${encodeURIComponent(n.id)}/read`, { method: "POST", body: {} }).catch(() => {});
                await onRefresh?.();
              },
            })
      )
    );
  return h(
    "section",
    { id: "messages", tabindex: "-1", "aria-labelledby": "messages-heading" },
    h("h2", { id: "messages-heading", text: t("messages.title", "Messages") }),
    fresh.length ? h("ul", { class: "messages" }, ...fresh.slice(0, SHOWN).map(item)) : h("p", { class: "field-hint", text: t("messages.none", "Nothing new.") }),
    old.length ? h("details", { class: "desk-advanced" }, h("summary", { text: t("messages.earlier", "Earlier messages") }), h("ul", { class: "messages" }, ...old.slice(0, 3 * SHOWN).map(item))) : null,
    prefs ? choice(h, api, prefs) : null
  );
}

/** Which kinds also come by email. */
function choice(h, api, data) {
  const kinds = [["voting", t("notify.prefsVoting")], ["duties", t("notify.prefsDuties")], data.superAdmin && ["alerts", t("notify.prefsAlerts")]].filter(Boolean);
  const said = h("p", { class: "field-hint", role: "status" });
  const selects = kinds.map(([kind, label]) => {
    const select = h("select", { id: `messages-${kind}` }, h("option", { value: "email", text: t("notify.prefsEmail") }), h("option", { value: "inapp", text: t("notify.prefsInapp") }));
    select.value = data.prefs?.[kind] || "email";
    return { kind, select, row: h("div", { class: "field" }, h("label", { class: "field-label", for: `messages-${kind}`, text: label }), select) };
  });
  const save = async (event) => {
    event.preventDefault();
    try {
      await api("/api/me/notification-prefs", { method: "PUT", body: { locale: getLocale(), ...Object.fromEntries(selects.map(({ kind, select }) => [kind, select.value])) } });
      said.textContent = t("notify.prefsSaved");
    } catch (err) {
      said.textContent = err.message;
    }
  };
  return h(
    "details",
    { class: "desk-advanced" },
    h("summary", { text: t("messages.byEmail", "Which messages also come by email") }),
    data.mailEnabled ? null : h("p", { class: "notice", text: t("notify.prefsMailOff") }),
    data.mailEnabled && !data.hasEmail ? h("p", { class: "notice", text: t("notify.prefsNoEmail") }) : null,
    h("form", { class: "stack", onSubmit: save }, ...selects.map((s) => s.row), h("div", { class: "cluster" }, h("button", { class: "btn btn-secondary", type: "submit", text: t("notify.prefsSave") })), said)
  );
}
