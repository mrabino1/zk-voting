/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * A small, safe Markdown subset for landing "rich text" sections. It builds
 * DOM nodes with the page's h() helper (textContent / setAttribute only) and
 * never assigns innerHTML, so stored text can never become markup.
 *
 * Supported: # headings (rendered h2–h6: the page keeps its one h1),
 * paragraphs, **bold**, *italic* / _italic_, `inline code`, [links](/path),
 * - bullet and 1. numbered lists, > blockquotes, and --- rules.
 * Links follow the same rules as everywhere else (theme-policy.js safeUrl):
 * a site path, https, #anchor or mailto:. Anything else stays plain text.
 */

import { safeUrl } from "./theme-policy.js";

const INLINE = [
  { kind: "code", re: /`([^`\n]+)`/ },
  { kind: "link", re: /\[([^\]\n]{1,300})\]\(([^)\s]{1,1024})\)/ },
  { kind: "strong", re: /\*\*([^*\n](?:[^\n]*?[^*\n])?)\*\*|__([^_\n](?:[^\n]*?[^_\n])?)__/ },
  { kind: "em", re: /\*([^*\n]+)\*|(?:^|(?<=[\s(]))_([^_\n]+)_(?=$|[\s.,;:!?)])/ },
];

/** Inline Markdown → nodes / strings for h(). */
export function renderInline(h, text, depth = 0) {
  const out = [];
  let rest = String(text ?? "");
  while (rest) {
    let best = null;
    if (depth < 4) {
      for (const rule of INLINE) {
        const m = rule.re.exec(rest);
        if (m && (!best || m.index < best.m.index)) best = { rule, m };
      }
    }
    if (!best) {
      out.push(rest);
      break;
    }
    const { rule, m } = best;
    if (m.index) out.push(rest.slice(0, m.index));
    if (rule.kind === "code") {
      out.push(h("code", { text: m[1] }));
    } else if (rule.kind === "link") {
      const href = safeUrl(m[2], { link: true });
      const label = renderInline(h, m[1], depth + 1);
      if (href) {
        const attrs = { href };
        if (/^https:/i.test(href)) attrs.rel = "noopener noreferrer";
        else if (href.startsWith("/")) attrs["data-nav"] = "";
        out.push(h("a", attrs, ...label));
      } else {
        out.push(...label);
      }
    } else {
      out.push(h(rule.kind, {}, ...renderInline(h, m[1] ?? m[2], depth + 1)));
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/**
 * Block Markdown → an array of nodes.
 * @param {Function} h element factory: h(tag, attrs, ...children)
 * @param {string} source
 */
export function renderMarkdown(h, source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  let listEl = null;
  let listKind = "";
  let quote = [];

  const flushPara = () => {
    if (para.length) blocks.push(h("p", {}, ...renderInline(h, para.join(" "))));
    para = [];
  };
  const flushList = () => {
    if (listEl) blocks.push(listEl);
    listEl = null;
    listKind = "";
  };
  const flushQuote = () => {
    if (quote.length) blocks.push(h("blockquote", {}, ...renderMarkdown(h, quote.join("\n"))));
    quote = [];
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const quoted = /^>\s?(.*)$/.exec(line);
    if (quoted) {
      flushPara();
      flushList();
      quote.push(quoted[1]);
      continue;
    }
    flushQuote();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      flushAll();
      const level = Math.min(6, Math.max(2, heading[1].length + 1));
      blocks.push(h(`h${level}`, {}, ...renderInline(h, heading[2])));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushAll();
      blocks.push(h("hr", { class: "hr" }));
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const kind = bullet ? "ul" : "ol";
      if (listKind !== kind) {
        flushList();
        listEl = h(kind, {});
        listKind = kind;
      }
      listEl.append(h("li", {}, ...renderInline(h, (bullet || numbered)[1])));
      continue;
    }
    if (listEl && /^\s{2,}\S/.test(raw)) {
      // Continuation of the last list item.
      listEl.lastChild?.append(" ", ...renderInline(h, line.trim()));
      continue;
    }
    flushList();
    para.push(line.trim());
  }
  flushAll();
  return blocks;
}
