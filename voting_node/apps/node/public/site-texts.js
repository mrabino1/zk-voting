/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Site admin > Texts and > Emails: a site's own wording for everything that visitors read, in each
 * language (src/siteTexts.mjs). A change is in use as soon as it is saved.
 */

import { present } from "./nodes.js";

const SHOW = 40;

/** What a page's file name is called in the list. */
const PLACES = {
  audience: "Menu", chrome: "Menu", "public-pages": "Home, About", faq: "FAQ", signin: "Sign in", register: "Register", "civic-roll": "Register",
  vote: "Ballot", "vote-flow": "Ballot", "device-vote": "Ballot", "ballot-v2": "Ballot", ballot: "Ballot", "rollup-vote": "Ballot", "pin-pad": "Ballot",
  receipt: "Receipt", results: "Results", "rollup-results": "Results", outcomes: "Outcomes", "outcome-verify": "Outcomes", info: "Ballot information",
  polls: "Token polls", delegates: "Token polls", feedback: "Contact form", guardian: "Guardians", "guardian-v2": "Guardians",
  "person-pages": "My desk, profile", app: "My desk, profile", index: "Frame of the pages", terms: "Terms page",
};
export const placeOf = (page) => PLACES[page] || "Other";

/** Every word somewhere in the text, its key, or the site's own words. */
export function finds(row, words) {
  const hay = `${row.original ?? ""}\n${row.english}\n${row.text ?? ""}\n${row.key}`.toLowerCase();
  return words.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** A change that needs a second look first. */
async function saveText({ call, confirmDialog, h }, language, key, text) {
  const send = (sure) => call(text === null ? "DELETE" : "PUT", `/api/site-admin/texts/${language}`, { key, text: text ?? "", sure });
  try {
    return (await send(false)).text;
  } catch (err) {
    if (err.code !== "TEXT_CARE") throw err;
    if (!(await confirmDialog("Is this still true?", [h("p", { text: err.message }), h("blockquote", { class: "sa-quote", text: text || "The original comes back." })], "Yes, save it"))) return null;
    return (await send(true)).text;
  }
}

const languageSelect = (h, data, onchange) =>
  h("label", { class: "sa-field", for: "sa-texts-language" }, "Language", h("select", { id: "sa-texts-language", onchange }, data.languages.map((l) => h("option", { value: l.id, text: l.name, selected: l.id === data.language }))));

function notes(h, row) {
  return [
    row.rule === "fixed" ? h("p", { class: "sa-warn", text: "This text tells voters whether a count is right, or who can see their vote. It is the same on every site." }) : null,
    row.rule === "care" ? h("p", { class: "sa-hint", text: "It explains to voters what they do, or how their vote stays secret. It cannot change while people vote." }) : null,
    row.outdated ? h("p", { class: "sa-warn", text: "An update has changed the original since you wrote this. Is yours still right?" }) : null,
  ];
}

/** Earlier wordings, to take one back. */
const earlier = (h, row, use) =>
  row.earlier?.length
    ? h("details", {}, h("summary", { text: "Earlier wordings" }), h("ul", { class: "sa-history" }, row.earlier.map((e) => h("li", {}, h("span", { text: e.text }), " ", h("button", { type: "button", class: "btn btn-secondary", text: "Use this", onclick: () => use(e.text) })))))
    : null;

// ---------------------------------------------------------------- texts of the pages
export async function renderTextsView(env) {
  const { h, view, call, say } = env;
  const params = new URLSearchParams(location.search);
  const state = { language: params.get("language") || "", words: params.get("q") || "", place: "", only: "", shown: SHOW };
  let data;
  let rows;
  const list = h("div", {});

  function card(row) {
    const id = `text-${row.key}`;
    const original = row.original ?? row.english;
    const area = h("textarea", { id, rows: String(Math.min(8, 1 + Math.ceil((row.text ?? original).length / 90))), disabled: row.rule === "fixed", placeholder: original, dir: "auto", oninput: () => { buttons.hidden = area.value.trim() === (row.text ?? ""); } });
    area.value = row.text ?? "";
    const store = async (text) => {
      try {
        const next = await saveText(env, data.language, row.key, text);
        if (!next) return;
        rows.set(row.key, next);
        node.replaceWith(card(next));
        say(text === null ? "The original is back." : "Saved, and in use.");
        document.getElementById(id)?.focus();
      } catch (err) {
        say(err.message, true);
      }
    };
    const buttons = h("div", { class: "sa-actions", hidden: true }, h("button", { type: "button", class: "btn btn-primary", text: "Save", onclick: () => store(area.value) }), h("button", { type: "button", class: "btn btn-secondary", text: "Cancel", onclick: () => node.replaceWith(card(row)) }));
    const node = h(
      "div",
      { class: `sa-setting${row.text != null ? " is-changed" : ""}`, "data-key": row.key },
      h("label", { class: "sa-setting-title", for: id, dir: "auto", text: original }),
      data.language !== "en" ? h("p", { class: "sa-hint" }, row.original == null ? "Not translated. " : "", `English: ${row.english}`) : null,
      area,
      ...notes(h, row),
      h("p", { class: "sa-hint" }, `${[...new Set(row.pages.map(placeOf))].join(", ")} \u00b7 `, h("code", { text: row.key })),
      buttons,
      row.text != null ? h("div", { class: "sa-actions" }, h("button", { type: "button", class: "btn btn-secondary", text: "Back to the original", onclick: () => store(null) })) : null,
      earlier(h, row, (text) => store(text))
    );
    return node;
  }

  function paint() {
    const found = [...rows.values()].filter(
      (r) =>
        r.kind !== "mail" &&
        (!state.place || r.pages.some((p) => placeOf(p) === state.place)) &&
        (state.only !== "changed" || r.text != null) &&
        (state.only !== "outdated" || r.outdated) &&
        (state.only !== "missing" || (r.original == null && r.text == null)) &&
        (!state.words.trim() || finds(r, state.words))
    );
    list.replaceChildren(
      h("p", { class: "sa-hint", role: "status", text: found.length ? `${found.length} text${found.length === 1 ? "" : "s"}.` : "Nothing found." }),
      found.length ? h("section", { class: "sa-card" }, found.slice(0, state.shown).map(card)) : "",
      found.length > state.shown ? h("button", { type: "button", class: "btn btn-secondary", text: "Show more", onclick: () => { state.shown += SHOW * 2; paint(); } }) : ""
    );
  }

  async function load(language) {
    data = await call("GET", `/api/site-admin/texts?language=${encodeURIComponent(language)}`);
    rows = new Map(data.texts.map((r) => [r.key, r]));
    const places = [...new Set(data.texts.filter((r) => r.kind !== "mail").flatMap((r) => r.pages.map(placeOf)))].sort();
    const again = (key) => (e) => { state[key] = e.target.value; state.shown = SHOW; paint(); };
    view.replaceChildren(...present(
      h("p", { class: "sa-hint", text: "Search for words as you see them on the site, and write your own. Leave a field empty for the original. Words in curly brackets, like {name}, are filled in by the site." }),
      h(
        "div",
        { class: "sa-row sa-settings-filter" },
        h("label", { class: "sa-field", for: "sa-texts-q" }, "Search", h("input", { id: "sa-texts-q", type: "search", autocomplete: "off", value: state.words, oninput: again("words") })),
        languageSelect(h, data, (e) => load(e.target.value)),
        h("label", { class: "sa-field", for: "sa-texts-place" }, "Where", h("select", { id: "sa-texts-place", onchange: again("place") }, h("option", { value: "", text: "Everywhere" }), places.map((p) => h("option", { value: p, text: p, selected: p === state.place })))),
        h("label", { class: "sa-field", for: "sa-texts-only" }, "Show", h("select", { id: "sa-texts-only", onchange: again("only") }, [["", "All"], ["changed", "Those we have changed"], ["outdated", "Those to look at after an update"], ["missing", "Not translated"]].map(([value, text]) => h("option", { value, text, selected: value === state.only }))))
      ),
      list
    ));
    paint();
  }
  await load(state.language);
}

// ------------------------------------------------------------------------- emails
export async function renderMailsView(env) {
  const { h, view, call, say } = env;
  const { mails, canSend } = await call("GET", "/api/site-admin/texts/mails");
  const params = new URLSearchParams(location.search);
  let id = mails.some((m) => m.id === params.get("mail")) ? params.get("mail") : mails[0].id;
  let language = params.get("language") || "";

  async function paint() {
    const data = await call("GET", `/api/site-admin/texts?language=${encodeURIComponent(language)}`);
    language = data.language;
    const row = (part) => data.texts.find((r) => r.key === `mail.${id}.${part}`);
    const [subject, body] = [row("subject"), row("body")];
    const shown = (r) => r.text ?? r.original ?? r.english;
    const line = h("input", { id: "sa-mail-subject", type: "text", maxlength: "150", dir: "auto", value: shown(subject), oninput: later });
    const area = h("textarea", { id: "sa-mail-body", rows: "18", dir: "auto", class: "sa-field-wide", oninput: later });
    area.value = shown(body);
    const draft = () => ({ language, subject: line.value, body: area.value });
    const frame = h("iframe", { class: "sa-mail-preview", title: "Preview", sandbox: "", referrerpolicy: "no-referrer" });
    const head = h("p", { class: "sa-hint" });
    async function look() {
      try {
        const mail = await call("POST", `/api/site-admin/texts/mails/${id}/preview`, draft());
        head.textContent = `Subject: ${mail.subject}`;
        frame.src = mail.url;
      } catch (err) {
        say(err.message, true);
      }
    }
    let timer;
    function later() {
      clearTimeout(timer);
      timer = setTimeout(look, 400);
    }
    const store = async (reset) => {
      try {
        for (const [r, value] of [[subject, line.value], [body, area.value]]) {
          const original = r.original ?? r.english;
          const own = reset || value.trim() === original.trim() ? null : value;
          if ((own ?? null) === r.text) continue;
          if (!(await saveText(env, language, r.key, own))) return;
        }
        await paint();
        say(reset ? "The original is back." : "Saved, and in use.");
      } catch (err) {
        say(err.message, true);
      }
    };
    const change = (key) => (e) => { if (key === "id") id = e.target.value; else language = e.target.value; say(""); paint().catch((err) => say(err.message, true)); };
    view.replaceChildren(...present(
      h("p", { class: "sa-hint", text: "The frame, the code or button that makes an email useful, and a few sentences that protect voters are added by the site itself." }),
      h(
        "div",
        { class: "sa-row sa-settings-filter" },
        h("label", { class: "sa-field", for: "sa-mail-which" }, "Email", h("select", { id: "sa-mail-which", onchange: change("id") }, mails.map((m) => h("option", { value: m.id, text: m.title, selected: m.id === id })))),
        languageSelect(h, data, change("language"))
      ),
      h(
        "div",
        { class: "sa-two" },
        h(
          "section",
          { class: "sa-card" },
          h("label", { class: "sa-field sa-field-wide", for: "sa-mail-subject" }, "Subject", line),
          h("label", { class: "sa-field sa-field-wide", for: "sa-mail-body" }, "Text", area),
          h("p", { class: "sa-hint" }, "The site fills in: ", body.can.map((n, i) => [i ? ", " : "", h("code", { text: `{${n}}` }), body.needs.includes(n) ? " (needed)" : ""])),
          h("p", { class: "sa-hint" }, "A line with only ", h("code", { text: "[Words](address)" }), " becomes a button. A paragraph with nothing filled in is left out."),
          ...notes(h, body),
          body.original == null ? h("p", { class: "sa-warn", text: "This email is not translated yet: it goes out in English until you write it in this language." }) : null,
          h(
            "div",
            { class: "sa-actions" },
            h("button", { type: "button", class: "btn btn-primary", text: "Save", onclick: () => store(false) }),
            subject.text != null || body.text != null ? h("button", { type: "button", class: "btn btn-secondary", text: "Back to the original", onclick: () => store(true) }) : null,
            canSend
              ? h("button", { type: "button", class: "btn btn-secondary", text: "Send it to me", onclick: async () => {
                  try {
                    const { to } = await call("POST", `/api/site-admin/texts/mails/${id}/test`, draft());
                    say(`Sent to ${to}.`);
                  } catch (err) {
                    say(err.message, true);
                  }
                } })
              : null
          ),
          earlier(h, body, (text) => { area.value = text; look(); })
        ),
        h("section", { class: "sa-card" }, h("h2", { text: "How it looks" }), head, frame)
      )
    ));
    await look();
  }
  await paint();
}
