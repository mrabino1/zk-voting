/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * The guardian page for a vote on ZkVotingRollupV2: /guardian/:electionId (guardian.js opens it).
 *
 * Four steps, each on a visit of its own: make a key; make a part of the vote's key; check the
 * vote and sign it; after the end, open the result. The browser needs no wallet for it. All of
 * the arithmetic is in packages/ballot/ceremony.js, the same as in the desk tool. The key is kept
 * in this browser under the guardian's passphrase, and in the file that they download with the
 * first step. That one file is enough for everything that follows.
 */

import { open as openResult, checkCode, deal, join, sign } from "../../../packages/ballot/ceremony.js";
import { newAccount } from "../../../packages/ballot/ethereum.js";
import { INTEGRITY } from "../../../packages/ballot/integrity.js";
import { openClient } from "../../../packages/ballot/wasm.js";
import { programError, serverError } from "./errors.js";
import { lock, unlock } from "./locked-file.js";
import { onLocaleChange, regionTag, t } from "./i18n.js";
import { present } from "./nodes.js";

const FORMAT = "zk-voting.guardian-key.v2";
const text = (key, vars) => t(`guardian.v2.${key}`, vars);
const inWords = (err) => Promise.reject(programError(err));

let program = null;
/** The program for the arithmetic; the browser refuses one with another hash. */
const client = () => (program ??= openClient(fetch("/packages/ballot/client.wasm", { integrity: INTEGRITY })));

/** What this guardian can do now, from the site's view, their seat and what this browser has. */
export function guardianStep(view, seat, secret) {
  const me = (view.guardians || []).find((g) => g.index === seat.index) || {};
  const total = view.guardians?.length || 0;
  const done = (what) => view.guardians.filter((g) => g[what]).length;
  if (!me.account) return { step: 1, now: "makeKey" };
  if (!secret) return { step: { dealing: 2, signing: 3, opening: 4 }[view.stage] || (view.fixed ? 4 : 1), now: "unlock" };
  if (secret.account.address !== me.account) return { step: 1, now: view.fixed ? "otherKey" : "replaceKey" };
  switch (view.stage) {
    case "draft":
      return { step: 2, wait: "waitFix" };
    case "dealing":
      return me.dealt ? { step: 2, wait: "waitDeal", vars: { done: done("dealt"), total } } : { step: 2, now: "deal" };
    case "signing":
      return me.signed ? { step: 3, wait: "waitSign", vars: { done: done("signed"), total } } : { step: 3, now: "sign" };
    case "creating":
      return { step: 3, wait: view.late ? "tooLate" : "waitCreate" };
    case "opening":
      return me.sharesPosted ? { step: 4, wait: "waitOpen", vars: { done: done("sharesPosted"), needed: view.threshold } } : { step: 4, now: "open" };
    case "counted":
    case "withheld":
      return { step: 5, wait: view.stage };
    case "cancelled":
    case "unopened":
      return { step: 5, wait: "calledOff" };
    default:
      return { step: 4, wait: "waitEnd" };
  }
}

/**
 * @param {{ root: HTMLElement, flash: (kind: string, text: string) => void, el: Function,
 *   http: Function, electionId: string, user: object }} page from guardian.js
 */
export async function mountGuardianV2({ root, flash, el, http, electionId, user }) {
  const base = `/api/elections/${encodeURIComponent(electionId)}/rollup`;
  const kept = `zkv-guardian2:${electionId}:${user.id}`;
  const state = { seat: null, title: "", schedule: {}, view: null, papers: null, secret: null, passphrase: "", busy: false, unsaved: false };
  const when = (s) => new Intl.DateTimeFormat(regionTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(Number(s) * 1000));
  const post = (path, body) => http(`${base}${path}`, { method: "POST", body });

  async function load() {
    const [mine, view] = await Promise.all([http(`${base}/guardians/me`), http(base)]);
    state.seat = mine.slots?.[0] || null;
    state.title = mine.electionTitle;
    state.schedule = mine.schedule || {};
    state.view = view;
    // The site hears from the operator some seconds later that this part is there.
    if (state.opened) view.guardians.forEach((g) => g.index === state.seat?.index && (g.sharesPosted = true));
    if (view.fixed && state.papers?.ceremony !== view.ceremony) state.papers = null;
    if (view.fixed && (!state.papers || view.stage === "signing" || !state.papers.election)) state.papers = await http(`${base}/papers`);
  }

  async function act(work) {
    if (state.busy) return;
    state.busy = true;
    flash("ok", t("guardian.working"));
    render();
    try {
      const said = await work();
      await load();
      flash("ok", said || "");
    } catch (err) {
      flash("err", err.message);
      await load().catch(() => {});
    } finally {
      state.busy = false;
      render();
    }
  }

  // ------------------------------------------------------------ the key in this browser

  const stored = () => {
    try {
      return JSON.parse(localStorage.getItem(kept) || "null");
    } catch {
      return null;
    }
  };
  async function keep(secret) {
    state.secret = secret;
    localStorage.setItem(kept, JSON.stringify(await lock(FORMAT, secret, state.passphrase)));
  }
  async function download() {
    const file = await lock(FORMAT, state.secret, state.passphrase);
    const blob = new Blob([`${JSON.stringify(file, null, 1)}\n`], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `guardian-key-${electionId.slice(0, 8)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    state.unsaved = false;
  }

  function passphrase(form, twice) {
    const [one, two] = [form.elements.pass.value, form.elements.pass2?.value];
    if (one.length < 10) throw new Error(t("guardian.passphraseShort"));
    if (twice && one !== two) throw new Error(t("guardian.passphraseMismatch"));
    return one;
  }

  const makeKey = (event) => {
    event.preventDefault();
    const form = event.target;
    return act(async () => {
      state.passphrase = passphrase(form, true);
      const account = newAccount();
      const { secret, file } = await join(await client(), state.view.room, account);
      await keep({ account, ...secret });
      state.unsaved = true;
      await post(`/guardians/${state.seat.index}/key`, { key: { address: account.address, ...file } });
      state.file = file;
      await download();
      return text("keyMade");
    });
  };

  const openStored = (event) => {
    event.preventDefault();
    const form = event.target;
    return act(async () => {
      const file = form.elements.file?.files[0];
      if (!file && !stored()) throw new Error(t("guardian.chooseFile"));
      const pass = passphrase(form, false);
      const secret = await unlock(FORMAT, file ? await file.text() : stored(), pass).catch(() => {
        throw new Error(t("guardian.wrongPassphrase"));
      });
      if (secret.room !== state.view.room) throw new Error(text("otherVote"));
      state.passphrase = pass;
      await keep(secret);
      return t("guardian.unlocked");
    });
  };

  const forget = () => {
    if (!window.confirm(t("guardian.forgetConfirm"))) return;
    localStorage.removeItem(kept);
    Object.assign(state, { secret: null, passphrase: "" });
    flash("ok", t("guardian.forgotten"));
    render();
  };

  // ---------------------------------------------------------------- the steps

  const steps = {
    deal: () =>
      act(async () => {
        const { secret, file } = await deal(await client(), state.papers, state.secret, state.secret.account).catch(inWords);
        // First kept, then sent: a part that is out there must be known here.
        await keep(secret);
        await post(`/guardians/${state.seat.index}/dealing`, { ceremony: state.papers.ceremony, ...file });
        return text("dealt");
      }),
    sign: () =>
      act(async () => {
        const papers = (state.papers = await http(`${base}/papers`));
        let signature;
        try {
          ({ signature } = await sign(await client(), papers, state.secret, state.secret.account));
        } catch (err) {
          // Somebody sent this guardian something wrong. The office and the others must know.
          if (err.code !== "NOT_DEALT_HERE") await post(`/guardians/${state.seat.index}/problem`, { ceremony: papers.ceremony, problem: err.message }).catch(() => {});
          throw err.code === "NOT_DEALT_HERE" ? new Error(text("notDealtHere")) : new Error(text("problem", { reason: err.message }));
        }
        await post(`/guardians/${state.seat.index}/signature`, { ceremony: papers.ceremony, signature });
        return text("signed");
      }),
    open: () =>
      act(async () => {
        const booth = await http(`${base}/booth`);
        const said = await (await fetch(`${booth.operator}/v2/elections/${booth.election}`, { credentials: "omit", cache: "no-store" })).json();
        const part = await openResult(await client(), state.papers, state.secret, state.secret.account, { rpc: booth.rpc, election: booth.election, said }).catch(inWords);
        const res = await fetch(`${booth.operator}/v2/elections/${booth.election}/shares`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(part.share),
        });
        if (!res.ok) throw serverError(res.status, await res.json().catch(() => null));
        state.opened = true;
        return text("opened", { count: part.ballots });
      }),
  };

  // ------------------------------------------------------------------- render

  const field = (form, name, label, auto) => {
    const id = `g2-${form}-${name}`;
    return el(
      "div",
      { class: "field" },
      el("label", { class: "field-label", for: id }, label),
      el("input", { id, name, type: "password", minlength: "10", required: true, autocomplete: auto }),
    );
  };
  /** Lets a password manager file the passphrase under this account. Not shown. */
  const username = () => el("input", { type: "text", name: "username", autocomplete: "username", value: user.handle || "", hidden: true, readonly: true });
  const button = (label, attrs = {}) => el("button", { class: "btn", type: "button", disabled: state.busy, ...attrs }, label);

  function keyForm() {
    return el(
      "form",
      { class: "form-grid", onsubmit: makeKey },
      username(),
      field("make", "pass", t("guardian.passphrase"), "new-password"),
      field("make", "pass2", t("guardian.passphraseAgain"), "new-password"),
      el("p", { class: "field-hint" }, t("guardian.passphraseHint")),
      el("div", { class: "actions" }, el("button", { class: "btn recommended", type: "submit", disabled: state.busy }, text("btnMakeKey"))),
    );
  }

  function unlockForm() {
    const here = Boolean(stored());
    return el(
      "form",
      { class: "form-grid", onsubmit: openStored },
      el("p", {}, text(here ? "unlockHere" : "unlockFile")),
      here
        ? null
        : el(
            "div",
            { class: "field" },
            el("label", { class: "field-label", for: "g2-file" }, t("guardian.backupFile")),
            el("input", { id: "g2-file", name: "file", type: "file", accept: "application/json,.json", required: true }),
          ),
      username(),
      field("unlock", "pass", t("guardian.passphrase"), "current-password"),
      el("div", { class: "actions" }, el("button", { class: "btn recommended", type: "submit", disabled: state.busy }, t("guardian.btnUnlock"))),
      here ? el("p", { class: "field-hint" }, button(text("btnOtherFile"), { class: "linkish", onclick: () => (localStorage.removeItem(kept), render()) })) : null,
    );
  }

  /** Everything that a guardian puts their name to. */
  function whatYouSign() {
    const manifest = JSON.parse(state.papers.manifest);
    const plan = JSON.parse(state.papers.plan);
    return el(
      "div",
      { class: "guardian-papers" },
      el("h3", {}, manifest.title),
      state.view.practice ? el("p", { class: "notice notice-warn" }, t("vote.care.practice", "This is a practice vote. It is counted on a network for tests, so it is good for trying things out, but it decides nothing.")) : null,
      ...manifest.questions.map((q) => el("section", {}, el("p", {}, el("strong", {}, q.text)), el("ul", {}, q.options.map((o) => el("li", {}, o))))),
      el(
        "ul",
        { class: "meta-list" },
        ...[
          [text("opens"), when(plan.start)],
          [text("closes"), when(plan.end)],
          [text("whoOpens"), text("threshold", { threshold: plan.threshold, total: plan.guardians.length, least: plan.leastBallots })],
          [text("guardians"), state.papers.names.join(", ")],
        ].map(([label, value]) => el("li", {}, el("span", { class: "lbl" }, label), el("span", {}, value))),
      ),
      el("p", {}, text("codeWhat")),
      el("p", {}, el("code", { class: "guardian-fingerprint" }, checkCode(state.papers.ceremony))),
    );
  }

  function render() {
    // This page is fully translated: do not mark its body as English (see i18n.js).
    document.getElementById("main")?.removeAttribute("lang");
    const { seat, view } = state;
    if (!seat) {
      root.replaceChildren(el("p", { class: "notice notice-warn" }, t("guardian.notGuardian")));
      return;
    }
    const at = guardianStep(view, seat, state.secret);
    const names = ["s1", "s2", "s3", "s4"].map((k) => text(k));
    const now = [];
    if (at.now === "makeKey") now.push(el("p", {}, text("makeKey")), keyForm());
    else if (at.now === "unlock") now.push(unlockForm());
    else if (at.now === "replaceKey") now.push(el("p", {}, text("replaceKey")), keyForm());
    else if (at.now === "otherKey") now.push(el("p", { class: "notice notice-error", role: "alert" }, text("otherKey")));
    else if (at.now) {
      now.push(el("p", {}, text(`turn_${at.now}`)));
      if (at.now === "sign") now.push(whatYouSign());
      now.push(el("div", { class: "actions" }, button(text(`btn_${at.now}`), { class: "btn recommended", onclick: steps[at.now] })));
    } else {
      now.push(el("p", { class: "field-hint" }, text(at.wait, { ...at.vars, end: view.l1 ? when(view.l1.cutoffTime) : "" })));
    }
    const deadlines = [["register", "s1"], ["commit", "s2"], ["receive", "s3"], ["decrypt", "s4"]].filter(([k]) => state.schedule[k]);
    root.replaceChildren(
      ...present(
        el("h2", {}, t("guardian.seat", { index: seat.index, label: seat.label })),
        state.title ? el("p", { class: "field-hint" }, state.title) : null,
        el(
          "ol",
          { class: "phase-steps", "aria-label": text("steps") },
          names.map((name, i) =>
            el("li", { class: `phase-step is-${i + 1 < at.step ? "done" : i + 1 === at.step ? "current" : "todo"}`, "aria-current": i + 1 === at.step ? "step" : null }, name),
          ),
        ),
        el("section", { class: "panel" }, el("h2", {}, at.step <= 4 ? names[at.step - 1] : text("finished")), now),
        state.secret
          ? el(
              "section",
              { class: "panel" },
              el("h2", {}, t("guardian.keyTitle")),
              el("p", { class: state.unsaved ? "notice notice-warn" : "field-hint" }, text(state.unsaved ? "saveFile" : "keyHere")),
              el(
                "div",
                { class: "actions" },
                button(t("guardian.btnDownload"), { class: "btn btn-secondary", onclick: () => download().then(render) }),
                button(t("guardian.btnForget"), { class: "btn btn-secondary", onclick: forget }),
              ),
            )
          : null,
        deadlines.length
          ? el(
              "section",
              { class: "panel" },
              el("h2", {}, t("guardian.deadlinesTitle")),
              el(
                "ul",
                { class: "meta-list" },
                deadlines.map(([k, name]) =>
                  el(
                    "li",
                    {},
                    el("span", { class: "lbl" }, text(name)),
                    el("span", {}, t(state.schedule[k] < Date.now() / 1000 ? "guardian.deadlinePassed" : "guardian.deadlineBy", { when: when(state.schedule[k]) })),
                  ),
                ),
              ),
            )
          : null,
      ),
    );
  }

  await load();
  render();
  onLocaleChange(render);
  // While this page waits for others, it looks by itself whether it is this guardian's turn.
  setInterval(() => {
    if (state.busy || document.hidden || !state.seat || guardianStep(state.view, state.seat, state.secret).now) return;
    const before = JSON.stringify(state.view);
    load().then(() => JSON.stringify(state.view) !== before && render(), () => {});
  }, 10_000);
  window.addEventListener("beforeunload", (event) => {
    if (state.unsaved) event.preventDefault();
  });
}
