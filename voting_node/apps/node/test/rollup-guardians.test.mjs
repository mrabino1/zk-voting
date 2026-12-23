// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic-vote guardians on the rollup: invites, the per-election guardian role, removing or
// replacing a guardian before publish, the L1 jurisdiction mapping, reminders, and the shared
// guardian module (public/guardian-core.js) giving the same outputs in the CLI and in-process.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, test } from 'node:test';

import * as bc from '../public/ballot-crypto.js';
import * as core from '../public/guardian-core.js';
import { isElectionGuardian } from '../src/roles.mjs';
import { committeeProblems } from '../src/rollup/committee.mjs';
import { parseSchedule, phasesOnL1, remindGuardians } from '../src/rollup/guardianInvites.mjs';
import { RollupService } from '../src/rollup/service.mjs';
import { createApp } from '../src/server.mjs';

const run = promisify(execFile);
const CLI = path.resolve(import.meta.dirname, '../scripts/rollup-guardian.mjs');
const L1_DEFAULT = '0x' + '22'.repeat(32);
const L1_MAPPED = '0x' + 'ab'.repeat(32);

class MemStore {
  constructor() {
    this.elections = new Map();
    this.jurisdictions = new Map();
    this.notifications = [];
  }
  add(e) {
    this.elections.set(e.id, e);
    return e;
  }
  requireElection(id) {
    const e = this.elections.get(id);
    if (!e) throw new Error('no election');
    return e;
  }
  listElections() {
    return [...this.elections.values()];
  }
  getJurisdiction(id) {
    return this.jurisdictions.get(id) || null;
  }
  listEligibleRegistrations() {
    return [];
  }
  listDisqualifications() {
    return [];
  }
  getUser(id) {
    return { id, notifyPrefs: { locale: 'es' } };
  }
  async addNotification(n) {
    this.notifications.push(n);
  }
  async persist() {}
}

const vote = (over = {}) => ({
  id: 'e1',
  electionType: 'vote',
  title: 'Parks',
  jurisdictionId: 'j1',
  startTime: 2_000_000_000,
  cutoffTime: 2_000_003_600,
  ballotSpecHash: '0x' + '11'.repeat(32),
  questions: [{ id: 'q', options: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }] }],
  ...over,
});

function fakeClient(guardianState = {}) {
  const calls = [];
  return {
    calls,
    chainId: 31337,
    address: '0x00000000000000000000000000000000000000aa',
    account: '0x00000000000000000000000000000000000000bb',
    jurisdictionId: L1_DEFAULT,
    hex32: (v) => `0x${BigInt(v).toString(16).padStart(64, '0')}`,
    now: async () => 1_900_000_000,
    info: { status: 'keygen', startTime: 2_000_000_000, cutoffTime: 2_000_003_600, optionCount: 2, threshold: 2, ballotCount: 0 },
    async election() {
      return this.info;
    },
    createElection: async (config) => {
      calls.push(['createElection', config]);
      return { electionId: 7, configHash: '0x01', tx: '0xtx' };
    },
    commitGuardian: async (...args) => {
      calls.push(['commitGuardian', ...args]);
    },
    guardian: async (_id, index) => ({ committed: false, excluded: false, sharesPosted: false, ...(guardianState[index] || {}) }),
    guardianCommitments: async () => [],
    committee: async () => ({}),
  };
}

const key = () => bc.identityKeypair().key.map(String);

describe('guardian roster before publish (service)', () => {
  test('invite → accept → register key; publish waits for every key; tokens are single-use', async () => {
    const store = new MemStore();
    const client = fakeClient();
    const svc = new RollupService({ store, client, config: {}, nowFn: () => 1_800_000_000 });
    store.add(vote());
    const a = await svc.inviteGuardian('e1', { label: 'League', email: 'League@Example.org' });
    assert.equal(a.slot.email, 'league@example.org');
    assert.equal(a.slot.identityKey, null);
    assert.ok(!JSON.stringify(store.requireElection('e1').rollup).includes(a.token), 'only the token hash is stored');
    await svc.enrollGuardian('e1', { label: 'Clerk', identityKey: key() });
    await assert.rejects(svc.publish('e1'), (e) => e.extra?.code === 'GUARDIAN_KEY_MISSING');

    const alice = { id: 'u-alice', handle: 'alice' };
    const seat = await svc.acceptGuardianInvite('e1', a.token, alice);
    assert.equal(seat.index, 1);
    await assert.rejects(svc.acceptGuardianInvite('e1', a.token, { id: 'u-mallory' }), (e) => e.extra?.code === 'INVITE_INVALID');
    assert.equal(isElectionGuardian(store.requireElection('e1'), alice, 1), true);
    assert.equal(isElectionGuardian(store.requireElection('e1'), alice, 2), false);
    assert.equal(svc.myGuardianSlots('e1', alice).slots[0].index, 1);

    await svc.registerGuardianKey('e1', 1, key(), alice);
    const view = await svc.view('e1');
    assert.equal(view.guardians[0].email, undefined, 'the public view never shows emails');
    assert.equal(view.guardians[0].userId, undefined);
    await svc.publish('e1');
    assert.equal(client.calls.find((c) => c[0] === 'createElection')[1].guardians.length, 2);
  });

  test('remove and replace before publish (renumbered, audited); refused after publish', async () => {
    const store = new MemStore();
    const svc = new RollupService({ store, client: fakeClient(), config: {} });
    store.add(vote());
    const admin = { id: 'u-admin', handle: 'admin' };
    const keys = [key(), key(), key()];
    for (const [i, k] of keys.entries()) await svc.enrollGuardian('e1', { label: `G${i + 1}`, identityKey: k }, admin);
    await svc.prepare('e1', { threshold: 3 });

    const out = await svc.removeGuardian('e1', 2, { reason: 'wrong key pasted' }, admin);
    assert.deepEqual(out.removed, { index: 2, label: 'G2' });
    const r = store.requireElection('e1').rollup;
    assert.deepEqual(r.guardians.map((g) => [g.index, g.label]), [[1, 'G1'], [2, 'G3']]);
    assert.equal(r.threshold, 2, 'threshold never exceeds the roster');
    const removal = r.audit.find((a) => a.action === 'guardian_removed');
    assert.equal(removal.reason, 'wrong key pasted');
    assert.equal(removal.actor.handle, 'admin');

    // Replace slot 2 by an email invite: the old key is gone, a token is issued.
    const rep = await svc.replaceGuardian('e1', 2, { email: 'new@example.org', reason: 'lost device' }, admin);
    assert.ok(rep.token);
    assert.equal(r.guardians[1].identityKey, null);
    // Replace again by key: the pending invite stops working.
    await svc.replaceGuardian('e1', 2, { identityKey: key() }, admin);
    await assert.rejects(svc.acceptGuardianInvite('e1', rep.token, { id: 'u-x' }), (e) => e.extra?.code === 'INVITE_INVALID');
    await assert.rejects(svc.replaceGuardian('e1', 1, { identityKey: r.guardians[1].identityKey }), /already a guardian/);
    assert.deepEqual(
      r.audit.map((a) => a.action),
      ['guardian_enrolled', 'guardian_enrolled', 'guardian_enrolled', 'guardian_removed', 'guardian_replaced', 'guardian_replaced'],
    );

    await svc.publish('e1');
    await assert.rejects(svc.removeGuardian('e1', 1), (e) => e.extra?.code === 'ROSTER_CLOSED');
    await assert.rejects(svc.replaceGuardian('e1', 1, { identityKey: key() }), (e) => e.extra?.code === 'ROSTER_CLOSED');
    await assert.rejects(svc.inviteGuardian('e1', { email: 'late@example.org' }), (e) => e.extra?.code === 'ROSTER_CLOSED');
  });

  test('publishes under the L1 jurisdiction mapped to the local jurisdiction, else the node default', async () => {
    for (const [mapping, want] of [[null, L1_DEFAULT], [L1_MAPPED, L1_MAPPED], ['not-hex', L1_DEFAULT]]) {
      const store = new MemStore();
      const client = fakeClient();
      store.jurisdictions.set('j1', { id: 'j1', ...(mapping ? { l1JurisdictionId: mapping } : {}) });
      const svc = new RollupService({ store, client, config: {} });
      store.add(vote());
      for (let i = 0; i < 2; i += 1) await svc.enrollGuardian('e1', { identityKey: key() });
      assert.equal((await svc.view('e1')).l1JurisdictionId, want);
      await svc.publish('e1');
      assert.equal(client.calls.find((c) => c[0] === 'createElection')[1].jurisdictionId, want);
      assert.equal(store.requireElection('e1').rollup.l1JurisdictionId, want);
    }
  });

  test('deadlines follow phase order; a reminder goes once, only for an open step', async () => {
    assert.throws(() => parseSchedule({ deadlines: { commit: 2000, register: 3000 } }), (e) => e.extra?.code === 'BAD_DEADLINE_ORDER');
    assert.deepEqual(parseSchedule({ register: '1970-01-01T00:16:40Z', commit: 2000 }), { register: 1000, commit: 2000 });

    const store = new MemStore();
    const client = fakeClient({ 2: { committed: true } });
    const now = 1_900_000_000;
    const svc = new RollupService({ store, client, config: {}, nowFn: () => now });
    store.add(vote());
    await svc.enrollGuardian('e1', { identityKey: key() });
    await svc.enrollGuardian('e1', { identityKey: key() });
    const r = store.requireElection('e1').rollup;
    r.guardians[0].userId = 'u1';
    r.guardians[1].userId = 'u2';
    await svc.setGuardianSchedule('e1', { deadlines: { commit: now + 3600 } });
    r.electionId = 7;
    const sent = await remindGuardians({ store, phases: phasesOnL1(client), now });
    assert.deepEqual(sent.map((n) => [n.userId, n.phase]), [['u1', 'commit']], 'guardian 2 already committed');
    assert.equal(store.notifications[0].type, 'guardian_reminder');
    assert.equal(store.notifications[0].title, 'Tiene algo pendiente como guardián: Parks', 'in the language of the guardian');
    assert.match(store.notifications[0].body, /^Cree su parte de la clave\. .*2030-03-17/);
    assert.equal((await remindGuardians({ store, phases: phasesOnL1(client), now })).length, 0, 'once per phase');
    await svc.setGuardianSchedule('e1', { deadlines: { commit: now + 5 * 86400 } });
    assert.equal((await remindGuardians({ store, phases: phasesOnL1(client), now })).length, 0, 'not yet due');
  });
});

// ------------------------------------------------------------------ HTTP authz

let tmp;
let created;
let server;
let base;
const jars = { admin: {}, operator: {}, alice: {}, bob: {}, stranger: {} };

function applyCookies(res, jar) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const pair = c.split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}

async function call(method, url, { body, jar } = {}) {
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
  return { json, text, status: res.status };
}

describe('per-election guardian role over HTTP', () => {
  let id;
  const relayed = [];

  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-guardians-'));
    created = await createApp({ dataDir: tmp, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, disclosureIntervalSeconds: 0 });
    const client = fakeClient();
    client.commitGuardian = async (...args) => relayed.push(['commit', ...args]);
    created.rollup.first.client = client;
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    await call('POST', '/api/auth/dev-login', { jar: jars.admin, body: { handle: 'admin', role: 'platform_admin' } });
    for (const h of ['operator', 'alice', 'bob', 'stranger']) {
      await call('POST', '/api/auth/dev-login', { jar: jars[h], body: { handle: h, role: 'voter' } });
    }
    const now = Math.floor(Date.now() / 1000);
    const made = await call('POST', '/api/elections', {
      jar: jars.admin,
      body: { title: 'Library levy', electionType: 'vote', startTime: now + 86400, cutoffTime: now + 2 * 86400, treeDepth: 16, questions: [{ type: 'YES_NO', prompt: 'Adopt?' }] },
    });
    assert.equal(made.status, 201, made.text);
    id = made.json.id;
    const election = created.store.requireElection(id);
    await created.store.grantJurisdictionRole(election.jurisdictionId, { role: 'tally_operator', userId: created.store.getUserByHandle('operator').id });
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await rm(tmp, { recursive: true, force: true });
  });

  test('invite by email, accept as the signed-in guardian, register the browser key', async () => {
    const before = created.mailer.sent.length;
    const inv = await call('POST', `/api/elections/${id}/rollup/guardians`, { jar: jars.operator, body: { label: 'Alice', email: 'alice@example.org' } });
    assert.equal(inv.status, 201, inv.text);
    assert.match(inv.json.invitePath, new RegExp(`^/guardian/${id}#invite=`));
    const mail = created.mailer.sent[before];
    assert.equal(mail.to, 'alice@example.org');
    assert.equal(mail.meta.purpose, 'guardian-invite');
    assert.match(mail.text, /#invite=/);
    const token = inv.json.invitePath.split('#invite=')[1];

    const stranger = await call('POST', `/api/elections/${id}/rollup/guardians`, { jar: jars.stranger, body: { email: 'x@example.org' } });
    assert.equal(stranger.status, 403);

    const accepted = await call('POST', `/api/elections/${id}/rollup/guardians/accept`, { jar: jars.alice, body: { token } });
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal(accepted.json.guardian.index, 1);
    const mine = await call('GET', `/api/elections/${id}/rollup/guardians/me`, { jar: jars.alice });
    assert.equal(mine.json.slots[0].label, 'Alice');

    const me = core.newIdentity();
    const reg = await call('POST', `/api/elections/${id}/rollup/guardians/1/key`, { jar: jars.alice, body: { identityKey: core.publicKeyOf(me) } });
    assert.equal(reg.status, 200, reg.text);
    const bobTry = await call('POST', `/api/elections/${id}/rollup/guardians/1/key`, { jar: jars.bob, body: { identityKey: key() } });
    assert.equal(bobTry.status, 403);
    assert.equal(bobTry.json.code, 'NOT_YOUR_GUARDIAN_SLOT');

    const roster = await call('GET', `/api/elections/${id}/rollup/guardians/roster`, { jar: jars.operator });
    assert.equal(roster.json.guardians[0].email, 'alice@example.org');
    assert.equal(roster.json.guardians[0].accepted, true);
    assert.equal((await call('GET', `/api/elections/${id}/rollup/guardians/roster`, { jar: jars.alice })).status, 403);
  });

  test('ceremony relay: a guardian acts only for their own slot; a tally operator for any', async () => {
    const r = created.store.requireElection(id).rollup;
    r.guardians.push({ index: 2, label: 'Bob', identityKey: key(), userId: created.store.getUserByHandle('bob').id });
    r.electionId = 7;
    await created.store.persist();
    const commit = { cx: ['1'], cy: ['2'], pok: {}, auth: {} };
    assert.equal((await call('POST', `/api/elections/${id}/rollup/guardians/1/commit`, { jar: jars.alice, body: commit })).status, 200);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/guardians/2/commit`, { jar: jars.alice, body: commit })).status, 403);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/guardians/2/commit`, { jar: jars.stranger, body: commit })).status, 403);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/guardians/2/commit`, { jar: jars.operator, body: commit })).status, 200);
    assert.deepEqual(relayed.map((c) => c[2]), [1, 2]);

    const box = { iv: '00', ct: '00' };
    assert.equal((await call('POST', `/api/elections/${id}/rollup/mailbox`, { jar: jars.alice, body: { from: 1, to: 2, box } })).status, 201);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/mailbox`, { jar: jars.alice, body: { from: 2, to: 1, box } })).status, 403);
    assert.equal((await call('GET', `/api/elections/${id}/rollup/mailbox/2`, { jar: jars.bob })).json.messages.length, 1);
    assert.equal((await call('GET', `/api/elections/${id}/rollup/mailbox/2`, { jar: jars.alice })).status, 403);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/disputes/open`, { jar: jars.alice, body: { dealer: 2, recipient: 2 } })).status, 403);
    assert.equal((await call('POST', `/api/elections/${id}/rollup/guardians/2/shares`, { jar: jars.alice, body: { shares: [] } })).status, 403);
    // The roster is closed once on L1.
    const del = await call('DELETE', `/api/elections/${id}/rollup/guardians/1`, { jar: jars.operator, body: {} });
    assert.equal(del.status, 409);
    assert.equal(del.json.code, 'ROSTER_CLOSED');
  });

  test('a platform admin maps a local jurisdiction to an L1 jurisdiction id', async () => {
    const jid = created.store.requireElection(id).jurisdictionId;
    const bad = await call('PUT', `/api/jurisdictions/${jid}/l1`, { jar: jars.admin, body: { l1JurisdictionId: '0x12' } });
    assert.equal(bad.status, 400);
    assert.equal((await call('PUT', `/api/jurisdictions/${jid}/l1`, { jar: jars.operator, body: { l1JurisdictionId: L1_MAPPED } })).status, 403);
    const okRes = await call('PUT', `/api/jurisdictions/${jid}/l1`, { jar: jars.admin, body: { l1JurisdictionId: L1_MAPPED } });
    assert.equal(okRes.status, 200, okRes.text);
    const list = await call('GET', '/api/jurisdictions', { jar: jars.admin });
    assert.equal(list.json.jurisdictions.find((j) => j.id === jid).l1JurisdictionId, L1_MAPPED);
    assert.equal(created.rollup.l1JurisdictionFor(created.store.requireElection(id)), L1_MAPPED);
    await call('PUT', `/api/jurisdictions/${jid}/l1`, { jar: jars.admin, body: { l1JurisdictionId: '' } });
    assert.equal(created.rollup.l1JurisdictionFor(created.store.requireElection(id)), L1_DEFAULT);
  });

  test('the guardian page is served at /guardian/:electionId', async () => {
    const res = await fetch(`${base}/guardian/${id}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /src="\/guardian\.js/);
    assert.match(html, /data-i18n="guardian\.lede"/);
  });
});

// ------------------------------------------------- shared module = CLI, on a fixture

/** Three guardians, threshold 2, all committed: the state after every guardian ran commit. */
function fixture() {
  const ctx = { chainId: 31337, rollup: '0x00000000000000000000000000000000000000aa' };
  const people = [1, 2, 3].map((index) => {
    const me = core.newIdentity();
    me.polynomial = bc.dealPolynomial(2);
    return { index, me };
  });
  const view = {
    published: true,
    l1: { ...ctx, electionId: 9, threshold: 2, status: 'keygen' },
    guardians: people.map((p) => ({
      index: p.index,
      label: `G${p.index}`,
      identityKey: p.me.identityKey,
      committed: true,
      excluded: false,
      sharesPosted: false,
      commitments: p.me.polynomial.commitments,
    })),
  };
  return { people, view };
}

function fakeNode(state) {
  const posts = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const route = req.url.replace(/^\/api\/elections\/[^/]+\/rollup/, '');
      const send = (obj) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(bc.toJSONSafe(obj)));
      if (req.method === 'GET' && route === '') return send(state.view);
      if (req.method === 'GET' && route.startsWith('/mailbox/')) return send({ messages: state.mailbox.filter((m) => m.to === Number(route.split('/')[2])) });
      posts.push([route, JSON.parse(body || '{}')]);
      return send({ ok: true });
    });
  });
  return { srv, posts };
}

describe('the key on Ethereum is the one that counts', () => {
  test('the public view carries the key L1 holds next to the roster', async () => {
    const store = new MemStore();
    const mine = key();
    const theirs = key();
    const svc = new RollupService({ store, client: fakeClient({ 1: { key: theirs } }), config: {} });
    store.add(vote());
    await svc.enrollGuardian('e1', { identityKey: mine });
    assert.equal((await svc.view('e1')).guardians[0].l1Key, undefined, 'nothing on L1 yet');
    store.requireElection('e1').rollup.electionId = 7;
    const view = await svc.view('e1');
    assert.deepEqual(view.guardians[0].identityKey, mine);
    assert.deepEqual(view.guardians[0].l1Key, theirs);
  });

  test('a swapped key stops every guardian, and shares are sealed to the L1 key', async () => {
    const { people, view } = fixture();
    const me = people[0].me;
    const honest = { ...view, guardians: view.guardians.map((g) => ({ ...g, committed: false, l1Key: g.identityKey.map(String) })) };
    assert.equal(core.nextStep(honest, me, 1).step, 'commit');
    assert.equal((await core.buildCommit({ view: honest, me, index: 1 })).messages.length, 3);

    // The operator put their own key on L1 for seat 1 and still shows guardian 1 the old roster.
    const intruder = core.newIdentity();
    const swapped = (index) => ({
      ...honest,
      guardians: honest.guardians.map((g) => (g.index === index ? { ...g, l1Key: core.publicKeyOf(intruder) } : g)),
    });
    assert.deepEqual(core.nextStep(swapped(1), me, 1), { step: 'key_replaced', replaced: [1] });
    await assert.rejects(core.buildCommit({ view: swapped(1), me, index: 1 }), /another key for guardian 1/);
    // For another seat: my share would be sealed to a stranger.
    assert.equal(core.nextStep(swapped(2), me, 1).step, 'key_replaced');
    await assert.rejects(core.buildCommit({ view: swapped(2), me, index: 1 }), /another key for guardian 2/);
    // The site hides the difference by showing the intruder's key on both sides: then it is not my key.
    const both = { ...honest, guardians: honest.guardians.map((g) => (g.index === 1 ? { ...g, identityKey: core.publicKeyOf(intruder), l1Key: core.publicKeyOf(intruder) } : g)) };
    assert.equal(core.nextStep(both, me, 1).step, 'not_on_roster');
  });

  test('what the command line finds on Ethereum itself, whatever the site says', () => {
    const { people, view } = fixture();
    const committee = {
      chainId: 31337,
      rollup: '0x00000000000000000000000000000000000000AA',
      threshold: 2,
      guardians: people.map((p) => ({ index: p.index, key: core.publicKeyOf(p.me) })),
    };
    const ask = (change = {}, site = view) => committeeProblems({ committee: { ...committee, ...change }, me: people[0].me, index: 1, view: site }).join(' | ');
    assert.equal(ask(), '');
    const other = core.publicKeyOf(core.newIdentity());
    assert.match(ask({ guardians: committee.guardians.map((g) => (g.index === 1 ? { ...g, key: other } : g)) }), /STOP: the key on Ethereum for guardian 1 is not yours/);
    assert.match(ask({ guardians: committee.guardians.map((g) => (g.index === 3 ? { ...g, key: other } : g)) }), /another key for guardian 3/);
    assert.match(ask({ threshold: 1 }), /says 2 guardians are needed, Ethereum says 1/);
    assert.match(ask({ chainId: 1 }), /your RPC is on chain 1/);
    assert.match(ask({}, { ...view, l1: { ...view.l1, rollup: '0x00000000000000000000000000000000000000bb' } }), /another rollup contract/);
  });
});

describe('guardian-core: the browser module gives the CLI outputs', () => {
  test('commit, receive, decrypt and backup match between the CLI and in-process calls', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-guardian-cli-'));
    const { people, view } = fixture();
    const me1 = people[0].me;
    const state = { view, mailbox: [] };
    const { srv, posts } = fakeNode(state);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const node = `http://127.0.0.1:${srv.address().port}`;
    const meFile = path.join(dir, 'me.json');
    const cli = (cmd, extra = [], env = {}) =>
      run(process.execPath, [CLI, cmd, '--me', meFile, '--node', node, '--election', 'E', '--index', '1', ...extra], { env: { ...process.env, ...env } });
    try {
      await writeFile(meFile, core.serialize(me1));

      // commit: the CLI posts what buildCommit builds (commitments are deterministic; boxes open to the same shares).
      state.view = { ...view, guardians: view.guardians.map((g) => ({ ...g, committed: false })) };
      await cli('commit');
      const expected = await core.buildCommit({ view: state.view, me: me1, index: 1 });
      const commitPost = posts.find((p) => p[0] === '/guardians/1/commit')[1];
      assert.deepEqual(commitPost.cx, bc.toJSONSafe(expected.commit.cx));
      assert.deepEqual(commitPost.cy, bc.toJSONSafe(expected.commit.cy));
      const boxes = posts.filter((p) => p[0] === '/mailbox').map((p) => p[1]);
      assert.equal(boxes.length, 3);
      for (const b of boxes) {
        const recipient = people[b.to - 1].me;
        const opened = await bc.openBox({ recipientSecret: recipient.identitySecret, senderKey: me1.identityKey, box: b.box, context: core.boxContext(state.view, 1, b.to) });
        const want = expected.messages.find((m) => m.to === b.to);
        const wantOpen = await bc.openBox({ recipientSecret: recipient.identitySecret, senderKey: me1.identityKey, box: want.box, context: core.boxContext(state.view, 1, b.to) });
        assert.equal(BigInt(opened.share), wantOpen.share);
      }

      // receive: every dealer's box for guardian 1; guardian 3 sends a bad share.
      state.view = view;
      for (const p of people) {
        const out = await core.buildCommit({ view, me: p.me, index: p.index });
        const m = out.messages.find((x) => x.to === 1);
        if (p.index === 3) {
          const bad = { share: 12345n, signature: { rX: 1n, rY: 1n, z: 1n } };
          m.box = await bc.sealBox({ senderSecret: p.me.identitySecret, recipientKey: me1.identityKey, payload: bad, context: core.boxContext(view, 3, 1) });
        }
        state.mailbox.push(bc.fromJSONSafe(bc.toJSONSafe(m)));
      }
      await cli('receive');
      const saved = core.parse(await readFile(meFile, 'utf8'));
      const inProcess = await core.readInbox({ view, me: me1, index: 1, messages: state.mailbox });
      assert.equal(saved.secretShare, inProcess.me.secretShare);
      assert.deepEqual(inProcess.disputes.map((d) => [d.action, d.dealer]), [['complain', 3]]);
      assert.ok(posts.some((p) => p[0] === '/disputes/complain' && p[1].dealer === 3));
      assert.equal(core.nextStep(view, saved, 1).step, 'wait_key');

      // decrypt: the decryption points (d = secret · c1) are the same; proofs are fresh.
      const c1 = bc.mulBase(77n);
      state.view = { ...view, l1: { ...view.l1, status: 'closed' }, accumulator: [[c1, bc.mulBase(5n)], [bc.mulBase(8n), bc.mulBase(9n)]] };
      await cli('decrypt');
      const sharesPost = posts.find((p) => p[0] === '/guardians/1/shares')[1].shares;
      const local = core.buildDecryption({ view: state.view, me: saved, index: 1 }).shares;
      assert.deepEqual(sharesPost.map((s) => [s.dX, s.dY]), bc.toJSONSafe(local.map((s) => [s.dX, s.dY])));

      // backup: the CLI's encrypted file opens in the shared module, and back.
      const env = { GUARDIAN_PASSPHRASE: 'correct horse battery' };
      const backupFile = path.join(dir, 'backup.json');
      await cli('backup', ['--out', backupFile], env);
      const restored = await core.decryptBackup(await readFile(backupFile, 'utf8'), 'correct horse battery');
      assert.equal(restored.identitySecret, me1.identitySecret);
      assert.equal(restored.secretShare, saved.secretShare);
      await assert.rejects(core.decryptBackup(await readFile(backupFile, 'utf8'), 'wrong passphrase!'), /wrong passphrase/);
      const browserFile = path.join(dir, 'browser.json');
      await writeFile(browserFile, JSON.stringify(await core.encryptBackup(saved, 'correct horse battery')));
      await writeFile(meFile, '{}');
      await cli('restore', ['--in', browserFile], env);
      assert.equal(core.parse(await readFile(meFile, 'utf8')).secretShare, saved.secretShare);
    } finally {
      srv.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the curve suite is pluggable and recorded in the guardian file', () => {
    assert.deepEqual(core.suiteIds(), ['babyjub-v1']);
    const me = core.parse(core.serialize(core.newIdentity()));
    assert.equal(me.suite, 'babyjub-v1');
    assert.throws(() => core.registerSuite('ecgfp5-v2', { ORDER: 1n }), /lacks/);
    assert.throws(() => core.parse({ suite: 'nope', identitySecret: '1', identityKey: ['1', '2'] }), /unknown guardian curve suite/);
    // A file from before suites existed still loads as Baby Jubjub.
    const legacy = core.parse({ identitySecret: '5', identityKey: bc.mulBase(5n).map(String) });
    assert.equal(core.suiteOf(legacy), core.suiteOf({ suite: 'babyjub-v1' }));
  });
});
