// NOT FOR PROFIT — civic public good, not a commercial product.
// What a stylesheet on a voter's page may load: nothing over the network.
//
// Any address in CSS can be made conditional, for example
//   .choice:has(input[value="yes"]:checked) { background: url(https://example/?yes) }
// and then the request itself says how someone voted, or which PIN key was pressed. An address
// on this site is no better: it carries the session cookie and lands in the access log. A font
// does the same (a face loads when an element that uses it appears). So images and fonts must be
// embedded as data: URLs, and everything else that can fetch is refused.
//
// The check reads CSS the way a browser does (CSS Syntax Level 3 tokens), not with regular
// expressions: a comment mark inside a string, or an escape inside a name, does not hide a rule.

const FETCHES = new Set(['src', 'image', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade']);
const EMBEDDED = /^data:(?:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)|font\/(?:woff2?|ttf|otf)|application\/(?:x-)?font-[a-z0-9-]+)[;,]/i;
const FRAGMENT = /^#[\w-]+$/;

/** An embedded SVG used as a mask or filter is a document of its own; it may not name an address or a script. */
function unsafeSvg(url) {
  const [, base64, body] = /^data:image\/svg[^,]*?(;base64)?,([\s\S]*)$/i.exec(url) || [];
  if (body == null) return false;
  let svg;
  try {
    svg = base64 ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
  } catch {
    return true;
  }
  const rest = svg.replace(/\sxmlns(:\w+)?\s*=\s*(["'])http:\/\/www\.w3\.org\/[^"']*\2/gi, '');
  return /https?:|&#|<!|<\?xml-stylesheet|<script|\son\w+\s*=/i.test(rest);
}
/** `data:,` is the empty stand-in withoutCssProblems leaves behind. */
const embedded = (url) => url === 'data:,' || (EMBEDDED.test(url) && !unsafeSvg(url));

const isNameStart = (c) => /[A-Za-z_\u0080-\u{10ffff}-]/u.test(c);
const isName = (c) => /[\w\u0080-\u{10ffff}-]/u.test(c);
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n';

/** Line ends as a browser reads them: one of these inside a string ends the string. */
export const normalizeCss = (css) => String(css ?? '').replace(/\r\n?|\f/g, '\n');

/** Tokens that can matter here: { type, value, start, end }. Comments and numbers are skipped. */
function* tokens(css) {
  let i = 0;
  /** One escape at `i` (a backslash): returns the character it stands for and moves past it. */
  const escape = () => {
    const hex = /^[0-9a-fA-F]{1,6}/.exec(css.slice(i + 1, i + 7))?.[0];
    if (!hex) {
      const ch = String.fromCodePoint(css.codePointAt(i + 1) ?? 0xfffd);
      i += 1 + ch.length;
      return ch;
    }
    i += 1 + hex.length;
    if (isSpace(css[i] ?? '')) i += 1;
    const code = parseInt(hex, 16);
    return code && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
  };
  const startsEscape = () => css[i] === '\\' && i + 1 < css.length && css[i + 1] !== '\n';
  const name = () => {
    let out = '';
    while (i < css.length) {
      if (startsEscape()) out += escape();
      else if (isName(css[i])) out += css[i++];
      else break;
    }
    return out;
  };
  /** A string at `i`. A raw newline ends it, as it does in a browser. */
  const string = () => {
    const quote = css[i++];
    let out = '';
    while (i < css.length && css[i] !== '\n') {
      if (css[i] === quote) {
        i += 1;
        break;
      }
      if (css[i] === '\\' && css[i + 1] === '\n') i += 2;
      else if (startsEscape()) out += escape();
      else out += css[i++];
    }
    return out;
  };

  while (i < css.length) {
    const start = i;
    const c = css[i];
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
    } else if (c === '"' || c === "'") {
      yield { type: 'string', value: string(), start, end: i };
    } else if (/[0-9]/.test(c)) {
      // A number with its unit ("10px"), so the unit is not taken for a name.
      i += 1;
      while (i < css.length && (isName(css[i]) || css[i] === '.')) i += 1;
    } else if (c === '@' || c === '#') {
      i += 1;
      const value = name();
      if (c === '@' && value) yield { type: 'at', value: value.toLowerCase(), start, end: i };
    } else if (isNameStart(c) || startsEscape()) {
      const value = name().toLowerCase();
      if (css[i] !== '(') {
        yield { type: 'ident', value, start, end: i };
        continue;
      }
      i += 1;
      if (value !== 'url') {
        yield { type: 'function', value, start, end: i };
        continue;
      }
      while (isSpace(css[i] ?? '')) i += 1;
      let url = '';
      if (css[i] === '"' || css[i] === "'") {
        url = string();
      } else {
        while (i < css.length && css[i] !== ')') url += startsEscape() ? escape() : css[i++];
        i += 1;
      }
      yield { type: 'url', value: url.trim(), start, end: Math.min(i, css.length) };
    } else {
      i += 1;
      if (!isSpace(c)) yield { type: 'char', value: c, start, end: i };
    }
  }
}

/** Every part of normalized `css` that is not allowed: { start, end, why, replace }. */
export function cssProblems(css) {
  const out = [];
  let previous = null;
  for (const t of tokens(css)) {
    if (t.type === 'at' && t.value === 'import') {
      out.push({ ...t, why: 'must not use @import (put every rule in this one stylesheet)', replace: '@removed' });
    } else if (t.type === 'url' && !embedded(t.value) && !FRAGMENT.test(t.value)) {
      const shown = t.value.length > 60 ? `${t.value.slice(0, 60)}…` : t.value;
      out.push({
        ...t,
        why: `must not load url(${shown}): on a ballot page the request could reveal a choice or a PIN. Embed the image or font as a data: URL instead`,
        replace: css.slice(t.start, t.end).endsWith(')') ? 'url(data:,)' : 'url("data:,"',
      });
    } else if (t.type === 'function' && FETCHES.has(t.value)) {
      out.push({ ...t, why: `must not use ${t.value}(); use url() with an embedded data: URL`, replace: 'removed(' });
    } else if (t.type === 'function' && t.value === 'expression') {
      out.push({ ...t, why: 'must not use expression()', replace: 'removed(' });
    } else if (t.type === 'ident' && t.value === '-moz-binding') {
      out.push({ ...t, why: 'must not use -moz-binding', replace: 'removed' });
    } else if (t.type === 'char' && t.value === ':' && previous?.type === 'ident' && previous.value === 'behavior') {
      out.push({ ...previous, why: 'must not use behavior:', replace: 'removed' });
    }
    previous = t;
  }
  return out;
}

/** The same stylesheet with every refused part taken out, and what was taken out. */
export function withoutCssProblems(css) {
  const problems = cssProblems(css);
  let out = '';
  let at = 0;
  for (const p of problems) {
    out += css.slice(at, p.start) + p.replace;
    at = p.end;
  }
  return { css: out + css.slice(at), removed: problems.map((p) => p.why) };
}
