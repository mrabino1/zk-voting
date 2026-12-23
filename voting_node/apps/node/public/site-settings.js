/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Site admin > Settings: every setting of the site with its explanation, limits and default
 * (src/settings.mjs). A change is saved by itself, one at a time, and is in use at once.
 */

import { present } from "./nodes.js";

const UNITS = {
  seconds: [[1, "seconds"], [60, "minutes"], [3600, "hours"], [86400, "days"]],
  milliseconds: [[1, "milliseconds"], [1000, "seconds"], [60_000, "minutes"], [3_600_000, "hours"], [86_400_000, "days"]],
};

/** The largest unit that makes a whole number of it: 5400 seconds are 90 minutes. */
export function inUnits(type, value) {
  const n = Number(value) || 0;
  const unit = [...UNITS[type]].reverse().find(([size]) => n && n % size === 0) || UNITS[type][n ? 0 : 1];
  return { count: n / unit[0], unit };
}

/** A value in words, for defaults and limits. */
export function inWords(s, value) {
  if (s.type === "boolean") return value ? "yes" : "no";
  if (s.type === "choice") return s.options.find(([id]) => id === value)?.[1] || String(value);
  if (s.type === "origins") return value?.length ? [].concat(value).join(", ") : "none";
  if (s.type === "several") return value?.length ? s.options.filter(([id]) => value.includes(id)).map(([, name]) => name).join(", ") : "all";
  if (UNITS[s.type]) {
    const { count, unit } = inUnits(s.type, value);
    return `${count} ${count === 1 ? unit[1].slice(0, -1) : unit[1]}`;
  }
  return typeof value === "number" ? value.toLocaleString("en") : String(value);
}

/** Does the search find it? In its title, its explanation and its technical name. */
export function matches(s, words) {
  const text = `${s.title} ${s.help} ${s.name} ${s.name.replaceAll("_", " ")}`.toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w));
}

/** The control for one setting; `read()` gives what is typed in it. */
function control(h, s, id, onEdit) {
  const attrs = { id, disabled: s.fixed || s.waitsFor.length > 0, "aria-describedby": `${id}-help` };
  if (s.type === "boolean" || s.type === "choice") {
    const options = s.type === "boolean" ? [["1", "Yes"], ["0", "No"]] : s.options;
    const now = s.type === "boolean" ? (s.value ? "1" : "0") : String(s.value);
    const el = h("select", { ...attrs, onchange: onEdit }, options.map(([value, text]) => h("option", { value, text, selected: value === now })));
    return { node: el, read: () => (s.type === "boolean" ? el.value === "1" : el.value) };
  }
  if (s.type === "several") {
    const now = [].concat(s.value || []);
    const boxes = s.options.map(([value, text]) => [value, text, h("input", { type: "checkbox", id: `${id}-${value}`, disabled: attrs.disabled, checked: now.includes(value), onchange: onEdit })]);
    const el = h("div", { id, role: "group", "aria-label": s.title, "aria-describedby": attrs["aria-describedby"], tabindex: "-1", class: "sa-row" }, boxes.map(([, text, box]) => h("label", { class: "sa-field sa-check" }, box, text)));
    return { node: el, read: () => boxes.filter(([, , box]) => box.checked).map(([value]) => value) };
  }
  if (s.type === "origins") {
    const el = h("textarea", { ...attrs, rows: "3", spellcheck: "false", placeholder: "https://www.example.org", oninput: onEdit });
    el.value = [].concat(s.value || []).join("\n");
    return { node: el, read: () => el.value };
  }
  if (UNITS[s.type]) {
    const { count, unit } = inUnits(s.type, s.value);
    const number = h("input", { ...attrs, type: "number", inputmode: "numeric", min: "0", step: "1", value: String(count), oninput: onEdit });
    const units = h("select", { "aria-label": `Unit of: ${s.title}`, disabled: attrs.disabled, onchange: onEdit }, UNITS[s.type].map(([size, text]) => h("option", { value: String(size), text, selected: size === unit[0] })));
    return { node: h("div", { class: "sa-row" }, number, units), read: () => (number.value === "" ? "" : Number(number.value) * Number(units.value)) };
  }
  const el = h("input", { ...attrs, type: s.type === "integer" ? "number" : "text", ...(s.type === "integer" ? { min: String(s.min), max: String(s.max), step: "1", inputmode: "numeric" } : {}), value: String(s.value), oninput: onEdit });
  return { node: el, read: () => el.value };
}

function limits(s) {
  if (UNITS[s.type] || s.type === "integer") return ` From ${inWords(s, s.min)} to ${inWords(s, s.max)}.`;
  return "";
}

/** @param {{ h: Function, view: Element, call: Function, say: Function, isOwner: boolean, signInAgain: Function }} env */
export async function renderSettingsView({ h, view, call, say, isOwner, signInAgain }) {
  const data = await call("GET", "/api/site-admin/settings");
  const all = new Map(data.settings.map((s) => [s.name, s]));
  const params = new URLSearchParams(location.search);
  const state = { words: params.get("q") || "", changed: false, everything: false };
  const list = h("div", { class: "sa-settings" });

  function card(s) {
    const id = `setting-${s.name}`;
    const save = h("button", { type: "button", class: "btn btn-primary", text: "Save", hidden: true });
    const cancel = h("button", { type: "button", class: "btn btn-secondary", text: "Cancel", hidden: true });
    const input = control(h, s, id, () => {
      const same = JSON.stringify(input.read()) === JSON.stringify(first);
      save.hidden = cancel.hidden = same;
    });
    const first = input.read();
    const change = async (method, body) => {
      save.disabled = true;
      try {
        const { setting } = await call(method, `/api/site-admin/settings/${s.name}`, body);
        all.set(s.name, setting);
        node.replaceWith(card(setting));
        say(`Saved, and in use: ${s.title}: ${inWords(setting, setting.value)}.`);
        document.getElementById(id)?.focus();
      } catch (err) {
        save.disabled = false;
        if (err.code === "REAUTH_REQUIRED") return signInAgain();
        say(err.message, true);
      }
    };
    save.addEventListener("click", () => change("PUT", { value: input.read() }));
    cancel.addEventListener("click", () => node.replaceWith(card(s)));
    const locked = s.owner && !isOwner;
    if (locked) for (const el of [input.node, ...input.node.querySelectorAll("*")]) el.disabled = true;
    const node = h(
      "div",
      { class: `sa-setting${s.changed ? " is-changed" : ""}`, "data-name": s.name },
      h("label", { class: "sa-setting-title", for: id, text: s.title }),
      input.node,
      h("p", { class: "sa-hint", id: `${id}-help` }, s.help ? `${s.help} ` : "", `Default: ${inWords(s, s.default)}.`, limits(s)),
      s.fixed ? h("p", { class: "sa-warn" }, "Fixed in the server\u2019s environment (", h("code", { text: s.name }), "). Remove it there to choose it here.") : null,
      s.waitsFor.length ? h("p", { class: "sa-warn", text: `This cannot change while people vote: ${s.waitsFor.map((e) => e.title).join(", ")}.` }) : null,
      locked ? h("p", { class: "sa-warn", text: "Only the super admin can change this." }) : null,
      h(
        "div",
        { class: "sa-actions" },
        save,
        cancel,
        s.changed && !locked && !s.waitsFor.length ? h("button", { type: "button", class: "btn btn-secondary", text: "Back to the default", onclick: () => change("DELETE") }) : null
      )
    );
    return node;
  }

  function paint() {
    const searching = Boolean(state.words.trim());
    const shown = [...all.values()].filter((s) => (searching ? matches(s, state.words) : state.everything || !s.expert || s.changed) && (!state.changed || s.changed));
    list.replaceChildren(
      ...data.groups.map((g) => {
        const mine = shown.filter((s) => s.group === g.id);
        return mine.length ? h("section", { class: "sa-card", "aria-labelledby": `group-${g.id}` }, h("h2", { id: `group-${g.id}`, text: g.title }), mine.map(card)) : null;
      }).filter(Boolean)
    );
    if (!shown.length) list.replaceChildren(h("p", { text: state.changed && !searching ? "Everything is at its default." : "Nothing found." }));
  }

  const check = (key, text) => h("label", { class: "sa-field sa-check" }, h("input", { type: "checkbox", onchange: (e) => { state[key] = e.target.checked; paint(); } }), text);
  view.replaceChildren(...present(
    h("p", { class: "sa-hint", text: "A change is in use as soon as it is saved, and is written into the audit log. An update of the software never changes it." }),
    h(
      "div",
      { class: "sa-row sa-settings-filter" },
      h("label", { class: "sa-field", for: "sa-settings-q" }, "Search", h("input", { id: "sa-settings-q", type: "search", autocomplete: "off", value: state.words, oninput: (e) => { state.words = e.target.value; paint(); } })),
      check("changed", "Only what is changed"),
      check("everything", "Also the rarely needed ones")
    ),
    list
  ));
  paint();
}
