/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Browser side of the custom HTML allow-list (defense in depth). The server
 * already sanitized this HTML when it was saved (src/themeSanitize.mjs); here
 * it is parsed into an inert document with DOMParser (scripts never run and
 * images never load there), then rebuilt node by node in the live page with
 * the same allow-list (theme-policy.js). Stored HTML is never assigned to
 * innerHTML of the live page.
 */

import { HTML_DROP_WITH_CONTENT, HTML_TAGS, cleanAttr } from "./theme-policy.js";

const ALLOWED = new Set(HTML_TAGS);
const DROP = new Set(HTML_DROP_WITH_CONTENT);
const MAX_DEPTH = 48;
const MAX_NODES = 4000;

/**
 * @param {string} html
 * @param {Document} [doc] the live document that will own the nodes
 * @returns {DocumentFragment}
 */
export function safeHtmlFragment(html, doc = document) {
  const frag = doc.createDocumentFragment();
  const source = String(html ?? "");
  if (!source.trim() || typeof DOMParser === "undefined") return frag;
  const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${source}</body></html>`, "text/html");
  let count = 0;

  function copy(node, parent, depth) {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return;
    if (node.nodeType === 3) {
      parent.append(doc.createTextNode(node.nodeValue || ""));
      return;
    }
    if (node.nodeType !== 1) return; // comments, CDATA, processing instructions
    // SVG / MathML elements carry a namespace; only plain HTML elements are rebuilt.
    if (node.namespaceURI && node.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    const tag = String(node.localName || node.nodeName || "").toLowerCase();
    if (DROP.has(tag)) return;
    if (!ALLOWED.has(tag)) {
      for (const child of node.childNodes) copy(child, parent, depth + 1);
      return;
    }
    const el = doc.createElement(tag);
    for (const attr of Array.from(node.attributes || [])) {
      const name = attr.name.toLowerCase();
      const value = cleanAttr(tag, name, attr.value);
      if (value !== null) el.setAttribute(name, value);
    }
    if (tag === "img") {
      if (!el.getAttribute("src")) return;
      if (!el.hasAttribute("alt")) el.setAttribute("alt", "");
    }
    if (tag === "a" && /^https:/i.test(el.getAttribute("href") || "")) {
      const rel = new Set((el.getAttribute("rel") || "").split(" ").filter(Boolean));
      rel.add("noopener");
      rel.add("noreferrer");
      el.setAttribute("rel", [...rel].join(" "));
    }
    for (const child of node.childNodes) copy(child, el, depth + 1);
    parent.append(el);
  }

  for (const child of parsed.body.childNodes) copy(child, frag, 0);
  return frag;
}
