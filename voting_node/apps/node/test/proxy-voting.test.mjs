// NOT FOR PROFIT — civic public good, not a commercial product.
// Proxy voting for member elections (src/proxyVoting.mjs, src/routes/proxies.mjs):
// off by default and bound into ballotSpecHash; appoint, accept, decline, revoke; the
// per-proxy limit; no chains; one vote pass per member whether the member or their proxy
// takes it; the rollup civic vote refuses it; every step is on the explorer.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { blindVotePass, unblindVotePass } from '../public/vote-pass.js';
import { proxyErrorText, proxyNullifierScope, proxyStatusText, proxyVoteHref } from '../public/proxy-voting.js';
import { resetLocaleForTests } from '../public/i18n.js';
import { hashBallotSpec } from '../src/ballotSpec.mjs';
import { normalizeProxyVoting, proxySpecFields } from '../src/proxyVoting.mjs';
import { createApp } from '../src/server.mjs';

let tmp;
let created;
let server;
let base;
const jars = {};

function applyCookies(res, jar) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const pair = c.split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}

async function api(method, url, { body, as } = {}) {
  const jar = as ? jars[as] : null;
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

async function login(handle, role = 'voter') {
  jars[handle] = {};
  await api('POST', '/api/auth/dev-login', { as: handle, body: { handle, role } });
  return created.store.getUserByHandle(handle);
}

function pinTokenFor(handle) {
  const user = created.store.getUserByHandle(handle);
  user.pinHash = user.pinHash || 'scrypt$test';
  const token = `pin-${handle}-${Math.random()}`;
  created.pin.tokens.set(token, { userId: user.id, expiresAt: Date.now() + 60_000 });
  return token;
}

async function requestPass(id, handle, extra = {}) {
  const key = await api('GET', `/api/elections/${id}/vote-pass`);
  const pending = await blindVotePass(key.json, id);
  const issued = await api('POST', `/api/elections/${id}/vote-pass`, {
    as: handle,
    body: { blinded: pending.blinded, pinToken: pinTokenFor(handle), ...extra },
  });
  if (issued.status !== 201) return { issued };
  return { issued, pass: await unblindVotePass(key.json, id, pending, issued.json.blindSignature) };
}

const now = () => Math.floor(Date.now() / 1000);
let seq = 0x100;
const commit = () => `0x${(seq++).toString(16).padStart(4, '0')}`;
const QUESTIONS = [{ type: 'YES_NO', prompt: 'Adopt the budget?' }];
const MEMBERS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'];

async function makeElection(over = {}) {
  const res = await api('POST', '/api/elections', {
    as: 'admin',
    body: {
      title: over.title || `Co-op AGM ${Math.random().toString(36).slice(2, 8)}`,
      startTime: now() + 3600,
      cutoffTime: now() + 7200,
      treeDepth: 16,
      questions: QUESTIONS,
      ...over,
    },
  });
  return res;
}

/** A proxy-enabled member election with every member on the roll. */
async function memberElection(proxyVoting = { enabled: true }, over = {}) {
  const res = await makeElection({ proxyVoting, ...over });
  assert.equal(res.status, 201, res.text);
  const id = res.json.id;
  for (const handle of MEMBERS) {
    const user = created.store.getUserByHandle(handle);
    const reg = await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(), userId: user.id } });
    assert.equal(reg.status, 201, reg.text);
  }
  return id;
}

const appoint = (id, as, proxy) => api('POST', `/api/elections/${id}/proxies`, { as, body: { proxy } });
const act = (id, as, appointmentId, verb, body = {}) => api('POST', `/api/elections/${id}/proxies/${appointmentId}/${verb}`, { as, body });
const events = (type, appointmentId) =>
  Object.values(created.explorer.chain.txs || {}).filter((tx) => tx.type === type && (!appointmentId || tx.payload?.appointmentId === appointmentId));

describe('proxy voting settings (pure)', () => {
  test('off unless enabled; defaults and limits', () => {
    assert.equal(normalizeProxyVoting(undefined), null);
    assert.equal(normalizeProxyVoting({ enabled: false, maxPerProxy: 3 }), null);
    assert.deepEqual(normalizeProxyVoting(true), { enabled: true, maxPerProxy: 1, deadline: null, disclosure: 'public' });
    assert.throws(() => normalizeProxyVoting({ enabled: true, maxPerProxy: 11 }), /maxPerProxy/);
    assert.throws(() => normalizeProxyVoting({ enabled: true, disclosure: 'secret' }), /disclosure/);
    assert.throws(() => normalizeProxyVoting({ enabled: true, deadline: 500 }, { cutoffTime: 400 }), /before the election closes/);
    assert.equal(proxySpecFields(null), null);
    assert.equal(proxySpecFields(normalizeProxyVoting(true)).secretFromProxy, false);
  });

  test('the spec hash changes only when proxy voting is on', () => {
    const plain = hashBallotSpec({ title: 'T', questions: QUESTIONS });
    assert.equal(hashBallotSpec({ title: 'T', questions: QUESTIONS, proxyVoting: null }), plain);
    const on = hashBallotSpec({ title: 'T', questions: QUESTIONS, proxyVoting: normalizeProxyVoting(true) });
    assert.notEqual(on, plain);
    const two = hashBallotSpec({ title: 'T', questions: QUESTIONS, proxyVoting: normalizeProxyVoting({ enabled: true, maxPerProxy: 2 }) });
    assert.notEqual(two, on);
  });

  test('voter copy is localized and links the ballot on behalf of the member', () => {
    resetLocaleForTests('en');
    assert.match(proxyStatusText('used'), /took the vote pass/);
    assert.match(proxyErrorText({ data: { code: 'PROXY_CHAIN' }, message: 'x' }), /chain/i);
    assert.equal(proxyErrorText({ message: 'plain' }), 'plain');
    assert.equal(proxyVoteHref('e 1', 'a/b'), '/vote/e%201?onBehalfOf=a%2Fb');
    resetLocaleForTests('es');
    assert.match(proxyStatusText('pending'), /respuesta/);
    resetLocaleForTests('en');
  });

  test('a proxy ballot has its own nullifier scope: per appointment, stable, a field element', async () => {
    const a = await proxyNullifierScope('42', 'appt-1');
    assert.equal(a, await proxyNullifierScope('42', 'appt-1'));
    assert.notEqual(a, await proxyNullifierScope('42', 'appt-2'));
    assert.notEqual(a, '42');
    assert.match(a, /^\d+$/);
    assert.ok(BigInt(a) < 21888242871839275222246405745257275088548364400416034343698204186575808495617n);
  });
});

describe('proxy voting over HTTP', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-proxy-'));
    created = await createApp({ dataDir: tmp, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, disclosureIntervalSeconds: 0 });
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    await login('admin', 'platform_admin');
    for (const handle of MEMBERS) await login(handle);
    await login('outsider');
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await rm(tmp, { recursive: true, force: true });
  });

  test('off by default: no settings, no appointments, no pass on behalf', async () => {
    const res = await makeElection();
    assert.equal(res.status, 201, res.text);
    const id = res.json.id;
    assert.equal(res.json.election.proxyVoting, null);
    assert.equal(res.json.election.ballotSpecHash, hashBallotSpec({ title: res.json.election.title, questions: QUESTIONS }));
    const alice = created.store.getUserByHandle('alice');
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(), userId: alice.id } });
    const refused = await appoint(id, 'alice', 'bob');
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, 'PROXY_VOTING_OFF');
    const pass = await requestPass(id, 'alice', { onBehalfOf: '00000000-0000-4000-8000-000000000000' });
    assert.equal(pass.issued.json.code, 'PROXY_VOTING_OFF');
    const view = await api('GET', `/api/elections/${id}/proxies`);
    assert.equal(view.json.proxyVoting, null);
  });

  test('turned on by the clerk: bound into the spec hash and labelled not secret', async () => {
    const id = await memberElection({ enabled: true, maxPerProxy: 2 });
    const dto = (await api('GET', `/api/elections/${id}`, { as: 'alice' })).json;
    assert.equal(dto.proxyVoting.enabled, true);
    assert.equal(dto.proxyVoting.secretFromProxy, false);
    assert.match(dto.proxyVoting.notice, /not a secret ballot/);
    assert.equal(dto.proxyVoting.deadline, dto.startTime, 'appointments close at the start by default');
    assert.equal(
      dto.ballotSpecHash,
      hashBallotSpec({ title: dto.title, questions: QUESTIONS, proxyVoting: normalizeProxyVoting({ enabled: true, maxPerProxy: 2 }) }),
    );
    assert.deepEqual(dto.me.proxy.asGrantor, []);
    const bad = await makeElection({ proxyVoting: { enabled: true, maxPerProxy: 0 } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, 'PROXY_SETTINGS_BAD');
  });

  test('appoint, accept, revoke; officers revoke with a reason; all on the explorer', async () => {
    const id = await memberElection();
    const made = await appoint(id, 'alice', 'bob');
    assert.equal(made.status, 201, made.text);
    const a = made.json.appointment;
    assert.equal(a.status, 'pending');
    assert.equal(a.grantor, 'alice');
    assert.equal(a.proxy, 'bob');
    assert.ok(created.store.listNotifications(created.store.getUserByHandle('bob').id).some((n) => n.type === 'proxy_requested'));

    const notYours = await act(id, 'carol', a.id, 'accept');
    assert.equal(notYours.json.code, 'PROXY_NOT_YOURS');
    const accepted = await act(id, 'bob', a.id, 'accept');
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal(accepted.json.appointment.status, 'accepted');

    const publicView = (await api('GET', `/api/elections/${id}/proxies`)).json;
    assert.equal(publicView.appointments.length, 1, 'appointments are public by default');
    assert.equal(publicView.appointments[0].usedAt, undefined, 'the public list carries no pass timing');
    const bobView = (await api('GET', `/api/elections/${id}`, { as: 'bob' })).json.me.proxy;
    assert.equal(bobView.asProxy[0].grantor, 'alice');

    const strangerRevoke = await act(id, 'bob', a.id, 'revoke');
    assert.equal(strangerRevoke.json.code, 'PROXY_NOT_YOURS', 'only the grantor revokes on the voter route');
    const revoked = await act(id, 'alice', a.id, 'revoke');
    assert.equal(revoked.json.appointment.status, 'revoked');
    assert.equal(revoked.json.appointment.revokedBy, 'grantor');
    assert.equal((await act(id, 'alice', a.id, 'revoke')).json.code, 'PROXY_NOT_ACTIVE');

    // Officers: a reason is required, its hash goes on the explorer, a voter cannot use the route.
    const second = (await appoint(id, 'alice', 'carol')).json.appointment;
    assert.equal((await act(id, 'alice', second.id, 'office-revoke', { reason: 'x' })).status, 403);
    const noReason = await act(id, 'admin', second.id, 'office-revoke', {});
    assert.equal(noReason.json.code, 'REASON_REQUIRED');
    const byOfficer = await act(id, 'admin', second.id, 'office-revoke', { reason: 'Signed proxy form not on file' });
    assert.equal(byOfficer.status, 200, byOfficer.text);
    assert.equal(byOfficer.json.appointment.revokedBy, 'officer');
    const officeView = (await api('GET', `/api/elections/${id}/proxies`, { as: 'admin' })).json;
    assert.equal(officeView.officer, true);
    assert.equal(officeView.appointments.find((r) => r.id === second.id).revokeReason, 'Signed proxy form not on file');

    // Decline.
    const third = (await appoint(id, 'alice', 'dave')).json.appointment;
    assert.equal((await act(id, 'dave', third.id, 'decline')).json.appointment.status, 'declined');

    assert.equal(events('proxy_appointed', a.id).length, 1);
    assert.equal(events('proxy_accepted', a.id).length, 1);
    assert.equal(events('proxy_revoked', a.id)[0].payload.by, 'grantor');
    const officerEvent = events('proxy_revoked', second.id)[0].payload;
    assert.equal(officerEvent.by, 'officer');
    assert.match(officerEvent.reasonHash, /^0x[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(officerEvent).includes('Signed proxy form'), 'the reason text stays off the public explorer');
    assert.equal(events('proxy_declined', third.id).length, 1);
  });

  test('who may appoint whom: self, off the roll, disqualified, maxPerProxy, no chains', async () => {
    const id = await memberElection({ enabled: true, maxPerProxy: 2 });
    assert.equal((await appoint(id, 'alice', 'alice')).json.code, 'PROXY_SELF');
    assert.equal((await appoint(id, 'alice', 'outsider')).json.code, 'PROXY_NOT_ON_ROLL');
    assert.equal((await appoint(id, 'outsider', 'alice')).json.code, 'NOT_ON_ROLL');
    assert.equal((await appoint(id, 'alice', 'nobody-here')).json.code, 'PROXY_NOT_ON_ROLL');

    // bob may hold two proxies; the third is refused. Pending offers hold a slot.
    assert.equal((await appoint(id, 'alice', 'bob')).status, 201);
    assert.equal((await appoint(id, 'carol', 'bob')).status, 201);
    const third = await appoint(id, 'dave', 'bob');
    assert.equal(third.json.code, 'PROXY_LIMIT');
    assert.equal(third.json.maxPerProxy, 2);
    assert.equal((await appoint(id, 'alice', 'dave')).json.code, 'PROXY_ALREADY_APPOINTED');

    // No chains: bob holds proxies, so bob cannot appoint; alice appointed one, so alice cannot hold one.
    assert.equal((await appoint(id, 'bob', 'dave')).json.code, 'PROXY_CHAIN');
    assert.equal((await appoint(id, 'erin', 'alice')).json.code, 'PROXY_CHAIN');

    // A disqualified member can neither appoint nor be appointed.
    const frank = created.store.findLink(id, created.store.getUserByHandle('frank').id);
    const dq = await api('POST', `/api/elections/${id}/disqualify`, {
      as: 'admin',
      body: { identityCommitment: frank.identityCommitment, reasonCode: 6 },
    });
    assert.equal(dq.status, 201, dq.text);
    assert.equal((await appoint(id, 'frank', 'erin')).json.code, 'DISQUALIFIED');
    assert.equal((await appoint(id, 'erin', 'frank')).json.code, 'PROXY_DISQUALIFIED');

    // Settings are locked once appointments exist.
    const locked = await api('PATCH', `/api/elections/${id}`, { as: 'admin', body: { proxyVoting: { enabled: false } } });
    assert.equal(locked.json.code, 'PROXY_SETTINGS_LOCKED');
  });

  test('appointments close at the deadline', async () => {
    const id = await memberElection({ enabled: true, deadline: now() + 600 });
    const a = (await appoint(id, 'alice', 'bob')).json.appointment;
    created.store.requireElection(id).proxyVoting.deadline = now() - 1;
    assert.equal((await act(id, 'bob', a.id, 'accept')).json.code, 'PROXY_DEADLINE_PASSED');
    assert.equal((await appoint(id, 'carol', 'dave')).json.code, 'PROXY_DEADLINE_PASSED');
    // Revoking stays possible after the deadline.
    assert.equal((await act(id, 'alice', a.id, 'revoke')).status, 200);
  });

  test('the proxy takes the pass on behalf: the grantor is refused, the ballot is blind', async () => {
    const id = await memberElection();
    const a = (await appoint(id, 'alice', 'bob')).json.appointment;
    // Before acceptance the proxy cannot take the pass.
    assert.equal((await requestPass(id, 'bob', { onBehalfOf: a.id })).issued.json.code, 'PROXY_NOT_ACTIVE');
    await act(id, 'bob', a.id, 'accept');
    assert.equal((await requestPass(id, 'carol', { onBehalfOf: a.id })).issued.json.code, 'PROXY_NOT_YOURS');

    const viaProxy = await requestPass(id, 'bob', { onBehalfOf: a.id });
    assert.equal(viaProxy.issued.status, 201, viaProxy.issued.text);
    assert.equal(viaProxy.issued.json.notSecretFromProxy, true);
    assert.ok(viaProxy.pass);
    const row = created.store.data.proxyAppointments.find((r) => r.id === a.id);
    assert.equal(row.status, 'used');

    assert.equal((await requestPass(id, 'bob', { onBehalfOf: a.id })).issued.json.code, 'VOTE_PASS_ALREADY_ISSUED');
    const grantor = await requestPass(id, 'alice');
    assert.equal(grantor.issued.status, 409);
    assert.equal(grantor.issued.json.code, 'PROXY_PASS_TAKEN');
    assert.equal((await act(id, 'alice', a.id, 'revoke')).json.code, 'PROXY_PASS_TAKEN');
    assert.equal((await act(id, 'admin', a.id, 'office-revoke', { reason: 'late' })).json.code, 'PROXY_PASS_TAKEN');
    assert.equal((await appoint(id, 'alice', 'carol')).json.code, 'VOTE_PASS_ALREADY_ISSUED');

    // The proxy still has their own pass.
    const own = await requestPass(id, 'bob');
    assert.equal(own.issued.status, 201, own.issued.text);

    // Ballots: a pass is required; the proxy ballot and the proxy's own ballot carry different nullifiers.
    const e = created.store.requireElection(id);
    e.startTime = now() - 10;
    assert.equal((await api('POST', `/api/elections/${id}/freeze`, { as: 'admin' })).status, 200);
    const body = (nullifier, extra = {}) => ({ proof: { accept: true }, publicInputs: { nullifier, electionId: id }, encryptedBallot: '0x0badc0de', ...extra });
    const noPass = await api('POST', `/api/elections/${id}/vote`, { body: body('0x9001') });
    assert.equal(noPass.json.code, 'VOTE_PASS_REQUIRED');
    const cast = await api('POST', `/api/elections/${id}/vote`, { body: body('0x9001', { votePass: viaProxy.pass }) });
    assert.equal(cast.status, 201, cast.text);
    const castOwn = await api('POST', `/api/elections/${id}/vote`, { body: body('0x9002', { votePass: own.pass }) });
    assert.equal(castOwn.status, 201, castOwn.text);
    assert.equal(created.store.requireElection(id).acceptedBallots, 2);

    // Nothing ties the ballot to the appointment.
    const stored = created.store.data.votes.filter((v) => String(v.electionId) === String(id));
    assert.ok(!JSON.stringify(stored).includes(a.id));
    assert.ok(!JSON.stringify(row).includes('0x9001'));
    assert.equal(events('proxy_pass_issued', a.id).length, 1);
    assert.ok(created.store.listNotifications(created.store.getUserByHandle('alice').id).some((n) => n.type === 'proxy_used'));
  });

  test('the grantor took their own pass: the proxy is refused and the appointment ends', async () => {
    const id = await memberElection();
    const a = (await appoint(id, 'alice', 'bob')).json.appointment;
    await act(id, 'bob', a.id, 'accept');
    const self = await requestPass(id, 'alice');
    assert.equal(self.issued.status, 201, self.issued.text);
    const row = created.store.data.proxyAppointments.find((r) => r.id === a.id);
    assert.equal(row.status, 'revoked');
    assert.equal(row.revokedBy, 'grantor_voted');
    assert.equal((await requestPass(id, 'bob', { onBehalfOf: a.id })).issued.json.code, 'PROXY_NOT_ACTIVE');
    assert.equal(events('proxy_revoked', a.id)[0].payload.by, 'grantor_voted');

    // A member who already took their pass cannot appoint; an accepted offer is refused too.
    const b = (await appoint(id, 'carol', 'dave')).json.appointment;
    await requestPass(id, 'carol');
    assert.equal(created.store.data.proxyAppointments.find((r) => r.id === b.id).status, 'revoked');
    assert.equal((await appoint(id, 'carol', 'erin')).json.code, 'VOTE_PASS_ALREADY_ISSUED');

    // With proxy voting on, the pass is the roll gate.
    assert.equal((await requestPass(id, 'outsider')).issued.json.code, 'NOT_ON_ROLL');
    const key = await api('GET', `/api/elections/${id}/vote-pass`);
    const pending = await blindVotePass(key.json, id);
    const anon = await api('POST', `/api/elections/${id}/vote-pass`, { body: { blinded: pending.blinded } });
    assert.equal(anon.json.code, 'SIGN_IN_REQUIRED');
  });

  test('officers disclosure keeps names off the public list', async () => {
    const id = await memberElection({ enabled: true, disclosure: 'officers' });
    const a = (await appoint(id, 'alice', 'bob')).json.appointment;
    const anon = (await api('GET', `/api/elections/${id}/proxies`)).json;
    assert.equal(anon.appointments, null);
    assert.equal(anon.counts.pending, 1);
    const office = (await api('GET', `/api/elections/${id}/proxies`, { as: 'admin' })).json;
    assert.equal(office.appointments[0].grantor, 'alice');
    const ev = events('proxy_appointed', a.id)[0].payload;
    assert.equal(ev.grantorCommitment, undefined, 'no roll commitments on the explorer when names are for officers only');
  });

  test('a civic vote settled on the rollup refuses proxy voting', async () => {
    // A node with the rollup connected refuses it on a civic vote at creation.
    const saved = created.rollup.first.client;
    created.rollup.first.client = {};
    try {
      const res = await makeElection({ electionType: 'vote', proxyVoting: { enabled: true } });
      assert.equal(res.status, 409);
      assert.equal(res.json.code, 'PROXY_NOT_SUPPORTED');
      assert.match(res.json.error, /passkey secret/);
      // A poll on the same node may still use it.
      assert.equal((await makeElection({ proxyVoting: { enabled: true } })).status, 201);
    } finally {
      created.rollup.first.client = saved;
    }

    // A civic vote drafted while the rollup was off cannot be published to it, nor take a proxy pass there.
    const id = await memberElection({ enabled: true }, { electionType: 'vote' });
    const publish = await api('POST', `/api/elections/${id}/rollup/publish`, { as: 'admin', body: {} });
    assert.equal(publish.json.code, 'PROXY_NOT_SUPPORTED');
    const a = (await appoint(id, 'alice', 'bob')).json.appointment;
    await act(id, 'bob', a.id, 'accept');
    created.store.requireElection(id).rollup = { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] };
    const pass = await requestPass(id, 'bob', { onBehalfOf: a.id });
    assert.equal(pass.issued.json.code, 'PROXY_NOT_SUPPORTED');
  });
});
