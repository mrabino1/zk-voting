// NOT FOR PROFIT — civic public good, not a commercial product.
// Who may act as an officer, what a session cookie and a page allow, how many sign-in codes one
// person may ask for, and what of a passkey never leaves the browser.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { extensionResultsForServer } from '../public/passkey-wallet.js';
import { createMfaService } from '../src/mfa.mjs';
import { createApp } from '../src/server.mjs';
import { freshAccount } from './poll-fixture.mjs';

const stops = [];
after(async () => {
  for (const stop of stops) await stop();
});

async function start(options = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zkv-account-'));
  const created = await createApp({ dataDir, allowDevLogin: true, adminHandle: 'admin', quiet: true, ...options });
  const server = await new Promise((resolve) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  stops.push(async () => {
    await new Promise((r) => server.close(r));
    await rm(dataDir, { recursive: true, force: true });
  });
  return { ...created, base: `http://127.0.0.1:${server.address().port}` };
}

describe('officer roles belong to a person', () => {
  test('choosing a wallet address as a handle gives nobody the role granted to that address', async () => {
    const { store } = await start();
    const jurisdiction = store.data.jurisdictions[0];
    const wallet = freshAccount().address;
    await store.grantJurisdictionRole(jurisdiction.id, { role: 'clerk', address: wallet });
    assert.throws(() => store.createUser({ handle: wallet }), (err) => err.extra?.code === 'HANDLE_NOT_ALLOWED');
    assert.throws(() => store.createUser({ handle: wallet.toLowerCase() }), (err) => err.extra?.code === 'HANDLE_NOT_ALLOWED');
    assert.throws(() => store.createUser({ handle: 'ali\u202ece' }), (err) => err.extra?.code === 'HANDLE_NOT_ALLOWED');

    // An account from before that rule.
    const squatter = store.createUser({ handle: 'squatter' });
    squatter.handle = wallet;
    assert.equal(store.userHasJurisdictionRole(squatter, ['clerk'], jurisdiction.id), false);
    // The person who proved the wallet is theirs has it.
    const owner = store.createUser({ handle: 'owner' });
    owner.ethAccounts = [{ address: wallet }];
    assert.equal(store.userHasJurisdictionRole(owner, ['clerk'], jurisdiction.id), true);
  });

  test('a role bound to an account does not follow a handle', async () => {
    const { store } = await start();
    const jurisdiction = store.data.jurisdictions[0];
    const alice = store.createUser({ handle: 'alice' });
    await store.grantJurisdictionRole(jurisdiction.id, { role: 'registrar', userId: alice.id });
    assert.equal(store.userHasJurisdictionRole(alice, ['registrar'], jurisdiction.id), true);
    alice.handle = 'alice-renamed';
    const other = store.createUser({ handle: 'alice' });
    assert.equal(store.userHasJurisdictionRole(other, ['registrar'], jurisdiction.id), false);
    assert.equal(store.userHasJurisdictionRole(alice, ['registrar'], jurisdiction.id), true);
  });
});

describe('cookies and pages', () => {
  const signIn = (base) =>
    fetch(`${base}/api/auth/dev-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ handle: 'voter', role: 'voter' }),
    });

  test('on an https site the session cookie never travels in the clear', async () => {
    const secure = await start({ publicBaseUrl: 'https://vote.example.org' });
    const cookie = (await signIn(secure.base)).headers.getSetCookie().join('\n');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /; Secure/);
    const local = await start({ publicBaseUrl: 'http://localhost:3000' });
    assert.doesNotMatch((await signIn(local.base)).headers.getSetCookie().join('\n'), /Secure/, 'a browser would drop it on http://localhost');
  });

  test('every page runs only our own scripts and cannot be framed', async () => {
    const { base } = await start();
    for (const page of ['/', '/elections', '/polls', '/vote', '/signin', '/admin', '/back-office', '/guardian/1']) {
      const res = await fetch(base + page);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src 'self'(;|$)/, `${page}: ${csp}`);
      assert.match(csp, /object-src 'none'/, page);
      assert.match(csp, /frame-ancestors 'none'/, page);
      assert.equal(res.headers.get('x-frame-options'), 'DENY', page);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', page);
      const html = await res.text();
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)(?![^>]*application\/(?:ld\+)?json)[^>]*>\s*\S/, `${page} has no inline script`);
      assert.doesNotMatch(html, /\son(?:click|load|error)=/i, `${page} has no inline handler`);
    }
  });

  test('FRAME_ANCESTORS lets a named site embed the public pages, never the office, sign-in or a guardian\'s key', async () => {
    const { base } = await start({ frameAncestors: ['https://forum.example.org'] });
    const open = await fetch(`${base}/elections`);
    assert.match(open.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/forum\.example\.org/);
    assert.equal(open.headers.get('x-frame-options'), null);
    // /admin and /back-office send a guest to /signin.
    for (const page of ['/admin', '/back-office', '/site-admin', '/setup', '/signin', '/register', '/guardian/1']) {
      const office = await fetch(base + page);
      assert.match(office.headers.get('content-security-policy'), /frame-ancestors 'none'/, page);
      assert.equal(office.headers.get('x-frame-options'), 'DENY', page);
    }
  });
});

describe('sign-in codes', () => {
  test('one visitor may ask for eight an hour, and cannot use up the owner\'s', async () => {
    const { config, store, mailer, terms } = await start();
    const sent = [];
    const mfa = createMfaService({ config, store, terms, mailer: { ...mailer, sendOtp: async (mail) => sent.push(mail.to) } });
    const user = store.createUser({ handle: 'owner', email: 'owner@example.org' });
    // Every request starts a new sign-in, so the pause between two codes of one sign-in does not help.
    const ask = (ip) => mfa.completeFactor({ req: { ip }, append() {} }, { user, factor: 'email', email: 'owner@example.org' });
    for (let i = 0; i < 8; i += 1) await ask('203.0.113.5');
    await assert.rejects(ask('203.0.113.5'), (err) => err.status === 429 && err.extra?.code === 'OTP_TOO_MANY');
    await ask('198.51.100.7');
    assert.equal(sent.length, 9, 'the owner, from elsewhere, still gets a code');
    // Many visitors together are bounded too: 40 codes an hour to one address.
    let refused = 0;
    for (let i = 0; i < 60; i += 1) await ask(`198.51.100.${100 + i}`).catch(() => (refused += 1));
    assert.equal(sent.length, 40);
    assert.equal(refused, 29);
  });
});

describe('passkeys', () => {
  test('what a passkey derives for the voter stays in the browser', () => {
    const credential = (results) => ({ getClientExtensionResults: () => results });
    const secret = 'c2VjcmV0LW9mLXRoZS12b3Rlcg';
    const shown = extensionResultsForServer(credential({ credProps: { rk: true }, prf: { enabled: true, results: { first: secret, second: secret } } }));
    assert.deepEqual(shown, { credProps: { rk: true }, prf: { enabled: true } });
    assert.doesNotMatch(JSON.stringify(shown), new RegExp(secret));
    assert.deepEqual(extensionResultsForServer(credential({ prf: { results: { first: [1, 2, 3] } } })), { prf: { enabled: true } });
    assert.deepEqual(extensionResultsForServer({}), {});
  });
});
