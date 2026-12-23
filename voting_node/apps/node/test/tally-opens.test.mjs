// NOT FOR PROFIT — civic public good, not a commercial product.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { aggregateCiphertexts, encryptAggregateBallot } from '../src/aggregateBallot.mjs';
import { partialDecrypt } from '../src/guardians/threshold.mjs';
import { createSealedDeal, finalizeShare, initGuardian } from '../src/guardians/index.mjs';
import { createApp } from '../src/server.mjs';
import { encryptToTallyPub, packChoices } from '../src/tallyCrypto.mjs';

let tmp;
let app;
let store;
let server;
let base;
const adminJar = {};

function applyCookies(res, jar) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of list) {
    const pair = c.split(';')[0];
    const i = pair.indexOf('=');
    if (i === -1) continue;
    jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function api(method, url, { body, jar } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(jar ? { cookie: cookieHeader(jar) } : {}),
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
  return { json, status: res.status, text };
}

function listen(application) {
  return new Promise((resolve, reject) => {
    const s = application.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

async function voteEncrypted(electionId, nullifier, envelopeHex, identityCommitment) {
  return api('POST', `/api/elections/${electionId}/vote`, {
    body: {
      proof: { accept: true },
      publicInputs: { nullifier, electionId },
      encryptedBallot: envelopeHex,
      identityCommitment,
    },
  });
}

async function registerVoter(electionId, identityCommitment) {
  const res = await api('POST', `/api/elections/${electionId}/register`, {
    jar: adminJar,
    body: { identityCommitment },
  });
  if (res.status === 202) {
    const approved = await api(
      'POST',
      `/api/elections/${electionId}/registration-requests/${res.json.request.id}/approve`,
      { jar: adminJar, body: {} },
    );
    assert.equal(approved.status, 200, approved.text);
    return approved;
  }
  assert.equal(res.status, 201, res.text);
  return res;
}

async function establishGuardians(electionId, { guardians = 3, threshold = 2 } = {}) {
  const secrets = [];
  for (let i = 1; i <= guardians; i++) {
    secrets.push(await initGuardian({ index: i, guardianId: `g${i}` }));
  }
  for (const secret of secrets) {
    const enrolled = await api('POST', `/api/elections/${electionId}/guardians`, {
      jar: adminJar,
      body: {
        guardianId: secret.guardianId,
        label: secret.guardianId,
        transportPublicKey: secret.transportPublicKey,
      },
    });
    assert.equal(enrolled.status, 201, enrolled.text);
  }
  const roster = secrets.map((secret) => ({
    index: secret.index,
    transportPublicKey: secret.transportPublicKey,
  }));
  const deals = [];
  for (const secret of secrets) {
    const deal = await createSealedDeal({ index: secret.index, threshold, roster });
    deals.push(deal);
    const { proof: _proof, ...unproved } = deal;
    const refused = await api('POST', `/api/elections/${electionId}/guardians/deals`, { jar: adminJar, body: unproved });
    assert.equal(refused.status, 400, 'a deal must prove that its guardian knows their part of the key');
    assert.equal(refused.json.code, 'BAD_DEAL_PROOF');
    const posted = await api('POST', `/api/elections/${electionId}/guardians/deals`, {
      jar: adminJar,
      body: deal,
    });
    assert.equal(posted.status, 201, posted.text);
  }
  const shares = [];
  for (const secret of secrets) {
    shares.push(
      await finalizeShare({
        index: secret.index,
        privateJwk: secret.transportPrivateJwk,
        deals,
        threshold,
        guardianCount: guardians,
      }),
    );
  }
  return shares;
}

function partialBody(share, electionId, envelopes) {
  const product = aggregateCiphertexts(envelopes.map((env) => env.encryptedBallot));
  return {
    index: share.index,
    partials: product.options.map((opt, j) =>
      partialDecrypt({
        shareScalar: share.shareScalar,
        index: share.index,
        electionId,
        ballotHash: `aggregate:${j}`,
        jointPublicKey: share.jointPublicKey,
        ephemeral: opt.c1Hex,
      }),
    ),
  };
}

describe('tally opens ballots (guardian threshold)', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-tally-opens-'));
    const created = await createApp({
      dataDir: tmp,
      allowDevLogin: true,
      adminHandle: 'admin',
      quiet: true,
      port: 0,
      disclosureIntervalSeconds: 0,
    });
    app = created.app;
    store = created.store;
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
    const login = await api('POST', '/api/auth/dev-login', {
      body: { handle: 'guardian-admin', role: 'platform_admin' },
      jar: adminJar,
    });
    assert.equal(login.status, 200, login.text);
  });

  after(async () => {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await rm(tmp, { recursive: true, force: true });
  });

  test('t guardians open ballots; t-1 cannot; a bad partial is rejected; invented counts fail', async () => {
    const created = await api('POST', '/api/elections', {
      jar: adminJar,
      body: {
        title: 'Opens-ballots guardians',
        startTime: nowSec() - 10,
        cutoffTime: nowSec() + 3600,
        questions: [
          {
            type: 'SINGLE_CHOICE',
            prompt: 'Who?',
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
              { id: 'c', label: 'C' },
            ],
          },
        ],
        jurisdictionId: 'demo',
        tallyScheme: 'opens_ballots',
        threshold: 2,
        guardianCount: 3,
      },
    });
    assert.equal(created.status, 201, created.text);
    const electionId = created.json.election.id;
    assert.equal(created.json.election.tallyScheme, 'opens_ballots');
    assert.equal(created.json.election.tallyPubKey, null);
    assert.equal(created.json.election.tallyCeremony.threshold, 2);
    assert.equal(created.json.election.tallyCeremony.guardians, 3);
    assert.equal(created.json.election.tallyCeremony.aggregation, 'undecided');
    assert.equal(created.json.election.tallyCeremony.status, 'awaiting_guardians');
    assert.equal(created.json.election.tallyCeremony.production, false);
    assert.match(created.json.election.tallyCeremony.warning, /NON-PRODUCTION/);
    assert.equal(created.json.election.tallyCeremony.privateJwk, undefined);

    const missing = await api('POST', '/api/elections', {
      jar: adminJar,
      body: {
        title: 'Missing threshold',
        startTime: nowSec() - 10,
        cutoffTime: nowSec() + 3600,
        questions: [{ type: 'YES_NO', prompt: 'Y?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }],
        jurisdictionId: 'demo',
        tallyScheme: 'opens_ballots',
      },
    });
    assert.equal(missing.status, 400, missing.text);
    assert.equal(missing.json.code, 'BAD_GUARDIANS');

    const shares = await establishGuardians(electionId, { guardians: 3, threshold: 2 });
    const ready = store.requireElection(electionId);
    assert.equal(ready.tallyCeremony.status, 'ready');
    assert.ok(ready.tallyPubKey);
    const key = await api('GET', `/api/elections/${electionId}/tally-key`);
    assert.equal(key.status, 200);
    assert.equal(key.json.ceremony.production, false);
    assert.equal(key.json.ceremony.aggregation, 'undecided');
    assert.equal(key.json.ceremony.privateJwk, undefined);
    assert.equal(key.json.ceremony.shareScalar, undefined);
    assert.equal(JSON.stringify(key.json).includes('encryptedShares'), false);
    const pub = ready.tallyPubKey;

    // 5 ballots: 0,0,1,0,2 → [3,1,1]
    const choices = [0, 0, 1, 0, 2];
    const commitments = choices.map((_, i) => `0x${(0xa01 + i).toString(16)}`);
    for (const commitment of commitments) {
      await registerVoter(electionId, commitment);
    }

    const freeze = await api('POST', `/api/elections/${electionId}/freeze`, { jar: adminJar });
    assert.equal(freeze.status, 200, freeze.text);

    const legacy = await encryptToTallyPub(pub, packChoices([0]));
    const denied = await voteEncrypted(electionId, 7, legacy, commitments[0]);
    assert.equal(denied.status, 400, denied.text);
    assert.equal(denied.json.code, 'PER_BALLOT_OPEN_DISABLED');

    for (let i = 0; i < choices.length; i++) {
      const env = encryptAggregateBallot({
        jointPublicKey: pub,
        choice: choices[i],
        choiceRandomness: 1000n + BigInt(i),
        nOptions: 3,
      });
      const cast = await voteEncrypted(electionId, 1000 + i, env.encryptedBallot, commitments[i]);
      assert.equal(cast.status, 201, cast.text);
    }

    const election = store.requireElection(electionId);
    election.cutoffTime = nowSec() - 1;
    await store.persist();

    const envelopes = store.listEnvelopes(electionId);
    assert.equal(envelopes.length, 5);

    const one = await api('POST', `/api/elections/${electionId}/guardians/partials`, {
      jar: adminJar,
      body: partialBody(shares[0], electionId, envelopes),
    });
    assert.equal(one.status, 201, one.text);
    const tooFew = await api('POST', `/api/elections/${electionId}/tally`, {
      jar: adminJar,
      body: {},
    });
    assert.equal(tooFew.status, 409, tooFew.text);
    assert.equal(tooFew.json.code, 'THRESHOLD_NOT_MET');

    const bad = partialBody(shares[1], electionId, envelopes);
    bad.partials[0].proof.z = `0x${(BigInt(bad.partials[0].proof.z) + 1n).toString(16).padStart(64, '0')}`;
    const rejected = await api('POST', `/api/elections/${electionId}/guardians/partials`, {
      jar: adminJar,
      body: bad,
    });
    assert.equal(rejected.status, 400, rejected.text);
    assert.equal(rejected.json.code, 'BAD_PARTIAL');

    const two = await api('POST', `/api/elections/${electionId}/guardians/partials`, {
      jar: adminJar,
      body: partialBody(shares[1], electionId, envelopes),
    });
    assert.equal(two.status, 201, two.text);

    const invented = await api('POST', `/api/elections/${electionId}/tally`, {
      jar: adminJar,
      body: { counts: [5, 0, 0] },
    });
    assert.equal(invented.status, 400, invented.text);
    assert.equal(invented.json.code, 'INVENTED_COUNTS');
    assert.deepEqual(invented.json.derived, [3, 1, 1]);

    const alsoInvented = await api('POST', `/api/elections/${electionId}/tally`, {
      jar: adminJar,
      body: { counts: [0, 0, 5] },
    });
    assert.equal(alsoInvented.status, 400);
    assert.equal(alsoInvented.json.code, 'INVENTED_COUNTS');

    const ok = await api('POST', `/api/elections/${electionId}/tally`, {
      jar: adminJar,
      body: {},
    });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.election.tally.counts, [3, 1, 1]);
    assert.equal(ok.json.election.tally.source, 'opens_ballots');
    assert.equal(ok.json.election.tally.production, false);
    assert.equal(ok.json.election.tally.aggregation, 'homomorphic');
    assert.equal(ok.json.tally.openedBallots, null);
    assert.equal(JSON.stringify(ok.json).includes('openings'), false);
  });

  test('legacy sum_only still accepts a matching-sum invented vector', async () => {
    const created = await api('POST', '/api/elections', {
      jar: adminJar,
      body: {
        title: 'Legacy sum-only',
        startTime: nowSec() - 10,
        cutoffTime: nowSec() + 3600,
        questions: [
          {
            type: 'YES_NO',
            prompt: 'Adopt?',
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
          },
        ],
        jurisdictionId: 'demo',
        tallyScheme: 'sum_only',
      },
    });
    assert.equal(created.status, 201, created.text);
    const electionId = created.json.election.id;
    assert.equal(created.json.election.tallyScheme, 'sum_only');
    assert.equal(created.json.election.tallyPubKey, null);

    await registerVoter(electionId, '0xb01');
    const freeze = await api('POST', `/api/elections/${electionId}/freeze`, { jar: adminJar });
    assert.equal(freeze.status, 200, freeze.text);
    const v = await voteEncrypted(electionId, 42, '0xab', '0xb01');
    assert.equal(v.status, 201, v.text);

    const election = store.requireElection(electionId);
    election.cutoffTime = nowSec() - 1;
    await store.persist();

    const ok = await api('POST', `/api/elections/${electionId}/tally`, {
      jar: adminJar,
      body: { counts: [0, 1] },
    });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.election.tally.counts, [0, 1]);
    assert.equal(ok.json.election.tally.source, 'sum_only');
  });

  test('GET /api/config advertises both tally schemes and an undecided aggregator', async () => {
    const { status, json } = await api('GET', '/api/config');
    assert.equal(status, 200);
    assert.deepEqual(json.tally.schemes, ['sum_only', 'site_key', 'opens_ballots']);
    assert.equal(json.tally.production, false);
    assert.equal(json.tally.aggregation, 'undecided');
    assert.equal(json.tally.guardians, 'p256-feldman-dkg-v1');
    const ids = json.tally.aggregators.map((row) => row.id).sort();
    assert.deepEqual(ids, ['homomorphic', 'mixnet', 'undecided']);
  });
});
