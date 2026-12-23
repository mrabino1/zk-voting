// NOT FOR PROFIT — civic public good, not a commercial product.
// Event bus → notices → email (digest, rate limit, settings), lifecycle events,
// guardian reminders, poll events, operator alerts and the alert webhook.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { alertMessage, createAlerts, formatEth, normalizeWebhookUrl, parseEth } from '../src/alerts.mjs';
import { createEventBus } from '../src/events.mjs';
import { createNotifier, translate } from '../src/notify.mjs';
import { lasts } from '../src/rollup/purse.mjs';
import { RollupService } from '../src/rollup/service.mjs';
import { createApp } from '../src/server.mjs';

const HOUR = 3600;
const DAY = 24 * HOUR;
const T0 = 1_900_000_000;

let tmp;
let created;
let store;
let mailer;
let server;
let base;
let nowSec = T0;
const webhookCalls = [];

function listen(application) {
  return new Promise((resolve, reject) => {
    const s = application.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
}

function applyCookies(res, jar) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) {
    const pair = c.split(';')[0];
    const i = pair.indexOf('=');
    if (i !== -1) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}

async function api(method, url, { body, jar } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(jar ? { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (jar) applyCookies(res, jar);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function user(handle, role = 'voter', contactEmail = `${handle}@example.org`) {
  const existing = store.getUserByHandle(handle);
  if (existing) return existing;
  const u = store.createUser({ handle, role });
  u.contactEmail = contactEmail;
  return u;
}

function noticesFor(u, key) {
  return store.listNotifications(u.id).filter((n) => !key || n.key === key);
}

describe('notifications and operator alerts', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-notify-'));
    created = await createApp({
      dataDir: tmp,
      allowDevLogin: true,
      adminHandle: 'admin',
      quiet: true,
      port: 0,
      publicBaseUrl: 'http://vote.test',
      nowFn: () => nowSec,
      notifyDigestMinutes: 0,
      alertFetch: async (url, init) => {
        webhookCalls.push({ url, init, body: JSON.parse(init.body) });
        return { ok: true, status: 200 };
      },
    });
    store = created.store;
    mailer = created.mailer;
    server = await listen(created.app);
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  beforeEach(() => {
    webhookCalls.length = 0;
  });

  test('the event bus runs every subscriber and isolates a failing one', async () => {
    const logs = [];
    const bus = createEventBus({ log: (m) => logs.push(m) });
    const seen = [];
    bus.on('x.y', () => {
      throw new Error('boom');
    });
    bus.on('x.y', (p) => seen.push(['typed', p.n]));
    bus.on('*', (_p, type) => seen.push(['any', type]));
    await bus.emit('x.y', { n: 1 });
    assert.deepEqual(seen, [
      ['typed', 1],
      ['any', 'x.y'],
    ]);
    assert.match(logs[0], /boom/);
    await bus.emit('nobody.listens');
  });

  test('a civic vote opening notifies voters in their language and emails them once', async () => {
    const clerk = user('clerk-a', 'voter');
    const jurisdiction = await store.createJurisdiction({ name: 'Example County' });
    jurisdiction.officers = [{ role: 'clerk', userId: clerk.id }];
    const voter = user('voter-a');
    const voterEs = user('voter-es');
    voterEs.notifyPrefs = { locale: 'es' };
    const quietVoter = user('voter-inapp');
    quietVoter.notifyPrefs = { voting: 'inapp' };
    const election = {
      id: 'e-open-1',
      shortCode: 'OPEN1',
      title: 'Library levy',
      jurisdictionId: jurisdiction.id,
      startTime: nowSec + HOUR,
      cutoffTime: nowSec + 3 * DAY,
      tally: null,
    };
    store.data.elections.push(election);
    for (const u of [voter, voterEs, quietVoter]) {
      store.data.identityLinks.push({ userId: u.id, electionId: election.id, identityCommitment: '1' });
    }
    // First scan on a node only records what is true; nothing is announced yet.
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(voter, 'electionOpened').length, 0);

    nowSec += 2 * HOUR;
    await created.lifecycle.scan(nowSec);
    const [opened] = noticesFor(voter, 'electionOpened');
    assert.ok(opened, 'voter got an in-app notice');
    assert.equal(opened.title, 'Voting is open: Library levy');
    assert.equal(opened.category, 'voting');
    assert.equal(noticesFor(voterEs, 'electionOpened')[0].title, 'La votación está abierta: Library levy');
    assert.equal(noticesFor(quietVoter, 'electionOpened').length, 1, 'in-app only still gets the notice');
    assert.equal(noticesFor(clerk, 'electionOpened').length, 0, 'opening is for voters');

    // Same state again: the ledger keeps it to one notice.
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(voter, 'electionOpened').length, 1);

    const before = mailer.sent.length;
    const flushed = await created.notifier.flush();
    assert.equal(flushed.sent, 2);
    const mails = mailer.sent.slice(before);
    const toVoter = mails.find((m) => m.to === voter.contactEmail);
    assert.match(toVoter.subject, /Voting is open: Library levy/);
    assert.match(toVoter.text, /http:\/\/vote\.test\/e\/OPEN1/);
    assert.match(toVoter.text, /NOT FOR PROFIT/);
    assert.equal(toVoter.meta.purpose, 'notification');
    assert.ok(mails.find((m) => m.to === voterEs.contactEmail).subject.includes('La votación está abierta'));
    assert.equal(mails.some((m) => m.to === quietVoter.contactEmail), false, 'in-app only gets no email');
    assert.equal(store.data.notifyQueue.length, 0);

    // Closing soon, closed (voters + clerk), results.
    nowSec = election.cutoffTime - 2 * HOUR;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(voter, 'electionClosingSoon').length, 1);
    nowSec = election.cutoffTime + 60;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(voter, 'electionClosed').length, 1);
    assert.equal(noticesFor(clerk, 'electionClosed').length, 1);
    election.tally = { counts: [1, 2] };
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(voter, 'electionResults').length, 1);
    assert.equal(noticesFor(clerk, 'electionResults').length, 1);
  });

  test('an old notice type still goes by email per the person’s settings', async () => {
    const v = user('legacy-voter');
    await store.addNotification({ userId: v.id, type: 'registered', title: 'You are registered', body: 'Registered.' });
    const q = store.data.notifyQueue.filter((e) => e.userId === v.id);
    assert.equal(q.length, 1);
    assert.equal(q[0].category, 'voting');
    // Already mailed elsewhere: no second message.
    await store.addNotification({ userId: v.id, type: 'role_promoted', title: 'Promoted', body: 'x' });
    assert.equal(store.data.notifyQueue.filter((e) => e.userId === v.id).length, 1);
    await created.notifier.flush();
  });

  test('pending registration requests reach registrars as one digest a day', async () => {
    const registrar = user('registrar-b');
    const jurisdiction = await store.createJurisdiction({ name: 'Digest Town' });
    jurisdiction.officers = [{ role: 'registrar', userId: registrar.id }];
    const election = { id: 'e-reg-1', title: 'Digest vote', jurisdictionId: jurisdiction.id, startTime: nowSec + 5 * DAY, cutoffTime: nowSec + 9 * DAY };
    store.data.elections.push(election);
    const at = new Date(nowSec * 1000).toISOString();
    for (let i = 0; i < 3; i += 1) {
      store.data.registrationRequests.push({ id: `r${i}`, electionId: election.id, userId: `u${i}`, status: 'pending', requestedAt: at });
    }
    await created.lifecycle.scan(nowSec);
    const [digest] = noticesFor(registrar, 'registrationDigest');
    assert.equal(digest.body, '3 people have asked to take part in Digest vote. Look at their requests.');
    await created.lifecycle.scan(nowSec + HOUR);
    assert.equal(noticesFor(registrar, 'registrationDigest').length, 1, 'once per digest window');
    // Nothing new after a day: still no second digest.
    await created.lifecycle.scan(nowSec + 2 * DAY);
    assert.equal(noticesFor(registrar, 'registrationDigest').length, 1);
    store.data.registrationRequests.push({
      id: 'r9',
      electionId: election.id,
      userId: 'u9',
      status: 'pending',
      requestedAt: new Date((nowSec + 2 * DAY + 10) * 1000).toISOString(),
    });
    await created.lifecycle.scan(nowSec + 3 * DAY + 20);
    assert.equal(noticesFor(registrar, 'registrationDigest').length, 2);
  });

  test('guardian reminders escalate to the election admins and then the super admin', async () => {
    const guardianUser = user('guardian-c');
    const clerk = user('clerk-c');
    const admin = store.getUserByHandle('admin');
    const jurisdiction = await store.createJurisdiction({ name: 'Guardian City' });
    jurisdiction.officers = [{ role: 'clerk', userId: clerk.id }];
    const election = {
      id: 'e-guard-1',
      title: 'Guarded vote',
      jurisdictionId: jurisdiction.id,
      startTime: nowSec - 2 * DAY,
      cutoffTime: nowSec - DAY,
      rollup: {
        electionId: 7,
        guardians: [
          { index: 1, label: 'G1', userId: guardianUser.id },
          { index: 2, label: 'G2', contactEmail: 'g2@example.org' },
        ],
      },
    };
    store.data.elections.push(election);
    const start = nowSec;
    const emit = () => created.events.emit('rollup.threshold_not_met', { electionId: election.id, posted: 1, threshold: 2 });
    await emit();
    const [first] = noticesFor(guardianUser, 'guardianDecrypt');
    assert.match(first.body, /1 of the 2 guardians who are needed/);
    assert.equal(noticesFor(clerk, 'guardianDecrypt').length, 0, 'stage 0 goes to guardians');
    assert.ok(store.data.notifyQueue.some((e) => e.to === 'g2@example.org'), 'guardian without an account is emailed');
    await emit();
    assert.equal(noticesFor(guardianUser, 'guardianDecrypt').length, 1, 'repeated ticks do not repeat the notice');

    nowSec = start + DAY + 1;
    await emit();
    assert.equal(noticesFor(clerk, 'guardianDecrypt').length, 1);
    assert.match(noticesFor(clerk, 'guardianDecrypt')[0].title, /^Reminder: /);
    assert.equal(noticesFor(admin, 'guardianDecrypt').length, 0);

    nowSec = start + 3 * DAY + 1;
    await emit();
    const urgent = noticesFor(admin, 'guardianDecrypt');
    assert.equal(urgent.length, 1);
    assert.match(urgent[0].title, /^Urgent: /);
    assert.ok(store.data.notifyQueue.some((e) => e.userId === guardianUser.id && e.urgent));
    await created.notifier.flush();
  });

  test('token polls notify the super admin and tally operators through to the tally', async () => {
    const op = user('tally-op-d', 'tally_operator');
    const admin = store.getUserByHandle('admin');
    const poll = {
      id: 'p-1',
      title: 'Treasury grant',
      jurisdictionId: null,
      pollParamsHash: '0xabc',
      state: 'SCHEDULED',
      startTime: nowSec + HOUR,
      cutoffTime: nowSec + 2 * DAY,
    };
    store.data.polls.push(poll);
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollScheduled').length, 1);
    assert.equal(noticesFor(admin, 'pollScheduled').length, 1);
    nowSec += 2 * HOUR;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollOpened').length, 1);
    nowSec = poll.cutoffTime - HOUR;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollClosingSoon').length, 1);
    nowSec = poll.cutoffTime + 1;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollClosed').length, 1);
    assert.equal(noticesFor(op, 'pollTallyDue').length, 1);
    nowSec += DAY + 1;
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollTallyDue').length, 2, 'a reminder after a day');

    // A routine refusal is not a failure; a real error is, once an hour.
    await created.events.emit('poll.tally_failed', { pollId: poll.id, error: Object.assign(new Error('close block is not finalized'), { status: 409, extra: { code: 'CLOSE_NOT_FINAL' } }) });
    assert.equal(noticesFor(op, 'pollTallyFailed').length, 0);
    await created.events.emit('poll.tally_failed', { pollId: poll.id, error: new Error('rpc exploded') });
    await created.events.emit('poll.tally_failed', { pollId: poll.id, error: new Error('rpc exploded') });
    const failed = noticesFor(op, 'pollTallyFailed');
    assert.equal(failed.length, 1);
    assert.match(failed[0].body, /rpc exploded/);

    poll.resultHash = '0xdef';
    await created.lifecycle.scan(nowSec);
    assert.equal(noticesFor(op, 'pollTallied').length, 1);
    await created.notifier.flush();
  });

  test('operator alerts: raised once, counted, escalated, resolved, posted to the webhook', async () => {
    created.store.data.runtime.alerts = { webhookUrl: 'https://hooks.example.org/zk' };
    const admin = store.getUserByHandle('admin');
    admin.contactEmail = 'admin@example.org';
    const before = noticesFor(admin, 'alert').length;
    const a = await created.alerts.raise('test_alert', { severity: 'warning', source: 'test', messageKey: 'l2Unhealthy', vars: { status: 'degraded' } });
    await created.alerts.raise('test_alert', { severity: 'warning', source: 'test', messageKey: 'l2Unhealthy', vars: { status: 'degraded' } });
    assert.equal(a.count, 2);
    assert.equal(store.data.opsAlerts.filter((x) => x.key === 'test_alert').length, 1);
    assert.equal(noticesFor(admin, 'alert').length, before + 1, 'super admin told once');
    assert.equal(webhookCalls.length, 1);
    assert.equal(webhookCalls[0].url, 'https://hooks.example.org/zk');
    assert.equal(webhookCalls[0].body.event, 'alert.raised');
    assert.equal(webhookCalls[0].body.alert.message, 'The part of the site that brings ballots to Ethereum does not work (degraded).');
    assert.equal(webhookCalls[0].body.nfp, true);

    await created.alerts.raise('test_alert', { severity: 'critical', source: 'test', messageKey: 'l2Unhealthy', vars: { status: 'unreachable' } });
    assert.equal(a.severity, 'critical');
    assert.equal(webhookCalls[1].body.event, 'alert.escalated');
    assert.equal(noticesFor(admin, 'alert').length, before + 2);
    assert.ok(store.data.notifyQueue.some((e) => e.userId === admin.id && e.urgent), 'critical alert mail skips the digest wait');

    await created.alerts.resolve('test_alert');
    assert.ok(a.resolvedAt);
    assert.equal(webhookCalls[2].body.event, 'alert.resolved');
    // A new occurrence after resolving is a new alert.
    const again = await created.alerts.raise('test_alert', { severity: 'warning', source: 'test', messageKey: 'l2Unhealthy', vars: { status: 'x' } });
    assert.notEqual(again.id, a.id);
    await created.alerts.resolve('test_alert');
    created.store.data.runtime.alerts = {};
  });

  test('ballots that did not get to Ethereum in time are told to the administrators at once', async () => {
    const election = { id: 'e-late-1', title: 'Town hall', startTime: nowSec - DAY, cutoffTime: nowSec - HOUR, rollup: { version: 2, electionId: 9, guardians: [] } };
    store.data.elections.push(election);
    await created.events.emit('rollup.ballots_too_late', { electionId: election.id, count: 6 });
    const alert = store.data.opsAlerts.find((x) => x.key === 'too_late:e-late-1');
    assert.equal(alert.severity, 'critical');
    assert.match(alertMessage(alert), /^Town hall, ballots that are not counted: 6\. /);
    assert.match(alertMessage(alert, 'es'), /^Town hall, boletas que no se cuentan: 6\. /);
    await created.alerts.resolve('too_late:e-late-1');
    store.data.elections = store.data.elections.filter((e) => e !== election);
  });

  test('the webhook is signed when ALERT_WEBHOOK_SECRET is set and a bad URL is refused', async () => {
    const calls = [];
    const bus = createEventBus();
    const alerts = createAlerts({
      store,
      config: { alertWebhookUrl: 'https://hooks.example.org/a', alertWebhookSecret: 's3cret' },
      events: bus,
      notifier: { notify: async () => ({}) },
      fetchFn: async (url, init) => {
        calls.push(init);
        return { ok: true, status: 204 };
      },
    });
    assert.equal(alerts.settings().webhookFromEnv, true);
    await alerts.postWebhook('test', null);
    const sig = calls[0].headers['x-zk-voting-signature'];
    assert.equal(sig, `sha256=${createHmac('sha256', 's3cret').update(calls[0].body).digest('hex')}`);
    assert.throws(() => normalizeWebhookUrl('ftp://x'), /http/);
    assert.equal(normalizeWebhookUrl(''), '');
    assert.equal(formatEth(1234567890000000000n), '1.2345');
    assert.equal(parseEth('0.05'), 50_000_000_000_000_000n);
    assert.throws(() => parseEth('abc'));
  });

  test('proactive checks: low and empty balance, RPC down, L2 unhealthy, lost writer lease', async () => {
    let balance = { balanceWei: 5n * 10n ** 16n, gasPriceWei: 10n ** 9n };
    let rpcDown = false;
    let l2 = { status: 'degraded', reason: 'prover_behind' };
    const rollup = {
      enabled: true,
      client: {},
      async funding() {
        if (rpcDown) throw new Error('fetch failed');
        return { account: '0x00000000000000000000000000000000000000aa', ...lasts(balance) };
      },
      async l2Health() {
        return l2;
      },
    };
    const lease = { holds: () => false };
    const alerts = createAlerts({
      store,
      config: {},
      events: createEventBus(),
      notifier: { notify: async () => ({}) },
      rollup,
      writer: { enabled: true, active: true, draining: false, lease },
      fetchFn: async () => ({ ok: true, status: 200 }),
    });
    const status = await alerts.check();
    const open = (key) => store.data.opsAlerts.find((x) => x.key === key && !x.resolvedAt);
    assert.equal(status.balance.eth, '0.0500');
    assert.equal(status.balance.level, 'low');
    assert.equal(open('l1_balance').severity, 'warning');
    assert.equal(open('l2_health').severity, 'warning');
    assert.equal(open('writer_lease').severity, 'critical');

    balance = { balanceWei: 0n, gasPriceWei: 10n ** 9n };
    await alerts.check();
    assert.equal(open('l1_balance').severity, 'critical');
    assert.equal(open('l1_balance').messageKey, 'l1BalanceEmpty');

    rpcDown = true;
    await alerts.check();
    assert.equal(open('l1_rpc').severity, 'critical');

    rpcDown = false;
    balance = { balanceWei: 10n ** 18n, gasPriceWei: 10n ** 9n };
    l2 = { status: 'ok', reason: null };
    lease.holds = () => true;
    await alerts.check();
    for (const key of ['l1_rpc', 'l1_balance', 'l2_health', 'writer_lease']) assert.equal(open(key), undefined, key);

    // It answers, but something keeps it from its work. That is told when it does not pass by itself.
    rollup.l2Troubles = async () => ['committing: insufficient funds for gas'];
    await alerts.check();
    await alerts.check();
    assert.equal(open('l2_health'), undefined, 'not at once');
    await alerts.check();
    assert.deepEqual([open('l2_health').severity, open('l2_health').vars.status], ['warning', 'committing: insufficient funds for gas']);

    // Around the end of a civic vote it is urgent: L1 takes its last ballots for a quarter of an hour.
    const at = Math.floor(Date.now() / 1000);
    const vote = { id: 'e-last-1', title: 'Mayor', startTime: at - DAY, cutoffTime: at + HOUR, rollup: { version: 2, electionId: 3, guardians: [] } };
    store.data.elections.push(vote);
    await alerts.check();
    assert.equal(open('last_ballots:e-last-1'), undefined, 'an hour is left');
    vote.cutoffTime = at - 5 * 60;
    await alerts.check();
    const urgent = open('last_ballots:e-last-1');
    assert.equal(urgent.severity, 'critical');
    assert.match(alertMessage(urgent), /^Mayor is at its end\. .*within a quarter of an hour.*insufficient funds.* are lost\.$/);
    rollup.l2Troubles = async () => [];
    await alerts.check();
    assert.equal(open('last_ballots:e-last-1'), undefined, 'in order again');
    assert.equal(open('l2_health'), undefined);
    l2 = { status: 'unreachable', reason: null };
    await alerts.check();
    assert.match(alertMessage(open('last_ballots:e-last-1')), /unreachable/);
    vote.cutoffTime = at - 16 * 60;
    await alerts.check();
    assert.equal(open('last_ballots:e-last-1'), undefined, 'nothing can be done any more');
    l2 = { status: 'ok', reason: null };
    await alerts.check();
    store.data.elections = store.data.elections.filter((e) => e !== vote);

    // A minimum that the operator has chosen wins over the default, one more election.
    store.data.runtime.alerts = { minBalanceEth: '2' };
    await alerts.check();
    assert.equal(open('l1_balance').messageKey, 'l1BalanceLow');
    store.data.runtime.alerts = {};
    await alerts.check();
    assert.equal(open('l1_balance'), undefined);
  });

  test('a rollup tick that keeps failing raises an alert; a good tick resolves it', async () => {
    const election = { id: 'e-tick-1', title: 'Tick vote', electionType: 1, rollup: { electionId: 9, guardians: [] } };
    store.data.elections.push(election);
    let fail = true;
    const client = {
      async election() {
        if (fail) throw new Error('insufficient funds for gas * price + value');
        return { status: 'finalized', startTime: 0, cutoffTime: 0 };
      },
      async now() {
        return nowSec;
      },
    };
    const service = new RollupService({ store, client, config: {}, log: () => {} });
    service.events = created.events;
    const open = () => store.data.opsAlerts.find((x) => x.key === 'rollup_tick:e-tick-1' && !x.resolvedAt);
    await service.tick();
    await new Promise((r) => setImmediate(r));
    assert.equal(open(), undefined, 'one failure is not an alert yet');
    await service.tick();
    await service.tick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(open().severity, 'critical', 'out of gas money is critical');
    assert.match(open().vars.reason, /insufficient funds/);
    fail = false;
    await service.tick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(open(), undefined);
    election.is_deleted = true;
  });

  test('email failures raise an alert and a later success clears it; no provider means no queue', async () => {
    const bus = createEventBus();
    const raised = [];
    bus.on('mail.failed', (p) => raised.push(p));
    const flaky = {
      ready: true,
      sent: [],
      async send() {
        throw new Error('SES throttled');
      },
    };
    const fakeStore = {
      data: { notifyQueue: [], notifyState: {} },
      writerActive: true,
      users: new Map(),
      getUser(id) {
        return this.users.get(id) || null;
      },
      async persist() {},
    };
    fakeStore.users.set('u1', { id: 'u1', contactEmail: 'u1@example.org' });
    const notifier = createNotifier({ store: fakeStore, mailer: flaky, config: { notifyDigestMinutes: 0 }, events: bus });
    notifier.onNotification({ userId: 'u1', type: 'x', title: 'T', body: 'B', category: 'duties' });
    assert.equal(fakeStore.data.notifyQueue.length, 1);
    const out = await notifier.flush();
    assert.equal(out.failed, 1);
    assert.equal(raised.length, 1);
    assert.equal(fakeStore.data.notifyQueue[0].attempts, 1);
    await notifier.flush();
    await notifier.flush();
    assert.equal(fakeStore.data.notifyQueue.length, 0, 'dropped after three attempts');

    // The app's alert service listens for the same event.
    await created.events.emit('mail.failed', { failed: 2 });
    assert.ok(store.data.opsAlerts.find((x) => x.key === 'email_delivery' && !x.resolvedAt));
    await created.events.emit('mail.sent', { sent: 1 });
    assert.equal(store.data.opsAlerts.find((x) => x.key === 'email_delivery' && !x.resolvedAt), undefined);

    const offStore = { ...fakeStore, data: { notifyQueue: [], notifyState: {} } };
    const off = createNotifier({ store: offStore, mailer: { ready: false }, config: { captureEmail: false } });
    off.onNotification({ userId: 'u1', type: 'x', title: 'T', body: 'B', category: 'duties' });
    assert.equal(offStore.data.notifyQueue.length, 0);
    assert.equal(off.mailEnabled(), false);
  });

  test('digest: one message per person per window, a node-wide cap, urgent skips the window', async () => {
    let ms = 1_000_000;
    const sent = [];
    const fakeStore = {
      data: { notifyQueue: [], notifyState: {} },
      writerActive: true,
      users: new Map(),
      getUser(id) {
        return this.users.get(id) || null;
      },
      async persist() {},
    };
    for (const id of ['a', 'b', 'c']) fakeStore.users.set(id, { id, contactEmail: `${id}@example.org` });
    const notifier = createNotifier({
      store: fakeStore,
      mailer: { ready: true, async send(m) { sent.push(m); return m; } },
      config: { notifyDigestMinutes: 15, notifyEmailPerMinute: 2, publicBaseUrl: 'https://vote.example.org' },
      nowMs: () => ms,
    });
    const add = (userId, title, urgent = false) => notifier.onNotification({ userId, type: 't', title, body: `${title} body`, category: 'duties' }, { urgent });
    add('a', 'one');
    add('a', 'two');
    add('a', 'three');
    let out = await notifier.flush();
    assert.equal(out.sent, 1);
    assert.equal(sent[0].subject, translate('en', 'notify.digestSubject', { count: 3 }));
    assert.match(sent[0].text, /one[\s\S]*two[\s\S]*three/);
    assert.match(sent[0].text, /https:\/\/vote\.example\.org\/me#messages/);

    add('a', 'four');
    out = await notifier.flush();
    assert.equal(out.sent, 0);
    assert.equal(out.waiting, 1, 'inside the 15-minute window');
    add('a', 'now', true);
    out = await notifier.flush();
    assert.equal(out.sent, 1, 'urgent goes now and takes the waiting item along');
    assert.equal(sent[1].subject, translate('en', 'notify.digestSubject', { count: 2 }));

    ms += 16 * 60_000;
    add('a', 'x');
    add('b', 'y');
    add('c', 'z');
    out = await notifier.flush();
    assert.equal(out.sent, 2, 'node-wide cap per flush');
    assert.equal(out.waiting, 1);
    out = await notifier.flush();
    assert.equal(out.sent, 1);
    assert.equal(fakeStore.data.notifyQueue.length, 0);

    // A person who switched to in-app only after the notice was queued gets no mail.
    ms += 16 * 60_000;
    add('b', 'late');
    fakeStore.users.get('b').notifyPrefs = { duties: 'inapp' };
    out = await notifier.flush();
    assert.equal(out.sent, 0);
    assert.equal(out.dropped, 1);
  });

  test('HTTP: notification settings, alert banner access and alert settings', async () => {
    const adminJar = {};
    const voterJar = {};
    assert.equal((await api('POST', '/api/auth/dev-login', { jar: adminJar, body: { handle: 'admin' } })).status, 200);
    assert.equal((await api('POST', '/api/auth/dev-login', { jar: voterJar, body: { handle: 'http-voter', role: 'voter' } })).status, 200);

    const prefs = await api('GET', '/api/me/notification-prefs', { jar: voterJar });
    assert.equal(prefs.status, 200);
    assert.deepEqual(prefs.json.prefs, { voting: 'email', duties: 'email', alerts: 'email', locale: 'en' });
    assert.equal(prefs.json.hasEmail, false);
    const bad = await api('PUT', '/api/me/notification-prefs', { jar: voterJar, body: { voting: 'pigeon' } });
    assert.equal(bad.status, 400);
    const saved = await api('PUT', '/api/me/notification-prefs', { jar: voterJar, body: { voting: 'inapp', locale: 'fr' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.prefs.voting, 'inapp');
    assert.equal(saved.json.prefs.locale, 'fr');

    assert.equal((await api('GET', '/api/ops/alerts', { jar: voterJar })).status, 403);
    assert.equal((await api('GET', '/api/ops/alerts')).status, 401);
    await created.alerts.raise('http_alert', { severity: 'warning', source: 'test', messageKey: 'l1Unreachable' });
    const banner = await api('GET', '/api/ops/alerts', { jar: adminJar });
    assert.equal(banner.status, 200);
    const shown = banner.json.alerts.find((x) => x.key === 'http_alert');
    assert.equal(shown.message, 'The site cannot reach Ethereum.');
    assert.equal(banner.json.canResolve, true);
    assert.equal(banner.json.settings.webhookUrl, '');

    assert.equal((await api('POST', `/api/ops/alerts/${shown.id}/resolve`, { jar: voterJar })).status, 403);
    const resolved = await api('POST', `/api/ops/alerts/${shown.id}/resolve`, { jar: adminJar });
    assert.equal(resolved.status, 200);
    assert.ok(resolved.json.alert.resolvedAt);
    assert.equal(resolved.json.alert.resolvedBy, 'admin');

    assert.equal((await api('PUT', '/api/ops/alert-settings', { jar: adminJar, body: { webhookUrl: 'not a url' } })).status, 400);
    assert.equal((await api('PUT', '/api/ops/alert-settings', { jar: adminJar, body: { minBalanceEth: 'lots' } })).status, 400);
    assert.equal((await api('POST', '/api/ops/alert-settings/test', { jar: adminJar })).status, 409);
    const put = await api('PUT', '/api/ops/alert-settings', {
      jar: adminJar,
      body: { webhookUrl: 'https://hooks.example.org/ops', minBalanceEth: '0.25' },
    });
    assert.equal(put.status, 200);
    assert.equal(put.json.settings.webhookUrl, 'https://hooks.example.org/ops');
    assert.equal(put.json.settings.minBalanceEth, '0.25');
    const test = await api('POST', '/api/ops/alert-settings/test', { jar: adminJar });
    assert.equal(test.status, 200);
    assert.equal(webhookCalls.at(-1).body.event, 'test');
    assert.equal((await api('PUT', '/api/ops/alert-settings', { jar: voterJar, body: { webhookUrl: '' } })).status, 403);
    await api('PUT', '/api/ops/alert-settings', { jar: adminJar, body: { webhookUrl: '', minBalanceEth: '' } });
  });

  test('every notify key exists in each locale with the same placeholders', async () => {
    const { catalogs, flattenKeys, SUPPORTED_LOCALES } = await import('../public/i18n.js');
    const dicts = catalogs();
    const en = flattenKeys(dicts.en).filter((k) => k.startsWith('notify.'));
    assert.ok(en.length > 60);
    const lookup = (d, key) => key.split('.').reduce((cur, p) => (cur == null ? cur : cur[p]), d);
    for (const code of SUPPORTED_LOCALES) {
      for (const key of en) {
        const value = lookup(dicts[code], key);
        assert.equal(typeof value, 'string', `${code} ${key}`);
        const ph = (s) => [...new Set(s.match(/\{\w+\}/g) || [])].sort();
        assert.deepEqual(ph(value), ph(lookup(dicts.en, key)), `${code} ${key} placeholders`);
      }
    }
    assert.equal(translate('ko', 'notify.msg.l1Unreachable'), '사이트가 Ethereum에 연결할 수 없습니다.');
    assert.equal(translate('xx', 'notify.alertsHeading'), 'Trouble with the site');
  });
});
