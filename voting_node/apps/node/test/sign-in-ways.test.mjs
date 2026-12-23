// NOT FOR PROFIT — civic public good, not a commercial product.
// Which ways to sign in a site offers, and that a document number alone opens nobody's account.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { getConfig } from '../src/config.mjs';
import { civicIdHash } from '../src/identity.mjs';
import { createApp } from '../src/server.mjs';
import { NEW_SITE_WAYS, offeredWays, wayOn } from '../src/signInWays.mjs';

test('nothing marked is everything; passkeys are always there; only what can work is shown', () => {
  assert.equal(wayOn({}, 'wallet'), true);
  assert.equal(wayOn({ signInMethods: ['email'] }, 'wallet'), false);
  assert.equal(wayOn({ signInMethods: ['email'] }, 'passkey'), true);
  const live = { production: true, signInMethods: [], allowSmartCardMock: false, allowCivicIdMock: false };
  assert.deepEqual(offeredWays(live), { passkeyLogin: true, emailLogin: false, web3Login: true, smartCardLogin: false, civicIdLogin: false, civicIdRegister: false });
  assert.deepEqual(offeredWays({ ...live, signInMethods: [...NEW_SITE_WAYS] }, { mail: true }), { passkeyLogin: true, emailLogin: true, web3Login: false, smartCardLogin: false, civicIdLogin: false, civicIdRegister: false });
});

test('believing a typed number is for tests and demos, not for a site with real votes', () => {
  const env = { NODE_ENV: 'production', ALLOW_SMART_CARD_MOCK: '1', ALLOW_CIVIC_ID_MOCK: '1' };
  const live = getConfig({}, env);
  assert.deepEqual([live.allowSmartCardMock, live.allowCivicIdMock], [false, false]);
  const demo = getConfig({}, { ...env, IS_DEMO: '1' });
  assert.deepEqual([demo.allowSmartCardMock, demo.allowCivicIdMock], [true, true]);
});

describe('in the site', () => {
  const licence = { kind: 'drivers_license', issuer: 'US-CA', documentNumber: 'D1234567' };
  let dir;
  let created;
  let server;
  let base;
  const start = async (more) => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-ways-'));
    created = await createApp({ dataDir: dir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, requireEmailMfa: false, ...more });
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    created.writer?.release();
    await rm(dir, { recursive: true, force: true });
  };
  const post = async (url, body, cookie = '') => {
    const res = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json(), cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]) };
  };
  before(() => start());
  after(stop);

  test('a licence number opens no account by itself, also on a site without email', async () => {
    const victim = created.store.createUser({ handle: 'victim', role: 'voter' });
    const hash = civicIdHash(licence);
    await created.store.addAuthMethod(victim.id, { type: 'civic_id', kind: licence.kind, issuer: licence.issuer, fingerprint: hash, civicIdHash: hash });

    // Without an address on the account there is nobody to ask, and nobody's own address will do.
    const refused = await post('/api/auth/civic-id/login', { ...licence, email: 'attacker@example.org' });
    const unknown = await post('/api/auth/civic-id/login', { ...licence, documentNumber: 'NOBODY1' });
    assert.deepEqual([refused.status, refused.json.code, refused.cookies], [404, 'UNKNOWN_CREDENTIAL', []]);
    assert.deepEqual(refused.json, unknown.json, 'nor does the answer tell who is registered here');

    // With one, the code goes there and nowhere else.
    await created.store.addAuthMethod(victim.id, { type: 'email', email: 'victim@example.org', verified: true });
    const asked = await post('/api/auth/civic-id/login', { ...licence, email: 'attacker@example.org' });
    assert.equal(asked.json.mfaRequired, true, JSON.stringify(asked.json));
    assert.equal(created.mailer.sent.at(-1).to, 'victim@example.org');
    assert.equal(asked.cookies.some((c) => /session/i.test(c)), false);
  });

  test('what the site has taken away is refused, not only hidden', async () => {
    await stop();
    await start({ signInMethods: ['passkey', 'email'] });
    const { auth } = await (await fetch(`${base}/api/config`)).json();
    assert.deepEqual([auth.passkeyLogin, auth.emailLogin, auth.web3Login, auth.smartCardLogin, auth.civicIdLogin], [true, true, false, false, false]);
    for (const url of ['/api/auth/web3/challenge', '/api/auth/web3/login', '/api/auth/smart-card/challenge', '/api/auth/smart-card/login', '/api/auth/civic-id/login', '/api/identity/web3/challenge', '/api/identity/smart-card/verify', '/api/identity/civic-id/verify']) {
      const { status, json } = await post(url, { address: `0x${'1'.repeat(40)}`, ...licence });
      assert.deepEqual([status, json.code], [403, 'WAY_OFF'], url);
    }
    // Somebody who is signed in may still add a wallet to their account.
    const login = await post('/api/auth/dev-login', { handle: 'admin' });
    assert.equal((await post('/api/identity/web3/challenge', { address: `0x${'1'.repeat(40)}` }, login.cookies[0])).status, 200);
  });
});
