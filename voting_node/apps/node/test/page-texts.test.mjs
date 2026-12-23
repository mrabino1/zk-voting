// NOT FOR PROFIT — civic public good, not a commercial product.
// Every sentence that a visitor or voter can see has a key: t("page.words", "English", { values }).
// Without one it can be neither translated nor reworded in Site admin > Texts. These are rules about
// the keys. What a text says is free: a new wording needs no change here.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { flattenKeys } from '../public/i18n.js';
import en from '../public/locales/en.js';
import { pageTexts, ruleOf } from '../src/siteTexts.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const load = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

/** The pages of visitors and voters, where nothing stands without a key. */
const PAGES = [
  'api-keys', 'app', 'audience', 'ballot', 'civic-roll', 'contests', 'device-vote', 'election-type-ui',
  'email-verify-status', 'faq', 'feedback', 'host-chrome', 'identity-accounts', 'identity-methods', 'info',
  'landing', 'outcome-verify', 'outcomes', 'passkey-wallet', 'person-pages', 'pin-pad', 'plugin-runtime',
  'public-pages', 'receipt', 'register', 'results', 'rollup-results', 'rollup-vote', 'signin', 'standby-retry',
  'terms', 'vote', 'vote-flow', 'vote-pass',
].map((name) => `${name}.js`);

/** The exceptions, and why. None of them is a sentence that a visitor or voter reads. */
const WITHOUT_KEY = {
  'a name, the same in every language': ['PDF', 'SHA-256', 'PDF SHA-256'],
  'an option of a ballot: whoever may reword a text must not change what is voted on': ['Yes', 'No'],
  'for programmers: a page never gets into this': [
    'hex length must be even',
    'PRF domain is required',
    'credentialId is required to derive a PRF salt',
    'Passkey login needs the Node API helper.',
    'rollupNullifier needs the L1 election id (an integer).',
    "pollNullifier needs the poll's numeric id.",
    'plugin fetch outside its namespace',
    'HTTP {}',
    'blind factor not invertible',
    'maintenance handover',
  ],
  'the page does not show it': [
    'The document is not focused.', // its code stands for passkey.notFocused
    'NotAllowedError',
    'PASSKEY_NOT_READY',
    'Demo signature. Production signs the ERC-4337 UserOp hash with secp256k1, or verifies a WebAuthn assertion on PasskeyAccount.',
    'Website', // a field that only a program fills in
  ],
};

/** Parts of a script whose words are not the page's own. */
const NOT_THE_PAGE = [
  // The elections that a demo invents are elections, too: what they say has no key.
  /^( *)(?:export )?const SAMPLE_\w+ = \[\n[\s\S]*?\n\1\];$/gm,
  /^export function sampleElections\([\s\S]*?\n\}$/gm,
  // For the election office. The server sends the same words.
  /^export function rollupBallotProblems\([\s\S]*?\n\}$/gm,
  // For whoever installs the site: /setup is only in English.
  /^ *if \(route\.name === "setup"\) \{\n[\s\S]*?\n *\} else/gm,
];

/**
 * Enough of JavaScript to read our own scripts: strings, templates, comments, regular expressions,
 * brackets. A bracket comes with what is in it, a template with its words ({} for a value) and values.
 */
function read(source) {
  let i = 0;
  const take = (pattern) => {
    pattern.lastIndex = i;
    const m = pattern.exec(source);
    if (m) i = pattern.lastIndex;
    return m;
  };
  const list = (end) => {
    const items = [];
    while (i < source.length) {
      if (take(/\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\//y)) continue;
      const at = i;
      const c = source[i];
      const last = items.at(-1);
      if (c === end) {
        i += 1;
        return items;
      }
      if (c === '"' || c === "'") {
        const quoted = take(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/y)[0];
        items.push({ words: quoted.slice(1, -1).replace(/\\(.)/g, '$1'), quoted, at });
      } else if (c === '`') {
        i += 1;
        const values = [];
        let words = take(/(?:[^`\\$]|\\[\s\S]|\$(?!\{))*/y)[0];
        while (source[i] !== '`') {
          i += 2;
          values.push(list('}'));
          words += `{}${take(/(?:[^`\\$]|\\[\s\S]|\$(?!\{))*/y)[0]}`;
        }
        i += 1;
        items.push({ words, values, at });
      } else if ('([{'.includes(c)) {
        i += 1;
        items.push({ open: c, inside: list(')]}'['([{'.indexOf(c)]), at });
      } else if (c === '/' && !(last?.words != null || (last?.open && last.open !== '{') || (last?.name && !/^(return|typeof|case)$/.test(last.name)))) {
        take(/\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/\w*/y);
        items.push({ sign: '/…/', at });
      } else {
        const name = take(/[\w$]+/y);
        items.push(name ? { name: name[0], at } : { sign: take(/=>|[=!]==?|[<>+]=|\?\.|\?\?|\.\.\.|\|\||&&|[^\s]/y)[0], at });
      }
    }
    assert.equal(end, undefined, `a bracket is not closed: ${end}`);
    return items;
  };
  return list();
}

const parted = (items) => items.reduce((all, x) => (x.sign === ',' ? all.push([]) : all.at(-1).push(x), all), [[]]);
const property = (items) => (items[1]?.sign === ':' ? (items[0].name ?? items[0].words) : null);
/** The names in { a, b: 1 }, or null when the call does not say them. */
function namesIn(argument) {
  if (argument?.length !== 1 || argument[0].open !== '{') return null;
  const each = parted(argument[0].inside).filter((p) => p.length);
  return each.some((p) => p[0].sign) ? null : each.map((p) => p[0].name ?? p[0].words);
}

const SHOWN = /^(text|textContent|label|title|placeholder|aria-label|alt|cta|kicker|heading|headline|body|hint|note|help|message|error|info|summary|lede|detail)$/;
/** Never words, even when there are spaces in it. */
const TECHNICAL = /^(class|className|style|rel|autocomplete|viewBox|d)$/;
const shows = (name) => (TECHNICAL.test(name) ? null : SHOWN.test(name));
const SAYS = /^(announce|setTitle|setCrumb|confirm|alert|Error|createTextNode)$/;
const KEYWORD = /^(if|for|while|switch|catch|return|typeof|await|of|in|case|new|else|do|throw|void)$/;
/** Words, and not only an address. */
const letters = (words) => /[a-z]{2}/i.test(words.replaceAll('{}', ' ')) && !/^(\/[\w/-]*|\S+@\S+)$/.test(words);
/** It reads like words for people, wherever it stands. */
const reads = (words) => letters(words) && (/^[A-Z][a-z]/.test(words) || /^[\w/{}]+,? [\w({]/.test(words));
/** "page.words", or the form of several keys: `page.${name}`. */
const likeKey = (words) => /^[a-z]\w*(\.(\w|\{\})+)+$/.test(words) && !/\.(js|mjs|json|html|css|pdf|txt|png|svg)$/.test(words);

/**
 * @param {string} source a script
 * calls: the calls of t() with a key that stands there; `given` are the names of its values (null: not
 * written out), `inside` is the key of the text that it is a value of. keys: what else looks like a key.
 * bare: the texts that stand there without a key.
 * @returns {{ calls: { key: string, english?: string, given: string[] | null, inside?: string }[], keys: string[], bare: string[] }}
 */
function inspect(source) {
  const calls = [];
  const keys = [];
  const bare = [];
  // shown: true where a page shows what stands here, null where nothing is for people, false elsewhere.
  // nodes: the names that parts() fills in. inside: the text that this is a value of.
  const visit = (items, shown, { nodes = [], inside } = {}) => {
    let here = shown;
    items.forEach((x, k) => {
      const before = items[k - 1];
      if (x.sign === ';') here = shown;
      if (/^\+?=$/.test(x.sign)) here = shows(before?.name);
      if (x.words != null) {
        const compared = /^[=!]==?$/.test(before?.sign) || /^[=!]==?$/.test(items[k + 1]?.sign);
        if (likeKey(x.words)) keys.push(x.words);
        else if (!compared && here !== null && (reads(x.words) || (here && letters(x.words)))) bare.push(x.words);
        x.values?.forEach((v) => visit(v, here, { inside }));
        return;
      }
      if (!x.open) return;
      const called = (before?.sign === '?.' ? items[k - 2] : before)?.name;
      const args = parted(x.inside);
      if (x.open === '(' && called && !KEYWORD.test(called)) {
        if (called === 't' && items[k - 2]?.sign !== '.') {
          const key = args[0].length === 1 && args[0][0].quoted ? args[0][0].words : null;
          const english = args[1]?.length === 1 && args[1][0].quoted ? args[1][0].words : undefined;
          const values = args[english == null ? 1 : 2];
          const names = values ? namesIn(values) : [];
          if (key == null) visit(args[0], false);
          else calls.push({ key, english, given: names && [...names, ...nodes], inside });
          if (values) visit(values, true, { inside: key ?? inside });
        } else if (called === 'parts') {
          visit(args[0], shown, { nodes: namesIn(args[1]) || [], inside });
          visit(args[1], false, { inside });
        } else {
          // h("p", { … }, "a child"), and el() of the sign-in page.
          const from = /^(h|el)$/.test(called) ? 2 : SAYS.test(called) ? 0 : Infinity;
          args.forEach((a, n) => visit(a, n >= from || (/^querySelector|^closest$|^matches$/.test(called) ? null : false), { inside }));
        }
      } else if (x.open === '{' && before && (before.open || /^(=>|;)$/.test(before.sign) || /^(else|try|do|finally)$/.test(before.name))) {
        visit(x.inside, false, { inside });
      } else if (x.open === '{') {
        for (const p of args) {
          const name = property(p);
          if (name == null) visit(p, false, { inside });
          else visit(p.slice(2), shows(name), { inside });
        }
      } else if (x.open === '[') {
        // list["a"] and ["a", "b"].map(…) are about names, not about words on the page.
        const inList = before?.name ? null : items[k + 1]?.sign === '.' ? false : here;
        args.forEach((a) => visit(a, inList, { inside }));
      } else {
        args.forEach((a) => visit(a, here, { nodes, inside }));
      }
    });
  };
  visit(read(NOT_THE_PAGE.reduce((rest, part) => rest.replace(part, ''), source)), false);
  return { calls, keys, bare };
}

/** The words of a page, each with the key in the mark of its element. */
function marks(html) {
  const found = [];
  const open = [];
  const plain = html
    .replace(/<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, '')
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/g, '')
    // src/siteIdentity.mjs puts the site's own words here, and app.js and audience.js draw them again.
    .replace(/<p [^>]*id="footer-about"[\s\S]*?<\/p>|<a href="https:\/\/zk-voting\.org">[^<]*<\/a>/g, '');
  for (const [, close, tag, attributes, words] of plain.matchAll(/<(\/?)([a-z][\w-]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/g)) {
    const attribute = (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(attributes || '')?.[1];
    if (words != null) {
      const text = words.replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').trim();
      if (letters(text)) found.push({ key: open.at(-1)?.key, text });
    } else if (close) {
      open.length = Math.max(0, open.findLastIndex((e) => e.tag === tag));
    } else {
      for (const name of ['aria-label', 'placeholder', 'title', 'alt']) if (letters(attribute(name) || '')) found.push({ key: attribute(`data-i18n-${name}`), text: attribute(name) });
      if (!/^(meta|link|input|br|hr|img|path|rect|circle|line|polyline|polygon)$/.test(tag) && !attributes.endsWith('/')) open.push({ tag, key: attribute('data-i18n') });
    }
  }
  return found;
}

const catalog = new Map(flattenKeys(en).map((key) => [key, key.split('.').reduce((o, name) => o[name], en)]));
/** @returns {Map<string, any>} what `look` finds in each file of public/ with this ending */
const inEach = (ending, look) =>
  new Map(
    fs.readdirSync(PUBLIC).filter((f) => f.endsWith(ending) && f !== 'i18n.js').map((f) => {
      try {
        return [f, look(load(f))];
      } catch (cause) {
        throw new Error(`cannot read ${f}: ${cause.message}`, { cause });
      }
    }),
  );
const scripts = inEach('.js', inspect);
const documents = inEach('.html', marks);

/** Every key with its English: from locales/en.js, from the calls and from the marked elements. */
const texts = new Map(catalog);
const clashes = [];
function say(file, key, english) {
  if (texts.has(key) && texts.get(key) !== english) clashes.push(`${file}: ${key} is “${english}” here and “${texts.get(key)}” elsewhere`);
  else texts.set(key, english);
}
for (const [file, { calls }] of scripts) for (const c of calls) if (c.english != null) say(file, c.key, c.english);
for (const [file, found] of documents) for (const m of found) if (m.key && !catalog.has(m.key)) say(file, m.key, m.text);

describe('texts of the pages', () => {
  test('the reader of scripts finds what it should', () => {
    const { calls, keys, bare } = inspect(`
      const SAMPLE_VOTES = [
        { title: "A bridge for Northbridge" },
      ];
      // "A comment"
      const of = /["'] A pattern/.test(x) ? "Closed" : \`\${n} of them are open\`;
      const STATES = { 1: "a.open", 2: "a.closed" };
      state.error = err.message || "not found";
      h("p", { class: n >= 2 ? "btn" : "btn btn-secondary", text: ok ? "Saved" : t("a.no", "Not saved: {why}", { why: t("a.why") }) }, kind === "Draft" ? "or" : null);
      row("L1 election", list["Second"], ["7 days", "week"]);
      parts(t("a.see", "See {link} and {more}."), { link: a });
      announce?.(t("a.count", { count: 1 }) + t(\`a.step.\${n}\`));
    `);
    assert.deepEqual(bare, ['Closed', '{} of them are open', 'not found', 'Saved', 'or', 'L1 election', '7 days']);
    assert.deepEqual(keys, ['a.open', 'a.closed', 'a.step.{}']);
    assert.deepEqual(calls, [
      { key: 'a.no', english: 'Not saved: {why}', given: ['why'], inside: undefined },
      { key: 'a.why', english: undefined, given: [], inside: 'a.no' },
      { key: 'a.see', english: 'See {link} and {more}.', given: ['link'], inside: undefined },
      { key: 'a.count', english: undefined, given: ['count'], inside: undefined },
    ]);
  });

  test('every key has an English text: in the call, in the marked element, or in locales/en.js', () => {
    // Without one the page shows the key.
    const wrong = [];
    const known = [...texts.keys()];
    const groups = new Set(known.map((key) => key.split('.')[0]));
    for (const [file, { calls, keys }] of scripts) {
      for (const c of calls) if (!texts.has(c.key)) wrong.push(`${file}: ${c.key}`);
      for (const key of keys) {
        const form = new RegExp(`^${key.replaceAll('.', '\\.').replaceAll('{}', '\\w+')}$`);
        if (groups.has(key.split('.')[0]) && !known.some((k) => form.test(k))) wrong.push(`${file}: ${key}`);
      }
    }
    for (const file of documents.keys()) for (const [, key] of load(file).matchAll(/\sdata-i18n(?:-[\w-]+)?="([^"]+)"/g)) if (!texts.has(key)) wrong.push(`${file}: ${key}`);
    assert.deepEqual(wrong, []);
  });

  test('a key has one English text', () => {
    assert.deepEqual(clashes, []);
    // The catalogs are groups in groups: what is the beginning of another key cannot be a text in them.
    const both = [...texts.keys()].flatMap((key) => key.split('.').slice(0, -1).map((_, n, parts) => parts.slice(0, n + 1).join('.')).filter((start) => texts.has(start)).map((start) => `${start} is a text and the beginning of ${key}`));
    assert.deepEqual(both, []);
  });

  test('every {placeholder} of a text gets its value', () => {
    const missing = [];
    for (const [file, { calls }] of scripts) {
      for (const { key, given } of calls) {
        const wanted = [...(texts.get(key) ?? '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((name) => name !== 'brand');
        for (const name of new Set(wanted)) if (given && !given.includes(name)) missing.push(`${file}: ${key} needs ${name}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  test('Site admin offers every text of these pages', () => {
    // The server finds t("key", "English") by its form. Other quotes would hide a text from it.
    const offered = pageTexts(PUBLIC);
    const hidden = PAGES.flatMap((file) => scripts.get(file).calls.filter((c) => !offered.has(c.key)).map((c) => `${file}: ${c.key}`));
    assert.deepEqual(hidden, []);
  });

  test('a text that a site must not reword is locked as a whole', () => {
    // page.fixed.words never changes, page.care.words only after a second look (src/siteTexts.mjs).
    const wrong = [];
    for (const key of texts.keys()) {
      const lock = /\.(fixed|care)\./.exec(key)?.[1];
      if (lock && !(/^\w+\.(fixed|care)\.\w+$/.test(key) && ruleOf(key) === lock)) wrong.push(`${key}: write page.${lock}.words`);
    }
    // Another text inside it would be a way around the lock.
    const weight = { fixed: 2, care: 1 };
    for (const [file, { calls }] of scripts) for (const c of calls) if (c.inside && (weight[ruleOf(c.key)] || 0) < (weight[ruleOf(c.inside)] || 0)) wrong.push(`${file}: ${c.key} is easier to change than ${c.inside}, and stands in it`);
    assert.deepEqual(wrong, []);
  });

  test('nothing that a visitor or voter reads stands in a script without a key', () => {
    const allowed = new Set(Object.values(WITHOUT_KEY).flat());
    const bare = PAGES.flatMap((file) => scripts.get(file).bare.filter((words) => !allowed.has(words)).map((words) => `${file}: ${words}`));
    assert.deepEqual(bare, [], 'write t("page.words", "English"), or say in WITHOUT_KEY why nobody reads it');
  });

  test('nothing that a visitor or voter reads stands in index.html or guardian.html without a mark', () => {
    const bare = ['index.html', 'guardian.html'].flatMap((file) => documents.get(file).filter((m) => !m.key && !/^(· )?AGPL-3\.0|%BRAND_\w+%/.test(m.text)).map((m) => `${file}: ${m.text}`));
    assert.deepEqual(bare, [], 'give the element data-i18n="page.words"');
  });
});
