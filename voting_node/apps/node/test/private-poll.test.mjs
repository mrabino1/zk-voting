// NOT FOR PROFIT — civic public good, not a commercial product.
// A poll for people (not token holders) with every test shortcut off, cast with the modules the
// browser runs: one person on the roll, one ballot; the node cannot say whose; a ballot is one
// valid vote; and the result is what the encrypted ballots add up to, which anyone can check.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { encryptAggregateBallot, hexToBytes, parseAggregateEnvelope } from '../public/aggregate-ballot.js';
import { P256_G, P256_N, p256Add, p256Mul, p256MulAdd, pointToRaw } from '../public/p256-math.js';
import { encryptPollBallot, pollBallotProblem, pollEnvelopeBytes, pollLayout } from '../public/poll-ballot.js';
import { verifyTallyProof } from '../public/tally-proof.js';
import { castSlot, obtainVotePass } from '../public/vote-pass.js';
import { BASE } from '../src/guardians/p256.mjs';
import { createApp } from '../src/server.mjs';
import { verifyAuditorBundle, verifyPollBallots, verifyTally } from '../../../tools/auditor/verify.mjs';

let tmp;
let created;
let server;
let base;
let clock = Math.floor(Date.now() / 1000);
const admin = {};

/** The page's fetch helper: cookies only when the page sends them. */
function browser(jar) {
  return async (url, { method = 'GET', body, credentials } = {}) => {
    const cookie = credentials === 'omit' ? '' : Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0].split('=');
      if (credentials !== 'omit') jar[k] = v;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error || String(res.status)), { status: res.status, data });
    return data;
  };
}
const refused = (code) => (err) => {
  assert.equal(err.data?.code, code, err.message);
  return true;
};

/** Browser storage for one device. */
function storage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k), size: () => map.size };
}

const PIN = '2580';
let people = 0;
async function person(handle = `person-${(people += 1)}`) {
  const jar = {};
  const api = browser(jar);
  const { user } = await api('/api/auth/dev-login', { method: 'POST', body: { handle, role: 'voter' } });
  await api('/api/me/pin', { method: 'POST', body: { pin: PIN, confirmPin: PIN } });
  return {
    api,
    user,
    async pass(id, extra = {}) {
      const { pinToken } = await api('/api/me/pin/verify', { method: 'POST', body: { pin: PIN, purpose: 'vote' } });
      return obtainVotePass(api, id, { pinToken, ...extra });
    },
  };
}

const QUESTIONS = [
  { id: 'park', type: 'SINGLE_CHOICE', prompt: 'Name the park', options: [{ id: 'oak', label: 'Oak' }, { id: 'elm', label: 'Elm' }] },
  { id: 'extras', type: 'MULTI_CHOICE', prompt: 'Build', maxSelections: 2, options: ['Pond', 'Paths', 'Swings'].map((label) => ({ id: label.toLowerCase(), label })) },
];

async function openPoll(voters, extra = {}) {
  const api = browser(admin);
  const { election } = await api('/api/elections', {
    method: 'POST',
    body: { title: 'Park', electionType: 'poll', startTime: clock - 60, cutoffTime: clock + 3600, treeDepth: 16, questions: QUESTIONS, ...extra },
  });
  for (const v of voters) {
    await api(`/api/elections/${election.id}/register`, { method: 'POST', body: { identityCommitment: `0x${(v.user.id + election.id).replace(/[^0-9a-f]/g, '').slice(0, 40)}`, userId: v.user.id } });
  }
  await api(`/api/elections/${election.id}/freeze`, { method: 'POST' });
  return (await browser({})(`/api/elections/${election.id}`)).election ?? browser({})(`/api/elections/${election.id}`);
}

const answersOf = (park, extras) => [
  { questionId: 'park', optionIds: park ? [park] : [] },
  { questionId: 'extras', optionIds: extras },
];
const seal = (poll, nullifier, answers) =>
  encryptPollBallot({ jointPublicKey: poll.tallyPubKey, electionId: poll.id, nullifier, questions: poll.questions, answers });
const cast = (poll, nullifier, ballot, votePass) =>
  browser({})(`/api/elections/${poll.id}/vote`, { method: 'POST', body: { nullifier, ...ballot, votePass } });

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-private-poll-'));
  created = await createApp({
    dataDir: tmp,
    allowDevLogin: true,
    adminHandle: 'admin',
    quiet: true,
    port: 0,
    chainId: 27427,
    allowMockProofs: false,
    useMockVerifier: false,
    disclosureIntervalSeconds: 0,
    nowFn: () => clock,
  });
  server = await new Promise((resolve) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
  await browser(admin)('/api/auth/dev-login', { method: 'POST', body: { handle: 'admin' } });
});

after(async () => {
  await new Promise((r) => server.close(r));
  await rm(tmp, { recursive: true, force: true });
});

describe('a poll for people, with no test shortcuts', () => {
  test('one person, one ballot, and a result anyone can check', async () => {
    const voters = await Promise.all(Array.from({ length: 4 }, () => person()));
    const poll = await openPoll(voters);
    assert.equal(poll.tallyCeremony.siteHeld, true, 'counted by this site unless guardians are asked for');
    assert.match(poll.votePassKeyHash, /^[0-9a-f]{64}$/, 'the pass key is on the public record');

    const choices = [answersOf('oak', ['pond', 'paths']), answersOf('elm', ['paths']), answersOf('elm', []), answersOf(null, ['swings'])];
    const ballots = [];
    for (const [i, v] of voters.entries()) {
      const nullifier = String(1000 + i);
      const pass = await v.pass(poll.id);
      const ballot = seal(poll, nullifier, choices[i]);
      const res = await cast(poll, nullifier, ballot, pass);
      assert.equal(BigInt(res.receipt.ballotHash), BigInt(ballot.ballotHash), 'the receipt is for the ballot this browser made');
      ballots.push({ nullifier, ballot, pass });
    }

    // Nothing gets in without a fresh pass of this poll, or with a ballot that proves nothing.
    const [first] = ballots;
    const spare = await person();
    const other = await openPoll([spare]);
    const foreign = await spare.pass(other.id);
    const fresh = seal(poll, '77', choices[0]);
    await assert.rejects(cast(poll, '77', fresh, undefined), refused('VOTE_PASS_REQUIRED'));
    await assert.rejects(cast(poll, '77', fresh, first.pass), refused('VOTE_PASS_SPENT'));
    await assert.rejects(cast(poll, '77', fresh, foreign), refused('VOTE_PASS_INVALID'));
    await assert.rejects(voters[0].pass(poll.id), refused('VOTE_PASS_ALREADY_ISSUED'));
    await assert.rejects(spare.pass(poll.id), refused('NOT_ON_ROLL'));
    await assert.rejects(browser({})(`/api/elections/${poll.id}/vote-pass`, { method: 'POST', body: { blinded: '0x1234' } }), refused('SIGN_IN_REQUIRED'));

    // A valid pass does not buy an invalid ballot, and a refused ballot does not cost the pass.
    const bare = encryptAggregateBallot({ jointPublicKey: other.tallyPubKey, choice: 0, choiceRandomness: 1n, nOptions: 5 });
    await assert.rejects(cast(other, '5', { encryptedBallot: bare.encryptedBallot }, foreign), refused('BALLOT_PROOF_REQUIRED'));
    const good = seal(other, '5', choices[0]);
    await assert.rejects(cast(other, '6', good, foreign), refused('BALLOT_INVALID'));
    await assert.rejects(cast(other, '5', { ...good, ballotHash: '0x01' }, foreign), refused('BALLOT_HASH_MISMATCH'));
    await cast(other, '5', good, foreign);

    // The node holds no trace of who cast what, or in which order.
    const { data } = created.store;
    const stored = JSON.stringify([data.votes, data.receipts, data.envelopes, data.votePassSpent]);
    for (const v of voters) for (const secret of [v.user.id, v.user.handle]) assert.equal(stored.includes(secret), false);
    for (const b of ballots) assert.equal(stored.includes(b.pass.token), false);

    const officer = browser(admin);
    const tally = (body = {}) => officer(`/api/elections/${poll.id}/tally`, { method: 'POST', body });
    await assert.rejects(tally(), refused('NOT_CLOSED'));
    clock += 3600 + 7 * 86400;
    await assert.rejects(tally({ counts: [4, 0, 0, 0, 0] }), (err) => err.status === 400, 'counts cannot be typed in');
    await assert.rejects(
      officer(`/api/elections/${poll.id}/guardians`, { method: 'POST', body: { guardianId: 'g', transportPublicKey: poll.tallyPubKey } }),
      refused('NO_CEREMONY'),
    );
    await tally();

    const pack = await browser({})(`/api/elections/${poll.id}/artifacts`);
    assert.deepEqual(pack.tally.counts, [1, 2, 1, 2, 1]);
    assert.deepEqual(verifyAuditorBundle(pack).errors, []);
    assert.deepEqual(await verifyTally(pack), { ok: true, checks: { tallyProof: true, countedBallots: true }, errors: [] });
    const outcome = await browser({})(`/api/outcomes/${poll.id}`);
    assert.equal(outcome.verification.ok, true, JSON.stringify(outcome.verification.errors));
    assert.equal(outcome.verification.tally.checks.tallyProof, true);
    const results = await browser({})(`/api/elections/${poll.id}/results`);
    assert.equal(results.results.certifiedBallots, 4);
    assert.equal((await verifyTallyProof({ electionId: results.electionId, tallyPubKey: results.tallyPubKey, counts: results.tally.counts, proof: results.tally.proof })).ok, true);

    // An auditor with the ballots repeats the whole count.
    const { envelopes } = await officer(`/api/elections/${poll.id}/envelopes`);
    assert.deepEqual((await verifyPollBallots({ bundle: pack, envelopes })).errors, []);

    // Any lie about it shows.
    const lie = structuredClone(pack);
    lie.tally.counts = [2, 1, 1, 2, 1];
    assert.match((await verifyTally(lie)).errors.join(), /not what the ballots add up to/);
    const typed = structuredClone(pack);
    typed.tally.proof = null;
    assert.match((await verifyTally(typed)).errors.join(), /typed them in/);
    const dropped = structuredClone(pack);
    dropped.disclosedBallots.pop();
    assert.match((await verifyTally(dropped)).errors.join(), /not the 3 published ones/);
    assert.equal((await verifyPollBallots({ bundle: pack, envelopes: envelopes.slice(1) })).ok, false);
  });

  test('a poll nobody voted in is counted as zero', async () => {
    const poll = await openPoll([await person()]);
    clock += 3600 + 7 * 86400;
    await browser(admin)(`/api/elections/${poll.id}/tally`, { method: 'POST', body: {} });
    const pack = await browser({})(`/api/elections/${poll.id}/artifacts`);
    assert.deepEqual(pack.tally.counts, [0, 0, 0, 0, 0]);
    assert.equal((await verifyTally(pack)).ok, true);
  });

  test('a poll of an older version gets a key when nobody has voted in it, and is counted like any other', async () => {
    const voters = await Promise.all([person(), person()]);
    const [open, begun] = [await openPoll(voters), await openPoll(voters)];
    // As the version before December 2026 left them. In one of them somebody had voted already.
    for (const { id } of [open, begun]) {
      const e = created.store.requireElection(id);
      Object.assign(e, { tallyScheme: 'sum_only', tallyCeremony: null, tallyPubKey: null, tallyPubKeyX: null, tallyPubKeyY: null });
      delete e.votePassKeyHash;
      created.store.data.tallyGuardians = created.store.data.tallyGuardians.filter((g) => g.electionId !== id);
    }
    created.store.data.votes.push({ electionId: begun.id, nullifier: '0x01', ballotHash: '0x02', acceptedAt: clock });
    await created.siteTally.adopt(created.explorer);
    await created.siteTally.adopt(created.explorer);
    assert.equal(created.store.requireElection(begun.id).tallyPubKey, null, 'nobody can open the ballot that is there, so it takes no more');
    assert.ok(JSON.stringify(created.explorer.chain).includes(created.store.requireElection(open.id).tallyPubKey.slice(2)), 'the key is on the public record');

    const poll = await browser({})(`/api/elections/${open.id}`);
    assert.equal(poll.tallyCeremony.siteHeld, true);
    for (const [i, v] of voters.entries()) await cast(poll, String(77 + i), seal(poll, String(77 + i), answersOf('elm', [])), await v.pass(poll.id));
    clock += 3600 + 7 * 86400;
    await browser(admin)(`/api/elections/${poll.id}/tally`, { method: 'POST', body: {} });
    const pack = await browser({})(`/api/elections/${poll.id}/artifacts`);
    assert.deepEqual(pack.tally.counts, [0, 2, 0, 0, 0]);
    assert.equal((await verifyTally(pack)).ok, true);
  });

  test('typed-in results are not offered', async () => {
    await assert.rejects(openPoll([], { tallyScheme: 'sum_only' }), refused('TALLY_SCHEME_UNVERIFIABLE'));
    const { tally } = await browser({})('/api/config');
    assert.deepEqual(tally.schemes, ['site_key', 'opens_ballots']);
  });

  test('a lost answer or a reload does not cost the vote, and never gives a second one', async () => {
    const voter = await person();
    const poll = await openPoll([voter]);
    const device = storage();
    const slotOf = () => castSlot(poll.id, voter.user.id, { storage: device });
    const pass = await voter.pass(poll.id, { slot: await slotOf() });
    // The page was closed. A new page on this device gets the same pass, not another one.
    assert.deepEqual(await voter.pass(poll.id, { slot: await slotOf() }), pass);
    await assert.rejects(voter.pass(poll.id), refused('VOTE_PASS_ALREADY_ISSUED'), 'another device has nothing to resume');
    await cast(poll, '9', seal(poll, '9', answersOf('oak', [])), pass);
    await assert.rejects(cast(poll, '10', seal(poll, '10', answersOf('elm', [])), await voter.pass(poll.id, { slot: await slotOf() })), refused('VOTE_PASS_SPENT'));
    const slot = await slotOf();
    slot.clear();
    assert.equal(device.size(), 0);
    assert.notEqual((await castSlot(poll.id, 'someone else', { storage: device })).read().blinding, pass);
  });

  test('a node that shows a voter another pass key is refused', async () => {
    const voter = await person();
    const poll = await openPoll([voter]);
    const other = await openPoll([voter]);
    const swapped = (url, options) => voter.api(options?.method === 'POST' ? url : url.replace(`${poll.id}/vote-pass`, `${other.id}/vote-pass`), options);
    await assert.rejects(obtainVotePass(swapped, poll.id), (err) => err.code === 'VOTE_PASS_KEY_MISMATCH');
  });
});

describe('poll ballot proofs', () => {
  const x = 12345n;
  const Y = p256Mul(x, P256_G);
  const jointPublicKey = `0x${Buffer.from(pointToRaw(Y)).toString('hex')}`;
  const opts = { jointPublicKey, electionId: 'e', nullifier: '7', questions: QUESTIONS };
  const problem = (encryptedBallot, over = {}) => pollBallotProblem({ ...opts, ...over, encryptedBallot });

  test('a valid ballot passes, at one size for every choice', () => {
    const sizes = new Set();
    for (const answers of [answersOf('oak', ['pond', 'swings']), answersOf(null, []), answersOf('elm', ['paths'])]) {
      const { encryptedBallot } = encryptPollBallot({ ...opts, answers });
      assert.equal(problem(encryptedBallot), null);
      sizes.add(hexToBytes(encryptedBallot).length);
    }
    assert.deepEqual([...sizes], [pollEnvelopeBytes(pollLayout(QUESTIONS))]);
  });

  test('bound to the poll, the key, the voter and the layout', () => {
    const { encryptedBallot } = encryptPollBallot({ ...opts, answers: answersOf('oak', []) });
    const otherKey = `0x${Buffer.from(pointToRaw(P256_G)).toString('hex')}`;
    assert.ok(problem(encryptedBallot, { nullifier: '8' }));
    assert.ok(problem(encryptedBallot, { electionId: 'f' }));
    assert.ok(problem(encryptedBallot, { jointPublicKey: otherKey }));
    assert.ok(problem(encryptedBallot, { questions: [{ ...QUESTIONS[0] }, { ...QUESTIONS[1], maxSelections: 3 }] }));
    assert.ok(problem(encryptedBallot, { questions: [QUESTIONS[1], QUESTIONS[0]] }));
  });

  test('no ballot counts twice, takes votes away or picks too much', () => {
    assert.throws(() => encryptPollBallot({ ...opts, answers: answersOf('oak', ['pond', 'paths', 'swings']) }), /at most 2/);
    assert.throws(() => encryptPollBallot({ ...opts, answers: answersOf('nobody', []) }), /not an option/);
    // Homomorphically shift one option of a valid ballot: +1 turns 0 into 1 and 1 into 2, -1 into -1 and 0.
    const { encryptedBallot } = encryptPollBallot({ ...opts, answers: answersOf('oak', ['pond']) });
    const { options } = parseAggregateEnvelope(encryptedBallot);
    for (let j = 0; j < options.length; j += 1) {
      for (const shift of [P256_G, p256Mul(P256_N - 1n, P256_G)]) {
        const bytes = hexToBytes(encryptedBallot);
        bytes.set(pointToRaw(p256Add(options[j].c2, shift)), 35 + j * 130 + 65);
        assert.ok(problem(`0x${Buffer.from(bytes).toString('hex')}`), `option ${j} shifted`);
      }
    }
    // Any changed byte of the proofs, the tag or the points is refused too.
    const size = hexToBytes(encryptedBallot).length;
    for (let at = 2; at < size; at += 97) {
      const bytes = hexToBytes(encryptedBallot);
      bytes[at] ^= 1;
      assert.ok(problem(`0x${Buffer.from(bytes).toString('hex')}`), `byte ${at}`);
    }
    for (const bad of ['0x', '0x4150', encryptedBallot.slice(0, -2), `${encryptedBallot}00`]) assert.ok(problem(bad));
  });

  test('the browser curve code agrees with the audited library', () => {
    const hex = (p) => Buffer.from(p ? pointToRaw(p) : []).toString('hex');
    const noble = (p) => Buffer.from(p.toRawBytes(false)).toString('hex');
    for (const k of [1n, 2n, 3n, 0xffffffffn, P256_N - 1n, P256_N - 2n, (1n << 255n) + 12345n]) {
      assert.equal(hex(p256Mul(k, P256_G)), noble(BASE.multiply(k)));
      const P = p256Mul(k, P256_G);
      assert.equal(hex(p256MulAdd(k, P256_G, 5n, P)), noble(BASE.multiply(k).add(BASE.multiply(k).multiply(5n))));
      assert.equal(hex(p256Add(P, P)), noble(BASE.multiply(k).double()));
      assert.equal(p256Add(P, p256Mul(P256_N - k, P256_G)), null);
    }
  });
});
