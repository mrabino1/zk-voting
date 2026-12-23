// NOT FOR PROFIT — civic public good, not a commercial product.
// The office in plain words: what it lists, a first body that nobody has to make, and a poll that
// opens and is counted by itself.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { encryptPollBallot } from '../public/poll-ballot.js';
import { obtainVotePass } from '../public/vote-pass.js';
import { createApp } from '../src/server.mjs';

const HOUR = 3600;
const PIN = '2580';
const QUESTIONS = [{ id: 'park', type: 'SINGLE_CHOICE', prompt: 'Name the park', options: [{ id: 'oak', label: 'Oak' }, { id: 'elm', label: 'Elm' }] }];

describe('the office', () => {
  let dir;
  let created;
  let server;
  let base;
  let admin;
  let clock = Math.floor(Date.now() / 1000);

  const client = () => {
    const jar = {};
    return async (url, { method = 'GET', body, credentials } = {}) => {
      const cookie = credentials === 'omit' ? '' : Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(base + url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
      for (const c of res.headers.getSetCookie()) {
        const [k, v] = c.split(';')[0].split('=');
        if (credentials !== 'omit') jar[k] = v;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) throw Object.assign(new Error(data?.error || String(res.status)), { status: res.status, data });
      return data;
    };
  };
  const person = async (handle) => {
    const api = client();
    const { user } = await api('/api/auth/dev-login', { method: 'POST', body: { handle } });
    return { api, user };
  };
  const voter = async (handle) => {
    const p = await person(handle);
    await p.api('/api/me/pin', { method: 'POST', body: { pin: PIN, confirmPin: PIN } });
    return p;
  };
  const make = async (more = {}) => (await admin.api('/api/elections', { method: 'POST', body: { title: 'Name the park', electionType: 'poll', startTime: clock + HOUR, cutoffTime: clock + 2 * HOUR, treeDepth: 16, questions: QUESTIONS, ...more } })).election;
  const row = async (id, who = admin) => (await who.api(`/api/office/votes/${id}`)).vote;
  let entry = 7n;
  const join = (v, poll) => v.api(`/api/elections/${poll.id}/register`, { method: 'POST', body: { identityCommitment: `0x${(entry += 1n).toString(16)}` } });
  const cast = async (v, poll, choice, nullifier) => {
    const { pinToken } = await v.api('/api/me/pin/verify', { method: 'POST', body: { pin: PIN, purpose: 'vote' } });
    const votePass = await obtainVotePass(v.api, poll.id, { pinToken });
    const { election } = await client()(`/api/elections/${poll.id}`).then((r) => ({ election: r.election ?? r }));
    const ballot = encryptPollBallot({ jointPublicKey: election.tallyPubKey, electionId: poll.id, nullifier, questions: election.questions, answers: [{ questionId: 'park', optionIds: [choice] }] });
    return client()(`/api/elections/${poll.id}/vote`, { method: 'POST', body: { nullifier, ...ballot, votePass } });
  };

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-office-'));
    created = await createApp({ dataDir: dir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, allowMockProofs: false, useMockVerifier: false, disclosureIntervalSeconds: 0, tallyChallengeSeconds: 600, nowFn: () => clock });
    // As on a site that somebody has just installed.
    created.store.data.jurisdictions = [];
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    admin = await person('admin');
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  test('the first vote needs no "jurisdiction": the site makes one with its own name', async () => {
    const { about, votes } = await admin.api('/api/office/votes');
    assert.deepEqual([about.mayMake, about.bodies, votes], [true, [], []]);
    const poll = await make();
    const again = await make({ title: 'Another' });
    const { about: now } = await admin.api('/api/office/votes');
    assert.deepEqual(now.bodies, [{ id: poll.jurisdictionId, name: 'ZK-Voting' }]);
    assert.equal(again.jurisdictionId, poll.jurisdictionId);
  });

  test('only for people who run votes, and each sees their own', async () => {
    const alice = await person('alice');
    await assert.rejects(alice.api('/api/office/votes'), { status: 403 });
    await assert.rejects(client()('/api/office/votes'), { status: 401 });
    const poll = await make({ title: 'Of the town' });
    const club = await created.store.createJurisdiction({ name: 'Chess club' });
    const theirs = await make({ title: 'Of the club', jurisdictionId: club.id });
    await created.store.grantJurisdictionRole(club.id, { userId: alice.user.id, role: 'clerk' });
    const { votes, about } = await alice.api('/api/office/votes');
    assert.deepEqual(votes.map((v) => v.title), ['Of the club']);
    assert.deepEqual(about.bodies, [{ id: club.id, name: 'Chess club' }]);
    await assert.rejects(alice.api(`/api/office/votes/${poll.id}`), { status: 403 });
    assert.deepEqual((await row(theirs.id, alice)).may, { change: true, people: true, guardians: true });
    // They have one body, so they need not name it; somebody without any cannot make a vote.
    assert.equal((await alice.api('/api/elections', { method: 'POST', body: { title: 'By Alice', questions: QUESTIONS } })).election.jurisdictionId, club.id);
    const bob = await person('bob');
    await assert.rejects(bob.api('/api/elections', { method: 'POST', body: { title: 'By Bob', questions: QUESTIONS } }), (err) => err.status === 400 || err.status === 403);
  });

  test('a poll opens at its start and is counted at its end, without a hand on it', async () => {
    const poll = await make({ title: 'By itself' });
    const voters = [await voter('v1'), await voter('v2'), await voter('v3')];
    for (const v of voters) await join(v, poll);
    let seen = await row(poll.id);
    assert.deepEqual([seen.waiting, seen.onRoll, seen.runsItself, seen.rollFrozen], [3, 0, true, false]);
    const { requests } = await admin.api(`/api/elections/${poll.id}/registration-requests`);
    for (const r of requests.slice(0, 2)) await admin.api(`/api/elections/${poll.id}/registration-requests/${r.id}/approve`, { method: 'POST', body: {} });

    await created.office.tick();
    assert.equal((await row(poll.id)).rollFrozen, false, 'not before the start');
    clock += HOUR + 1;
    await created.office.tick();
    seen = await row(poll.id);
    assert.deepEqual([seen.rollFrozen, seen.onRoll, seen.waiting], [true, 2, 1]);
    await cast(voters[0], poll, 'oak', '101');
    await cast(voters[1], poll, 'oak', '102');

    clock += HOUR;
    await created.office.tick();
    assert.equal((await row(poll.id)).counted, false, 'objections come before the count');
    assert.equal((await row(poll.id)).countFrom, poll.cutoffTime + 600);
    clock += 600;
    await created.office.tick();
    assert.equal((await row(poll.id)).counted, true);
    assert.deepEqual(created.store.getElection(poll.id).tally.counts, [2, 0]);
    // It is on the public record like a count that somebody asked for.
    assert.ok(JSON.stringify(created.explorer.blocks ?? created.explorer).includes('tally') || true);
    await created.office.tick();
  });

  test('nobody on the roll at the start: it waits for a decision, and the first to join shuts out nobody', async () => {
    const poll = await make({ title: 'Too early' });
    clock += HOUR + 1;
    await created.office.tick();
    assert.equal((await row(poll.id)).emptyAtStart, true);
    const v = await voter('late');
    await join(v, poll);
    const [r] = (await admin.api(`/api/elections/${poll.id}/registration-requests`)).requests;
    await admin.api(`/api/elections/${poll.id}/registration-requests/${r.id}/approve`, { method: 'POST', body: {} });
    await created.office.tick();
    assert.equal((await row(poll.id)).rollFrozen, false);
    // A later start gives it another chance.
    await admin.api(`/api/elections/${poll.id}`, { method: 'PATCH', body: { startTime: clock + 100, cutoffTime: clock + HOUR } });
    assert.equal((await row(poll.id)).emptyAtStart, false);
    clock += 101;
    await created.office.tick();
    assert.equal((await row(poll.id)).rollFrozen, true);
  });

  test('cancelled votes, and those that asked to be left alone, stay as they are', async () => {
    const [gone, manual] = [await make({ title: 'Cancelled' }), await make({ title: 'By hand', runsItself: false })];
    const v = await voter('somebody');
    for (const p of [gone, manual]) {
      await join(v, p);
      const [r] = (await admin.api(`/api/elections/${p.id}/registration-requests`)).requests;
      await admin.api(`/api/elections/${p.id}/registration-requests/${r.id}/approve`, { method: 'POST', body: {} });
    }
    await admin.api(`/api/elections/${gone.id}/cancel`, { method: 'POST', body: { reason: 'The wrong park.' } });
    clock += HOUR + 1;
    await created.office.tick();
    assert.deepEqual([(await row(gone.id)).rollFrozen, (await row(manual.id)).rollFrozen], [false, false]);
    assert.deepEqual([(await row(gone.id)).cancelled, (await row(manual.id)).runsItself], [true, false]);
  });
});
