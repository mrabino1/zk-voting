/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Renders "/" from the landing sections the operator published in Site admin
 * > Landing page (or committed as site/landing.json). The default section
 * list rebuilds the built-in home from the same pieces (public-pages.js), so
 * a node that never touched the builder looks exactly as before.
 *
 * Content comes from the server already validated; text goes in with
 * textContent, rich text through markdown-lite.js, HTML through safe-html.js.
 */

import { brandName } from "./brand.js";
import { getLocale, t } from "./i18n.js";
import { renderMarkdown } from "./markdown-lite.js";
import {
  calendarSection,
  cmsHomeNode,
  ctaRow,
  demoBanner,
  footerHint,
  homeState,
  howItWorksSection,
  introNodes,
  mount,
  openCountNotice,
  publicCalendar,
} from "./public-pages.js";
import { safeHtmlFragment } from "./safe-html.js";

/** Built-in parts that sit together in the page head, as on the built-in home. */
const HEAD_TYPES = new Set(["intro", "cta_row", "demo_note", "open_count"]);

const isInternal = (href) => typeof href === "string" && href.startsWith("/") && !href.startsWith("//");

function linkAttrs(href, extra = {}) {
  const attrs = { ...extra, href };
  if (isInternal(href)) attrs["data-nav"] = "";
  else if (/^https:/i.test(href)) attrs.rel = "noopener noreferrer";
  return attrs;
}

/** Sections for the reader's language (an empty `langs` list means every language). */
export function sectionsForLocale(sections, locale = getLocale()) {
  return (sections || []).filter((s) => s && s.visible !== false && (!s.langs?.length || s.langs.includes(locale)));
}

export function electionsByFilter(elections, filter) {
  const list = elections || [];
  if (filter === "open") return list.filter((e) => Number(e.state) === 2);
  if (filter === "upcoming") return list.filter((e) => Number(e.state) < 2);
  if (filter === "finished") return list.filter((e) => Number(e.state) >= 3);
  return list.slice();
}

export function statValues(elections) {
  return {
    open_elections: electionsByFilter(elections, "open").length,
    upcoming_elections: electionsByFilter(elections, "upcoming").length,
    finished_elections: electionsByFilter(elections, "finished").length,
    total_elections: (elections || []).length,
  };
}

/** Put the operator's CSS class, anchor and a data-section hook on a section's root. */
function decorate(node, section) {
  if (!node || !node.nodeType) return node;
  node.dataset.section = section.id;
  if (section.cssClass) node.classList.add(...section.cssClass.split(" "));
  if (section.anchor) node.id = section.anchor;
  return node;
}

function heading(h, text, level = 2) {
  return text ? h(`h${level}`, { text }) : null;
}

function button(h, b, i = 0) {
  return h("a", linkAttrs(b.href, { class: (b.style || (i ? "secondary" : "primary")) === "secondary" ? "btn btn-secondary" : "btn", text: b.label }));
}

function imageNode(h, src, alt, extra = {}) {
  return h("img", { src, alt: alt || "", loading: "lazy", decoding: "async", ...extra });
}

const renderers = {
  hero(h, s, env) {
    const p = s.props;
    const level = env.claimH1() ? 1 : 2;
    const box = h(
      "section",
      { class: `landing-section landing-hero align-${p.align || "left"}` },
      h(
        "div",
        { class: "landing-hero-text" },
        h(`h${level}`, { text: p.heading }),
        p.subheading ? h("p", { class: "lede", text: p.subheading }) : null,
        p.buttons?.length ? h("div", { class: "cta-row" }, ...p.buttons.map((b, i) => button(h, b, i))) : null
      ),
      p.imageUrl ? h("div", { class: "landing-hero-media" }, imageNode(h, p.imageUrl, p.imageAlt)) : null
    );
    // CSSOM, not inline markup: colors were validated as #hex and the image as a site path / https URL.
    if (p.background) box.style.backgroundColor = p.background;
    if (p.textColor) box.style.color = p.textColor;
    if (p.backgroundImage) box.style.backgroundImage = `url("${p.backgroundImage}")`;
    if (p.background || p.backgroundImage) box.classList.add("has-background");
    return box;
  },
  rich_text(h, s) {
    return h("div", { class: "landing-section landing-rich-text prose" }, ...renderMarkdown(h, s.props.markdown));
  },
  image(h, s) {
    const p = s.props;
    let img = imageNode(h, p.url, p.decorative ? "" : p.alt);
    if (p.href) img = h("a", linkAttrs(p.href), img);
    return h("figure", { class: "landing-section landing-image" }, img, p.caption ? h("figcaption", { text: p.caption }) : null);
  },
  features(h, s) {
    const p = s.props;
    return h(
      "section",
      { class: "landing-section landing-features", ...(p.heading ? {} : { "aria-label": p.items.map((i) => i.title).join(", ").slice(0, 120) }) },
      heading(h, p.heading),
      h(
        "ul",
        { class: `landing-cards cols-${p.columns || 3}` },
        ...p.items.map((it) =>
          h(
            "li",
            { class: "landing-card dash-card" },
            it.imageUrl ? imageNode(h, it.imageUrl, it.imageAlt, { class: "landing-card-image" }) : null,
            !it.imageUrl && it.icon ? h("span", { class: "landing-card-icon", "aria-hidden": "true", text: it.icon }) : null,
            h("h3", {}, it.href ? h("a", linkAttrs(it.href, { text: it.title })) : it.title),
            it.text ? h("p", { text: it.text }) : null
          )
        )
      )
    );
  },
  cta(h, s) {
    const p = s.props;
    return h(
      "section",
      { class: "landing-section landing-cta", ...(p.heading ? {} : { "aria-label": p.label }) },
      heading(h, p.heading),
      p.text ? h("p", { text: p.text }) : null,
      h("p", { class: "cta-row" }, button(h, { label: p.label, href: p.href, style: p.style }))
    );
  },
  faq(h, s) {
    const p = s.props;
    return h(
      "section",
      { class: "landing-section landing-faq", ...(p.heading ? {} : { "aria-label": t("chrome.navFaq") }) },
      heading(h, p.heading),
      h(
        "div",
        { class: "faq-list" },
        ...p.items.map((it) =>
          h("details", { class: "faq-item" }, h("summary", {}, h("span", { class: "faq-q", text: it.q })), h("div", { class: "faq-a" }, h("p", { text: it.a })))
        )
      )
    );
  },
  elections(h, s, env) {
    const p = s.props;
    const list = electionsByFilter(env.bundle.elections, p.filter).slice(0, p.limit || 6);
    return h(
      "section",
      { class: "landing-section landing-elections", ...(p.heading ? {} : { "aria-label": t(`landing.filter.${p.filter || "open"}`) }) },
      heading(h, p.heading),
      publicCalendar(h, env.ctx, list, env.bundle.source)
    );
  },
  stats(h, s, env) {
    const p = s.props;
    const values = statValues(env.bundle.elections);
    return h(
      "section",
      { class: "landing-section landing-stats", ...(p.heading ? {} : { "aria-label": t("landing.statsLabel") }) },
      heading(h, p.heading),
      h(
        "dl",
        { class: "landing-stat-grid" },
        ...p.items.map((k) =>
          h("div", { class: "landing-stat dash-card" }, h("dt", { text: t(`landing.stat.${k}`) }), h("dd", { text: String(values[k] ?? 0) }))
        )
      )
    );
  },
  html(h, s) {
    const box = h("div", { class: "landing-section landing-html" });
    box.append(safeHtmlFragment(s.props.html));
    return box;
  },
  spacer(h, s) {
    return h("div", { class: `landing-section landing-spacer size-${s.props.size || "medium"}`, "aria-hidden": "true" });
  },
  divider(h) {
    return h("hr", { class: "hr landing-section landing-divider" });
  },
  plugin(h, s, env) {
    const el = h("div", { class: "landing-section landing-plugin" });
    env.pending.push(renderPluginSection(el, s.props));
    return el;
  },
};

async function renderPluginSection(el, { plugin: name, slot }) {
  try {
    const runtime = await import("./plugin-runtime.js");
    const data = await runtime.fetchLayout();
    const plugin = (data?.plugins || []).find((p) => p.name === name && (p.slots || []).includes(slot));
    if (!plugin || !(await runtime.renderSlot(plugin, slot, el, data.layout)) || !el.childNodes.length) el.remove();
  } catch {
    el.remove();
  }
}

/**
 * Render "/" from published (or, in preview, draft) landing sections.
 * @returns {Promise<void>} resolves when plugin sections have rendered
 */
export function renderLandingPage(main, ctx, bundle, data) {
  const { h, setTitle } = ctx;
  const state = homeState(ctx, bundle);
  const { siteTitle, openCount, replace, intro } = state;
  setTitle(siteTitle || brandName());
  let h1Used = false;
  const env = {
    ctx,
    bundle,
    pending: [],
    claimH1() {
      if (h1Used) return false;
      h1Used = true;
      return true;
    },
  };

  const builtin = {
    intro(s) {
      if (!env.claimH1()) {
        // A hero already holds the page's h1: show this heading as h2.
        const nodes = introNodes(h, intro, s.props);
        const h2 = h("h2", { text: nodes[1].textContent });
        return [nodes[0], h2, nodes[2]];
      }
      return introNodes(h, intro, s.props);
    },
    cta_row: () => ctaRow(h, bundle.audience || "public"),
    demo_note: () => (intro.demoNote ? demoBanner(h) : null),
    open_count: () => openCountNotice(h, openCount),
    cms_home: () => cmsHomeNode(h, state),
    how_it_works: (s) => (replace ? null : howItWorksSection(h, ctx, s.props.heading)),
    calendar: (s) => calendarSection(h, ctx, bundle.elections, bundle.source, s.props),
    footer_hint: () => footerHint(h, ctx),
  };

  const out = [];
  let head = null;
  for (const section of sectionsForLocale(data?.landing?.sections)) {
    let nodes;
    try {
      if (builtin[section.type]) nodes = builtin[section.type](section);
      else if (renderers[section.type]) nodes = renderers[section.type](h, section, env);
      else continue;
    } catch (err) {
      console.warn(`[landing] section ${section.id} failed`, err);
      continue;
    }
    const list = (Array.isArray(nodes) ? nodes : [nodes]).filter((n) => n && n.nodeType);
    if (!list.length) continue;
    if (section.type === "intro") {
      const h1 = list.find((n) => /^H[12]$/.test(n.tagName)) || list[0];
      decorate(h1, { ...section, cssClass: "", anchor: "" });
      if (section.cssClass || section.anchor) {
        const wrap = decorate(h("div", { class: "landing-intro" }, ...list), section);
        list.splice(0, list.length, wrap);
      }
    } else {
      decorate(list[0], section);
    }
    if (HEAD_TYPES.has(section.type)) {
      if (!head) {
        head = h("div", { class: "page-head" });
        out.push(head);
      }
      head.append(...list);
    } else {
      head = null;
      out.push(...list);
    }
  }
  if (!h1Used) {
    // Every page keeps one h1 (WCAG 2.4.6); without an intro or hero it is the site name, for screen readers.
    out.unshift(h("h1", { class: "visually-hidden", text: siteTitle || brandName() }));
  }
  mount(main, ...out);
  return Promise.all(env.pending).then(() => undefined);
}
