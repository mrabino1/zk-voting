// NOT FOR PROFIT — civic public good, not a commercial product.
// Operator alerts. Background work (the rollup tick, mail, the writer lease)
// used to fail into the log only. An alert is a persisted record — severity,
// source, first and last seen, how many times, resolved — shown as a banner
// in the back office and /admin, sent to the super admin as a notice (email
// per their settings, de-duplicated), and optionally POSTed as JSON to a
// webhook the operator chooses (ALERT_WEBHOOK_URL or the /admin setting).
//
// Proactive checks run every minute on the active writer: node account L1
// balance, L1 RPC reachability, L2 health, the end of civic votes, writer lease,
// email delivery.
//
// Alert text comes from the locale catalogs (`notify.msg.*`). Nothing here
// names an upstream project, host or person: a fork sends its alerts only to
// the addresses its own operator configured.

import { createHmac, randomUUID } from 'node:crypto';

import { brandName } from './branding.mjs';
import { EVENTS } from './events.mjs';
import { notificationPrefs, superAdmins, translate } from './notify.mjs';
import { isPlatformOperator } from './roles.mjs';

export const SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
const RANK = { info: 0, warning: 1, critical: 2 };
const TOUCH_PERSIST_MS = 60_000;
const RENOTIFY_MS = 24 * 3600_000;
const KEEP_RESOLVED_MS = 30 * 24 * 3600_000;
const MAX_ALERTS = 200;
const TICK_FAILURES_BEFORE_ALERT = 3;
/** L1 takes the ballots of a civic vote for so long after its end, in seconds (`MAX_BATCH_AGE`). */
const LAST_BALLOTS = 15 * 60;
const WEI_PER_ETH = 10n ** 18n;

/** "0.0123" from wei, four decimals, no float rounding. */
export function formatEth(wei) {
  try {
    const v = BigInt(wei);
    const whole = v / WEI_PER_ETH;
    const frac = (v % WEI_PER_ETH).toString().padStart(18, '0').slice(0, 4);
    return `${whole}.${frac}`;
  } catch {
    return '';
  }
}

/** "0.05" → wei, or null for blank. Throws on anything else. */
export function parseEth(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const m = /^(\d{1,9})(?:\.(\d{1,18}))?$/.exec(s);
  if (!m) throw Object.assign(new Error('minimum balance must be a number of ETH, like 0.05'), { status: 400 });
  return BigInt(m[1]) * WEI_PER_ETH + BigInt((m[2] || '').padEnd(18, '0'));
}

/** http(s) URL, no credentials in it. Returns '' for blank; throws when unusable. */
export function normalizeWebhookUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  let url;
  try {
    url = new URL(s);
  } catch {
    throw Object.assign(new Error('the webhook must be a full http(s) URL'), { status: 400 });
  }
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw Object.assign(new Error('the webhook must be a full http(s) URL'), { status: 400 });
  }
  return url.toString();
}

export function alertMessage(alert, locale = 'en') {
  return translate(locale, `notify.msg.${alert.messageKey}`, alert.vars || {});
}

export function publicAlert(alert, locale = 'en') {
  if (!alert) return null;
  return {
    id: alert.id,
    key: alert.key,
    severity: alert.severity,
    source: alert.source,
    messageKey: alert.messageKey,
    vars: alert.vars || {},
    message: alertMessage(alert, locale),
    firstSeenAt: alert.firstSeenAt,
    lastSeenAt: alert.lastSeenAt,
    count: alert.count,
    resolvedAt: alert.resolvedAt || null,
    resolvedBy: alert.resolvedBy || null,
  };
}

/** Who sees the banner: platform operators and the clerks / staff who run elections. */
export function canSeeAlerts(store, user) {
  if (!user) return false;
  if (isPlatformOperator(user)) return true;
  return store.userHasAnyJurisdictionRole(user, ['clerk', 'election_staff']);
}

/**
 * @param {{ store, config, events, notifier, rollup?, writer?, mailer?, fetchFn?, nowMs?, log? }} deps
 */
export function createAlerts({
  store,
  config = {},
  events,
  notifier,
  rollup = null,
  writer = null,
  mailer = null,
  fetchFn = (...args) => fetch(...args),
  nowMs = () => Date.now(),
  log = () => {},
}) {
  const touchedAt = new Map();
  const tickFailures = new Map();
  let troubled = 0;
  let mailCounts = { sent: Number(mailer?.sendCount || 0), failed: Number(mailer?.failureCount || 0) };
  let lastStatus = { checkedAt: null, balance: null, l2: null, rollupEnabled: Boolean(rollup?.enabled), account: rollup?.client?.account || null };

  function list() {
    if (!Array.isArray(store.data.opsAlerts)) store.data.opsAlerts = [];
    return store.data.opsAlerts;
  }

  function settingsRow() {
    store.data.runtime = store.data.runtime || {};
    const row = store.data.runtime.alerts;
    return row && typeof row === 'object' ? row : {};
  }

  function envWebhook() {
    if (config.alertWebhookUrl !== undefined) return String(config.alertWebhookUrl || '').trim();
    if (process.env.NODE_ENV === 'test') return '';
    return String(process.env.ALERT_WEBHOOK_URL || '').trim();
  }

  function envSecret() {
    if (config.alertWebhookSecret !== undefined) return String(config.alertWebhookSecret || '');
    if (process.env.NODE_ENV === 'test') return '';
    return String(process.env.ALERT_WEBHOOK_SECRET || '');
  }

  function settings() {
    const row = settingsRow();
    const env = envWebhook();
    return {
      webhookUrl: env || String(row.webhookUrl || ''),
      webhookFromEnv: Boolean(env),
      webhookSigned: Boolean(envSecret()),
      minBalanceEth: row.minBalanceEth ? String(row.minBalanceEth) : '',
    };
  }

  async function saveSettings(body = {}) {
    const row = { ...settingsRow() };
    if (body.webhookUrl !== undefined) row.webhookUrl = normalizeWebhookUrl(body.webhookUrl);
    if (body.minBalanceEth !== undefined) {
      const wei = parseEth(body.minBalanceEth);
      row.minBalanceEth = wei == null ? '' : String(body.minBalanceEth).trim();
    }
    store.data.runtime = { ...(store.data.runtime || {}), alerts: row };
    await store.persist();
    return settings();
  }

  async function safePersist() {
    if (store.writerActive === false) return false;
    try {
      await store.persist();
      return true;
    } catch (err) {
      // A node that lost its lease cannot write; the alert still shows and still posts.
      log(`alert persist failed: ${err?.message || err}`);
      return false;
    }
  }

  async function postWebhook(event, alert) {
    const url = settings().webhookUrl;
    if (!url) return { skipped: true };
    const body = JSON.stringify({
      nfp: true,
      event,
      node: { name: brandName(), url: config.publicBaseUrl || null },
      alert: alert ? publicAlert(alert, 'en') : null,
      at: new Date(nowMs()).toISOString(),
    });
    const headers = { 'content-type': 'application/json', 'user-agent': 'zk-voting-node-alerts' };
    const secret = envSecret();
    if (secret) headers['x-zk-voting-signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    try {
      const res = await fetchFn(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`webhook answered ${res.status}`);
      return { ok: true, status: res.status };
    } catch (err) {
      log(`alert webhook failed: ${err?.message || err}`);
      return { ok: false, error: String(err?.message || err) };
    }
  }

  /** In-app notice (email per settings) to each super admin, in their language. */
  async function notifySuperAdmins(alert, kind) {
    for (const user of superAdmins(store)) {
      const { locale } = notificationPrefs(user);
      try {
        await notifier.notify({
          userIds: [user.id],
          key: 'alert',
          vars: {
            message: alertMessage(alert, locale),
            severity: translate(locale, `notify.severity.${alert.severity}`),
            first: new Date(alert.firstSeenAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
          },
          category: 'alerts',
          link: '/admin',
          urgent: alert.severity === 'critical',
        });
      } catch (err) {
        log(`alert notice failed: ${err?.message || err}`);
      }
    }
  }

  function openAlert(key) {
    return list().find((a) => a.key === key && !a.resolvedAt) || null;
  }

  /**
   * Raise (or refresh) the open alert for `key`. A new alert, or one that got more
   * severe, notifies the super admin and the webhook once; a still-open critical one
   * is re-sent once a day.
   */
  async function raise(key, { severity = 'warning', source = 'node', messageKey, vars = {} } = {}) {
    const now = nowMs();
    const sev = SEVERITIES.includes(severity) ? severity : 'warning';
    let alert = openAlert(key);
    let kind = null;
    if (!alert) {
      alert = {
        id: randomUUID(),
        key,
        severity: sev,
        source,
        messageKey,
        vars,
        firstSeenAt: now,
        lastSeenAt: now,
        count: 1,
        resolvedAt: null,
        notifiedAt: null,
      };
      list().push(alert);
      kind = 'raised';
    } else {
      alert.lastSeenAt = now;
      alert.count += 1;
      alert.messageKey = messageKey || alert.messageKey;
      alert.vars = vars;
      if (RANK[sev] > RANK[alert.severity]) {
        alert.severity = sev;
        kind = 'escalated';
      } else if (alert.severity === 'critical' && now - Number(alert.notifiedAt || 0) >= RENOTIFY_MS) {
        kind = 'reminder';
      }
    }
    if (kind) {
      alert.notifiedAt = now;
      touchedAt.set(key, now);
      await safePersist();
      await notifySuperAdmins(alert, kind);
      await postWebhook(`alert.${kind}`, alert);
    } else if (now - Number(touchedAt.get(key) || 0) >= TOUCH_PERSIST_MS) {
      touchedAt.set(key, now);
      await safePersist();
    }
    return alert;
  }

  async function resolve(key, { by = null } = {}) {
    const alert = openAlert(key);
    if (!alert) return null;
    return closeAlert(alert, by);
  }

  async function closeAlert(alert, by) {
    alert.resolvedAt = nowMs();
    alert.resolvedBy = by;
    touchedAt.delete(alert.key);
    prune();
    await safePersist();
    await postWebhook('alert.resolved', alert);
    return alert;
  }

  async function resolveById(id, { by = null } = {}) {
    const alert = list().find((a) => a.id === id);
    if (!alert) throw Object.assign(new Error('alert not found'), { status: 404 });
    if (alert.resolvedAt) return alert;
    return closeAlert(alert, by);
  }

  function prune() {
    const now = nowMs();
    const kept = list().filter((a) => !a.resolvedAt || now - Number(a.resolvedAt) < KEEP_RESOLVED_MS);
    kept.sort((a, b) => Number(b.lastSeenAt) - Number(a.lastSeenAt));
    store.data.opsAlerts = kept.filter((a, i) => !a.resolvedAt || i < MAX_ALERTS);
  }

  function visible({ recentMs = 7 * 24 * 3600_000 } = {}) {
    const now = nowMs();
    return list()
      .filter((a) => !a.resolvedAt || now - Number(a.resolvedAt) < recentMs)
      .sort((a, b) => Number(Boolean(a.resolvedAt)) - Number(Boolean(b.resolvedAt)) || RANK[b.severity] - RANK[a.severity] || Number(b.lastSeenAt) - Number(a.lastSeenAt))
      .slice(0, 50);
  }

  // ---------------------------------------------------------------- checks

  async function checkBalance() {
    if (typeof rollup?.funding !== 'function' || !rollup.client) return;
    let funding;
    try {
      funding = await rollup.funding();
    } catch {
      lastStatus.balance = null;
      await raise('l1_rpc', { severity: 'critical', source: 'l1', messageKey: 'l1Unreachable', vars: {} });
      return;
    }
    await resolve('l1_rpc');
    if (!funding) return;
    const eth = formatEth(funding.balanceWei);
    lastStatus.balance = {
      level: funding.level,
      balanceWei: funding.balanceWei,
      gasPriceWei: funding.gasPriceWei,
      electionsLeft: funding.electionsLeft,
      eth,
      account: funding.account || null,
    };
    let minWei = null;
    try {
      minWei = parseEth(settingsRow().minBalanceEth);
    } catch {
      minWei = null;
    }
    const low = minWei != null ? BigInt(funding.balanceWei) < minWei : funding.level !== 'ok';
    if (funding.level === 'empty') {
      await raise('l1_balance', { severity: 'critical', source: 'l1', messageKey: 'l1BalanceEmpty', vars: { eth } });
    } else if (low) {
      await raise('l1_balance', { severity: 'warning', source: 'l1', messageKey: 'l1BalanceLow', vars: { eth } });
    } else {
      await resolve('l1_balance');
    }
  }

  async function checkL2() {
    if (!rollup?.enabled || typeof rollup.l2Health !== 'function') return;
    const health = await rollup.l2Health();
    lastStatus.l2 = health;
    if (['ok', 'unconfigured', 'unknown'].includes(health.status)) {
      // It answers, but something keeps it from its work, and not only for a moment.
      const [trouble] = (await rollup.l2Troubles?.()) || [];
      troubled = trouble ? troubled + 1 : 0;
      if (troubled < TICK_FAILURES_BEFORE_ALERT) return void (trouble || (await resolve('l2_health')));
      await raise('l2_health', { severity: 'warning', source: 'l2', messageKey: 'l2Unhealthy', vars: { status: trouble.slice(0, 200) } });
      return;
    }
    await raise('l2_health', {
      severity: health.status === 'unreachable' ? 'critical' : 'warning',
      source: 'l2',
      messageKey: 'l2Unhealthy',
      vars: { status: health.reason || health.status },
    });
  }

  /**
   * Around the end of a civic vote nothing may keep its last ballots from L1: what is not there a
   * quarter of an hour later never counts. So then everything that is in the way is urgent.
   */
  async function checkLastBallots() {
    if (typeof rollup?.l2Health !== 'function') return;
    const now = Math.floor(config.nowFn?.() ?? nowMs() / 1000);
    const ending = (store.listElections?.() || []).filter((e) => {
      const left = Number(e.cutoffTime) - now;
      return e.rollup?.electionId && !e.rollup.result && !e.cancelled && left <= LAST_BALLOTS && left > -LAST_BALLOTS;
    });
    const why = ending.length ? await whatIsWrong() : null;
    for (const e of ending) if (why) await raise(`last_ballots:${e.id}`, { severity: 'critical', source: 'l2', messageKey: 'lastBallots', vars: { title: e.title, status: why } });
    // Over, or in order again.
    for (const a of list()) {
      if (a.resolvedAt || !a.key.startsWith('last_ballots:')) continue;
      if (!why || !ending.some((e) => a.key.endsWith(e.id))) await resolve(a.key);
    }
  }

  /** What keeps ballots from L1 now, in a few words, or null. */
  async function whatIsWrong() {
    const health = await rollup.l2Health();
    if (!['ok', 'unconfigured', 'unknown'].includes(health.status)) return health.reason || health.status;
    return (await rollup.l2Troubles?.())?.[0]?.slice(0, 200) ?? null;
  }

  async function checkWriter() {
    if (!writer?.enabled || !writer.active || writer.draining || !writer.lease) return;
    if (typeof writer.lease.holds === 'function' && !writer.lease.holds()) {
      await raise('writer_lease', { severity: 'critical', source: 'node', messageKey: 'writerLeaseLost', vars: {} });
    } else {
      await resolve('writer_lease');
    }
  }

  async function checkMail() {
    if (!mailer) return;
    const now = { sent: Number(mailer.sendCount || 0), failed: Number(mailer.failureCount || 0) };
    const failed = now.failed - mailCounts.failed;
    const sent = now.sent - mailCounts.sent;
    mailCounts = now;
    if (failed > 0) {
      await raise('email_delivery', { severity: 'warning', source: 'mail', messageKey: 'emailFailing', vars: { count: failed } });
    } else if (sent > 0) {
      await resolve('email_delivery');
    }
  }

  /** Every proactive check. Never throws. */
  async function check() {
    if (store.writerActive === false) return lastStatus;
    for (const fn of [checkWriter, checkBalance, checkL2, checkLastBallots, checkMail]) {
      try {
        await fn();
      } catch (err) {
        log(`alert check failed: ${err?.message || err}`);
      }
    }
    lastStatus = { ...lastStatus, checkedAt: nowMs(), rollupEnabled: Boolean(rollup?.enabled), account: rollup?.client?.account || null };
    return lastStatus;
  }

  function status() {
    return { ...lastStatus };
  }

  // ----------------------------------------------------------- subscribers

  events?.on(EVENTS.ROLLUP_TICK_FAILED, async ({ electionId, message }) => {
    const n = (tickFailures.get(electionId) || 0) + 1;
    tickFailures.set(electionId, n);
    if (n < TICK_FAILURES_BEFORE_ALERT) return;
    const election = store.getElection(electionId);
    const reason = String(message || 'error').slice(0, 200);
    await raise(`rollup_tick:${electionId}`, {
      severity: /insufficient funds|exceeds the balance|gas required exceeds/i.test(reason) ? 'critical' : 'warning',
      source: 'rollup',
      messageKey: 'rollupTickFailed',
      vars: { title: election?.title || String(electionId), reason },
    });
  });
  events?.on(EVENTS.ROLLUP_TICK_OK, async ({ electionId }) => {
    tickFailures.delete(electionId);
    if (openAlert(`rollup_tick:${electionId}`)) await resolve(`rollup_tick:${electionId}`);
  });
  events?.on(EVENTS.BALLOTS_TOO_LATE, async ({ electionId, count }) => {
    await raise(`too_late:${electionId}`, { severity: 'critical', source: 'l2', messageKey: 'ballotsTooLate', vars: { title: store.getElection(electionId)?.title || String(electionId), count } });
  });
  events?.on(EVENTS.MAIL_FAILED, async ({ failed }) => {
    await raise('email_delivery', { severity: 'warning', source: 'mail', messageKey: 'emailFailing', vars: { count: failed || 1 } });
  });
  events?.on(EVENTS.MAIL_SENT, async () => {
    if (openAlert('email_delivery')) await resolve('email_delivery');
  });

  return {
    raise,
    resolve,
    resolveById,
    visible,
    check,
    status,
    settings,
    saveSettings,
    postWebhook,
    publicAlert,
  };
}
