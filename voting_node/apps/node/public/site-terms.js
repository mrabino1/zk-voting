/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Site admin > Terms: a site writes its own Terms of Use here, starting from the template that comes
 * with the software (src/termsVersions.mjs). Publishing makes a new version; every version stays.
 */

import { present } from "./nodes.js";

/** "[OPERATOR LEGAL NAME]" as a label: "Operator legal name". */
export function blankLabel(blank) {
  const text = blank.slice(1, -1);
  const [name, ...rest] = text.split(/(,)/);
  const plain = name === name.toUpperCase() ? name.charAt(0) + name.slice(1).toLowerCase() : name;
  return `${plain}${rest.join("")}`;
}

/** The same blocks as on the page /terms. */
function blockNodes(h, blocks) {
  return blocks.map((b) => {
    if (b.type === "list") return h("ul", {}, b.items.map((item) => h("li", { text: item })));
    return h({ h1: "h2", h2: "h3" }[b.type] || "p", { text: b.text });
  });
}

/** @param {{ h: Function, view: Element, call: Function, say: Function, confirmDialog: Function, signInAgain: Function }} env */
export async function renderTermsView(env) {
  const { h, view, call, say, confirmDialog, signInAgain } = env;
  let data = await call("GET", "/api/site-admin/terms");
  const title = h("input", { id: "sa-terms-title", type: "text", maxlength: "200", value: data.draft.title, oninput: later });
  const text = h("textarea", { id: "sa-terms-text", rows: "28", class: "sa-field-wide", spellcheck: "true", oninput: later });
  text.value = data.draft.markdown;
  const changes = h("textarea", { id: "sa-terms-changes", rows: "2", maxlength: "1000" });
  const ask = h("input", { id: "sa-terms-ask", type: "checkbox", checked: true, disabled: data.template });
  const blanks = h("div", {});
  const preview = h("div", { class: "sa-terms-preview", tabindex: "0", role: "region", "aria-label": "Preview" });
  const note = h("p", { class: "sa-hint" });
  const input = () => ({ title: title.value, markdown: text.value });

  let timer;
  function later() {
    clearTimeout(timer);
    timer = setTimeout(look, 500);
  }

  function paintBlanks(left) {
    const fields = left.map((blank, i) => [blank, h("input", { id: `sa-blank-${i}`, type: "text" })]);
    blanks.replaceChildren(
      left.length
        ? h(
            "section",
            { class: "sa-card" },
            h("h2", { text: `Still to fill in: ${left.length}` }),
            h("p", { class: "sa-hint", text: "The text has gaps in square brackets. Fill in what you know; the rest can wait. Where something does not apply to you, take the whole sentence out of the text." }),
            h("div", { class: "sa-grid" }, fields.map(([blank, field], i) => h("div", { class: "sa-field" }, h("label", { for: `sa-blank-${i}`, text: blankLabel(blank) }), field))),
            h("button", {
              type: "button",
              class: "btn btn-secondary",
              text: "Put these into the text",
              onclick: () => {
                for (const [blank, field] of fields) if (field.value.trim()) text.value = text.value.split(blank).join(field.value.trim());
                look();
              },
            })
          )
        : ""
    );
  }

  let shownBlanks = null;
  async function look() {
    try {
      const seen = await call("POST", "/api/site-admin/terms/look", input());
      preview.replaceChildren(...present(...blockNodes(h, seen.blocks)));
      note.textContent = seen.printable ? "People get it as a PDF by email, and find it at /terms." : "The built-in PDF font does not have all of these letters, so people get the text as a text file.";
      const key = seen.blanks.join("\n");
      if (key !== shownBlanks) paintBlanks(seen.blanks);
      shownBlanks = key;
    } catch (err) {
      say(err.message, true);
    }
  }

  const save = async () => {
    try {
      data = await call("PUT", "/api/site-admin/terms/draft", input());
      say("The draft is saved. Nobody else sees it.");
    } catch (err) {
      say(err.message, true);
    }
  };
  const publish = async () => {
    const all = ask.checked;
    const sure = await confirmDialog(
      "Publish these Terms?",
      [
        h("p", { text: "They count from now on, and cannot be taken back: only a newer version can replace them. Have somebody who knows the law of your country read them first." }),
        h("p", { text: all ? "Everybody is asked to agree again when they next sign in. Nobody is kept from voting by that." : "Nobody is asked again. Choose this for a correction that changes nothing for people." }),
      ],
      "Publish"
    );
    if (!sure) return;
    try {
      const done = await call("POST", "/api/site-admin/terms/publish", { ...input(), changes: changes.value, askAgain: all });
      await renderTermsView(env);
      say(`Version ${done.published} counts from now on.`);
    } catch (err) {
      if (err.code === "REAUTH_REQUIRED") {
        await save();
        signInAgain();
        return;
      }
      say(err.message, true);
    }
  };
  const file = async () => {
    try {
      const res = await fetch("/api/site-admin/terms/file", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-csrf-token": env.token() }, body: JSON.stringify(input()) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const link = h("a", { href: URL.createObjectURL(await res.blob()), download: /filename="([^"]+)"/.exec(res.headers.get("content-disposition"))?.[1] || "terms" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch (err) {
      say(err.message, true);
    }
  };

  view.replaceChildren(...present(
    data.template
      ? h("p", { class: "sa-warn", role: "note", text: "Your site still shows the template that comes with the software, gaps included, and everybody who registers agrees to that. Write your own before you let people in." })
      : h("p", { class: "sa-hint" }, `Version ${data.current.version} of ${data.current.date} counts now. `, h("a", { href: "/terms", text: "See it" })),
    blanks,
    h(
      "div",
      { class: "sa-two" },
      h(
        "section",
        { class: "sa-card" },
        h("div", { class: "sa-field sa-field-wide" }, h("label", { for: "sa-terms-title", text: "Title" }), title),
        h("div", { class: "sa-field sa-field-wide" }, h("label", { for: "sa-terms-text", text: "Text" }), text),
        h("p", { class: "sa-hint", text: "# starts a title, ## a heading, - an entry of a list. An empty line starts a new paragraph." }),
        h("div", { class: "sa-field sa-field-wide" }, h("label", { for: "sa-terms-changes", text: "What is new in it, in a sentence (goes into the email)" }), changes),
        h("div", { class: "sa-field sa-check" }, ask, h("label", { for: "sa-terms-ask", text: "Ask everybody to agree again" })),
        h("div", { class: "sa-actions" }, h("button", { type: "button", class: "btn btn-primary", text: "Publish", onclick: publish }), h("button", { type: "button", class: "btn btn-secondary", text: "Save as a draft", onclick: save }), h("button", { type: "button", class: "btn btn-secondary", text: "Look at the file", onclick: file }))
      ),
      h("section", { class: "sa-card" }, h("h2", { text: "How it looks" }), note, preview)
    ),
    data.versions.length
      ? h(
          "section",
          { class: "sa-card" },
          h("h2", { text: "Versions" }),
          h("ul", { class: "sa-history" }, data.versions.map((v) => h("li", {}, h("a", { href: `/api/terms/versions/${v.version}.file`, text: `Version ${v.version}` }), ` of ${v.date}${v.publishedBy ? `, published by ${v.publishedBy}` : ""}${v.askAgain ? "" : ", a correction"}${v.changes ? `: ${v.changes}` : ""}`)))
        )
      : null
  ));
  await look();
}
