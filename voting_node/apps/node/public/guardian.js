/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * Browser guardian for a civic vote on the rollup: /guardian/:electionId.
 *
 * Same steps and same code as the CLI (guardian-core.js). The secret key is made here,
 * kept here encrypted under the guardian's passphrase (localStorage), and in the backup file
 * the guardian downloads. Only public keys, signed commitments, sealed share boxes and proofs
 * go to the node. The curve work takes well under a second, so it runs on the page.
 */

import { localeTag, onLocaleChange, t } from "./i18n.js";
import * as bc from "./ballot-crypto.js";
import * as core from "./guardian-core.js";
import { present } from "./nodes.js";

const root = document.getElementById("g-root");
const flashEl = document.getElementById("g-flash");
const PHASES = [
  ["register", "guardian.phaseRegister"],
  ["commit", "guardian.phaseCommit"],
  ["receive", "guardian.phaseReceive"],
  ["decrypt", "guardian.phaseDecrypt"],
];
const WAITING = new Set(["wait_publish", "wait_commits", "wait_key", "wait_close", "wait_result"]);

const state = {
  electionId: null,
  user: null,
  seat: null, // { slots, schedule, electionTitle }
  view: null,
  me: null,
  passphrase: null,
  busy: false,
  dirtyBackup: false,
};
let poll = null;

function electionIdFromPath() {
  const m = window.location.pathname.match(/^\/guardian\/([^/]+)\/?$/);
  return m ? decodeURIComponent(m[1]) : null;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

function flash(kind, text) {
  flashEl.className = `flash show ${kind}`;
  flashEl.textContent = text;
}

async function http(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(bc.toJSONSafe(body)) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = json.code;
    throw err;
  }
  return json;
}

const base = () => `/api/elections/${encodeURIComponent(state.electionId)}/rollup`;
/** The transport guardian-core expects: GET without body, POST with; bigints in and out. */
const coreApi = async (path, body) => bc.fromJSONSafe(await http(base() + path, body === undefined ? {} : { method: "POST", body }));

// ------------------------------------------------------------- local key storage

const storeKey = () => `zkv-guardian:${state.electionId}:${state.user?.id || "anon"}`;
const readStored = () => {
  try {
    return JSON.parse(localStorage.getItem(storeKey()) || "null");
  } catch {
    return null;
  }
};
async function keep(me) {
  state.me = me;
  localStorage.setItem(storeKey(), JSON.stringify(await core.encryptBackup(me, state.passphrase)));
  state.dirtyBackup = true;
}

async function downloadBackup() {
  const file = await core.encryptBackup(state.me, state.passphrase);
  const blob = new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `guardian-${state.electionId.slice(0, 8)}-${mySlot()?.index || 0}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  state.dirtyBackup = false;
  flash("ok", t("guardian.backupSaved"));
  render();
}

// ------------------------------------------------------------------------ data

const mySlot = () => state.seat?.slots?.[0] || null;
const fmt = (s) => new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(Number(s) * 1000));

async function load() {
  state.user = await http("/api/me").then((r) => r.user || null).catch(() => null);
  if (!state.user) return;
  const token = new URLSearchParams(window.location.hash.slice(1)).get("invite") || sessionStorage.getItem(`zkv-guardian-invite:${state.electionId}`);
  if (token) {
    try {
      const { guardian } = await http(`${base()}/guardians/accept`, { method: "POST", body: { token } });
      flash("ok", t("guardian.inviteAccepted", { index: guardian.index, label: guardian.label }));
    } catch (err) {
      flash("err", err.message);
    }
    sessionStorage.removeItem(`zkv-guardian-invite:${state.electionId}`);
    history.replaceState(null, "", window.location.pathname);
  }
  const view = await http(base());
  if (view.version === 2) {
    // A vote on ZkVotingRollupV2 has other steps, and a page of its own.
    const { mountGuardianV2 } = await import("./guardian-v2.js");
    await mountGuardianV2({ root, flash, el, http, electionId: state.electionId, user: state.user });
    return true;
  }
  state.seat = await http(`${base()}/guardians/me`);
  state.view = bc.fromJSONSafe(view);
}

async function refresh() {
  if (state.busy) return;
  try {
    state.seat = await http(`${base()}/guardians/me`);
    state.view = bc.fromJSONSafe(await http(base()));
  } catch (err) {
    flash("err", err.message);
  }
  render();
}

// --------------------------------------------------------------------- actions

async function busy(fn) {
  if (state.busy) return;
  state.busy = true;
  flash("ok", t("guardian.working"));
  render();
  try {
    await fn();
  } catch (err) {
    flash("err", err.message);
  } finally {
    state.busy = false;
  }
  await refresh();
}

function readPassphrase(form, twice) {
  const p1 = form.querySelector("[name=pass]").value;
  if (p1.length < 10) throw new Error(t("guardian.passphraseShort"));
  if (twice && p1 !== form.querySelector("[name=pass2]").value) throw new Error(t("guardian.passphraseMismatch"));
  return p1;
}

const createKey = (event) => {
  event.preventDefault();
  return busy(async () => {
    state.passphrase = readPassphrase(event.target, true);
    await keep(core.newIdentity());
    await registerKey();
    await downloadBackup();
  });
};

async function registerKey() {
  await http(`${base()}/guardians/${mySlot().index}/key`, { method: "POST", body: { identityKey: core.publicKeyOf(state.me) } });
  flash("ok", t("guardian.keyRegistered"));
}

const unlock = (event) => {
  event.preventDefault();
  return busy(async () => {
    const pass = readPassphrase(event.target, false);
    try {
      state.me = await core.decryptBackup(readStored(), pass);
    } catch {
      throw new Error(t("guardian.wrongPassphrase"));
    }
    state.passphrase = pass;
    flash("ok", t("guardian.unlocked"));
  });
};

const importBackup = (event) => {
  event.preventDefault();
  return busy(async () => {
    const file = event.target.querySelector("[name=file]").files[0];
    if (!file) throw new Error(t("guardian.chooseFile"));
    const pass = readPassphrase(event.target, false);
    let me;
    try {
      me = await core.decryptBackup(await file.text(), pass);
    } catch {
      throw new Error(t("guardian.wrongPassphrase"));
    }
    state.passphrase = pass;
    await keep(me);
    state.dirtyBackup = false;
    flash("ok", t("guardian.unlocked"));
  });
};

function forget() {
  if (!window.confirm(t("guardian.forgetConfirm"))) return;
  localStorage.removeItem(storeKey());
  state.me = null;
  state.passphrase = null;
  flash("ok", t("guardian.forgotten"));
  render();
}

const DONE_TEXT = {
  commit: (r) => t("guardian.committed", { count: r.dealt }),
  receive: (r) => t("guardian.received", { count: r.received }) + (r.disputes ? ` ${t("guardian.disputesOpened", { count: r.disputes })}` : ""),
  decrypt: () => t("guardian.decrypted"),
};

function runStep(cmd) {
  return busy(async () => {
    const index = mySlot().index;
    let done = null;
    await core.runStep(cmd, {
      api: coreApi,
      me: state.me,
      index,
      save: keep,
      report: async (r) => {
        done = r;
        if (r.step === "receive") await coreApi(`/guardians/${index}/received`, { disputes: r.disputes });
      },
    });
    flash("ok", `${done ? DONE_TEXT[cmd](done) : ""} ${cmd === "decrypt" ? "" : t("guardian.backupNote")}`.trim());
  });
}

// ---------------------------------------------------------------------- render

function passField(form, name, labelKey, auto) {
  const id = `g-${form}-${name}`;
  return el(
    "div",
    { class: "field" },
    el("label", { class: "field-label", for: id }, t(labelKey)),
    el("input", { id, name, type: "password", minlength: "10", required: true, autocomplete: auto }),
  );
}

/** Lets a password manager file the passphrase under this account. Not shown. */
const usernameField = () =>
  el("input", { type: "text", name: "username", autocomplete: "username", value: state.user?.handle || "", hidden: true, readonly: true });

function deadlinesPanel() {
  const schedule = state.seat?.schedule || {};
  const now = Date.now() / 1000;
  const rows = PHASES.filter(([p]) => schedule[p]).map(([p, key]) =>
    el(
      "li",
      {},
      el("span", { class: "lbl" }, t(key)),
      el("span", {}, schedule[p] < now ? t("guardian.deadlinePassed", { when: fmt(schedule[p]) }) : t("guardian.deadlineBy", { when: fmt(schedule[p]) })),
    ),
  );
  if (!rows.length) return null;
  return el("section", { class: "panel" }, el("h2", {}, t("guardian.deadlinesTitle")), el("ul", { class: "meta-list" }, rows));
}

function keyPanel(slot) {
  const stored = readStored();
  const kids = [el("h2", {}, t("guardian.keyTitle"))];
  if (state.me) {
    const key = core.publicKeyOf(state.me);
    kids.push(
      el("p", { class: "field-hint" }, t("guardian.keyReady")),
      el("p", {}, el("code", { class: "guardian-fingerprint" }, core.keyFingerprint(key))),
      state.view?.published && state.view.l1
        ? el(
            "details",
            {},
            el("summary", {}, t("guardian.checkTitle")),
            el("p", {}, t("guardian.checkBody")),
            el(
              "pre",
              { class: "guardian-check" },
              `npm run guardian:rollup -- check --me me.json --rpc <Ethereum RPC> --rollup ${state.view.l1.rollup} --l1-election ${state.view.l1.electionId} --index ${slot.index}`,
            ),
          )
        : null,
      state.dirtyBackup ? el("p", { class: "notice notice-warn" }, t("guardian.backupNote")) : null,
      el(
        "div",
        { class: "actions" },
        el("button", { class: "btn btn-secondary", type: "button", onclick: () => downloadBackup().catch((e) => flash("err", e.message)) }, t("guardian.btnDownload")),
        el("button", { class: "btn btn-secondary", type: "button", onclick: forget }, t("guardian.btnForget")),
      ),
    );
    return el("section", { class: "panel" }, kids);
  }
  if (stored) {
    kids.push(
      el("p", {}, t("guardian.step_unlock")),
      el(
        "form",
        { class: "form-grid", onsubmit: unlock },
        usernameField(),
        passField("unlock", "pass", "guardian.passphrase", "current-password"),
        el("div", { class: "actions" }, el("button", { class: "btn", type: "submit", disabled: state.busy }, t("guardian.btnUnlock"))),
      ),
    );
  } else if (!slot.identityKey && !state.view?.published) {
    kids.push(
      el("p", {}, t("guardian.step_create_key")),
      el(
        "form",
        { class: "form-grid", onsubmit: createKey },
        usernameField(),
        passField("create", "pass", "guardian.passphrase", "new-password"),
        passField("create", "pass2", "guardian.passphraseAgain", "new-password"),
        el("p", { class: "field-hint" }, t("guardian.passphraseHint")),
        el("div", { class: "actions" }, el("button", { class: "btn", type: "submit", disabled: state.busy }, t("guardian.btnCreate"))),
      ),
    );
  } else {
    kids.push(el("p", {}, t("guardian.step_import")));
  }
  kids.push(
    el(
      "details",
      { open: !stored && slot.identityKey ? true : null },
      el("summary", {}, t("guardian.btnImport")),
      el(
        "form",
        { class: "form-grid", onsubmit: importBackup },
        el(
          "div",
          { class: "field" },
          el("label", { class: "field-label", for: "g-file" }, t("guardian.backupFile")),
          el("input", { id: "g-file", name: "file", type: "file", accept: "application/json,.json" }),
        ),
        usernameField(),
        passField("import", "pass", "guardian.passphrase", "current-password"),
        el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "submit", disabled: state.busy }, t("guardian.btnImport"))),
      ),
    ),
  );
  return el("section", { class: "panel" }, kids);
}

function statusText(step, view) {
  const guardians = (view.guardians || []).filter((g) => !g.excluded);
  const needed = view.l1?.threshold || view.threshold || 0;
  if (step === "wait_commits") return t("guardian.step_wait_commits", { done: guardians.filter((g) => g.committed).length, total: guardians.length });
  if (step === "wait_result") return t("guardian.step_wait_result", { done: guardians.filter((g) => g.sharesPosted).length, needed });
  return t(`guardian.step_${step}`);
}

function statusPanel(slot) {
  const view = state.view || {};
  const kids = [el("h2", {}, t("guardian.statusTitle"))];
  if (!state.me) {
    kids.push(el("p", { class: "field-hint" }, t(slot.identityKey ? "guardian.step_unlock" : "guardian.step_create_key")));
    return el("section", { class: "panel" }, kids);
  }
  const mine = core.publicKeyOf(state.me);
  const registered = slot.identityKey && String(slot.identityKey[0]) === mine[0] && String(slot.identityKey[1]) === mine[1];
  if (!registered && !view.published) {
    kids.push(
      el("p", {}, t(slot.identityKey ? "guardian.step_key_differs" : "guardian.step_register_key")),
      el("div", { class: "actions" }, el("button", { class: "btn", type: "button", disabled: state.busy, onclick: () => busy(registerKey) }, t("guardian.btnRegister"))),
    );
    return el("section", { class: "panel" }, kids);
  }
  const { step, replaced } = core.nextStep(view, state.me, slot.index);
  if (step === "key_replaced") {
    kids.push(el("p", { class: "notice notice-error", role: "alert" }, t("guardian.step_key_replaced", { index: replaced.join(", ") })));
    return el("section", { class: "panel" }, kids);
  }
  kids.push(el("p", { class: WAITING.has(step) ? "field-hint" : "" }, statusText(step, view)));
  const button = { commit: "guardian.btnCommit", receive: "guardian.btnReceive", decrypt: "guardian.btnDecrypt" }[step];
  if (button) {
    kids.push(el("div", { class: "actions" }, el("button", { class: "btn recommended", type: "button", disabled: state.busy, onclick: () => runStep(step) }, t(button))));
  }
  kids.push(el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "button", disabled: state.busy, onclick: refresh }, t("guardian.btnRefresh"))));
  return el("section", { class: "panel" }, kids);
}

function render() {
  // This page is fully translated: do not mark its body as English (i18n.js does for routes that are not).
  document.getElementById("main")?.removeAttribute("lang");
  if (!state.user) {
    if (window.location.hash.includes("invite=")) {
      sessionStorage.setItem(`zkv-guardian-invite:${state.electionId}`, new URLSearchParams(window.location.hash.slice(1)).get("invite"));
    }
    root.replaceChildren(
      el("p", {}, t("guardian.signInNeeded")),
      el("p", {}, el("a", { class: "btn", href: `/signin?next=${encodeURIComponent(window.location.pathname)}` }, t("guardian.signIn"))),
    );
    return;
  }
  const slot = mySlot();
  if (!slot) {
    root.replaceChildren(el("p", { class: "notice notice-warn" }, t("guardian.notGuardian")));
    return;
  }
  root.replaceChildren(...present(
    el("h2", {}, t("guardian.seat", { index: slot.index, label: slot.label })),
    state.seat.electionTitle ? el("p", { class: "field-hint" }, state.seat.electionTitle) : null,
    statusPanel(slot),
    keyPanel(slot),
    deadlinesPanel(),
  ));
}

async function main() {
  state.electionId = electionIdFromPath();
  if (!state.electionId) {
    root.replaceChildren(el("p", {}, t("guardian.notGuardian")));
    return;
  }
  try {
    if (await load()) return;
  } catch (err) {
    flash("err", err.message);
  }
  render();
  onLocaleChange(render);
  poll = setInterval(() => {
    if (!state.me || state.busy) return;
    const step = mySlot() && state.view ? core.nextStep(state.view, state.me, mySlot().index).step : null;
    if (WAITING.has(step)) refresh();
  }, 30000);
  window.addEventListener("beforeunload", (event) => {
    if (state.dirtyBackup) event.preventDefault();
  });
}

main();
