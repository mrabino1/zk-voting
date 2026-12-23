// NOT FOR PROFIT — civic public good, not a commercial product.
// Custom header / footer HTML and custom CSS for the landing builder.
//
// HTML is sanitized on save with sanitize-html and the shared allow-list in
// public/theme-policy.js; the browser re-walks the stored HTML with the same
// list (public/safe-html.js) before it reaches the page. CSS is validated, not
// rewritten: a stylesheet that could fetch anything is refused with a message
// that says why (src/cssPolicy.mjs).
//
// No custom JavaScript, ever: ballots are encrypted in the voter's browser, so
// a script added by a stolen admin account could read choices before they are
// sealed. Scripts stay in reviewed plugins (docs/plugins/README.md).

import sanitizeHtmlLib from 'sanitize-html';

import { cssProblems, normalizeCss, withoutCssProblems } from './cssPolicy.mjs';
import { HttpError } from './http.mjs';
import {
  HTML_DROP_WITH_CONTENT,
  HTML_GLOBAL_ATTRS,
  HTML_TAG_ATTRS,
  HTML_TAGS,
  cleanAttr,
} from '../public/theme-policy.js';

export const CUSTOM_HTML_MAX = 50 * 1024;
/** Room for a font or a few images, which have to be embedded. */
export const CUSTOM_CSS_MAX = 512 * 1024;

const ALLOWED_ATTRIBUTES = Object.fromEntries([
  ['*', [...HTML_GLOBAL_ATTRS, 'aria-*']],
  ...Object.entries(HTML_TAG_ATTRS).map(([tag, attrs]) => [tag, [...HTML_GLOBAL_ATTRS, 'aria-*', ...attrs]]),
]);

const SANITIZE_OPTIONS = Object.freeze({
  allowedTags: HTML_TAGS.slice(),
  allowedAttributes: ALLOWED_ATTRIBUTES,
  nonTextTags: HTML_DROP_WITH_CONTENT.slice(),
  disallowedTagsMode: 'discard',
  allowedSchemes: ['https', 'mailto'],
  allowedSchemesByTag: { img: ['https'], source: ['https'] },
  allowedSchemesAppliedToAttributes: ['href', 'src', 'cite'],
  allowProtocolRelative: false,
  allowVulnerableTags: false,
  // An image whose address was refused is dropped, not left as an empty box.
  exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs?.src,
  parser: { lowerCaseTags: true, lowerCaseAttributeNames: true, decodeEntities: true },
  transformTags: {
    '*': (tagName, attribs) => {
      const tag = String(tagName).toLowerCase();
      const out = {};
      for (const [name, value] of Object.entries(attribs || {})) {
        const cleaned = cleanAttr(tag, String(name).toLowerCase(), value);
        if (cleaned !== null) out[String(name).toLowerCase()] = cleaned;
      }
      if (tag === 'img' && out.alt === undefined) out.alt = '';
      if (tag === 'a' && out.href && /^https:/i.test(out.href)) {
        const rel = new Set(String(out.rel || '').split(' ').filter(Boolean));
        rel.add('noopener');
        rel.add('noreferrer');
        out.rel = [...rel].join(' ');
      }
      return { tagName: tag, attribs: out };
    },
  },
});

/**
 * Sanitize operator HTML for the custom header / footer or an `html` section.
 * @param {unknown} input
 * @param {string} [field]
 * @returns {string}
 */
export function sanitizeCustomHtml(input, field = 'html') {
  const raw = String(input ?? '');
  if (raw.length > CUSTOM_HTML_MAX) {
    throw new HttpError(400, `${field} is larger than ${CUSTOM_HTML_MAX / 1024} KB`, { code: 'LANDING_INVALID', field });
  }
  if (!raw.trim()) return '';
  // Sanitizing twice must be a no-op; a second pass catches anything the first
  // pass's serializer re-formed into markup (mXSS style).
  const once = sanitizeHtmlLib(raw, SANITIZE_OPTIONS);
  return sanitizeHtmlLib(once, SANITIZE_OPTIONS).trim();
}

/**
 * Validate operator CSS. Returns the CSS unchanged (trimmed) when it is safe;
 * throws a 400 naming the first problem otherwise.
 * @param {unknown} input
 * @returns {string}
 */
export function validateCustomCss(input) {
  const css = normalizeCss(input);
  const bad = (why) => new HttpError(400, `custom CSS ${why}`, { code: 'LANDING_INVALID', field: 'css' });
  if (css.length > CUSTOM_CSS_MAX) throw bad(`is larger than ${CUSTOM_CSS_MAX / 1024} KB`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000e-\u001f]/.test(css)) throw bad('contains control characters');
  if (/<\/?(style|script)/i.test(css)) throw bad('must not contain a <style> or <script> tag');
  const [problem] = cssProblems(css);
  if (problem) throw bad(problem.why);
  return css.trim();
}

/**
 * CSS that was stored or shipped before a rule existed: keep the stylesheet, take out the parts
 * that are refused now. Returns the CSS and why each part went.
 */
export function repairCustomCss(input) {
  const { css, removed } = withoutCssProblems(normalizeCss(input));
  return { css: validateCustomCss(css), removed };
}
