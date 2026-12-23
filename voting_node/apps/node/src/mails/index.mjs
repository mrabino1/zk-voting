// NOT FOR PROFIT — civic public good, not a commercial product.
// Every email that people get has the same form: words with {placeholders} (en.mjs and the other
// languages, or the site's own from Site admin > Emails), blocks that the program makes, and
// sentences that the program adds whatever the words say. Text and HTML are made from the same
// words, so they cannot say different things.
//
// Values come in after the words are read, as plain text: an election named "[x](https://…)" stays
// as typed. Nothing is loaded from the network when somebody opens a mail, so nobody learns that
// they did.

import { brandName, escapeHtml } from '../branding.mjs';
import { ownText } from '../ownTexts.mjs';
import en from './en.mjs';

const RTL = new Set(['ar']);
const TAGS = { zh: 'zh-Hans', pt: 'pt-BR' };

/**
 * must    placeholders without which the mail is of no use
 * vars    the others
 * blocks  parts that the program makes: lines of [label, value], or a list
 * added   keys of `ADDED`: what the program says below the words
 */
export const MAILS = Object.freeze({
  signInCode: { title: 'Sign-in code', must: ['code'], vars: ['minutes'], added: ['neverAsk'], sample: { code: '123456', minutes: 10 } },
  pinReset: { title: 'Code for a new vote PIN', must: ['code'], vars: ['minutes'], added: ['neverAsk'], sample: { code: '123456', minutes: 10 } },
  lostDevice: { title: 'Code to replace a lost device', must: ['code'], vars: ['election', 'minutes'], added: ['neverAsk'], sample: { code: '123456', election: 'Parks levy', minutes: 15 } },
  termsCopy: { title: 'Copy of the accepted Terms', must: ['url'], vars: ['version', 'date'], blocks: ['fingerprints'], sample: { version: '3', date: '1 March 2027', url: '/terms' } },
  termsUpdated: { title: 'The Terms have changed', must: ['url'], vars: ['version', 'date', 'changes'], blocks: ['fingerprints'], sample: { version: '4', date: '1 March 2027', changes: 'Section 5 now says how long registrations are kept.', url: '/terms' } },
  receipt: { title: 'Vote receipt', must: ['receipt', 'url'], vars: ['election'], blocks: ['receipt'], added: ['nobodyAsks'], sample: { election: 'Parks levy', url: '/receipt' } },
  outcome: { title: 'Result of a vote', must: ['url'], vars: ['election', 'opened', 'closed', 'ballots'], blocks: ['fingerprints'], sample: { election: 'Parks levy', opened: '1 March 2027, 08:00 UTC', closed: '1 March 2027, 20:00 UTC', ballots: 412, url: '/outcomes/verify' } },
  rollInvitation: { title: 'Invitation to register', must: ['url'], vars: ['election', 'closes'], added: ['nobodyAsks'], sample: { election: 'Parks levy', closes: '20 February 2027, 18:00 UTC', url: '/register' } },
  guardianInvitation: { title: 'Invitation for a guardian', must: ['url'], vars: ['election', 'seat', 'days'], blocks: ['deadlines'], added: ['guardianKey'], sample: { election: 'Parks levy', seat: 'League of Voters', days: 14, url: '/guardian/invite' } },
  apiKey: { title: 'A new API key', must: ['key', 'supportUrl'], vars: ['name', 'profileUrl'], blocks: ['key'], added: ['notAReceipt'], sample: { name: 'Robin', profileUrl: '/me', supportUrl: '/feedback' } },
  role: { title: 'Somebody has a new office', must: ['role'], vars: ['name', 'scope', 'duties', 'url', 'grantedBy'], added: ['notAReceipt'], sample: { name: 'Robin', role: 'election clerk', scope: 'Jurisdiction: Springfield', duties: 'You create votes and polls for your jurisdiction.', url: '/office', grantedBy: 'admin' } },
});

/** English for now, like the rest of the program's own sentences; the translations are next to it. */
const ADDED = {
  neverAsk: 'Nobody from {brand} will ever ask you for this code.',
  nobodyAsks: 'Nobody may ask you how you voted, and this site never does.',
  guardianKey: 'Your secret key is made in your browser and stays there. Never send it to anybody, and keep its backup file safe.',
  notAReceipt: 'This message is not a vote receipt. How somebody voted is never in an email.',
  nfp: 'NOT FOR PROFIT \u2014 civic public good. Not a commercial product.',
};
const SAMPLE_BLOCKS = {
  fingerprints: [['SHA-256 of the PDF', '9f2c\u2026e41a']],
  receipt: { pre: 'Election: \u2026\nToken: \u2026' },
  key: [['Name', 'My script'], ['Rights', 'read'], ['Expires', 'never']],
  deadlines: { list: ['Make your key: 20 February 2027'] },
};

/** language → { key: words }. */
export const MAIL_TEXTS = { en: { ...en, ...Object.fromEntries(Object.entries(ADDED).map(([k, v]) => [`mail.fixed.${k}`, v])) } };
for (const locale of ['es', 'zh', 'fil', 'vi', 'ar', 'fr', 'ko', 'pt', 'hi']) {
  MAIL_TEXTS[locale] = (await import(`./${locale}.mjs`).catch(() => ({ default: {} }))).default;
}
/** What must be in the words for `key`, so that the mail does its job. */
Object.defineProperty(MAIL_TEXTS, 'must', { value: (key) => (key.endsWith('.body') ? MAILS[key.split('.')[1]]?.must || [] : []) });
/** Every placeholder that means something in it. */
Object.defineProperty(MAIL_TEXTS, 'allowed', {
  value: (key) => {
    const m = MAILS[key.split('.')[1]];
    return m ? [...m.must, ...m.vars, ...(m.blocks || []), 'brand'] : ['brand'];
  },
});

/** The words for a key, before anything is filled in. */
export const mailWords = (locale, key) => ownText(locale, key) ?? MAIL_TEXTS[locale]?.[key] ?? ownText('en', key) ?? MAIL_TEXTS.en[key];
const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const fill = (text, vars, f = String) => text.replace(/\{(\w+)\}/g, (all, name) => (vars[name] == null ? all : f(vars[name])));

const BUTTON = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/;
const P = 'margin:0 0 16px;font-size:16px;line-height:1.5';

/** A part that the program made: rows, a list, or text to copy as it is. */
function blockOf(block) {
  if (!block) return null;
  if (block.pre) {
    return { text: block.pre, html: `<pre style="margin:0 0 16px;padding:12px;border:1px solid #c9c3b2;background:#f6f4ef;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;white-space:pre-wrap;word-break:break-all">${escapeHtml(block.pre)}</pre>` };
  }
  if (block.list) {
    return block.list.length ? { text: block.list.map((x) => `- ${x}`).join('\n'), html: `<ul style="${P};padding-left:20px">${block.list.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` } : null;
  }
  const rows = block.filter(([, value]) => value != null && value !== '');
  if (!rows.length) return null;
  return {
    text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
    html: `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">${rows
      .map(([label, value]) => `<tr><th align="left" style="padding:4px 12px 4px 0;font-size:14px;vertical-align:top">${escapeHtml(label)}</th><td style="padding:4px 0;font-size:14px;word-break:break-all">${escapeHtml(value)}</td></tr>`)
      .join('')}</table>`,
  };
}

/** One paragraph of the words, as text and as HTML; null when there is nothing in it. */
function paragraph(raw, vars, blocks) {
  const alone = /^\{(\w+)\}$/.exec(raw)?.[1];
  if (alone && alone in blocks) return blockOf(blocks[alone]);
  const used = [...raw.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((name) => name !== 'brand');
  if (used.length && used.every((name) => vars[name] == null || vars[name] === '')) return null;
  if (alone === 'code') {
    return { text: String(vars.code), html: `<p style="margin:0 0 16px;font-size:28px;font-weight:700;letter-spacing:0.15em">${escapeHtml(vars.code)}</p>` };
  }
  const button = BUTTON.exec(raw);
  if (button) {
    const [label, href] = [fill(button[1], vars), fill(button[2], vars)];
    const safe = /^(https?:\/\/|\/|mailto:)/i.test(href) ? href : '#';
    return { text: `${label}: ${href}`, html: `<p style="${P}"><a href="${escapeHtml(safe)}" style="display:inline-block;padding:12px 18px;border-radius:4px;background:#13294b;color:#ffffff;font-weight:700;text-decoration:none">${escapeHtml(label)}</a></p>` };
  }
  return { text: fill(raw, vars), html: `<p style="${P}">${fill(escapeHtml(raw), vars, escapeHtml).replaceAll('\n', '<br/>')}</p>` };
}

/** The frame of every mail. `parts`: [{ text, html }]. */
export function mailFrame({ locale = 'en', parts, notes = [] }) {
  const nfp = mailWords(locale, 'mail.fixed.nfp');
  const small = 'margin:0 0 8px;font-size:13px;line-height:1.45;color:#444444';
  const text = [...parts.map((p) => p.text), ...notes, nfp].join('\n\n');
  const html = `<!DOCTYPE html>
<html lang="${TAGS[locale] || locale}"${RTL.has(locale) ? ' dir="rtl"' : ''}><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/></head>
<body style="margin:0;padding:24px 12px;background:#f4f1ea;color:#111111;font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif">
<div style="max-width:600px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #c9c3b2;border-radius:6px">
<p style="margin:0 0 20px;font-size:14px;font-weight:700">${escapeHtml(brandName())}</p>
${parts.map((p) => p.html).join('\n')}
<div style="margin-top:24px;padding-top:12px;border-top:1px solid #dddddd">${[...notes, nfp].map((n) => `<p style="${small}">${escapeHtml(n)}</p>`).join('')}</div>
</div></body></html>`;
  return { text, html };
}

/**
 * @param {keyof typeof MAILS} id
 * @param {{ locale?: string, vars?: object, blocks?: object, draft?: { subject?: string, body?: string } }} [input]
 *   `draft`: words that are not saved yet, for the preview
 * @returns {{ subject: string, text: string, html: string }}
 */
export function renderMail(id, { locale = 'en', vars = {}, blocks = {}, draft = {} } = {}) {
  const mail = MAILS[id];
  if (!mail) throw new Error(`there is no mail "${id}"`);
  const all = { ...vars, brand: brandName() };
  const subject = oneLine(fill(draft.subject || mailWords(locale, `mail.${id}.subject`), all, oneLine)).slice(0, 200);
  const body = draft.body || mailWords(locale, `mail.${id}.body`);
  const parts = body.split(/\n{2,}/).map((raw) => paragraph(raw.trim(), all, blocks)).filter(Boolean);
  // A block that the words leave out still belongs in the mail.
  for (const name of mail.blocks || []) if (blocks[name] && !body.includes(`{${name}}`)) parts.push(blockOf(blocks[name]));
  const notes = (mail.added || []).map((key) => fill(mailWords(locale, `mail.fixed.${key}`), all));
  return { subject, ...mailFrame({ locale, parts: parts.filter(Boolean), notes }) };
}

/** As it looks, with invented values: for Site admin. */
export function sampleMail(id, { locale = 'en', draft = {}, base = '' } = {}) {
  const mail = MAILS[id];
  if (!mail) return null;
  const vars = Object.fromEntries(Object.entries(mail.sample).map(([k, v]) => [k, /url$/i.test(k) ? `${base}${v}` : v]));
  return renderMail(id, { locale, vars, draft, blocks: Object.fromEntries((mail.blocks || []).map((name) => [name, SAMPLE_BLOCKS[name]])) });
}

/** The language of somebody's mails: their own choice, or the site's. */
export function localeOf(user, config = {}) {
  const chosen = user?.locale || user?.notifyPrefs?.locale;
  return MAIL_TEXTS[chosen] ? chosen : MAIL_TEXTS[config.defaultLanguage] ? config.defaultLanguage : 'en';
}

/** A time for people, in their language, always in UTC: a server does not know where they are. */
export function whenFor(locale, seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  return `${new Intl.DateTimeFormat(TAGS[locale] || locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(n * 1000))} UTC`;
}
