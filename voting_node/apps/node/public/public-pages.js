/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Demo home (voting flow only), legacy about/FAQ pages and sign-in (SPA).
 */

import { brandName } from "./brand.js";
import { civicContestCard } from "./contests.js";
import { electionTypeLabel, resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { parts, t } from "./i18n.js";
import {
  COMMUNITY_URL,
  MAIN_SITE_URL,
  audienceOf,
  postLoginPath,
  safeNextPath,
  signInHref,
} from "./audience.js";
import { renderBlocks } from "./cms.js";
import { FAQ_ENTRIES, faqAnswerText } from "./faq.js";
import { mountSignInPanel } from "./signin.js";

const demoNote = () =>
  t("home.care.demoNote", "This is a demonstration of {brand}. Its votes are for trying the software out: they are counted on a test network, the contract behind it has not been audited yet, and what is here can be deleted at any time. Do not use it for a vote that matters.");

export function mount(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

function paragraphs(h, texts) {
  return (Array.isArray(texts) ? texts : [texts]).filter(Boolean).map((text) => h("p", { text }));
}

export function ctaRow(h, audience) {
  if (audience === "public") {
    return h(
      "div",
      { class: "cta-row" },
      h("a", { class: "btn", href: "/register", "data-nav": "", text: t("chrome.navRegister") }),
      h("a", { class: "btn btn-secondary", href: "/signin", "data-nav": "", text: t("signin.signIn") }),
      h("a", { class: "btn btn-secondary", href: "/receipt", "data-nav": "", text: t("home.checkReceipt", "Check a receipt") }),
      h("a", { class: "btn btn-secondary", href: "/outcomes", "data-nav": "", text: t("home.seeTally", "See the results") })
    );
  }
  return h(
    "div",
    { class: "cta-row" },
    h("a", { class: "btn", href: "/me", "data-nav": "", text: t("chrome.navDesk") }),
    audience === "officer"
      ? h("a", { class: "btn btn-secondary", href: "/office", "data-nav": "", text: t("home.adminHub", "Votes and polls") })
      : null
  );
}

/** Decorative tinted icon tile for dashboard cards (styles.css .card-icon). */
function cardIcon(h, icon) {
  return h("span", { class: `card-icon card-icon-${icon}`, "aria-hidden": "true" });
}

export function demoBanner(h) {
  return h(
    "div",
    { class: "notice notice-warn", role: "note" },
    h("p", { text: demoNote() })
  );
}

/**
 * Home opening. Every installation is somebody's own site; the demo opening is only for a demo
 * (IS_DEMO=1) without an address.
 */
export function homeIntro({
  namedHost = false,
  replace = false,
  overlayTitle = "",
  siteTitle = "",
  brand = "ZK-Voting",
} = {}) {
  if (replace) {
    return { kicker: null, heading: overlayTitle || brand, lede: null, demoNote: false };
  }
  if (namedHost) {
    return {
      kicker: null,
      heading: siteTitle || brand,
      lede: t("home.lede", "Register, vote in secret, and check the result."),
      demoNote: false,
    };
  }
  return {
    kicker: t("home.demoKicker", "Voting demo"),
    heading: t("home.demoHeading", "Try a {brand} vote", { brand }),
    lede:
      t("home.demoLede", "See how it works: members of a group get on the roll, vote in secret, and check the result."),
    demoNote: true,
  };
}

export function publicCalendar(h, ctx, elections, source) {
  const { formatTime, electionStateInfo } = ctx;
  if (!elections.length) {
    return h("div", { class: "notice notice-warn" }, h("p", { text: source === "unavailable" ? t("elections.notLoaded", "The list of votes could not be loaded.") : t("elections.none", "There are no votes here yet.") }));
  }
  return h(
    "div",
    { class: "contest-grid", role: "list" },
    source === "sample"
      ? h(
          "p",
          {
            class: "field-hint",
            style: { gridColumn: "1 / -1" },
            text: t("home.sampleCalendar", "These votes are made up: this demo has none of its own right now."),
          }
        )
      : null,
    ...elections.map((election) => {
      const st = electionStateInfo(election.state, election.cancelled);
      return civicContestCard(h, election, {
        formatTime,
        state: st,
        typeLabel: electionTypeLabel(election),
        href: `/elections/${encodeURIComponent(election.id)}/info`,
        sealedText: resultsAreSealed(election) ? sealedUntilLabel(election, formatTime) : "",
        foot: Number(election.state) === 2 ? t("elections.openToOneVote", "Open · one person, one vote") : st.label,
        actions: [
          h("a", {
            class: "btn btn-secondary",
            href: `/elections/${encodeURIComponent(election.id)}/info`,
            "data-nav": "",
            text: t("elections.info", "Info"),
          }),
          h("a", {
            class: election.state >= 4 ? "btn" : "btn btn-secondary",
            href: `/elections/${encodeURIComponent(election.id)}/results`,
            "data-nav": "",
            text: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? t("vote.results") : t("results.resultsStatus"),
          }),
          election.state <= 2
            ? h("a", {
                class: "btn btn-secondary",
                href: `/register?election=${encodeURIComponent(election.id)}`,
                "data-nav": "",
                text: t("chrome.navRegister"),
              })
            : null,
        ],
      });
    })
  );
}

/**
 * Demo home: the voting flow only. What ZK Voting is and why it matters
 * lives on the main site (MAIN_SITE_URL); discussion on the community forum.
 */
export function votingSteps(h, ctx) {
  const steps = [
    {
      n: "1",
      icon: "register",
      accent: "yellow",
      title: t("home.steps.join", "Get on the roll"),
      text: t("home.care.join", "Register for a vote with your passkey. The roll holds a number that your device makes, never your name, your address or a document."),
      href: "/register",
      cta: t("chrome.navRegister"),
    },
    {
      n: "2",
      icon: "signin",
      accent: "orange",
      title: t("signin.heading"),
      text: t("home.steps.signInText", "Come back with the same passkey. Your page shows what you can vote on."),
      href: "/signin",
      cta: t("signin.signIn"),
    },
    {
      n: "3",
      icon: "ballot",
      accent: "green",
      title: t("home.steps.cast", "Vote in secret"),
      text: t("home.care.cast", "Your device closes the ballot and proves that it is a valid one. It goes without your name, so nobody can tell that it is yours."),
      href: ctx.pollsEnabled ? "/polls" : "/elections",
      cta: ctx.pollsEnabled ? t("home.openPolls", "Open votes") : t("chrome.navElections"),
    },
    {
      n: "4",
      icon: "receipt",
      accent: "purple",
      title: t("home.steps.receipt", "Check your receipt"),
      text: t("home.care.receipt", "Your receipt shows that your ballot counts. It never shows how you voted."),
      href: "/receipt",
      cta: t("home.checkReceipt", "Check a receipt"),
    },
    {
      n: "5",
      icon: "tally",
      accent: "red",
      title: t("home.steps.tally", "See the result"),
      text: t("home.care.tally", "When a civic vote has ended, its guardians open only the total, and Ethereum checks it. Everybody can check it again."),
      href: "/outcomes",
      cta: t("chrome.navResults"),
    },
  ];
  return h(
    "ol",
    { class: "how-grid demo-steps" },
    ...steps.map((step) =>
      h(
        "li",
        { class: `dash-card accent-${step.accent}` },
        cardIcon(h, step.icon),
        h("h3", { text: `${step.n}. ${step.title}` }),
        h("p", { text: step.text }),
        h(
          "div",
          { class: "card-stats" },
          h("span", { class: "card-stat" }, parts(t("home.steps.stepOf", "Step {n} of {total}", { total: steps.length }), { n: h("strong", { text: step.n }) })),
          h("a", { class: "btn btn-secondary", href: step.href, "data-nav": "", text: step.cta })
        )
      )
    )
  );
}

/** Shared state of the built-in home: CMS overlay, intro copy, open count. */
export function homeState(ctx, bundle) {
  const { elections } = bundle;
  const overlay = bundle.cms?.overlays?.home;
  const siteTitle = bundle.cms?.site?.title;
  const openCount = elections.filter((e) => e.state === 2).length;
  const replace = Boolean(overlay?.replaceBuiltin && overlay.blocks?.length);
  const intro = homeIntro({
    namedHost: Boolean(ctx.namedHost),
    replace,
    overlayTitle: overlay?.title,
    siteTitle,
    brand: brandName(),
  });
  return { overlay, siteTitle, openCount, replace, intro };
}

/** Kicker, h1 and lede of the home opening. `override` comes from a landing "intro" section. */
export function introNodes(h, intro, override = {}) {
  const kicker = override.kicker || intro.kicker;
  const lede = override.lede || intro.lede;
  return [
    kicker ? h("p", { class: "kicker", text: kicker }) : null,
    h("h1", { text: override.heading || intro.heading }),
    lede ? h("p", { class: "lede", text: lede }) : null,
  ];
}

export function openCountNotice(h, openCount) {
  return h(
    "div",
    { class: "notice", role: "status" },
    h("p", {
      text: openCount === 1
        ? t("home.oneOpen", "One vote is open now.")
        : t("home.openCount", "Open now: {count} votes.", { count: openCount }),
    })
  );
}

/** The CMS "home" overlay: replaces the intro + steps, or adds a "From this Node" section. */
export function cmsHomeNode(h, state) {
  const { overlay, replace } = state;
  if (replace) return h("div", { class: "prose cms-prose" }, ...renderBlocks(h, overlay.blocks));
  if (overlay && overlay.blocks?.length) {
    return h("section", { class: "prose cms-prose", "aria-label": t("home.fromNode", "On this site") }, ...renderBlocks(h, overlay.blocks));
  }
  return null;
}

export function howItWorksSection(h, ctx, heading = "") {
  return h(
    "section",
    { id: "how-it-works", tabindex: "-1", "aria-labelledby": "steps-heading" },
    h("h2", { id: "steps-heading", text: heading || t("landing.type.how_it_works") }),
    votingSteps(h, ctx)
  );
}

export function calendarSection(h, ctx, elections, source, { heading = "", text = "" } = {}) {
  return h(
    "section",
    { "aria-labelledby": "calendar-heading" },
    h("h2", { id: "calendar-heading", text: heading || t("home.calendarHeading", "Open votes") }),
    h("p", {
      text: text || t("home.calendarText", "Choose a vote to register for, to vote in, or to follow. Sign in to see where you stand."),
    }),
    publicCalendar(h, ctx, elections, source)
  );
}

export function footerHint(h, ctx) {
  if (ctx.namedHost) return null;
  return h(
    "p",
    { class: "field-hint" },
    parts(t("home.officialsHint", "People who run votes find their work in the {hub}."), {
      hub: h("a", { href: "/office", text: t("home.adminHubLink", "admin hub") }),
    }),
    MAIN_SITE_URL ? [" ", t("home.wantToKnow", "Want to know what ZK Voting is and why it matters?"), " ", h("a", { href: MAIN_SITE_URL, text: t("home.visitSite", "Visit {host}", { host: hostOf(MAIN_SITE_URL) }) })] : null,
    MAIN_SITE_URL && COMMUNITY_URL ? " · " : COMMUNITY_URL ? " " : null,
    COMMUNITY_URL ? h("a", { href: COMMUNITY_URL, text: t("home.forum", "Community forum") }) : null
  );
}

/**
 * The built-in home. Also what `?safe_mode=1` shows. A landing page made in
 * Site admin > Landing page (public/landing.js) reuses these same pieces;
 * its default section list renders this exact page.
 */
export function renderPublicHome(main, ctx, bundle) {
  const { h, setTitle } = ctx;
  const { elections, source, audience } = bundle;
  const state = homeState(ctx, bundle);
  const { siteTitle, openCount, replace, intro } = state;
  setTitle(siteTitle || brandName());
  mount(main,
    h(
      "div",
      { class: "page-head" },
      ...introNodes(h, intro),
      ctaRow(h, audience || "public"),
      intro.demoNote ? demoBanner(h) : null,
      openCountNotice(h, openCount)
    ),
    cmsHomeNode(h, state),
    replace ? null : howItWorksSection(h, ctx),
    calendarSection(h, ctx, elections, source),
    footerHint(h, ctx)
  );
}

export function renderAbout(main, ctx) {
  const { h, setTitle } = ctx;
  const audience = audienceOf(ctx.me);
  const overlay = ctx.cms?.overlays?.about;
  const replace = Boolean(overlay?.replaceBuiltin && overlay.blocks?.length);
  setTitle(overlay?.title || (ctx.namedHost ? brandName() : t("about.title", "About us")));
  const builtin = ctx.namedHost
    ? [
        h("p", {
          text: t("about.short", "Register, vote in secret, and check the result. Who may vote is on a public roll without names. How somebody voted is not known to anybody."),
        }),
      ]
    : [
    h("h2", { text: t("about.purpose", "Purpose") }),
    h("p", {
      text: t("about.purposeText1", "Democracy still depends on a few trusted people and machines: who is on the roll, who was turned away, whether a ballot was counted, and whether the published result is what the ballots say. Paper and voting machines can work. But by themselves they do not let a voter, a losing candidate or a court check that without trusting the same people again."),
    }),
    h("p", {
      text: t("about.purposeText2", "This project makes all of it checkable: registration, a secret ballot, a result that everybody can check, and a public record of everybody who was refused and why, without names."),
    }),
    h("h2", { text: t("about.privacy", "Your vote stays secret") }),
    h("p", {
      text: t("about.privacyText", "How you voted is never published, and nobody can find it out: the ballot is closed on your device, and it goes without your name. A mathematical proof shows that it is valid and that you have voted only once, without showing who you are."),
    }),
    h("h2", { text: t("about.verifiable", "Everybody can check") }),
    h("p", {
      text: t("about.verifiableText", "How many were admitted or refused and why, the rules of a vote, the proofs and the results are public, without names. Independent auditors can check an election from that, without anybody’s private database."),
    }),
    h("h2", { text: t("admin.jurisdictions") }),
    h("p", {
      text: t("about.jurisdictionsText", "A body here is anybody that needs a roll, a ballot and a result that counts: a town, a county, a nation, a union, a board, a cooperative. Everybody can run a site like this one for votes of their own."),
    }),
    h("h2", { text: t("about.license", "License (AGPL)") }),
    h("p", {
      text: t("about.licenseText", "The software is free, under the licence AGPL-3.0-or-later. Whoever changes it and runs a site with it must offer the changed source code to the people who use the site."),
    }),
    h("h2", { text: t("about.maturity", "What it is not yet") }),
    ctx.namedHost ? null : demoBanner(h),
    h("p", {
      text: t("about.maturityText", "This software has not been audited yet, and no court and no election law has approved it. Whether it may be used for a binding vote is a question for the law of your country."),
    }),
    h(
      "p",
      {},
      h("a", { href: "/faq", "data-nav": "", text: t("about.readFaq", "Read the FAQ") }),
      " · ",
      h("a", { href: "/register", "data-nav": "", text: t("chrome.navRegister") })
    ),
  ];
  mount(main,
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("about.title", "About us") }),
      h("h1", {
        text: replace
          ? overlay.title
          : ctx.namedHost
            ? brandName()
            : t("about.heading", "A civic public good, not a product"),
      }),
      replace || ctx.namedHost
        ? null
        : h(
            "p",
            { class: "lede" },
            t("about.lede", "{brand} exists to protect democracy. It is not for profit: there is no token, no paid version, and nobody is locked in.")
          ),
      ctaRow(h, audience)
    ),
    h(
      "div",
      { class: "prose" },
      ...(replace ? renderBlocks(h, overlay.blocks) : builtin),
      !replace && overlay?.blocks?.length ? h("hr", { class: "hr" }) : null,
      !replace && overlay?.blocks?.length ? h("h2", { text: overlay.title || t("home.fromNode", "On this site") }) : null,
      !replace && overlay?.blocks?.length ? renderBlocks(h, overlay.blocks) : null
    )
  );
}

export function renderFaq(main, ctx) {
  const { h, setTitle } = ctx;
  const audience = audienceOf(ctx.me);
  const overlay = ctx.cms?.overlays?.faq;
  const replace = Boolean(overlay?.replaceBuiltin);
  const extraFaq = (overlay?.blocks || []).filter((b) => b.type === "faq");
  const extraOther = (overlay?.blocks || []).filter((b) => b.type !== "faq");
  setTitle(t("chrome.navFaq"));
  const builtin = FAQ_ENTRIES.map((entry, index) =>
    h(
      "details",
      { class: "faq-item", id: entry.id, open: index === 0 && !replace },
      h("summary", {}, h("span", { class: "faq-q", text: entry.q })),
      h("div", { class: "faq-a" }, ...paragraphs(h, Array.isArray(entry.a) ? entry.a : [faqAnswerText(entry)]))
    )
  );
  const overlayFaq = extraFaq.map((block, index) =>
    h(
      "details",
      { class: "faq-item", open: replace && index === 0 },
      h("summary", {}, h("span", { class: "faq-q", text: block.q })),
      h("div", { class: "faq-a" }, h("p", { text: block.a || "" }))
    )
  );
  mount(main,
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("chrome.navFaq") }),
      h("h1", { text: overlay?.title && replace ? overlay.title : t("faq.heading", "Questions people actually ask") }),
      h(
        "p",
        { class: "lede" },
        replace
          ? t("faq.clerkLede", "Answers from the people who run votes here.")
          : t("faq.lede", "Answers for voters, for people who run votes, and for observers.", { count: FAQ_ENTRIES.length })
      ),
      ctaRow(h, audience)
    ),
    extraOther.length ? h("div", { class: "prose" }, ...renderBlocks(h, extraOther)) : null,
    h("div", { class: "faq-list", id: "faq-list" }, ...(replace ? overlayFaq : [...builtin, ...overlayFaq]))
  );
}

export async function renderSignIn(main, ctx) {
  const { h, setTitle, navigate, loadMe, route } = ctx;
  setTitle(t("signin.heading"));
  const next = safeNextPath(route.query.get("next"));
  const me = await loadMe();
  if (me?.user) {
    navigate(postLoginPath(me, next), { replace: true });
    return;
  }
  const host = h("div", {
    id: "sign-in-root",
    dataset: {
      heading: t("signin.heading"),
      lede:
        next && isOfficeish(next)
          ? t("signin.officerLede", "People who run votes sign in here like everybody else.")
          : t("signin.returningLede", "Use the way that you registered with."),
    },
  });
  mount(main,
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("chrome.session") }),
      h("h1", { text: t("signin.pageTitle", "Sign in to {brand}") }),
      h(
        "p",
        { class: "lede" },
        t("signin.pageLede", "There is no password here. If you have no account yet, register first.")
      ),
      h(
        "div",
        { class: "cta-row" },
        h("a", { class: "btn btn-secondary", href: "/register", "data-nav": "", text: t("signin.registerInstead", "Register instead") }),
        h("a", { class: "btn btn-secondary", href: "/about", "data-nav": "", text: t("about.title", "About us") })
      )
    ),
    host
  );
  mountSignInPanel(host);
}

function isOfficeish(path) {
  return /^\/(admin|back-office|office)(\/|$)/.test(path);
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
