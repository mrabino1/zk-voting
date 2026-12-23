// NOT FOR PROFIT — civic public good, not a commercial product.
// One voter in a real browser, from the first visit to the result: a passkey, a vote PIN, a place
// on the roll, the ballot, the receipt, and the count that the page checks itself.
// Requires Chrome (google-chrome or CHROME_PATH). Headless; no display.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { createApp } from '../src/server.mjs';
import { launchChrome, personIn } from './browser-person.mjs';

let tmp;
let server;
let base;
let browser;
const clock = { ahead: 0 };
const officer = {};

async function api(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...officer },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${url}: ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-voter-journey-'));
  // As on a real site: real proofs, and a poll key that the site makes.
  const created = await createApp({
    dataDir: tmp,
    allowDevLogin: true,
    adminHandle: 'admin',
    quiet: true,
    port: 0,
    allowMockProofs: false,
    useMockVerifier: false,
    disclosureIntervalSeconds: 0,
    resultsMinVotes: 1,
    nowFn: () => Math.floor(Date.now() / 1000) + clock.ahead,
  });
  server = await new Promise((resolve, reject) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  // Passkeys belong to a name, so the voter comes by name and not by number.
  base = `http://localhost:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: 'admin' }) });
  officer.cookie = res.headers.getSetCookie()[0].split(';')[0];
  browser = await launchChrome();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(tmp, { recursive: true, force: true });
});

test('somebody who cannot sign in reads why', { timeout: 60_000 }, async () => {
  const stranger = await personIn(browser, base, clock);
  await stranger.go('/signin');
  await stranger.click('#main [role=tab]', 'Email');
  await stranger.page.type('#signin-email', 'nobody@example.org');
  await stranger.click('#main button', 'Send me a code');
  await stranger.reads('Nobody has registered here with that.');
  // It stays there: the page looks again who is signed in, and must not wipe the reason.
  await stranger.page.waitForNetworkIdle();
  await stranger.reads('Nobody has registered here with that.');
  assert.equal(stranger.problems.length, 1, 'asked once, not again and again');
  await stranger.close();
});

test('a voter goes from the first visit to the result without a stumble', { timeout: 120_000 }, async () => {
  const now = Math.floor(Date.now() / 1000);
  const { id } = await api('POST', '/api/elections', {
    title: 'Library on Sundays',
    electionType: 'poll',
    startTime: now - 5,
    cutoffTime: now + 3600,
    treeDepth: 16,
    questions: [{ type: 'YES_NO', prompt: 'Shall the library open on Sundays?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }],
  });

  const voter = await personIn(browser, base, clock);
  await voter.join('robin', id);
  const { requests } = await api('GET', `/api/elections/${id}/registration-requests`);
  assert.equal(requests.length, 1);
  await api('POST', `/api/elections/${id}/registration-requests/${requests[0].id}/approve`, {});
  await api('POST', `/api/elections/${id}/freeze`, {});

  const receipt = await voter.vote(id, ['Yes']);
  assert.match(receipt, /FINGERPRINT OF THE BALLOT\s+0x[0-9a-f]{64}/i);
  assert.doesNotMatch(receipt, /\b(Yes|No)\b/, 'the receipt does not say how they voted');
  assert.equal((await api('GET', `/api/elections/${id}/ballots`)).ballots.length, 1);

  clock.ahead = 7200;
  await api('POST', `/api/elections/${id}/tally`, {});
  await voter.go(`/elections/${id}/results`);
  await voter.reads('Checked in this browser: these counts are what the 1 encrypted ballots add up to.');
  await voter.reads('Yes wins with 1 vote.');
  assert.doesNotMatch(await voter.words(), /almost live|1970/i, 'nothing is left to wait for');
  assert.deepEqual(voter.problems, []);
});
