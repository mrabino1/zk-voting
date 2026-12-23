// NOT FOR PROFIT — civic public good, not a commercial product.
// Notifications: an in-app notice for every event, and an email when the
// person asked for one. Email goes through the node mailer (src/mailer.mjs),
// grouped per person: at most one message per digest window, and at most
// NOTIFY_EMAIL_PER_MINUTE messages a minute for the whole node, so a busy
// election cannot flood the mail provider or an inbox. Urgent duty notices
// (a guardian reminder, a failed tally) skip the per-person window but not
// the node-wide cap. With no mail provider configured, notices stay in-app
// and nothing is queued.
//
// A notice never carries a ballot choice. Copy comes from the website
// locale catalogs (public/locales/*.js, `notify.*`) in the person's language.

import { randomUUID } from 'node:crypto';

import { brandName, escapeHtml } from './branding.mjs';
import { mailFrame } from './mails/index.mjs';
import { ownText } from './ownTexts.mjs';
import en from '../public/locales/en.js';
import es from '../public/locales/es.js';
import zh from '../public/locales/zh.js';
import fil from '../public/locales/fil.js';
import vi from '../public/locales/vi.js';
import ar from '../public/locales/ar.js';
import fr from '../public/locales/fr.js';
import ko from '../public/locales/ko.js';
import pt from '../public/locales/pt.js';
import hi from '../public/locales/hi.js';

export const CATALOGS = Object.freeze({ en, es, zh, fil, vi, ar, fr, ko, pt, hi });
export const NOTIFY_LOCALES = Object.freeze(Object.keys(CATALOGS));

/** voting: elections the person is on the roll for. duties: office work. alerts: node health (super admin). */
export const NOTIFY_CATEGORIES = Object.freeze(['voting', 'duties', 'alerts']);
export const NOTIFY_CHANNELS = Object.freeze(['email', 'inapp']);
/** @type {Readonly<{ voting: string, duties: string, alerts: string, locale: string }>} */
export const DEFAULT_NOTIFY_PREFS = Object.freeze({ voting: 'email', duties: 'email', alerts: 'email', locale: 'en' });

/** Notice types that already send their own email (role promotion, API key, outcome PDF). */
const MAILED_ELSEWHERE = new Set(['role_promoted', 'api_key_created', 'outcome_report']);
/** Older notice types with no category: what the voter sees about their own registration. */
const VOTER_TYPES = new Set(['registration_pending', 'registered', 'registration_denied', 'disqualified', 'recovery_pending', 'recovery_approved', 'election_cancelled', 'register_again']);

const MAX_QUEUED_PER_RECIPIENT = 100;
const DIGEST_LIST_LIMIT = 20;
const MAX_ATTEMPTS = 3;

/** The words that come with the software for a key, or undefined. */
export const lookupText = (locale, key) => lookup(CATALOGS[locale], key);

function lookup(dict, key) {
  let cur = dict;
  for (const part of String(key).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** Server-side `t()` over the same catalogs the website uses. `{brand}` is the site name. */
export function translate(locale, key, vars = {}) {
  const code = CATALOGS[locale] ? locale : 'en';
  // The site's own words first (siteTexts.mjs).
  const words = (k) => ownText(code, k) ?? lookup(CATALOGS[code], k) ?? ownText('en', k) ?? lookup(en, k);
  let template = vars && Number(vars.count) === 1 ? words(`${key}_one`) : undefined;
  template ??= words(key);
  if (template == null) return key;
  const all = { brand: brandName(), ...(vars || {}) };
  return template.replace(/\{(\w+)\}/g, (match, name) => (all[name] == null ? match : String(all[name])));
}

/**
 * A notice to one person about their own registration, in their language. It keeps `key` and
 * `vars`, so that a page can write it anew for somebody who reads the site in another one. A var
 * named `reasonKey` is the key of a text, which stands for {reason}.
 */
export function tell(store, { userId, key, vars = {}, type, electionId = null, link = '', category = 'voting', persist = true }) {
  const user = store.getUser(userId);
  if (!user) return null;
  const { locale } = notificationPrefs(user);
  const words = Object.fromEntries(Object.entries(vars).map(([k, v]) => (k.endsWith('Key') ? [k.slice(0, -3), translate(locale, v)] : [k, v])));
  const text = (part) => translate(locale, `notify.${key}${part}`, words);
  return store.addNotification({ userId, type, title: text('Title'), body: text('Body'), electionId, key, vars, category, link, persist });
}

/** Seconds → "2026-12-11 17:00 UTC". Plain and the same in every language. */
export function formatWhen(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function notificationPrefs(user) {
  const raw = user?.notifyPrefs && typeof user.notifyPrefs === 'object' ? user.notifyPrefs : {};
  const out = { ...DEFAULT_NOTIFY_PREFS };
  for (const c of NOTIFY_CATEGORIES) if (NOTIFY_CHANNELS.includes(raw[c])) out[c] = raw[c];
  if (CATALOGS[raw.locale]) out.locale = raw.locale;
  return out;
}

export function emailOf(user) {
  const to = String(user?.contactEmail || user?.email || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) ? to : '';
}

// ------------------------------------------------------------- recipients

export function superAdmins(store) {
  return store.listUsers().filter((u) => u && u.role === 'platform_super_admin');
}

/** People holding one of `roles` on a jurisdiction (grants resolved to users). */
export function jurisdictionOfficers(store, jurisdictionId, roles) {
  const wanted = new Set(roles);
  const jurisdiction = jurisdictionId ? store.getJurisdiction(jurisdictionId) : null;
  const out = new Map();
  for (const grant of jurisdiction?.officers || []) {
    if (!wanted.has(grant.role)) continue;
    const user = store.resolveOfficerUser({ userId: grant.userId, handle: grant.handle, address: grant.address });
    if (user) out.set(user.id, user);
  }
  return [...out.values()];
}

/** The election's admins: clerks and election staff of its jurisdiction. */
export function electionAdmins(store, election) {
  return jurisdictionOfficers(store, election?.jurisdictionId, ['clerk', 'election_staff']);
}

export function tallyOperators(store, jurisdictionId) {
  const out = new Map();
  for (const u of store.listUsers()) if (u?.role === 'tally_operator') out.set(u.id, u);
  for (const u of jurisdictionOfficers(store, jurisdictionId, ['tally_operator'])) out.set(u.id, u);
  return [...out.values()];
}

/** People on the roll who signed in to register (never a commitment, never a ballot). */
export function electionVoterIds(store, electionId) {
  const id = String(electionId);
  const ids = new Set();
  for (const link of store.data.identityLinks || []) {
    if (link && !link.is_deleted && String(link.electionId) === id && link.userId) ids.add(link.userId);
  }
  return [...ids];
}

// ----------------------------------------------------------------- service

/** One mail with one or several notices, in the frame that all mails have. */
function noticeMail(locale, { lead, items, footer, cta, link, more }) {
  const p = (text) => ({ text, html: `<p style="margin:0 0 16px;font-size:16px;line-height:1.5">${escapeHtml(text)}</p>` });
  const go = (href, label) => ({ text: label === href ? href : `${label}: ${href}`, html: `<p style="margin:0 0 16px"><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></p>` });
  return mailFrame({
    locale,
    parts: [
      ...(lead ? [p(lead)] : []),
      ...items.flatMap((i) => [
        { text: `${i.title}\n${i.body}`, html: `<h2 style="margin:20px 0 4px;font-size:17px">${escapeHtml(i.title)}</h2><p style="margin:0 0 8px;font-size:16px;line-height:1.5">${escapeHtml(i.body)}</p>` },
        ...(i.link ? [go(i.link, i.link)] : []),
      ]),
      ...(more ? [p(more)] : []),
      ...(link ? [go(link, cta)] : []),
    ],
    notes: [footer],
  });
}

/**
 * @param {{ store, mailer, config, events?, log?, nowMs?: () => number }} deps
 */
export function createNotifier({ store, mailer, config = {}, events = null, log = () => {}, nowMs = () => Date.now() }) {
  // Asked each time: both can change in Site admin.
  const digestWindowMs = () => Math.max(0, Number(config.notifyDigestMinutes ?? 15) || 0) * 60_000;
  const perFlush = () => Math.max(1, Number(config.notifyEmailPerMinute ?? 60) || 60);

  function state() {
    if (!store.data.notifyState || typeof store.data.notifyState !== 'object') store.data.notifyState = {};
    const s = store.data.notifyState;
    if (!s.lastEmailAt || typeof s.lastEmailAt !== 'object') s.lastEmailAt = {};
    return s;
  }

  function queue() {
    if (!Array.isArray(store.data.notifyQueue)) store.data.notifyQueue = [];
    return store.data.notifyQueue;
  }

  /** A real provider (SES), or the test capture mailer. Otherwise notices stay in-app. */
  function mailEnabled() {
    return Boolean(mailer && (mailer.ready || config.captureEmail || config.notifyCaptureEmail));
  }

  function publicLink(path) {
    const base = String(config.publicBaseUrl || '').replace(/\/+$/, '');
    if (!path) return '';
    return base ? `${base}${path}` : path;
  }

  function categoryOf(n, category) {
    if (NOTIFY_CATEGORIES.includes(category)) return category;
    if (NOTIFY_CATEGORIES.includes(n?.category)) return n.category;
    return VOTER_TYPES.has(n?.type) ? 'voting' : 'duties';
  }

  function enqueue(entry) {
    const q = queue();
    const recipient = entry.userId || `email:${entry.to}`;
    const mine = q.filter((e) => (e.userId || `email:${e.to}`) === recipient);
    if (mine.length >= MAX_QUEUED_PER_RECIPIENT) q.splice(q.indexOf(mine[0]), 1);
    q.push({ id: randomUUID(), attempts: 0, createdAt: nowMs(), ...entry });
  }

  /** store.addNotification hook: queue the email when this person wants one. */
  function onNotification(n, { category, urgent, mailed } = {}) {
    if (!n?.userId || mailed || MAILED_ELSEWHERE.has(n.type) || !mailEnabled()) return;
    const user = store.getUser(n.userId);
    if (!user || !emailOf(user)) return;
    const cat = categoryOf(n, category);
    if (notificationPrefs(user)[cat] !== 'email') return;
    enqueue({
      userId: user.id,
      category: cat,
      urgent: Boolean(urgent),
      title: String(n.title || ''),
      body: String(n.body || ''),
      link: n.link ? publicLink(n.link) : '',
    });
  }

  /**
   * One notice for each person in `userIds` (in their language), and an email to
   * each address in `emails` (people who are not node users, e.g. a guardian).
   * `key` names `notify.<key>Title` / `notify.<key>Body`.
   */
  async function notify({ userIds = [], emails = [], key, vars = {}, category = 'duties', electionId = null, link = '', urgent = false, titleKey = null }) {
    const seen = new Set();
    let count = 0;
    for (const id of userIds) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const user = store.getUser(id);
      if (!user) continue;
      const { locale } = notificationPrefs(user);
      const plainTitle = translate(locale, `notify.${key}Title`, vars);
      const title = titleKey ? translate(locale, titleKey, { ...vars, title: plainTitle }) : plainTitle;
      await store.addNotification({
        userId: user.id,
        type: key,
        title,
        body: translate(locale, `notify.${key}Body`, vars),
        electionId,
        key,
        vars,
        category,
        link,
        urgent,
        persist: false,
      });
      count += 1;
    }
    const addresses = new Set(
      emails.map((e) => String(e || '').trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)),
    );
    if (mailEnabled()) {
      // Nobody knows the language of somebody without an account: the one that the site starts with.
      const locale = CATALOGS[config.defaultLanguage] ? config.defaultLanguage : 'en';
      for (const to of addresses) {
        const plainTitle = translate(locale, `notify.${key}Title`, vars);
        enqueue({
          to,
          locale,
          category,
          urgent: Boolean(urgent),
          title: titleKey ? translate(locale, titleKey, { ...vars, title: plainTitle }) : plainTitle,
          body: translate(locale, `notify.${key}Body`, vars),
          link: link ? publicLink(link) : '',
        });
      }
    }
    if ((count || addresses.size) && store.writerActive !== false) await store.persist();
    return { notified: count, emailed: addresses.size };
  }

  function renderMail(locale, items) {
    const footer = translate(locale, 'notify.emailFooter');
    const cta = translate(locale, 'notify.emailOpen');
    const link = publicLink('/me#messages');
    if (items.length === 1) {
      const [item] = items;
      return {
        subject: `${brandName()}: ${item.title}`,
        ...noticeMail(locale, { lead: '', items, footer, cta, link: item.link ? '' : link }),
      };
    }
    const shown = items.slice(0, DIGEST_LIST_LIMIT);
    const rest = items.length - shown.length;
    return {
      subject: translate(locale, 'notify.digestSubject', { count: items.length }),
      ...noticeMail(locale, {
        lead: translate(locale, 'notify.digestLead'),
        items: shown,
        footer,
        cta,
        link,
        more: rest > 0 ? translate(locale, 'notify.digestMore', { count: rest }) : '',
      }),
    };
  }

  /**
   * Send what is due. Called every minute by the server; tests call it directly.
   * Returns { sent, failed, waiting, dropped }.
   */
  async function flush() {
    const out = { sent: 0, failed: 0, waiting: 0, dropped: 0 };
    if (store.writerActive === false) return out;
    const q = queue();
    if (!q.length) return out;
    if (!mailEnabled()) {
      out.dropped = q.length;
      q.length = 0;
      await store.persist();
      return out;
    }
    const now = nowMs();
    const s = state();
    const groups = new Map();
    for (const entry of q) {
      const key = entry.userId || `email:${entry.to}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    const ordered = [...groups.entries()].sort(
      ([, a], [, b]) => Number(b.some((e) => e.urgent)) - Number(a.some((e) => e.urgent)),
    );
    const done = new Set();
    let budget = perFlush();
    let lastError = null;
    for (const [key, entries] of ordered) {
      const urgent = entries.some((e) => e.urgent);
      if (budget <= 0) {
        out.waiting += entries.length;
        continue;
      }
      if (!urgent && now - Number(s.lastEmailAt[key] || 0) < digestWindowMs()) {
        out.waiting += entries.length;
        continue;
      }
      let to = '';
      let locale = 'en';
      let items = entries;
      if (entries[0].userId) {
        const user = store.getUser(entries[0].userId);
        const prefs = notificationPrefs(user);
        to = user ? emailOf(user) : '';
        locale = prefs.locale;
        // Settings may have changed since the notice was queued.
        items = entries.filter((e) => prefs[e.category] === 'email');
      } else {
        to = entries[0].to;
        locale = entries[0].locale || 'en';
      }
      if (!to || !items.length) {
        for (const e of entries) done.add(e.id);
        out.dropped += entries.length;
        continue;
      }
      const mail = renderMail(locale, items);
      try {
        await mailer.send({ to, subject: mail.subject, text: mail.text, html: mail.html, meta: { purpose: 'notification', count: items.length } });
        for (const e of entries) done.add(e.id);
        s.lastEmailAt[key] = now;
        out.sent += 1;
        budget -= 1;
      } catch (err) {
        lastError = err;
        out.failed += 1;
        budget -= 1;
        for (const e of entries) {
          e.attempts = Number(e.attempts || 0) + 1;
          if (e.attempts >= MAX_ATTEMPTS) {
            done.add(e.id);
            out.dropped += 1;
          }
        }
        log(`notification email failed: ${err?.message || err}`);
      }
    }
    if (done.size) store.data.notifyQueue = q.filter((e) => !done.has(e.id));
    // Forget digest clocks that cannot matter any more.
    for (const [key, at] of Object.entries(s.lastEmailAt)) {
      if (now - Number(at) > Math.max(digestWindowMs(), 60_000) * 4) delete s.lastEmailAt[key];
    }
    if (out.sent || out.failed || done.size) await store.persist();
    if (out.failed) events?.emit('mail.failed', { failed: out.failed, error: String(lastError?.message || lastError || '') });
    else if (out.sent) events?.emit('mail.sent', { sent: out.sent });
    return out;
  }

  async function setPrefs(user, body = {}) {
    const next = notificationPrefs(user);
    for (const c of NOTIFY_CATEGORIES) {
      if (body[c] != null) {
        if (!NOTIFY_CHANNELS.includes(body[c])) {
          const err = new Error(`${c} must be email or inapp`);
          err.status = 400;
          throw err;
        }
        next[c] = body[c];
      }
    }
    if (body.locale != null && CATALOGS[body.locale]) next.locale = body.locale;
    user.notifyPrefs = next;
    await store.persist();
    return next;
  }

  store.notificationHook = onNotification;

  return { notify, flush, setPrefs, prefs: notificationPrefs, mailEnabled, onNotification, translate };
}
