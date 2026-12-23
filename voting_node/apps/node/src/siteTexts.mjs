// NOT FOR PROFIT — civic public good, not a commercial product.
// A site's own words. Every text on the pages and in the emails has a key; Site admin > Texts and
// Site admin > Emails give it another wording, in each language. It is in use as soon as it is
// saved, an update of the software leaves it alone, and ten earlier wordings are kept.
//
// Where the words come from, first one wins: the site's own in the reader's language; those that
// come with the software in that language (public/locales, src/mails); the site's own in English;
// the English that comes with it, from the catalog or next to the key in the code:
// t("home.checkReceipt", "Check a receipt").
//
// Not everything may be reworded. A key with ".fixed." in it, or in FIXED, tells voters whether a
// count is right or who can see their vote: whoever steals an administrator's password must not be
// able to change that with two clicks. One with ".care." or in CARE says what a voter declares or
// how to vote: it asks for a second confirmation, and stays as it is while people vote. What an
// election says (its questions and answers) has no key and never passes through here.

import fs from 'node:fs';
import path from 'node:path';

import { flattenKeys } from '../public/i18n.js';
import { HttpError } from './http.mjs';
import { runningPolls } from './settings.mjs';
import { MAIL_TEXTS } from './mails/index.mjs';
import { CATALOGS, lookupText } from './notify.mjs';

const MAX = 4000;
const KEEP = 10;
/** Control characters, and those that turn the direction of the words next to them. */
// eslint-disable-next-line no-control-regex
const REFUSED = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const FIXED = [
  /\.fixed\./,
  /^results\.(proofChecking|proofOk|proofBad|proofNone)$/,
  /^results\.device\.(check|audit|proof)/,
  /^vote\.(receiptMismatch|noTallyKey|siteKeyNote)$/,
  /^vote\.device\.(notReal|wrong|refused)/,
  /^guardian\.(step_key_replaced|step_key_differs|checkTitle|checkBody)$/,
  /^guardian\.v2\.(check|differs|wrong)/,
  /^sealedRanked\.disclosure$/,
  /^proxy\.(notSecretPublic|notSecretOfficers|ballotBanner|ballotBannerUnknown)$/,
  /^polls\.(privacy|zkNote)$/,
];
const CARE = [
  /\.care\./,
  /^vote\.(changeVote|envelopeHelp|receiptHelp|noAnswer|firstArrived|swear|undervoteConfirm|pollsClosed|rankedHelp|selectOne|selectUpTo|maxOptions)/,
  /^vote\.device\./,
  /^civicRoll\.(recast|cancelled|stage|stageV2)\./,
  /^civicRoll\.lost\.privacy$/,
  /^results\.(sealed|empty|notPosted|rollFrozen|votingOpen)/,
  /^status\.(election|voter)\./,
  /^ballot\./,
  /^register\.commitmentHelp$/,
  /^guardian\.(lede|secretNote)$/,
  /^guardian\.v2\./,
];
/** 'fixed', 'care', or null. */
export const ruleOf = (key) => (FIXED.some((r) => r.test(key)) ? 'fixed' : CARE.some((r) => r.test(key)) ? 'care' : null);

export const placeholders = (text) => [...new Set([...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];

/** Texts of pages for whoever runs the site: they are not offered, there are enough without them. */
const NOT_FOR_VISITORS = /^(admin|back-office|office|site-|setup|ops-alerts|ceremony|civic-office|civic-roll-office)/;

/**
 * Every text that a visitor can see, from the scripts and pages themselves, so the list cannot be
 * out of date: key → { english, pages }.
 */
export function pageTexts(publicDir) {
  const found = new Map();
  const add = (key, page, english) => {
    const row = found.get(key) || { english: lookupText('en', key) ?? null, pages: new Set() };
    row.english ??= english ?? null;
    row.pages.add(page);
    if (row.english != null) found.set(key, row);
  };
  const known = flattenKeys(CATALOGS.en);
  for (const file of fs.readdirSync(publicDir).sort()) {
    if (!/\.(js|html)$/.test(file) || NOT_FOR_VISITORS.test(file) || file === 'i18n.js') continue;
    const source = fs.readFileSync(path.join(publicDir, file), 'utf8');
    const page = file.replace(/\.(js|html)$/, '');
    for (const m of source.matchAll(/\bt\(\s*("(?:[^"\\\n]|\\.)+")\s*,\s*("(?:[^"\\\n]|\\.)*")/g)) add(JSON.parse(m[1]), page, JSON.parse(m[2]));
    const quoted = new Set([...source.matchAll(/["'`]([a-zA-Z][\w-]*(?:\.[\w-]+)+)(["'`.]|\$\{)/g)].map((m) => (m[2] === '.' || m[2] === '${' ? `${m[1]}.` : m[1])));
    for (const key of known) {
      const base = key.replace(/_one$/, '');
      // By its name, or put together from a beginning: t(`civicRoll.stage.${stage}`).
      if (quoted.has(base) || quoted.has(`${base.slice(0, base.lastIndexOf('.'))}.`) || source.includes(`\`${base.slice(0, base.lastIndexOf('.') + 1)}\${`)) add(key, page);
    }
  }
  return found;
}

/** @param {{ store: object, config: object }} deps */
export function createSiteTexts({ store, config }) {
  let index = null;
  const all = () => (store.data.siteTexts && typeof store.data.siteTexts === 'object' ? store.data.siteTexts : {});

  /** key → { english, pages, kind }. Read once, when somebody opens the list. */
  function known() {
    if (index) return index;
    index = new Map();
    for (const [key, row] of pageTexts(config.publicDir)) index.set(key, { kind: 'page', english: row.english, pages: [...row.pages] });
    for (const key of Object.keys(MAIL_TEXTS.en)) index.set(key, { kind: 'mail', english: MAIL_TEXTS.en[key], pages: ['email'] });
    // Notices go into emails and into "My desk"; the server writes them.
    for (const key of flattenKeys(CATALOGS.en.notify)) index.set(`notify.${key}`, { kind: 'notice', english: lookupText('en', `notify.${key}`), pages: ['email'] });
    return index;
  }

  /** The words that come with the software. `null`: only in English. */
  const shipped = (locale, key) => (key.startsWith('mail.') ? MAIL_TEXTS[locale]?.[key] : lookupText(locale, key)) ?? null;

  const api = {
    languages: () => Object.keys(CATALOGS),
    /** The site's own words for a key, or undefined. */
    own: (locale, key) => all()[locale]?.[key]?.text,

    /** What somebody reading `locale` gets, with its placeholders. */
    text(locale, key) {
      return api.own(locale, key) ?? shipped(locale, key) ?? api.own('en', key) ?? shipped('en', key) ?? known().get(key)?.english ?? key;
    },

    /** One line of the list in Site admin. */
    row(locale, key) {
      const k = known().get(key);
      if (!k) throw new HttpError(404, 'there is no such text', { code: 'TEXT_UNKNOWN' });
      const original = shipped(locale, key) ?? (locale === 'en' ? k.english : null);
      const saved = all()[locale]?.[key] || null;
      return {
        key,
        kind: k.kind,
        pages: k.pages,
        english: k.english,
        original,
        text: saved?.text ?? null,
        rule: ruleOf(key),
        ...(k.kind === 'mail' ? { needs: MAIL_TEXTS.must(key), can: MAIL_TEXTS.allowed(key) } : {}),
        // An update has changed the words that these replaced: worth another look.
        outdated: Boolean(saved && saved.was != null && saved.was !== (original ?? k.english)),
        at: saved?.at || null,
        by: saved?.by || null,
        earlier: (saved?.before || []).map(({ text, at, by }) => ({ text, at, by })),
      };
    },
    list: (locale) => [...known().keys()].map((key) => api.row(locale, key)),

    /** Own words for something that is not there any more. An older version may still use them. */
    orphans: (locale) => Object.entries(all()[locale] || {}).filter(([key]) => !known().has(key)).map(([key, v]) => ({ key, text: v.text, was: v.was })),

    /**
     * @param {string} text empty: back to the original
     * @param {{ user?: object, sure?: boolean }} [how] `sure`: somebody has seen the warning
     */
    async save(locale, key, text, { user = null, sure = false } = {}) {
      if (!CATALOGS[locale]) throw new HttpError(404, 'this language does not come with the site', { code: 'TEXT_LANGUAGE' });
      const row = api.row(locale, key);
      const next = String(text ?? '').replace(/\r\n?/g, '\n').trim();
      if (row.rule === 'fixed') throw new HttpError(403, 'This text tells voters whether a count is right, or who can see their vote. It stays as it is on every site.', { code: 'TEXT_FIXED' });
      if (next === (row.text ?? '')) return row;
      if (row.rule === 'care') {
        const open = runningPolls(store, config.nowFn());
        const civic = (store.listElections?.() || []).filter((e) => e.rollup?.electionId && !e.rollup.result && Number(e.startTime) <= config.nowFn() && config.nowFn() < Number(e.cutoffTime));
        const names = [...open, ...civic].map((e) => e.title);
        if (names.length) throw new HttpError(409, `This text cannot change while people vote (${names.join(', ')}).`, { code: 'TEXT_WAITS' });
        if (!sure) throw new HttpError(409, 'This text explains to voters what they do, or how their vote stays secret. Is the new wording still true?', { code: 'TEXT_CARE' });
      }
      if (next.length > MAX) throw new HttpError(400, `at most ${MAX} characters`, { code: 'TEXT_REFUSED' });
      if (REFUSED.test(next)) throw new HttpError(400, 'it has invisible characters that change how other words are shown; type it anew', { code: 'TEXT_REFUSED' });
      if (key.endsWith('.subject') && (next.includes('\n') || next.length > 150)) throw new HttpError(400, 'a subject is one line of at most 150 characters', { code: 'TEXT_REFUSED' });
      const allowed = new Set([...placeholders(row.english), ...placeholders(row.original ?? ''), ...(row.kind === 'mail' ? MAIL_TEXTS.allowed(key) : []), 'brand']);
      const unknown = placeholders(next).filter((name) => !allowed.has(name));
      if (unknown.length) throw new HttpError(400, `{${unknown[0]}} means nothing here. You can use: ${[...allowed].map((n) => `{${n}}`).join(', ')}`, { code: 'TEXT_REFUSED' });
      const must = row.kind === 'mail' ? MAIL_TEXTS.must(key).filter((name) => next && !placeholders(next).includes(name)) : [];
      if (must.length) throw new HttpError(400, `{${must[0]}} has to be in it: without it the email is of no use`, { code: 'TEXT_REFUSED' });

      const mine = { ...(all()[locale] || {}) };
      const before = mine[key];
      const at = new Date().toISOString();
      if (!next) delete mine[key];
      else {
        mine[key] = {
          text: next,
          was: row.original ?? row.english,
          at,
          by: user?.handle || null,
          before: [...(before ? [{ text: before.text, at: before.at, by: before.by }] : []), ...(before?.before || [])].slice(0, KEEP),
        };
      }
      store.data.siteTexts = { ...all(), [locale]: mine };
      await store.persist();
      return api.row(locale, key);
    },

    /** What a page needs: the site's own words, the languages it offers, and its first one. */
    forPages() {
      const texts = {};
      for (const [locale, mine] of Object.entries(all())) {
        const rows = Object.entries(mine).filter(([key, v]) => !/^(mail|notify)\./.test(key) && ruleOf(key) !== 'fixed' && typeof v?.text === 'string');
        if (rows.length) texts[locale] = Object.fromEntries(rows.map(([key, v]) => [key, v.text]));
      }
      const { defaultLanguage = 'en', languages = [] } = config;
      return { ...(defaultLanguage !== 'en' ? { first: defaultLanguage } : {}), ...(languages.length ? { languages } : {}), ...(Object.keys(texts).length ? { texts } : {}) };
    },
    /** Every change, for whoever wants to see how this site differs from others. */
    changes: () =>
      Object.entries(all()).flatMap(([locale, mine]) => Object.entries(mine).map(([key, v]) => ({ language: locale, key, text: v.text, original: v.was, at: v.at }))),
  };
  return api;
}

/** The site's words in a page, for public/i18n.js: a block that is no script, so it needs no exception. */
export function withSiteTexts(html, texts) {
  if (!texts || !Object.keys(texts).length) return html;
  const block = `<script type="application/json" id="site-texts">${JSON.stringify(texts).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}</script>`;
  return html.replace(/<\/head>/i, () => `    ${block}\n  </head>`);
}
