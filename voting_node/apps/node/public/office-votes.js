/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * The office in plain words, for people who hold a vote and do not want to learn how it works:
 *   /office                  every vote that you run, the ones that need you first
 *   /office/new              a new vote or poll; /office/votes/<id>/edit changes one
 *   /office/votes/<id>       one vote from its guardians to its result
 * The site does the rest by itself (src/office.mjs). Every option there is stands in the back
 * office (back-office.html), which uses the same API.
 */

import { mountCivicOffice, nextInOffice } from "./civic-office.js";
import { regionTag, t } from "./i18n.js";
import { present } from "./nodes.js";

const HOUR = 3600;
const DAY = 24 * HOUR;
/** What one civic vote can ask: options over all its questions (packages/ballot/ceremony.js). */
const CIVIC_OPTIONS = 8;

const nowS = () => Date.now() / 1000;
const when = (s) => new Intl.DateTimeFormat(regionTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(Number(s) * 1000));
const toInput = (s) => {
  const d = new Date(Number(s) * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromInput = (v) => (v ? Math.floor(new Date(v).getTime() / 1000) : null);
const deskOf = (v) => `/office/votes/${encodeURIComponent(v.id)}`;

/* ------------------------------------------------------------- what comes next */

/** What a poll on this site waits for: { tone: urgent | action | wait | done, text, act? }. */
export function nextOfPoll(v, now = nowS()) {
  const say = (tone, text, act = null) => ({ tone, text, act });
  if (v.cancelled) return say("done", t("officeVotes.next.cancelled", "This vote was called off."));
  if (v.counted) return say("done", t("officeVotes.next.counted", "It is counted. Everybody can see the result."));
  if (now >= v.cutoffTime) {
    if (!v.rollFrozen) return say("urgent", t("officeVotes.next.nobodyCould", "The time to vote is over, but nobody was admitted, so nobody could vote. Change the dates to try again."), "edit");
    if (v.runsItself) return say("wait", t("officeVotes.next.counting", "Voting has ended. The site counts by itself {when}; until then somebody can object.", { when: when(v.countFrom) }));
    return say("action", t("officeVotes.next.countIt", "Voting has ended. Now it can be counted."), "count");
  }
  if (!v.rollFrozen && now >= v.startTime) {
    if (v.emptyAtStart || !v.runsItself || !v.onRoll) {
      return say(
        "urgent",
        v.onRoll
          ? t("officeVotes.next.openIt", "Voting should have started. Open it when everybody who may vote is admitted: from then on nobody can join.")
          : t("officeVotes.next.empty", "Voting should have started, but nobody is admitted yet. Choose a later start, or admit people and open the vote then."),
        v.onRoll ? "open" : "edit"
      );
    }
    return say("wait", t("officeVotes.next.opening", "Voting opens within a minute."));
  }
  if (!v.rollFrozen) {
    if (v.waiting) return say("action", t("civicOffice.next.review", { count: v.waiting, closes: when(v.startTime) }));
    if (!v.onRoll) return say("action", t("officeVotes.next.invite", "Nobody can vote yet. Send people the link below, or make a list of who may vote."));
    return say("wait", t("officeVotes.next.registering", "People register: {count} are admitted so far. Voting starts by itself {start}; then nobody can join any more.", { count: v.onRoll, start: when(v.startTime) }));
  }
  if (now < v.startTime) return say("wait", t("officeVotes.next.closed", "Registration is closed. Voting starts by itself {start}.", { start: when(v.startTime) }));
  return say("wait", t("officeVotes.next.voting", "People are voting. It ends by itself {end}.", { end: when(v.cutoffTime) }));
}

export function nextOf(v, now = nowS()) {
  const r = v.rollup;
  if (!r) return nextOfPoll(v, now);
  if (v.cancelled) return { tone: "done", text: t("officeVotes.next.cancelled", "This vote was called off.") };
  if (r.error) return { tone: "action", text: t("officeVotes.next.unknown", "It cannot be read where it stands: {reason}", { reason: r.error }) };
  if (r.version !== 2) return { tone: "action", text: t("officeVotes.next.older", "This vote is on the older contract. Its steps are in the back office, under Guardians and tally."), act: "older" };
  return nextInOffice(r, v, now);
}

const isOver = (v, next) => next.tone === "done" || v.archived;
const NOTICE = { urgent: "notice notice-error", action: "notice notice-warn", wait: "notice", done: "notice notice-ok" };
const kindOf = (v) => (v.kind === "vote" ? t("officeVotes.civic", "Civic vote") : t("officeVotes.poll", "Poll"));

function refusedPage(ctx, err) {
  const { h } = ctx;
  const signedIn = Boolean(ctx.me?.user);
  return h(
    "div",
    { class: "page-head" },
    h("h1", { text: t("officeVotes.title", "Votes and polls") }),
    h("p", { class: "lede", text: err.status === 403 || err.status === 401 ? t("officeVotes.forOfficers", "This page is for people who run votes on this site.") : err.message }),
    signedIn ? h("a", { class: "btn", href: "/me", "data-nav": "", text: t("officeVotes.toDesk", "To my page") }) : h("a", { class: "btn", href: `/signin?next=${encodeURIComponent(location.pathname)}`, text: t("officeVotes.signIn", "Sign in") })
  );
}

/* -------------------------------------------------------------------- the list */

export async function renderVotes(main, ctx) {
  const { h, api } = ctx;
  let data;
  try {
    data = await api("/api/office/votes");
  } catch (err) {
    main.replaceChildren(refusedPage(ctx, err));
    return;
  }
  const rows = data.votes.map((v) => ({ v, next: nextOf(v) }));
  const groups = [
    [t("officeVotes.needYou", "These need you"), rows.filter((r) => !isOver(r.v, r.next) && r.next.tone !== "wait")],
    [t("officeVotes.running", "These run by themselves"), rows.filter((r) => !isOver(r.v, r.next) && r.next.tone === "wait")],
  ];
  const over = rows.filter((r) => isOver(r.v, r.next));
  const item = ({ v, next }) =>
    h(
      "li",
      { class: "office-vote", "data-tone": next.tone },
      h("h3", {}, h("a", { href: deskOf(v), "data-nav": "", text: v.title })),
      h(
        "p",
        { class: "office-vote-meta" },
        h("span", { class: "office-kind", text: kindOf(v) }),
        ` ${t("officeVotes.fromTo", "{start} to {end}", { start: when(v.startTime), end: when(v.cutoffTime) })}`,
        data.about.bodies.length > 1 && v.body ? ` · ${v.body}` : ""
      ),
      h("p", { class: "office-vote-next", text: next.text })
    );
  const { me, hostConfig } = ctx;
  const more = [
    hostConfig?.pollsEnabled ? ["/admin#deployment", t("officeVotes.more.tokenPolls", "Polls among the holders of a token"), false] : null,
    ["/back-office", t("officeVotes.more.all", "Back office: every tool there is"), false],
    ["/admin", t("officeVotes.more.people", "Who may run votes, and for which body"), false],
    ["/office/pages", t("officeVotes.more.pages", "Pages with texts of your own"), true],
    ["/explorer", t("officeVotes.more.record", "The public record"), false],
    /^platform_/.test(me?.user?.role || "") ? ["/site-admin", t("officeVotes.more.site", "Site admin: look, texts, email, network"), false] : null,
  ];
  main.replaceChildren(
    ...present(
      h(
        "div",
        { class: "page-head office-head" },
        h("h1", { text: t("officeVotes.title", "Votes and polls") }),
        data.about.mayMake ? h("a", { class: "btn", href: "/office/new", "data-nav": "", id: "office-new", text: t("officeVotes.new", "New vote") }) : null
      ),
      rows.length
        ? null
        : h(
            "section",
            { class: "panel" },
            h("h2", { text: t("officeVotes.first", "Hold your first vote") }),
            h("p", {
              text: t("officeVotes.firstHow", "Say what you want to ask and when. The next page then leads you through the rest: who may vote, and who opens the result."),
            })
          ),
      ...groups.map(([title, list]) => (list.length ? h("section", { "aria-label": title }, h("h2", { text: title }), h("ul", { class: "office-votes" }, ...list.map(item))) : null)),
      over.length
        ? h("details", { class: "office-over", open: rows.length === over.length }, h("summary", { text: t("officeVotes.over", "Over: {count}", { count: over.length }) }), h("ul", { class: "office-votes" }, ...over.map(item)))
        : null,
      h(
        "nav",
        { class: "office-more", "aria-label": t("officeVotes.moreTitle", "More") },
        h("h2", { text: t("officeVotes.moreTitle", "More") }),
        h("ul", {}, ...more.filter(Boolean).map(([href, label, spa]) => h("li", {}, h("a", { href, "data-nav": spa ? "" : null, text: label }))))
      )
    )
  );
}

/* -------------------------------------------------------------------- the form */

const newOption = () => ({ label: "" });
const newQuestion = () => ({ prompt: "", type: "SINGLE_CHOICE", options: [newOption(), newOption()] });
const slug = (label, taken) => {
  const base = String(label).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "option";
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
};

/** What is missing or cannot be, as a list of sentences; empty when it is fine. */
export function problemsOf(f, about, now = nowS()) {
  const out = [];
  if (!f.title.trim()) out.push(t("officeVotes.form.noTitle", "Give the vote a name."));
  let total = 0;
  f.questions.forEach((q, i) => {
    const labels = q.options.map((o) => o.label.trim()).filter(Boolean);
    total += labels.length;
    const which = f.questions.length > 1 ? `${t("officeVotes.form.questionN", "Question {n}", { n: i + 1 })}: ` : "";
    if (f.questions.length > 1 && !q.prompt.trim()) out.push(which + t("officeVotes.form.noQuestion", "write what you ask."));
    if (labels.length < 2) out.push(which + t("officeVotes.form.twoAnswers", "at least two answers are needed."));
    if (new Set(labels.map((l) => l.toLowerCase())).size < labels.length) out.push(which + t("officeVotes.form.sameAnswer", "two answers are the same."));
  });
  if (f.kind === "vote" && total > CIVIC_OPTIONS) out.push(t("officeVotes.form.tooMany", "A civic vote has at most {max} answers over all its questions; these are {count}. Hold a poll instead, or two votes.", { max: CIVIC_OPTIONS, count: total }));
  if (!f.start || !f.end) out.push(t("officeVotes.form.noTimes", "Say when voting starts and ends."));
  else if (f.end <= f.start) out.push(t("officeVotes.form.endFirst", "Voting has to end after it starts."));
  else if (f.start - (f.kind === "vote" ? about.rollLead : 0) <= now) {
    out.push(
      f.kind === "vote"
        ? t("officeVotes.form.startCivic", "Start later: registration closes {minutes} minutes before voting starts, and before that the guardians have to sign.", { minutes: Math.ceil(about.rollLead / 60) })
        : t("officeVotes.form.startPoll", "Start later: people have to register before voting starts.")
    );
  }
  return out;
}

/** The questions as the server wants them. What the short form does not show stays as it was. */
export function questionsOf(f) {
  const taken = new Set(f.questions.map((q) => q.id).filter(Boolean));
  return f.questions.map((q) => {
    const options = q.options.filter((o) => o.label.trim());
    const ids = new Set(options.map((o) => o.id).filter(Boolean));
    return {
      ...q,
      id: q.id || slug(q.prompt || f.title, taken),
      prompt: q.prompt.trim() || f.title.trim(),
      type: q.type,
      ...(q.type === "MULTI_CHOICE" ? { maxSelections: Math.max(2, Math.min(options.length, Number(q.maxSelections) || options.length)) } : {}),
      options: options.map((o) => ({ ...o, id: o.id || slug(o.label, ids), label: o.label.trim() })),
    };
  });
}

export async function renderVoteForm(main, ctx, id = null) {
  const { h, api, navigate, announce } = ctx;
  let about;
  let old = null;
  try {
    ({ about } = await api("/api/office/votes"));
    if (id) old = await api(`/api/elections/${encodeURIComponent(id)}`);
    old = old?.election ?? old;
  } catch (err) {
    main.replaceChildren(refusedPage(ctx, err));
    return;
  }
  const soon = Math.ceil((nowS() + (about.practice ? HOUR / 2 : DAY)) / 600) * 600;
  const f = old
    ? { title: old.title, kind: Number(old.electionType) === 1 ? "vote" : "poll", questions: structuredClone(old.questions), start: Number(old.startTime), end: Number(old.cutoffTime), body: old.jurisdictionId }
    : { title: "", kind: about.civicVotes ? "vote" : "poll", questions: [newQuestion()], start: soon, end: soon + (about.practice ? HOUR : 7 * DAY), body: about.bodies[0]?.id || "" };
  const root = h("div", { class: "office-form" });
  main.replaceChildren(root);
  let problems = [];
  let busy = false;

  const field = (id_, label, input, hint) => h("div", { class: "field" }, h("label", { class: "field-label", for: id_, text: label }), input, hint ? h("span", { class: "field-hint", id: `${id_}-hint`, text: hint }) : null);

  function kindStep() {
    const card = (kind, title, body, { off = "", note = off } = {}) =>
      h(
        "label",
        { class: `choice choice-card${f.kind === kind ? " is-selected" : ""}`, for: `ov-kind-${kind}` },
        h("input", {
          type: "radio",
          name: "kind",
          id: `ov-kind-${kind}`,
          checked: f.kind === kind,
          disabled: Boolean(old) || Boolean(off),
          onChange: () => {
            f.kind = kind;
            paint();
          },
        }),
        h("span", {}, h("strong", { text: title }), h("span", { class: "field-hint", text: body }), note ? h("span", { class: "field-hint", text: note }) : null)
      );
    return h(
      "fieldset",
      { class: "choice-list" },
      h("legend", { class: "field-label", text: t("officeVotes.form.kind", "How is it counted?") }),
      card(
        "vote",
        t("officeVotes.civic", "Civic vote"),
        t("officeVotes.form.civicWhat", "For decisions that matter. Nobody ever sees a single ballot, not even you: at least two guardians that you choose open only the total. Ethereum checks the count. It needs five voters or more."),
        about.civicVotes
          ? { note: about.practice ? t("officeVotes.form.practice", "This site counts on a practice chain now: good for trying it out, not for a vote that matters.") : "" }
          : { off: t("officeVotes.form.civicOff", "Not set up on this site yet: Site admin, Civic votes: network.") }
      ),
      card("poll", t("officeVotes.poll", "Poll"), t("officeVotes.form.pollWhat", "Quick, and counted on this server. Votes are closed and without names, but whoever runs the server holds the key. People can choose several answers, or put them in order."))
    );
  }

  function optionRow(q, qi, o, i) {
    const id_ = `ov-q${qi}-o${i}`;
    const about_ = h("textarea", { id: `${id_}-about`, rows: "3", maxlength: "4000", onInput: (e) => (o.body = e.target.value) });
    about_.value = o.body || "";
    const link = h("input", { id: `${id_}-link`, type: "url", placeholder: "https://…", value: o.links?.[0]?.url || "", onInput: (e) => (o.links = e.target.value.trim() ? [{ label: o.links?.[0]?.label || o.label || e.target.value.trim(), url: e.target.value.trim() }, ...(o.links || []).slice(1)] : (o.links || []).slice(1)) });
    return h(
      "li",
      { class: "office-answer" },
      h("input", { id: id_, type: "text", maxlength: "200", value: o.label, "aria-label": t("officeVotes.form.answerN", "Answer {n}", { n: i + 1 }), placeholder: t("officeVotes.form.answerN", "Answer {n}", { n: i + 1 }), onInput: (e) => (o.label = e.target.value) }),
      h("button", {
        type: "button",
        class: "btn btn-secondary btn-inline",
        disabled: q.options.length <= 2,
        "aria-label": t("officeVotes.form.removeAnswer", "Remove answer {n}", { n: i + 1 }),
        text: t("officeVotes.form.remove", "Remove"),
        onClick: () => {
          q.options.splice(i, 1);
          paint();
        },
      }),
      h(
        "details",
        { open: Boolean(o.body || o.links?.length) },
        h("summary", { text: t("officeVotes.form.moreAbout", "More about this answer") }),
        field(`${id_}-about`, t("officeVotes.form.aboutText", "What voters can read about it"), about_),
        field(`${id_}-link`, t("officeVotes.form.aboutLink", "A page with more"), link)
      )
    );
  }

  function question(q, i) {
    const many = f.questions.length > 1;
    const types = [
      ["SINGLE_CHOICE", t("officeVotes.form.one", "One answer")],
      ["MULTI_CHOICE", t("officeVotes.form.several", "Several answers")],
      ["RANKED", t("officeVotes.form.ranked", "All in order: first choice, second choice, …")],
    ];
    const type = h(
      "select",
      {
        id: `ov-q${i}-type`,
        onChange: (e) => {
          q.type = e.target.value;
          paint();
        },
      },
      ...types.map(([value, label]) => h("option", { value, selected: value === q.type, text: label }))
    );
    return h(
      "fieldset",
      { class: "office-question" },
      h("legend", { class: "field-label", text: many ? t("officeVotes.form.questionN", "Question {n}", { n: i + 1 }) : t("officeVotes.form.question", "The question") }),
      field(`ov-q${i}`, t("officeVotes.form.ask", "What do you ask?"), h("input", { id: `ov-q${i}`, type: "text", maxlength: "300", value: q.prompt, onInput: (e) => (q.prompt = e.target.value) }), many ? null : t("officeVotes.form.askHint", "Leave it empty when the name of the vote says it already.")),
      f.kind === "poll" ? field(`ov-q${i}-type`, t("officeVotes.form.how", "People choose"), type) : null,
      f.kind === "poll" && q.type === "MULTI_CHOICE"
        ? field(`ov-q${i}-max`, t("officeVotes.form.atMost", "At most so many answers"), h("input", { id: `ov-q${i}-max`, type: "number", min: "2", max: String(Math.max(2, q.options.length)), value: String(q.maxSelections || q.options.length), onInput: (e) => (q.maxSelections = Number(e.target.value)) }))
        : null,
      h("ol", { class: "office-answers" }, ...q.options.map((o, j) => optionRow(q, i, o, j))),
      h(
        "div",
        { class: "actions" },
        h("button", {
          type: "button",
          class: "btn btn-secondary",
          text: t("officeVotes.form.addAnswer", "Add an answer"),
          onClick: () => {
            q.options.push(newOption());
            paint(`ov-q${i}-o${q.options.length - 1}`);
          },
        }),
        q.options.every((o) => !o.label.trim())
          ? h("button", {
              type: "button",
              class: "btn btn-secondary",
              text: t("officeVotes.form.yesNo", "Yes or no"),
              onClick: () => {
                q.options = [{ id: "yes", label: t("officeVotes.form.yes", "Yes") }, { id: "no", label: t("officeVotes.form.no", "No") }];
                paint();
              },
            })
          : null,
        many
          ? h("button", {
              type: "button",
              class: "btn btn-secondary",
              text: t("officeVotes.form.removeQuestion", "Remove this question"),
              onClick: () => {
                f.questions.splice(i, 1);
                paint();
              },
            })
          : null
      )
    );
  }

  function times() {
    const start = h("input", { id: "ov-start", type: "datetime-local", required: true, value: f.start ? toInput(f.start) : "", onChange: (e) => (f.start = fromInput(e.target.value)) });
    const end = h("input", { id: "ov-end", type: "datetime-local", required: true, value: f.end ? toInput(f.end) : "", onChange: (e) => (f.end = fromInput(e.target.value)) });
    const lead = Math.ceil(about.rollLead / 60);
    return h(
      "fieldset",
      { class: "office-times" },
      h("legend", { class: "field-label", text: t("officeVotes.form.when", "When can people vote?") }),
      h(
        "div",
        { class: "grid-2" },
        field("ov-start", t("officeVotes.form.start", "From"), start, f.kind === "vote" ? t("officeVotes.form.startHintCivic", "People register until {minutes} minutes before. The guardians must have signed by then as well; leave them time.", { minutes: lead }) : t("officeVotes.form.startHintPoll", "People register until then.")),
        field("ov-end", t("officeVotes.form.end", "Until"), end, t("officeVotes.form.zone", "Times are in your own time zone: {zone}.", { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }))
      )
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    problems = problemsOf(f, about);
    if (problems.length) {
      paint("ov-problems");
      return;
    }
    busy = true;
    paint();
    const body = { title: f.title.trim(), questions: questionsOf(f), startTime: f.start, cutoffTime: f.end, ballotMethod: "plurality" };
    try {
      if (old) await api(`/api/elections/${encodeURIComponent(old.id)}`, { method: "PATCH", body });
      const made = old || (await api("/api/elections", { method: "POST", body: { ...body, electionType: f.kind, ...(f.body ? { jurisdictionId: f.body } : {}) } }));
      navigate(`/office/votes/${encodeURIComponent(made.id)}`);
    } catch (err) {
      busy = false;
      problems = [err.message];
      paint("ov-problems");
    }
  }

  function paint(focus = null) {
    root.replaceChildren(
      ...present(
        h("p", {}, h("a", { href: old ? deskOf(old) : "/office", "data-nav": "", text: old ? t("officeVotes.form.back", "Back to the vote") : t("officeVotes.all", "All votes") })),
        h("div", { class: "page-head" }, h("h1", { text: old ? t("officeVotes.form.editTitle", "Change this vote") : t("officeVotes.new", "New vote") })),
        problems.length
          ? h("div", { class: "notice notice-error", role: "alert", id: "ov-problems", tabindex: "-1" }, h("ul", {}, ...problems.map((p) => h("li", { text: p }))))
          : null,
        h(
          "form",
          { class: "panel stack", onSubmit: submit, novalidate: true },
          old ? null : kindStep(),
          field("ov-title", t("officeVotes.form.title", "Name of the vote"), h("input", { id: "ov-title", type: "text", maxlength: "200", required: true, value: f.title, onInput: (e) => (f.title = e.target.value) }), t("officeVotes.form.titleHint", "For example: Mayor of Elmwood, or Budget for 2027.")),
          ...f.questions.map(question),
          f.questions.length < 4
            ? h(
                "div",
                { class: "actions" },
                h("button", {
                  type: "button",
                  class: "btn btn-secondary",
                  text: t("officeVotes.form.addQuestion", "Ask another question in the same vote"),
                  onClick: () => {
                    f.questions.push(newQuestion());
                    paint(`ov-q${f.questions.length - 1}`);
                  },
                })
              )
            : null,
          times(),
          !old && about.bodies.length > 1
            ? field(
                "ov-body",
                t("officeVotes.form.body", "Whose vote is it?"),
                h("select", { id: "ov-body", onChange: (e) => (f.body = e.target.value) }, ...about.bodies.map((b) => h("option", { value: b.id, selected: b.id === f.body, text: b.name })))
              )
            : null,
          h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: busy, text: busy ? t("officeVotes.form.saving", "Saving…") : old ? t("officeVotes.form.save", "Save") : t("officeVotes.form.make", "Make this vote") })),
          h("p", { class: "field-hint" }, t("officeVotes.form.notYet", "Nothing starts yet, and you can change all of it until people vote or guardians sign."), " ", old ? null : h("a", { href: "/back-office#clerk", text: t("officeVotes.form.expert", "The form with every option there is") }))
        )
      )
    );
    if (focus) {
      const node = document.getElementById(focus);
      node?.focus();
      if (focus === "ov-problems") announce?.(problems.join(" "));
    }
  }
  paint();
}

/* ------------------------------------------------------------- the page of a vote */

export async function renderVoteDesk(main, ctx, id) {
  const { h, api, announce, navigate } = ctx;
  const base = `/api/elections/${encodeURIComponent(id)}`;
  const state = { v: null, about: null, requests: [], said: null, busy: false, list: "", preview: null };
  const root = h("div", { class: "office-desk" });
  const civicHost = h("section", { class: "panel office-civic" });
  let civic = null;

  async function load() {
    const { vote, about } = await api(`/api/office/votes/${encodeURIComponent(id)}`);
    const requests = vote.may.people && vote.waiting ? (await api(`${base}/registration-requests?status=pending`)).requests : [];
    Object.assign(state, { v: vote, about, requests });
  }
  async function act(run, done) {
    if (state.busy) return;
    state.busy = true;
    state.said = null;
    paint();
    try {
      const out = await run();
      state.said = { ok: true, text: typeof done === "function" ? done(out) : done };
    } catch (err) {
      state.said = { ok: false, text: err.message };
    }
    // The panel of a civic vote as well, so that the page does not say two things at once.
    await Promise.all([load(), civic?.refresh()]).catch((err) => (state.said = { ok: false, text: err.message }));
    state.busy = false;
    paint();
    announce?.(state.said.text);
  }
  const post = (path, body = {}) => api(base + path, { method: "POST", body });
  const button = (label, onClick, kind = "btn btn-secondary") => h("button", { type: "button", class: kind, disabled: state.busy, onClick, text: label });

  function share() {
    const { v } = state;
    const link = `${location.origin}/e/${v.shortCode}`;
    const box = h("input", { id: "od-link", type: "text", readonly: true, value: link, onFocus: (e) => e.target.select() });
    return h(
      "section",
      { class: "panel", "aria-labelledby": "od-share-h" },
      h("h2", { id: "od-share-h", text: t("officeVotes.desk.share", "Tell people") }),
      h("p", { text: t("officeVotes.desk.shareWhat", "With this link people read what the vote is about, register, and vote when it is open.") }),
      h("div", { class: "office-link" }, h("label", { class: "visually-hidden", for: "od-link", text: t("officeVotes.desk.link", "Link to the vote") }), box, button(t("officeVotes.desk.copy", "Copy"), () => navigator.clipboard.writeText(link).then(() => ((state.said = { ok: true, text: t("officeVotes.desk.copied", "The link is copied.") }), paint()), () => box.select())), h("a", { class: "btn btn-secondary", href: `/elections/${encodeURIComponent(v.id)}`, "data-nav": "", text: t("officeVotes.desk.see", "See it as a voter") }))
    );
  }

  function people() {
    const { v, requests, about } = state;
    const open = !v.rollFrozen && !v.cancelled && nowS() < v.rollClosesAt && !(v.rollup?.version === 2 && v.rollup.roll?.closed);
    const decide = (r, how) => act(() => post(`/registration-requests/${r.id}/${how}`), how === "approve" ? t("officeVotes.desk.admitted", "Admitted. They get a message.") : t("officeVotes.desk.declined", "Declined. They get a message."));
    const papers = (r) => (r.credentials?.length ? t("officeVotes.desk.papers", "Papers shown: {list}", { list: r.credentials.map((c) => [c.kind || c.type, c.issuer].filter(Boolean).join(" ")).join(", ") }) : t("officeVotes.desk.noPapers", "No papers shown"));
    return h(
      "section",
      { class: "panel", "aria-labelledby": "od-people-h" },
      h("h2", { id: "od-people-h", text: t("officeVotes.desk.people", "Who may vote") }),
      h("p", { text: open ? t("officeVotes.desk.count", "Admitted: {count}. Waiting for you: {waiting}. Registration closes {closes}.", { count: v.onRoll, waiting: v.waiting, closes: when(v.rollClosesAt) }) : t("officeVotes.desk.countClosed", "Admitted: {count}. Registration is closed.", { count: v.onRoll }) }),
      open && requests.length
        ? h(
            "div",
            {},
            h("p", { class: "field-hint", text: t("officeVotes.desk.oneEach", "Make sure that everybody is who they say they are and is here only once: that is the one thing no computer can check for you.") }),
            requests.length > 1
              ? button(
                  t("officeVotes.desk.admitAll", "Admit all {count}", { count: requests.length }),
                  () => window.confirm(t("officeVotes.desk.admitAllSure", "Admit all {count} people on this list?", { count: requests.length })) && act(() => post("/roll/bulk", { action: "approve", requestIds: requests.map((r) => r.id), dryRun: false }), (out) => t("officeVotes.desk.admittedAll", "Admitted: {count}.", { count: out.done })),
                  "btn"
                )
              : null,
            h(
              "ul",
              { class: "office-people" },
              ...requests.map((r) =>
                h(
                  "li",
                  {},
                  h("span", {}, h("strong", { text: r.handle || "—" }), h("span", { class: "field-hint", text: `${when(Date.parse(r.requestedAt) / 1000)} · ${papers(r)}${r.note ? ` · ${r.note}` : ""}` })),
                  h("span", { class: "actions" }, button(t("officeVotes.desk.admit", "Admit"), () => decide(r, "approve"), "btn btn-inline"), button(t("officeVotes.desk.decline", "Decline"), () => decide(r, "deny"), "btn btn-secondary btn-inline"))
                )
              )
            )
          )
        : null,
      open ? listOfPeople(about) : null
    );
  }

  function listOfPeople(about) {
    const { v } = state;
    const area = h("textarea", { id: "od-list", rows: "5", spellcheck: "false", placeholder: "voter@example.org\nA-1029-77", onInput: (e) => ((state.list = e.target.value), (state.preview = null)) });
    area.value = state.list;
    const send = (dryRun) => post("/roll/eligibility-list", { list: state.list, dryRun, replace: false });
    return h(
      "details",
      { id: "od-list-box", open: Boolean(state.list) },
      h("summary", { text: v.list.total ? t("officeVotes.desk.listHas", "Your list of who may vote: {count}", { count: v.list.total }) : t("officeVotes.desk.list", "Have a list of who may vote?") }),
      h("p", { text: t("officeVotes.desk.listWhat", "Put one email address or member number on each line. Whoever is on the list and registers is admitted at once, without you. Nobody else sees the list.") }),
      h("div", { class: "field" }, h("label", { class: "field-label", for: "od-list", text: t("officeVotes.desk.listLabel", "Email addresses or member numbers") }), area),
      h(
        "div",
        { class: "actions" },
        button(t("officeVotes.desk.listSave", "Add to the list"), () =>
          state.list.trim() &&
          act(
            async () => {
              const { preview } = await send(true);
              if (preview.invalidCount && !window.confirm(t("officeVotes.desk.listBad", "{count} lines are neither an email address nor a member number and will be left out. Add the others?", { count: preview.invalidCount }))) throw new Error(t("officeVotes.desk.listNot", "Nothing was added."));
              const out = await send(false);
              state.list = "";
              return out;
            },
            (out) => t("officeVotes.desk.listSaved", "Added: {added}. On the list now: {total}. Admitted at once: {approved}.", { added: out.added, total: out.total, approved: out.approved })
          )
        ),
        about.mail && v.list.emails > v.list.invited
          ? button(t("officeVotes.desk.inviteAll", "Send the link to {count} by email", { count: v.list.emails - v.list.invited }), () => window.confirm(t("officeVotes.desk.inviteSure", "Send one email to each of {count} addresses now?", { count: v.list.emails - v.list.invited })) && act(() => post("/roll/eligibility-list/invite"), (out) => t("officeVotes.desk.invited", "Sent: {sent}. Not sent: {failed}.", { sent: out.sent, failed: out.failed.length })))
          : null
      ),
      about.mail ? null : h("p", { class: "field-hint", text: t("officeVotes.desk.noMail", "This site cannot send email yet, so send people the link yourself.") })
    );
  }

  function changes() {
    const { v } = state;
    const locked = v.rollFrozen || v.counted || v.cancelled || Boolean(v.rollup?.fixed);
    const over = v.counted || v.cancelled || nowS() >= v.cutoffTime;
    const buttons = [
      locked ? null : h("a", { class: "btn btn-secondary", href: `${deskOf(v)}/edit`, "data-nav": "", text: t("officeVotes.desk.edit", "Change questions or dates") }),
      // On Ethereum nobody can stop a vote any more once it has started.
      over || (v.rollup?.published && (v.rollup.version !== 2 || nowS() >= v.startTime))
        ? null
        : button(
            t("officeVotes.desk.cancel", "Call this vote off"),
            () => {
              const reason = window.prompt(t("officeVotes.desk.cancelWhy", "Everybody who has registered gets a message, and it cannot be taken back. Why is it called off? Everybody can read this:"));
              if (reason?.trim()) act(() => post("/cancel", { reason: reason.trim() }), t("officeVotes.next.cancelled", "This vote was called off."));
            },
            "btn btn-danger"
          ),
      over ? (v.archived ? button(t("officeVotes.desk.unarchive", "Show it in the public list again"), () => act(() => post("/unarchive"), t("officeVotes.desk.shown", "It is in the public list again."))) : button(t("officeVotes.desk.archive", "Take it out of the public list"), () => act(() => post("/archive"), t("officeVotes.desk.archived", "It is not in the public list any more. Its page and its result stay.")))) : null,
      !v.onRoll && !v.waiting && !v.rollup?.published && !v.rollFrozen && !v.counted
        ? button(t("officeVotes.desk.delete", "Delete it"), () => {
            if (!window.confirm(t("officeVotes.desk.deleteSure", "Delete “{title}”? Nobody has registered yet, so nothing is lost but this draft.", { title: v.title }))) return;
            act(async () => {
              await api(base, { method: "DELETE", body: { confirmTitle: v.title } });
              navigate("/office");
            }, t("officeVotes.desk.deleted", "Deleted."));
          })
        : null,
    ].filter(Boolean);
    return v.may.change && buttons.length ? h("section", { class: "panel", "aria-labelledby": "od-change-h" }, h("h2", { id: "od-change-h", text: t("officeVotes.desk.change", "Change or stop") }), h("div", { class: "actions" }, ...buttons)) : null;
  }

  function paint() {
    const { v, said } = state;
    const next = nextOf(v);
    const doIt = {
      edit: () => h("a", { class: "btn", href: `${deskOf(v)}/edit`, "data-nav": "", text: t("officeVotes.desk.dates", "Change the dates") }),
      open: () => button(t("officeVotes.desk.openNow", "Open the vote now"), () => window.confirm(t("officeVotes.desk.openSure", "Open the vote for {count} people? After that nobody else can join.", { count: v.onRoll })) && act(() => post("/freeze"), t("officeVotes.desk.opened", "The vote is open.")), "btn"),
      count: () => button(t("officeVotes.desk.countNow", "Count it now"), () => act(() => post("/tally"), t("officeVotes.next.counted", "It is counted. Everybody can see the result.")), "btn"),
      older: () => h("a", { class: "btn", href: "/back-office#tally", text: t("officeVotes.desk.toOlder", "Open the back office") }),
    }[next.act];
    const v2 = v.rollup?.version === 2;
    // The panel of a civic vote says itself where it is; two such sentences would be one too many.
    if (v2 && !civic) civic = mountCivicOffice(civicHost, { request: api, id: v.id, election: v, onChange: (view) => view?.stage !== state.v.rollup?.stage && refresh() });
    const typing = root.contains(document.activeElement) ? document.activeElement.id : "";
    const folded = root.querySelector("#od-list-box")?.open;
    root.replaceChildren(
      ...present(
        h("p", {}, h("a", { href: "/office", "data-nav": "", text: t("officeVotes.all", "All votes") })),
        h(
          "div",
          { class: "page-head" },
          h("h1", { text: v.title }),
          h("p", { class: "office-vote-meta" }, h("span", { class: "office-kind", text: kindOf(v) }), ` ${t("officeVotes.fromTo", "{start} to {end}", { start: when(v.startTime), end: when(v.cutoffTime) })}`),
          v2 && v.practice ? h("p", { class: "field-hint", text: t("officeVotes.form.practice", "This site counts on a practice chain now: good for trying it out, not for a vote that matters.") }) : null
        ),
        said && said.text !== next.text ? h("p", { class: `notice ${said.ok ? "notice-ok" : "notice-error"}`, role: said.ok ? "status" : "alert", text: said.text }) : null,
        v2 && !v.cancelled ? null : h("div", { class: NOTICE[next.tone], id: "od-next" }, h("p", { text: next.text }), doIt && v.may.change ? h("div", { class: "actions" }, doIt()) : null),
        v2 && !v.cancelled ? civicHost : null,
        v.counted ? h("p", {}, h("a", { class: "btn", href: `/elections/${encodeURIComponent(v.id)}/results`, "data-nav": "", text: t("civicOffice.toResult") })) : null,
        v.cancelled || v.counted || nowS() >= v.cutoffTime ? null : share(),
        v.may.people && !v.cancelled && !v.counted ? people() : null,
        changes()
      )
    );
    if (folded != null && root.querySelector("#od-list-box")) root.querySelector("#od-list-box").open ||= folded;
    if (typing) document.getElementById(typing)?.focus();
  }
  const refresh = () => load().then(paint, () => {});

  try {
    await load();
  } catch (err) {
    main.replaceChildren(refusedPage(ctx, err));
    return;
  }
  main.replaceChildren(root);
  paint();
  // What voters and guardians do shows up by itself, but not while somebody is writing here.
  const timer = setInterval(() => {
    if (!root.isConnected) {
      civic?.stop();
      clearInterval(timer);
      return;
    }
    if (state.busy || document.hidden || root.contains(document.activeElement)) return;
    const before = JSON.stringify([state.v, state.requests]);
    load().then(() => JSON.stringify([state.v, state.requests]) !== before && paint(), () => {});
  }, 10_000);
}
