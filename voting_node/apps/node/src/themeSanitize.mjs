// NOT FOR PROFIT — civic public good, not a commercial product.
// Custom header / footer HTML and custom CSS for the landing builder.
//
// HTML is sanitized on save with sanitize-html and the shared allow-list in
// public/theme-policy.js; the browser re-walks the stored HTML with the same
// list (public/safe-html.js) before it reaches the page. CSS is validated, not
// rewritten: a stylesheet that could run script, load another stylesheet or
// fetch from a non-https origin is refused with a message that says why.
//
// No custom JavaScript, ever: ballots are encrypted in the voter's browser, so
// a script added by a stolen admin account could read choices before they are
// sealed. Scripts stay in reviewed plugins (docs/plugins/README.md).

import sanitizeHtmlLib from 'sanitize-html';

import { HttpError } from './http.mjs';
import {
  HTML_DROP_WITH_CONTENT,
  HTML_GLOBAL_ATTRS,
  HTML_TAG_ATTRS,
  HTML_TAGS,
  cleanAttr,
  safeUrl,
} from '../public/theme-policy.js';

export const CUSTOM_HTML_MAX = 50 * 1024;
export const CUSTOM_CSS_MAX = 200 * 1024;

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

/** Undo CSS escapes (\6a, \000061, \j) so a banned word cannot hide behind them. */
function decodeCssEscapes(css) {
  return css.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([^\n0-9a-fA-F])/g, (_m, hex, ch) => {
    if (hex) {
      const code = parseInt(hex, 16);
      if (!code || code > 0x10ffff) return '�';
      return String.fromCodePoint(code);
    }
    return ch;
  });
}

const CSS_BANS = [
  [/<\/?style/i, 'must not contain a <style> tag'],
  [/<\/?script/i, 'must not contain a <script> tag'],
  [/expression\s*\(/i, 'must not use expression()'],
  [/javascript\s*:/i, 'must not contain javascript:'],
  [/vbscript\s*:/i, 'must not contain vbscript:'],
  [/-moz-binding/i, 'must not use -moz-binding'],
  [/behavior\s*:/i, 'must not use behavior:'],
  [/@import/i, 'must not use @import (put every rule in this one stylesheet)'],
];

/**
 * Validate operator CSS. Returns the CSS unchanged (trimmed) when it is safe;
 * throws a 400 naming the first problem otherwise.
 * @param {unknown} input
 * @returns {string}
 */
export function validateCustomCss(input) {
  const css = String(input ?? '');
  if (css.length > CUSTOM_CSS_MAX) {
    throw new HttpError(400, `custom CSS is larger than ${CUSTOM_CSS_MAX / 1024} KB`, { code: 'LANDING_INVALID', field: 'css' });
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000e-\u001f]/.test(css)) {
    throw new HttpError(400, 'custom CSS contains control characters', { code: 'LANDING_INVALID', field: 'css' });
  }
  const plain = decodeCssEscapes(css.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' '));
  for (const [re, why] of CSS_BANS) {
    if (re.test(plain)) throw new HttpError(400, `custom CSS ${why}`, { code: 'LANDING_INVALID', field: 'css' });
  }
  for (const match of plain.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!safeUrl(value)) {
      throw new HttpError(400, `custom CSS url(${value.slice(0, 60)}) must be a path on this site or an https URL`, {
        code: 'LANDING_INVALID',
        field: 'css',
      });
    }
  }
  // image-set("…") and src: with bare strings fetch without url(); refuse non-https strings there too.
  for (const match of plain.matchAll(/image-set\s*\(([^)]*)\)/gi)) {
    for (const str of match[1].matchAll(/"([^"]*)"|'([^']*)'/g)) {
      const value = (str[1] ?? str[2] ?? '').trim();
      if (!safeUrl(value)) {
        throw new HttpError(400, 'custom CSS image-set() must use paths on this site or https URLs', { code: 'LANDING_INVALID', field: 'css' });
      }
    }
  }
  return css.trim();
}
