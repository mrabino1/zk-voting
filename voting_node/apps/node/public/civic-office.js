/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * The election office's panel for a civic vote on ZkVotingRollupV2 (back-office.js opens it). It
 * shows where the vote is and only what can be done now. Most of it goes by itself: guardians
 * act on their own page, and the site puts the vote and its roll on Ethereum.
 */

import { regionTag, t } from "./i18n.js";

const text = (key, vars) => t(`civicOffice.${key}`, vars);
/** The five parts of a vote, and which stages belong to each. */
const PARTS = [
  ["guardians", ["draft"]],
  ["signing", ["dealing", "signing", "creating"]],
  ["registration", ["scheduled"]],
  ["voting", ["voting"]],
  ["result", ["closing", "opening", "counted", "withheld", "cancelled", "unopened"]],
];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

const when = (s) => new Intl.DateTimeFormat(regionTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(Number(s) * 1000));
const toLocalInput = (s) => {
  if (!s) return "";
  const d = new Date(Number(s) * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** What the office does next, in one sentence. For this panel and for the overview. */
export function nextInOffice(view, election, now = Date.now() / 1000) {
  const n = view.guardians.length;
  const ready = view.guardians.filter((g) => g.account).length;
  const left = Number(election.startTime) - now;
  const tooSoon = view.roll?.closesAt != null && view.roll.closesAt <= now;
  const wait = (key, vars) => ({ tone: "wait", text: text(`next.${key}`, vars) });
  const act = (key, vars, action) => ({ tone: "action", text: text(`next.${key}`, vars), action });
  const urgent = (key, vars, action) => ({ tone: "urgent", text: text(`next.${key}`, vars), action });
  switch (view.stage) {
    case "draft":
      if (left <= 0 || tooSoon) return urgent("moveStart", {}, "edit");
      if (n < 2) return act("invite");
      if (ready < n) return wait("waitKeys", { ready, total: n });
      return act("fix", { total: n }, "publish");
    case "dealing":
    case "signing":
    case "creating":
      if (view.late || tooSoon) return urgent("late", {}, "reopen");
      if (view.problem) return urgent("problem", { index: view.problem.index, reason: view.problem.text }, "reopen");
      if (view.stage === "creating") return wait("creating");
      return wait(view.stage, { done: view.guardians.filter((g) => (view.stage === "dealing" ? g.dealt : g.signed)).length, total: n });
    case "scheduled":
      if (view.roll.pendingRequests && !view.roll.closed) return act("review", { count: view.roll.pendingRequests, closes: when(view.roll.closesAt) });
      return view.roll.closed ? wait("rollSent", { count: view.roll.sent, start: when(election.startTime) }) : wait("registering", { count: view.roll.approved, closes: when(view.roll.closesAt) });
    case "voting":
      return wait("voting", { end: when(election.cutoffTime) });
    case "opening":
      return wait("opening", { done: view.guardians.filter((g) => g.sharesPosted).length, needed: view.threshold });
    default:
      if (view.stage === "counted" && view.believed) return { tone: "done", text: t("civicOffice.care.countedPractice", "It is counted. The contract on this network believed this site without a proof, which is good for practice only.") };
      return { tone: OVER.has(view.stage) ? "done" : "wait", text: text(`next.${view.stage}`, { least: view.minBallots }) };
  }
}
const OVER = new Set(["counted", "withheld", "cancelled", "unopened"]);

/** The same for the list of all votes on the overview: { tone, stage, text, section, cta }. */
export function overviewStep(view, election, now) {
  const { tone, text: what, action } = nextInOffice(view, election, now);
  const [part] = PARTS.find(([, stages]) => stages.includes(view.stage)) || PARTS[0];
  const people = view.stage === "scheduled" && !view.roll.closed;
  return { tone, stage: text(`part.${part}`), text: what, section: OVER.has(view.stage) ? null : people ? "registrar" : "tally", cta: text(people ? "toPeople" : "toPanel"), action };
}

/**
 * @param {HTMLElement} host
 * @param {{ request: Function, id: string, election: object, onChange?: Function }} what
 *   `request(path, { method, body })` of the back office; `election`: its row in the list
 */
export function mountCivicOffice(host, { request, id, election, onChange = () => {} }) {
  const base = `/api/elections/${encodeURIComponent(id)}/rollup`;
  const state = { view: null, roster: null, busy: false, said: null };

  async function load() {
    const [view, roster] = await Promise.all([request(base), request(`${base}/guardians/roster`).catch(() => null)]);
    Object.assign(state, { view, roster });
  }
  async function act(method, path, body, done) {
    if (state.busy) return;
    state.busy = true;
    state.said = null;
    paint();
    try {
      const out = await request(base + path, { method, body: body ?? {} });
      state.said = { ok: true, text: typeof done === "function" ? done(out) : done };
    } catch (err) {
      state.said = { ok: false, text: err.message };
    }
    await load().catch((err) => (state.said = { ok: false, text: err.message }));
    state.busy = false;
    paint();
    onChange(state.view);
  }

  const invited = (out) => (out.emailSent ? t("guardian.office.inviteSent") : `${t("guardian.office.inviteNotSent")} ${location.origin}${out.invitePath}`);
  const button = (label, onclick, kind = "btn btn-secondary") => el("button", { class: kind, type: "button", disabled: state.busy, onclick }, label);
  const field = (id_, label, input, hint) => el("div", { class: "field" }, el("label", { class: "field-label", for: id_ }, label), input, hint ? el("span", { class: "field-hint" }, hint) : null);

  function strip() {
    const at = PARTS.findIndex(([, stages]) => stages.includes(state.view.stage));
    return el(
      "ol",
      { class: "phase-steps", "aria-label": text("parts") },
      PARTS.map(([key], i) => el("li", { class: `phase-step is-${i < at ? "done" : i === at ? "current" : "todo"}`, "aria-current": i === at ? "step" : null }, text(`part.${key}`))),
    );
  }

  function guardianState(g) {
    const s = state.view.stage;
    if (!g.account) return t(g.accepted ? "guardian.office.statusAccepted" : "guardian.office.statusInvited");
    if (s === "draft") return t("guardian.office.statusKey");
    if (s === "dealing") return text(g.dealt ? "did" : "waitsFor.deal");
    if (s === "signing") return text(g.signed ? "did" : "waitsFor.sign");
    if (s === "opening") return text(g.sharesPosted ? "did" : "waitsFor.open");
    return text("ready");
  }

  function guardians() {
    const { view, roster } = state;
    const open = view.stage === "draft";
    const more = (g) => roster?.guardians?.find((r) => r.index === g.index) || {};
    return el(
      "section",
      {},
      el("h4", {}, text("part.guardians")),
      view.guardians.length
        ? el(
            "ul",
            { class: "meta-list" },
            view.guardians.map((g) => {
              const m = more(g);
              const who = [m.email, m.handle && `@${m.handle}`].filter(Boolean).join(" · ");
              return el(
                "li",
                {},
                el("span", { class: "lbl" }, `${g.index}. ${g.label}`),
                el(
                  "span",
                  {},
                  [who, guardianState(g)].filter(Boolean).join(" · "),
                  " ",
                  open && m.email && !g.account ? button(t("guardian.office.reinvite"), () => act("POST", `/guardians/${g.index}/reinvite`, {}, invited), "btn btn-secondary btn-inline") : null,
                  open
                    ? button(
                        t("guardian.office.remove"),
                        () => {
                          const reason = window.prompt(t("guardian.office.removeConfirm", { index: g.index, label: g.label }));
                          if (reason != null) act("DELETE", `/guardians/${g.index}`, { reason }, t("guardian.office.removed"));
                        },
                        "btn btn-secondary btn-inline",
                      )
                    : null,
                ),
              );
            }),
          )
        : null,
      open ? inviteForm() : null,
    );
  }

  function inviteForm() {
    const name = el("input", { id: "co-name", type: "text", maxlength: "120", placeholder: text("namePlaceholder") });
    const email = el("input", { id: "co-email", type: "email", autocomplete: "off", required: true });
    return el(
      "form",
      {
        class: "form-grid",
        onsubmit: (event) => {
          event.preventDefault();
          act("POST", "/guardians", { label: name.value.trim(), email: email.value.trim() }, invited);
        },
      },
      el("div", { class: "grid-2" }, field("co-name", t("guardian.office.guardianName"), name), field("co-email", t("guardian.office.guardianEmail"), email, text("inviteHint"))),
      el("div", { class: "actions" }, el("button", { class: "btn", type: "submit", disabled: state.busy }, t("guardian.office.inviteSend"))),
    );
  }

  function rules() {
    const { view } = state;
    const n = view.guardians.length;
    const threshold = el(
      "select",
      { id: "co-threshold" },
      Array.from({ length: Math.max(1, Math.min(8, Math.max(n, 2)) - 1) }, (_, i) => el("option", { value: String(i + 2) }, text("ofGuardians", { threshold: i + 2, total: Math.max(n, 2) }))),
    );
    threshold.value = String(view.threshold || Math.max(2, Math.floor(n / 2) + 1));
    const least = el("input", { id: "co-least", type: "number", min: "5", value: String(view.minBallots || 5) });
    return el(
      "form",
      {
        class: "form-grid",
        onsubmit: (event) => {
          event.preventDefault();
          act("POST", "/prepare", { threshold: Number(threshold.value), minBallots: Number(least.value) }, text("saved"));
        },
      },
      el("h4", {}, text("rules")),
      el("div", { class: "grid-2" }, field("co-threshold", text("threshold"), threshold, text("thresholdHint")), field("co-least", text("least"), least, text("leastHint"))),
      el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "submit", disabled: state.busy }, text("save"))),
    );
  }

  function fixIt() {
    const { view } = state;
    const ready = view.guardians.length >= 2 && view.guardians.every((g) => g.account);
    return el(
      "section",
      {},
      el("h4", {}, text("fixTitle")),
      el("p", {}, text("fixWhat", { start: when(election.startTime), end: when(election.cutoffTime), closes: when(view.roll.closesAt) })),
      el(
        "div",
        { class: "actions" },
        el(
          "button",
          {
            class: "btn recommended",
            type: "button",
            disabled: state.busy || !ready,
            title: ready ? null : text("fixWaits"),
            onclick: () => window.confirm(text("fixConfirm")) && act("POST", "/publish", {}, text("fixed")),
          },
          text("fix"),
        ),
      ),
    );
  }

  function signing() {
    const { view } = state;
    return el(
      "section",
      {},
      el("p", {}, text("codeWhat")),
      el("p", {}, el("code", { class: "guardian-fingerprint" }, view.checkCode)),
      el(
        "div",
        { class: "actions" },
        button(text("stop"), () => {
          const reason = window.prompt(text("stopConfirm"));
          if (reason != null) act("POST", "/reopen", { reason }, text("stopped"));
        }),
      ),
    );
  }

  function roll() {
    const { roll: r } = state.view;
    return el(
      "ul",
      { class: "meta-list" },
      [
        [text("rollCloses"), when(r.closesAt)],
        [text("rollApproved"), r.approved],
        [text("rollPending"), r.pendingRequests],
        [text("rollOnL1"), r.sent],
        r.refused ? [text("rollRefused"), r.refused] : null,
      ]
        .filter(Boolean)
        .map(([label, value]) => el("li", {}, el("span", { class: "lbl" }, label), el("span", {}, String(value)))),
    );
  }

  function deadlines() {
    const saved = state.roster?.schedule || {};
    const inputs = [["register", "s1"], ["commit", "s2"], ["receive", "s3"], ["decrypt", "s4"]].map(([phase, key]) => {
      const input = el("input", { id: `co-d-${phase}`, type: "datetime-local", value: toLocalInput(saved[phase]) });
      return { phase, input, node: field(`co-d-${phase}`, t(`guardian.v2.${key}`), input) };
    });
    return el(
      "details",
      {},
      el("summary", {}, t("guardian.office.deadlinesTitle")),
      el(
        "form",
        {
          class: "form-grid",
          onsubmit: (event) => {
            event.preventDefault();
            const set = Object.fromEntries(inputs.map(({ phase, input }) => [phase, input.value ? Math.floor(new Date(input.value).getTime() / 1000) : null]));
            act("PUT", "/guardians/schedule", { deadlines: set }, t("guardian.office.deadlinesSaved"));
          },
        },
        el("p", { class: "field-hint" }, t("guardian.office.deadlinesHint")),
        el("div", { class: "grid-2" }, inputs.map((i) => i.node)),
        el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "submit", disabled: state.busy }, t("guardian.office.deadlinesSave"))),
      ),
    );
  }

  /** Their part of the key, their signature, and their part of the result: the same steps as in the browser. */
  function terminalStep() {
    const { view } = state;
    const step = { dealing: ["deal", "dealing", "dealt"], signing: ["sign", "signature", "signed"], opening: ["open"] }[view.stage];
    if (!step) return null;
    const [command, path, done] = step;
    const fetchIt = `npm run desk -- fetch FOLDER ${new URL(`/api/elections/${encodeURIComponent(id)}`, location.href).href}`;
    if (!path) {
      return el(
        "details",
        {},
        el("summary", {}, text("terminal")),
        el("p", { class: "field-hint" }, text("terminalOpen")),
        el("pre", { class: "guardian-check" }, `${fetchIt}\nL2_OPERATOR=${new URL("/l2", location.href).href} npm run desk -- open FOLDER`),
      );
    }
    const who = el("select", { id: "co-t-who" }, view.guardians.filter((g) => !g[done]).map((g) => el("option", { value: g.index }, `${g.index}. ${g.label}`)));
    const file = el("textarea", { id: "co-t-file", rows: "3", spellcheck: "false" });
    return el(
      "details",
      {},
      el("summary", {}, text("terminal")),
      el("p", { class: "field-hint" }, text("terminalNext")),
      el("pre", { class: "guardian-check" }, `${fetchIt}\nnpm run desk -- ${command} FOLDER`),
      el(
        "form",
        {
          class: "form-grid",
          onsubmit: (event) => {
            event.preventDefault();
            let given;
            try {
              given = JSON.parse(file.value);
              if (!given?.[path]) throw new Error("another file");
            } catch {
              state.said = { ok: false, text: text("terminalBad") };
              return paint();
            }
            act("POST", `/guardians/${who.value}/${path}`, { ceremony: view.ceremony, [path]: given[path] }, text("saved"));
          },
        },
        field("co-t-who", t("guardian.office.guardianName"), who),
        field("co-t-file", text("terminalFile"), file),
        el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "submit", disabled: state.busy }, t("officeVotes.desk.handIn", "Hand it in"))),
      ),
    );
  }

  function terminal() {
    if (state.view.stage !== "draft") return terminalStep();
    const name = el("input", { id: "co-t-name", type: "text", maxlength: "120" });
    const key = el("textarea", { id: "co-t-key", rows: "3", spellcheck: "false", placeholder: '{"address": "0x…", "receiver": "0x…", "signature": "0x…"}' });
    return el(
      "details",
      {},
      el("summary", {}, text("terminal")),
      el("p", { class: "field-hint" }, text("terminalHint")),
      el("pre", { class: "guardian-check" }, `npm run desk -- join ${state.view.room}`),
      el(
        "form",
        {
          class: "form-grid",
          onsubmit: (event) => {
            event.preventDefault();
            let given;
            try {
              given = JSON.parse(key.value);
            } catch {
              state.said = { ok: false, text: text("terminalBad") };
              return paint();
            }
            act("POST", "/guardians", { label: name.value.trim(), key: given }, text("saved"));
          },
        },
        field("co-t-name", t("guardian.office.guardianName"), name),
        field("co-t-key", text("terminalKey"), key),
        el("div", { class: "actions" }, el("button", { class: "btn btn-secondary", type: "submit", disabled: state.busy }, text("terminalAdd"))),
      ),
    );
  }

  function history() {
    const rows = (state.roster?.audit || []).slice(-15).reverse();
    if (!rows.length) return null;
    return el(
      "details",
      {},
      el("summary", {}, t("guardian.office.auditTitle")),
      el(
        "ul",
        { class: "meta-list" },
        rows.map((a) =>
          el("li", {}, el("span", { class: "lbl" }, when(Date.parse(a.at) / 1000)), el("span", {}, [a.action.replaceAll("_", " ") + (a.index ? ` ${a.index}` : ""), a.actor?.handle && `@${a.actor.handle}`, a.reason].filter(Boolean).join(" · "))),
        ),
      ),
    );
  }

  function paint() {
    const { view, said } = state;
    if (!view) return;
    const next = nextInOffice(view, election);
    const link = `/guardian/${encodeURIComponent(id)}`;
    host.replaceChildren(
      ...[
        el("h3", {}, text("title")),
        view.enabled ? null : el("p", { class: "notice notice-warn" }, text("notConnected")),
        strip(),
        el("p", { class: `notice ${{ urgent: "notice-error", action: "notice-warn" }[next.tone] || ""}`.trim(), role: "status", "data-next": next.tone }, next.text),
        view.tooLate ? el("p", { class: "notice notice-error", role: "alert", id: "civic-too-late" }, text("tooLate", { count: view.tooLate })) : null,
        next.action === "edit" ? el("div", { class: "actions" }, el("a", { class: "btn", href: `/office/votes/${encodeURIComponent(id)}/edit` }, t("officeVotes.desk.edit", "Change questions or dates"))) : null,
        said ? el("p", { class: `flash show ${said.ok ? "ok" : "err"}`, role: said.ok ? "status" : "alert" }, said.text) : null,
        view.stage === "draft" ? rules() : null,
        guardians(),
        view.stage === "draft" ? fixIt() : null,
        ["dealing", "signing", "creating"].includes(view.stage) ? signing() : null,
        ["scheduled", "voting"].includes(view.stage) ? roll() : null,
        OVER.has(view.stage) ? el("p", {}, el("a", { class: "btn", href: `/elections/${encodeURIComponent(id)}/results` }, text("toResult"))) : null,
        OVER.has(view.stage) ? null : deadlines(),
        terminal(),
        history(),
        el("p", { class: "field-hint" }, t("guardian.office.pageHint"), " ", el("a", { href: link }, link)),
        el("div", { class: "actions" }, button(t("guardian.btnRefresh"), () => load().then(paint))),
      ].filter(Boolean),
    );
  }

  const ready = load().then(paint, (err) => host.replaceChildren(el("p", { class: "notice notice-error", role: "alert" }, err.message)));
  // What others do shows up by itself, but not while somebody is typing here.
  const timer = setInterval(() => {
    if (!host.isConnected) return clearInterval(timer);
    if (state.busy || document.hidden || host.offsetParent === null || host.contains(document.activeElement)) return;
    const before = JSON.stringify(state.view);
    load().then(() => JSON.stringify(state.view) !== before && (paint(), onChange(state.view)), () => {});
  }, 10_000);
  return { ready, refresh: () => load().then(paint, () => {}), stop: () => clearInterval(timer) };
}
