// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic roll and ballot lifecycle (src/civicRoll.mjs, src/routes/civicRoll.mjs):
// late registrants are refused and told the truth, the ballot locks once on L1, cancel and
// archive, default start, eligibility lists, roll copy, bulk review, lost-device recovery,
// and re-casting a ballot the batch rejected.

import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import * as bc from '../public/ballot-crypto.js';
import { blindVotePass, unblindVotePass } from '../public/vote-pass.js';
import { resetLocaleForTests, t } from '../public/i18n.js';
import { canRecast, rollErrorText, rollStageText } from '../public/civic-roll.js';
import { rollWarningText } from '../public/civic-roll-office.js';
import { describeRollupReceipt } from '../public/rollup-vote.js';
import {
  parseEligibilityList,
  registeredNotice,
  rollClosed,
  publicRollChange,
  publicRoots,
  rollStage,
  syncedToL1,
  voterIdHash,
} from '../src/civicRoll.mjs';
import { defaultStartTime } from '../src/routes/elections.mjs';
import { createApp } from '../src/server.mjs';

describe('civic roll rules (pure)', () => {
  test('eligibility list: emails, hashed voter ids, duplicates, header and bad rows', () => {
    const out = parseEligibilityList('email\nAna@Example.org,Ana\nana@example.org\nA-1029-77\nnot an email@\n\n0x' + 'ab'.repeat(32));
    assert.deepEqual(out.entries.map((e) => e.kind), ['email', 'voterId', 'voterId']);
    assert.equal(out.entries[0].value, 'ana@example.org');
    assert.equal(out.entries[1].value, voterIdHash('A-1029-77'), 'voter ids are kept as hashes only');
    assert.ok(!JSON.stringify(out.entries).includes('A-1029-77'));
    assert.equal(out.duplicates, 1);
    assert.deepEqual(out.invalid.map((i) => i.line), [5]);
  });

  test('roll stages are honest about L1', () => {
    const now = 1000;
    const onL1 = { startTime: 2000, rollup: { electionId: 7, synced: { commitments: ['5'] } } };
    assert.equal(rollStage({ election: onL1, link: { identityCommitment: '0x05' }, now }), 'on_l1');
    assert.equal(rollStage({ election: onL1, link: { identityCommitment: '0x06' }, now }), 'waiting_l1');
    assert.equal(rollStage({ election: onL1, link: { identityCommitment: '0x06' }, now: 2000 }), 'too_late');
    assert.equal(rollStage({ election: onL1, pending: {}, now: 2500 }), 'too_late');
    assert.equal(rollStage({ election: onL1, now: 2500 }), 'closed');
    assert.equal(rollStage({ election: { startTime: 2000 }, link: { identityCommitment: '0x06' }, now: 2500 }), 'approved');
    // The site's own roll of such a vote is in the order of admission: nothing of it may be public.
    const roots = { eligibleRoot: '0x01', disqualificationRoot: '0x02', frozenEligibleRoot: '0x01', frozenDisqualificationRoot: '0x02' };
    assert.deepEqual(publicRoots(roots), roots);
    assert.deepEqual(Object.values(publicRoots({ ...roots, rollup: { version: 2 } })), [null, null, null, null]);
    assert.deepEqual(publicRollChange({ ...roots, rollup: { version: 2 } }, '0x05'), {});
    assert.equal(publicRollChange(roots, '0x05').identityCommitment, '0x05');
    // On ZkVotingRollupV2 registration ends before voting starts. Meanwhile the roll goes to L1, and nothing is wrong.
    const v2 = { startTime: 2000, rollup: { version: 2, plan: '{}', electionId: 4, rollLead: 300, synced: { commitments: ['5'] } } };
    assert.equal(rollStage({ election: v2, link: { identityCommitment: '0x06' }, now: 1699 }), 'waiting_l1');
    assert.equal(rollStage({ election: v2, link: { identityCommitment: '0x06' }, now: 1800 }), 'waiting_l1');
    assert.equal(rollStage({ election: v2, link: { identityCommitment: '0x05' }, now: 1800 }), 'on_l1');
    assert.equal(rollStage({ election: v2, link: { identityCommitment: '0x06' }, now: 2000 }), 'too_late');
    assert.equal(rollStage({ election: v2, pending: {}, now: 1699 }), 'pending');
    assert.equal(rollStage({ election: v2, pending: {}, now: 1800 }), 'not_admitted');
    assert.match(rollStageText({ rollStage: 'not_admitted' }), /closed before the election office had approved/);
    assert.equal(rollClosed({ startTime: 2000 }, 2500), false, 'a node roll closes only at freeze');
    assert.equal(syncedToL1(onL1, '0x05'), true);
  });

  test('somebody who is admitted reads what they may do, when, and where', () => {
    const n = registeredNotice({ id: 'e1', title: 'Parks', startTime: 2_000_000_000 });
    assert.deepEqual(n, { key: 'registered', vars: { title: 'Parks', start: '2033-05-18 03:33 UTC' }, link: '/vote/e1' });
    assert.equal(registeredNotice({ id: 'e1', title: 'Parks' }, { how: 'recovery' }).key, 'newDevice');
  });

  test('a civic vote defaults to a start in the future, on the hour', () => {
    const now = 1_800_000_123;
    const start = defaultStartTime({ electionType: 'vote' }, now);
    assert.ok(start >= now + 24 * 3600);
    assert.equal(start % 3600, 0);
    assert.equal(defaultStartTime({}, now), now, 'polls still open now');
  });

  test('voter copy: stages, errors, re-cast and the office warning are localized', () => {
    resetLocaleForTests('en');
    assert.match(rollStageText({ rollStage: 'waiting_l1', rollClosesAt: 10 }, { formatTime: () => 'T' }), /You are admitted\. .*\(T\).* goes to Ethereum by itself/);
    assert.match(rollStageText({ rollStage: 'too_late' }), /Ask the election office/);
    assert.match(rollStageText({ rollStage: 'waiting_l1', rollClosesAt: 10 }, { formatTime: () => 'T', election: { rollupVersion: 2 } }), /registration has closed \(T\)/);
    assert.match(rollErrorText({ data: { code: 'ROLL_CLOSED' }, message: 'x' }), /registration for this vote is closed/);
    assert.equal(rollErrorText({ message: 'plain' }), 'plain');
    assert.equal(canRecast({ rollup: true, status: 'rejected' }), true);
    assert.equal(canRecast({ rollup: true, status: 'pending' }), false);
    assert.match(describeRollupReceipt({ status: 'rejected', reason: 'bad proof' }), /refused: bad proof\. It does not count\. You can vote again/);
    assert.equal(rollWarningText({ roll: { warn: false, closed: false } }), '');
    assert.match(rollWarningText({ roll: { warn: true, closesAt: 10, unsynced: 2, pendingRequests: 1 } }), /2 approved voters are not on L1/);
    resetLocaleForTests('es');
    assert.match(t('civicRoll.stage.on_l1'), /padrón/);
    resetLocaleForTests('en');
  });
});

// ------------------------------------------------------------------ HTTP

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

const now = () => Math.floor(Date.now() / 1000);

async function makeElection(over = {}) {
  const res = await api('POST', '/api/elections', {
    as: 'admin',
    body: {
      title: over.title || `Vote ${Math.random().toString(36).slice(2, 8)}`,
      electionType: 'vote',
      startTime: now() + 3600,
      cutoffTime: now() + 7200,
      treeDepth: 16,
      questions: [{ type: 'YES_NO', prompt: 'Adopt?' }],
      ...over,
    },
  });
  assert.equal(res.status, 201, res.text);
  return res.json.id;
}

function publish(id, { started = false } = {}) {
  const e = created.store.requireElection(id);
  if (started) e.startTime = now() - 10;
  e.rollup = { electionId: 7, guardians: [], synced: { commitments: [], disqualified: [] }, receipts: {}, mailbox: [] };
  return e;
}

const commit = (n) => `0x${n.toString(16).padStart(4, '0')}`;

describe('civic roll over HTTP', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-civic-roll-'));
    created = await createApp({ dataDir: tmp, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, disclosureIntervalSeconds: 0 });
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    await login('admin', 'platform_admin');
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await rm(tmp, { recursive: true, force: true });
  });

  test('a civic vote created without a start time can still be published later', async () => {
    const res = await api('POST', '/api/elections', {
      as: 'admin',
      body: { title: 'No start given', electionType: 'vote', treeDepth: 16, questions: [{ type: 'YES_NO', prompt: 'Adopt?' }] },
    });
    assert.equal(res.status, 201, res.text);
    assert.ok(res.json.election.startTime > now() + 3600);
    assert.ok(res.json.election.cutoffTime > res.json.election.startTime);
  });

  test('once on L1 the ballot is locked (409 BALLOT_LOCKED)', async () => {
    const id = await makeElection();
    const draft = await api('PATCH', `/api/elections/${id}`, { as: 'admin', body: { title: 'Renamed draft' } });
    assert.equal(draft.status, 200, draft.text);
    publish(id);
    const locked = await api('PATCH', `/api/elections/${id}`, { as: 'admin', body: { title: 'Renamed on L1' } });
    assert.equal(locked.status, 409);
    assert.equal(locked.json.code, 'BALLOT_LOCKED');
    const dto = await api('GET', `/api/elections/${id}`);
    assert.equal(dto.json.ballotLocked, true);
    assert.equal(dto.json.title, 'Renamed draft');
  });

  test('late registrants: refused after startTime, and the status says what is true', async () => {
    const id = await makeElection();
    const early = await login('early-voter');
    const late = await login('late-voter');
    const req = await api('POST', `/api/elections/${id}/register`, { as: 'late-voter', body: { identityCommitment: commit(0x51) } });
    assert.equal(req.status, 202, req.text);
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(0x50), userId: early.id } });
    publish(id);
    let me = (await api('GET', `/api/elections/${id}`, { as: 'early-voter' })).json.me;
    assert.equal(me.rollStage, 'waiting_l1');
    const notice = created.store.listNotifications(early.id)[0];
    assert.match(notice.title, /^You may vote: /);
    assert.match(notice.body, /Voting opens \d{4}-/);
    created.store.requireElection(id).rollup.synced.commitments.push(String(BigInt(commit(0x50))));
    me = (await api('GET', `/api/elections/${id}`, { as: 'early-voter' })).json.me;
    assert.equal(me.rollStage, 'on_l1');

    // Voting opened on L1: no new names, no approvals, and the waiting request is "too late".
    created.store.requireElection(id).startTime = now() - 5;
    const pending = created.store.findPendingRequestForUser(id, late.id);
    const approve = await api('POST', `/api/elections/${id}/registration-requests/${pending.id}/approve`, { as: 'admin', body: {} });
    assert.equal(approve.status, 409);
    assert.equal(approve.json.code, 'ROLL_CLOSED');
    const newcomer = await login('newcomer');
    const refused = await api('POST', `/api/elections/${id}/register`, { as: 'newcomer', body: { identityCommitment: commit(0x52) } });
    assert.equal(refused.json.code, 'ROLL_CLOSED');
    assert.equal(created.store.isRegistered(id, commit(0x52)), false);
    me = (await api('GET', `/api/elections/${id}`, { as: 'late-voter' })).json.me;
    assert.equal(me.rollStage, 'too_late');
    assert.equal(newcomer.id.length > 0, true);
  });

  test('the rollup tick freezes the roll at startTime and officers are warned before it', async () => {
    const id = await makeElection();
    const e = publish(id);
    const voter = await login('unsynced-voter');
    e.rollup = undefined;
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(0x60), userId: voter.id } });
    publish(id);
    e.startTime = now() + 600;
    const summary = created.rollup.rollSummary(e);
    assert.equal(summary.unsynced, 1);
    assert.equal(summary.warn, true);

    const saved = created.rollup.first.client;
    const elections = created.store.listElections().filter((x) => x.rollup?.electionId && String(x.id) !== String(id));
    for (const other of elections) other.rollup.electionId = null;
    created.rollup.first.client = {
      election: async () => ({ status: 'scheduled', startTime: e.startTime, cutoffTime: e.cutoffTime }),
      now: async () => e.startTime + 1,
    };
    try {
      await created.rollup.tick();
    } finally {
      created.rollup.first.client = saved;
      for (const other of elections) other.rollup.electionId = 7;
    }
    assert.equal(created.store.requireElection(id).rollFrozen, true);
    assert.ok(created.store.requireElection(id).rollAutoFrozenAt);
  });

  test('eligibility list: preview, save, pre-approve waiting and new requests, invite by email', async () => {
    const id = await makeElection();
    const waiting = await login('listed-waiting');
    waiting.email = 'waiting@example.org';
    const later = await login('listed-later');
    const byId = await login('listed-by-id');
    await created.store.setPersonKeyHash(byId.id, voterIdHash('VID-42'));
    later.email = 'later@example.org';
    await created.store.persist();
    const r = await api('POST', `/api/elections/${id}/register`, { as: 'listed-waiting', body: { identityCommitment: commit(0x70) } });
    assert.equal(r.status, 202);

    const list = 'Waiting@example.org\nlater@example.org\nVID-42\nbad@\nlater@example.org';
    const preview = await api('POST', `/api/elections/${id}/roll/eligibility-list`, { as: 'admin', body: { list } });
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.json.dryRun, true);
    assert.equal(preview.json.preview.valid, 3);
    assert.equal(preview.json.preview.duplicates, 1);
    assert.equal(preview.json.preview.invalidCount, 1);
    assert.equal(preview.json.preview.wouldApprove, 1);
    assert.equal(created.store.requireElection(id).eligibilityList, undefined, 'a preview saves nothing');

    const saved = await api('POST', `/api/elections/${id}/roll/eligibility-list`, { as: 'admin', body: { list, dryRun: false } });
    assert.equal(saved.json.added, 3);
    assert.equal(saved.json.approved, 1);
    assert.equal(created.store.isRegistered(id, commit(0x70)), true);

    const pre = await api('POST', `/api/elections/${id}/register`, { as: 'listed-later', body: { identityCommitment: commit(0x71) } });
    assert.equal(pre.status, 201, pre.text);
    assert.equal(pre.json.code, 'PRE_APPROVED');
    const viaId = await api('POST', `/api/elections/${id}/register`, { as: 'listed-by-id', body: { identityCommitment: commit(0x72) } });
    assert.equal(viaId.json.code, 'PRE_APPROVED');

    const stranger = await login('not-listed');
    const other = await api('POST', `/api/elections/${id}/register`, { as: 'not-listed', body: { identityCommitment: commit(0x73) } });
    assert.equal(other.status, 202);
    assert.equal(stranger.handle, 'not-listed');

    const voterTry = await api('POST', `/api/elections/${id}/roll/eligibility-list`, { as: 'not-listed', body: { list } });
    assert.equal(voterTry.status, 403);

    const before = created.mailer.sent.length;
    const invite = await api('POST', `/api/elections/${id}/roll/eligibility-list/invite`, { as: 'admin', body: {} });
    assert.equal(invite.json.sent, 2);
    const mails = created.mailer.sent.slice(before);
    assert.deepEqual(mails.map((m) => m.to).sort(), ['later@example.org', 'waiting@example.org']);
    assert.match(mails[0].text, /\/register\?election=/);
    const again = await api('POST', `/api/elections/${id}/roll/eligibility-list/invite`, { as: 'admin', body: {} });
    assert.equal(again.json.sent, 0, 'each address is invited once');
    const summary = await api('GET', `/api/elections/${id}/roll/eligibility-list`, { as: 'admin' });
    assert.equal(summary.json.list.total, 3);
    assert.ok(!summary.text.includes('later@example.org'), 'the summary holds counts, not addresses');
  });

  test('copy a roll: only opted-in or listed people, commitments only', async () => {
    const source = await makeElection({ title: 'Spring vote' });
    const optIn = await login('carry-yes');
    const noConsent = await login('carry-no');
    for (const [u, c] of [[optIn, 0x80], [noConsent, 0x81]]) {
      await api('POST', `/api/elections/${source}/register`, { as: 'admin', body: { identityCommitment: commit(c), userId: u.id } });
    }
    const opt = await api('POST', '/api/me/roll-carryover', { as: 'carry-yes', body: { optIn: true } });
    assert.equal(opt.json.rollCarryOver, true);
    const target = await makeElection({ title: 'Autumn vote' });
    const dry = await api('POST', `/api/elections/${target}/roll/copy-from`, { as: 'admin', body: { sourceElectionId: source } });
    assert.equal(dry.json.planned, 1);
    assert.equal(dry.json.skipped.noConsent, 1);
    assert.equal(created.store.isRegistered(target, commit(0x80)), false);
    const done = await api('POST', `/api/elections/${target}/roll/copy-from`, { as: 'admin', body: { sourceElectionId: source, dryRun: false } });
    assert.equal(done.json.added, 1);
    assert.equal(created.store.isRegistered(target, commit(0x80)), true);
    assert.equal(created.store.isRegistered(target, commit(0x81)), false);
    assert.equal(created.store.findLink(target, optIn.id).identityCommitment, created.store.findLink(source, optIn.id).identityCommitment);
  });

  test('bulk review: filters, dry run first, lost-device requests are left for one-by-one review', async () => {
    const id = await makeElection();
    for (let i = 0; i < 3; i += 1) {
      await login(`bulk-${i}`);
      await api('POST', `/api/elections/${id}/register`, { as: `bulk-${i}`, body: { identityCommitment: commit(0x90 + i) } });
    }
    const dry = await api('POST', `/api/elections/${id}/roll/bulk`, { as: 'admin', body: { action: 'approve' } });
    assert.equal(dry.json.matched, 3);
    assert.equal(created.store.isRegistered(id, commit(0x90)), false);
    const deny = await api('POST', `/api/elections/${id}/roll/bulk`, {
      as: 'admin',
      body: { action: 'deny', requestIds: [dry.json.requestIds[0]], dryRun: false, reason: 'not resident' },
    });
    assert.equal(deny.json.done, 1);
    const ok = await api('POST', `/api/elections/${id}/roll/bulk`, { as: 'admin', body: { action: 'approve', dryRun: false } });
    assert.equal(ok.json.done, 2);
    assert.equal(created.store.listEligibleRegistrations(id).length, 2);
    const filtered = await api('POST', `/api/elections/${id}/roll/bulk`, { as: 'admin', body: { action: 'approve', filter: { onEligibilityList: true } } });
    assert.equal(filtered.json.matched, 0);
  });

  test('lost device: email code, officer approval swaps the commitment in one step', async () => {
    const id = await makeElection();
    const voter = await login('lost-phone');
    voter.email = 'lost@example.org';
    await created.store.persist();
    const notOnRoll = await api('POST', `/api/elections/${id}/roll/recovery/start`, { as: 'lost-phone', body: {} });
    assert.equal(notOnRoll.json.code, 'NOT_ON_ROLL');
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(0xa0), userId: voter.id } });
    const selfAgain = await api('POST', `/api/elections/${id}/register`, { as: 'lost-phone', body: { identityCommitment: commit(0xa1) } });
    assert.equal(selfAgain.json.code, 'ALREADY_REGISTERED', 'the plain request path stays closed');

    const start = await api('POST', `/api/elections/${id}/roll/recovery/start`, { as: 'lost-phone', body: {} });
    assert.equal(start.status, 200, start.text);
    const mail = created.mailer.sent.at(-1);
    assert.equal(mail.meta.purpose, 'roll-recovery');
    const wrong = await api('POST', `/api/elections/${id}/roll/recovery`, { as: 'lost-phone', body: { identityCommitment: commit(0xa1), code: '000000' === mail.meta.code ? '111111' : '000000' } });
    assert.equal(wrong.json.code, 'RECOVERY_CODE_BAD');
    const req = await api('POST', `/api/elections/${id}/roll/recovery`, { as: 'lost-phone', body: { identityCommitment: commit(0xa1), code: mail.meta.code } });
    assert.equal(req.status, 202, req.text);
    assert.equal(req.json.request.kind, 'recovery');
    const reuse = await api('POST', `/api/elections/${id}/roll/recovery`, { as: 'lost-phone', body: { identityCommitment: commit(0xa2), code: mail.meta.code } });
    assert.equal(reuse.json.code, 'RECOVERY_CODE_EXPIRED', 'a code works once');
    const me = (await api('GET', `/api/elections/${id}`, { as: 'lost-phone' })).json.me;
    assert.equal(me.recoveryPending, true);

    const bulk = await api('POST', `/api/elections/${id}/roll/bulk`, { as: 'admin', body: { action: 'approve' } });
    assert.equal(bulk.json.matched, 0, 'bulk review skips lost-device requests');

    const approved = await api('POST', `/api/elections/${id}/registration-requests/${req.json.request.id}/approve`, { as: 'admin', body: {} });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.recovery, true);
    assert.ok(created.store.isDisqualified(id, commit(0xa0)), 'the old commitment is retired');
    assert.equal(created.store.isEligible(id, commit(0xa1)), true);
    assert.equal(created.store.findLink(id, voter.id).identityCommitment, created.store.requireElection(id).eligibleTree.leaves.find((l) => BigInt(l) === 0xa1n));
    assert.equal(created.store.listEligibleRegistrations(id).length, 1);
    assert.equal(created.store.listNotifications(voter.id)[0].type, 'recovery_approved');
  });

  test('cancel: public reason required, voters notified, passes and registrations refused', async () => {
    const id = await makeElection();
    const voter = await login('cancel-voter');
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(0xb0), userId: voter.id } });
    const noReason = await api('POST', `/api/elections/${id}/cancel`, { as: 'admin', body: { reason: 'oops' } });
    assert.equal(noReason.json.code, 'CANCEL_REASON_REQUIRED');
    const byVoter = await api('POST', `/api/elections/${id}/cancel`, { as: 'cancel-voter', body: { reason: 'I would like to stop this' } });
    assert.equal(byVoter.status, 403);
    const ok = await api('POST', `/api/elections/${id}/cancel`, { as: 'admin', body: { reason: 'Court order 2026-17 suspends this measure.' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.notified, 1);
    assert.equal(ok.json.election.cancelled.reason, 'Court order 2026-17 suspends this measure.');
    assert.equal(created.store.listNotifications(voter.id)[0].type, 'election_cancelled');
    const pass = await api('POST', `/api/elections/${id}/vote-pass`, { as: 'cancel-voter', body: { blinded: '1' } });
    assert.equal(pass.json.code, 'ELECTION_CANCELLED');
    const ballot = await api('POST', `/api/elections/${id}/vote`, { body: { nullifier: '1' } });
    assert.equal(ballot.json.code, 'ELECTION_CANCELLED');
    await login('cancel-late');
    const reg = await api('POST', `/api/elections/${id}/register`, { as: 'cancel-late', body: { identityCommitment: commit(0xb1) } });
    assert.equal(reg.json.code, 'ELECTION_CANCELLED');
    const twice = await api('POST', `/api/elections/${id}/cancel`, { as: 'admin', body: { reason: 'Court order 2026-17 suspends this measure.' } });
    assert.equal(twice.json.code, 'ALREADY_CANCELLED');
  });

  test('archive: finished elections only, hidden from the public list unless asked for', async () => {
    const id = await makeElection();
    const early = await api('POST', `/api/elections/${id}/archive`, { as: 'admin', body: {} });
    assert.equal(early.json.code, 'NOT_FINISHED');
    const e = created.store.requireElection(id);
    e.startTime = now() - 7200;
    e.cutoffTime = now() - 3600;
    const ok = await api('POST', `/api/elections/${id}/archive`, { as: 'admin', body: {} });
    assert.equal(ok.json.election.archived, true);
    const list = await api('GET', '/api/elections');
    assert.equal(list.json.elections.some((row) => row.id === id), false);
    const archived = await api('GET', '/api/elections?archived=1');
    assert.deepEqual(archived.json.elections.map((row) => row.id), [id]);
    const all = await api('GET', '/api/elections?archived=all');
    assert.ok(all.json.elections.length > archived.json.elections.length);
    await api('POST', `/api/elections/${id}/unarchive`, { as: 'admin', body: {} });
    assert.equal((await api('GET', '/api/elections')).json.elections.some((row) => row.id === id), true);
  });

  test('re-cast: a ballot the batch rejected can be cast again with the same pass', async () => {
    const id = await makeElection({ startTime: now() + 60 });
    const voter = await login('recaster');
    await api('POST', `/api/elections/${id}/register`, { as: 'admin', body: { identityCommitment: commit(0xc0), userId: voter.id } });
    const e = publish(id);
    e.startTime = now() - 1;
    let status = 'pending';
    const submitted = [];
    const saved = created.rollup.first.client;
    created.rollup.first.client = {
      chainId: 31337,
      address: '0x00000000000000000000000000000000000000aa',
      submitBallot: async (b) => {
        submitted.push(b);
        return { status: 'pending', commitment: '99' };
      },
      receipt: async () => ({ status }),
    };
    try {
      const key = await api('GET', `/api/elections/${id}/vote-pass`);
      const pending = await blindVotePass(key.json, id);
      const tokenUser = created.store.getUserByHandle('recaster');
      tokenUser.pinHash = 'scrypt$test';
      const pinToken = `pin-recast-${Math.random()}`;
      created.pin.tokens.set(pinToken, { userId: tokenUser.id, expiresAt: Date.now() + 60_000 });
      const issued = await api('POST', `/api/elections/${id}/vote-pass`, { as: 'recaster', body: { blinded: pending.blinded, pinToken } });
      assert.equal(issued.status, 201, issued.text);
      const pass = await unblindVotePass(key.json, id, pending, issued.json.blindSignature);
      const ctx = bc.contextOf({ chainId: 31337, rollup: '0x00000000000000000000000000000000000000aa' });
      const ballot = () => bc.toJSONSafe({ nullifier: 777n, ...bc.encryptBallot({ ctx, electionId: 7, nullifier: 777n, jointKey: bc.mulBase(5n), optionCount: 2, choice: 1 }) });
      const secret = 'ab'.repeat(32);
      const recastTag = createHash('sha256').update(Buffer.from(secret, 'hex')).digest('hex');
      const first = await api('POST', `/api/elections/${id}/vote`, { body: { ...ballot(), votePass: pass, recastTag } });
      assert.equal(first.status, 201, first.text);
      const notYet = await api('POST', `/api/elections/${id}/vote`, { body: { ...ballot(), votePass: pass } });
      assert.equal(notYet.json.code, 'VOTE_PASS_SPENT', 'a pending ballot cannot be replaced');
      status = 'rejected';
      const other = await api('POST', `/api/elections/${id}/vote`, { body: { ...bc.toJSONSafe({ ...bc.fromJSONSafe(ballot()), nullifier: 778n }), votePass: pass } });
      assert.equal(other.json.code, 'VOTE_PASS_SPENT', 'the spent pass does not open a new nullifier');
      const noSecret = await api('POST', `/api/elections/${id}/vote`, { body: { ...ballot(), votePass: pass } });
      assert.equal(noSecret.json.code, 'VOTE_PASS_SPENT', 'a spent pass without the recast secret cannot take over a rejected nullifier');
      const wrong = await api('POST', `/api/elections/${id}/vote`, { body: { ...ballot(), votePass: pass, recastSecret: 'cd'.repeat(32) } });
      assert.equal(wrong.json.code, 'VOTE_PASS_SPENT');
      const again = await api('POST', `/api/elections/${id}/vote`, { body: { ...ballot(), votePass: pass, recastSecret: secret } });
      assert.equal(again.status, 201, again.text);
      assert.equal(submitted.length, 2);
    } finally {
      created.rollup.first.client = saved;
    }
  });
});
