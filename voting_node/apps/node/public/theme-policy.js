/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * One allow-list for the operator's custom header / footer HTML and landing
 * links, shared by the server (src/themeSanitize.mjs sanitizes at save time)
 * and the browser (public/safe-html.js re-walks the stored HTML before it
 * touches the page). No script, no inline style, no event handlers, no SVG.
 */

/** Tags kept in custom HTML. Everything else is unwrapped (text kept) or dropped. */
export const HTML_TAGS = Object.freeze([
  "a", "abbr", "address", "article", "aside", "b", "blockquote", "br", "caption", "cite", "code",
  "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h2", "h3",
  "h4", "h5", "h6", "header", "hr", "i", "img", "ins", "kbd", "li", "mark", "nav", "ol", "p",
  "picture", "pre", "q", "s", "section", "small", "source", "span", "strong", "sub", "summary",
  "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul",
]);

/** Tags removed together with everything inside them. */
export const HTML_DROP_WITH_CONTENT = Object.freeze([
  "script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math",
  "form", "input", "button", "select", "textarea", "option", "meta", "link", "base",
  "frame", "frameset", "applet", "audio", "video", "canvas", "title", "head", "xmp",
  "noembed", "noframes", "plaintext", "dialog", "portal",
]);

/** Attributes allowed on every kept tag. `aria-*` is allowed too (see isAllowedAttr). */
export const HTML_GLOBAL_ATTRS = Object.freeze(["title", "class", "id", "role", "lang", "dir"]);

/**
 * Extra attributes per tag. URL attributes are checked with safeUrl(). No `loading`: a lazy image
 * is fetched when it first shows, and custom CSS decides that, so on a ballot page the request
 * could reveal a choice. Images here load with the page.
 */
export const HTML_TAG_ATTRS = Object.freeze({
  a: ["href", "rel", "hreflang"],
  img: ["src", "srcset", "sizes", "alt", "width", "height", "decoding"],
  source: ["srcset", "sizes", "media", "type", "width", "height"],
  td: ["colspan", "rowspan", "headers"],
  th: ["colspan", "rowspan", "headers", "scope", "abbr"],
  time: ["datetime"],
  ol: ["start", "reversed"],
  details: ["open"],
  blockquote: ["cite"],
  q: ["cite"],
  del: ["cite", "datetime"],
  ins: ["cite", "datetime"],
});

export const URL_ATTRS = Object.freeze(["href", "src", "cite"]);

/** Ids in custom HTML must start with this, so they never clash with the page's own ids. */
export const CUSTOM_ID_PREFIX = "custom-";

const CLASS_RE = /^[A-Za-z0-9_ -]{0,200}$/;
const CUSTOM_ID_RE = /^custom-[A-Za-z0-9_-]{1,56}$/;
const NUMBER_RE = /^\d{1,4}$/;
const ROLE_RE = /^[a-z]{2,24}( [a-z]{2,24}){0,3}$/;
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;

/**
 * A link or image address an operator may use: a path on this site ("/faq",
 * not "//host"), an https URL without credentials, and for links only an
 * in-page "#anchor" or a mailto: address. Never javascript:, data:, http:,
 * vbscript:, blob:, or a protocol-relative URL. Control characters and
 * whitespace inside the scheme are refused before anything else.
 * @param {string} value
 * @param {{ link?: boolean }} [opts]
 * @returns {string} the cleaned URL, or "" when it is not allowed
 */
export function safeUrl(value, { link = false } = {}) {
  const raw = String(value ?? "");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s\\<>"'`]/.test(raw.trim())) return "";
  const s = raw.trim();
  if (!s || s.length > 1024) return "";
  if (s.startsWith("/") && !s.startsWith("//")) return /^\/[A-Za-z0-9\-._~!$&()*+,;=:@%/?#]*$/.test(s) ? s : "";
  if (link && /^#[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(s)) return s;
  if (link && /^mailto:[^\s<>"'`\\]{3,320}$/i.test(s)) {
    return /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\?[A-Za-z0-9=&%._+-]*)?$/i.test(s) ? s : "";
  }
  if (/^https:\/\//i.test(s)) {
    try {
      const url = new URL(s);
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return "";
      return s;
    } catch {
      return "";
    }
  }
  return "";
}

/** srcset: every candidate URL must pass safeUrl. Returns "" when any does not. */
export function safeSrcset(value) {
  const s = String(value ?? "").trim();
  if (!s || s.length > 2048) return "";
  const parts = s.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 8) return "";
  for (const part of parts) {
    const [url, descriptor, extra] = part.split(/\s+/);
    if (extra !== undefined) return "";
    if (!safeUrl(url)) return "";
    if (descriptor !== undefined && !/^\d{1,4}(\.\d{1,2})?[wx]$/.test(descriptor)) return "";
  }
  return parts.join(", ");
}

/**
 * Clean one attribute value, or return null to drop the attribute.
 * @param {string} tag lower-case tag name
 * @param {string} name lower-case attribute name
 * @param {string} value decoded attribute value
 */
export function cleanAttr(tag, name, value) {
  const v = String(value ?? "");
  if (name.startsWith("on") || name === "style") return null;
  const isAria = /^aria-[a-z]{2,24}$/.test(name);
  if (!isAria && !HTML_GLOBAL_ATTRS.includes(name) && !(HTML_TAG_ATTRS[tag] || []).includes(name)) return null;
  if (v.length > 2048) return null;
  if (isAria) return v.slice(0, 400);
  if (URL_ATTRS.includes(name)) {
    const url = safeUrl(v, { link: tag === "a" && name === "href" });
    return url || null;
  }
  if (name === "srcset") return safeSrcset(v) || null;
  if (name === "class") return CLASS_RE.test(v) ? v.trim().replace(/\s+/g, " ") : null;
  if (name === "id") return CUSTOM_ID_RE.test(v) ? v : null;
  if (name === "role") return ROLE_RE.test(v) ? v : null;
  if (name === "lang" || name === "hreflang") return LANG_RE.test(v) ? v : null;
  if (name === "dir") return ["ltr", "rtl", "auto"].includes(v) ? v : null;
  if (["width", "height", "colspan", "rowspan", "start"].includes(name)) return NUMBER_RE.test(v) ? v : null;
  if (name === "decoding") return ["async", "sync", "auto"].includes(v) ? v : null;
  if (name === "scope") return ["row", "col", "rowgroup", "colgroup"].includes(v) ? v : null;
  if (name === "rel") {
    const tokens = v.toLowerCase().split(/\s+/).filter((t) => ["noopener", "noreferrer", "nofollow", "ugc", "me", "license", "author", "help"].includes(t));
    return tokens.length ? tokens.join(" ") : null;
  }
  if (name === "reversed" || name === "open") return "";
  if (name === "type") return /^[a-z]+\/[a-z0-9.+-]+$/i.test(v) ? v : null;
  if (name === "media" || name === "sizes") return /^[A-Za-z0-9 ():,.%-]{1,200}$/.test(v) ? v : null;
  // title, alt, abbr, headers, datetime: plain text.
  return v.slice(0, 400);
}

/** Section anchors (landing builder) may not reuse an id the page shell or the built-in home uses. */
export const RESERVED_IDS = Object.freeze([
  "main", "site-header", "site-footer", "app-topbar", "nfp-banner", "live", "lang-switcher",
  "session-chrome", "topbar-demo", "topbar-crumb", "footer-meta", "footer-demo", "how-it-works",
  "steps-heading", "calendar-heading", "faq-list",
]);
