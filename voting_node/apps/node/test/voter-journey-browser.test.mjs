// NOT FOR PROFIT — civic public good, not a commercial product.
// One voter in a real browser, from the first visit to the result: a passkey, a vote PIN, a place
// on the roll, the ballot, the receipt, and the count that the page checks itself.
// Requires Chrome (google-chrome or CHROME_PATH). Headless; no display.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import puppeteer from 'puppeteer-core';

import { createApp } from '../src/server.mjs';

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const bin of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('bash', ['-lc', `command -v ${bin}`], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {
      /* try the next name */
    }
  }
  throw new Error('Chrome is required for this test. Set CHROME_PATH or install google-chrome.');
}

let tmp;
let server;
let base;
let browser;
/** Seconds by which the server's clock is ahead. */
let later = 0;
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
    nowFn: () => Math.floor(Date.now() / 1000) + later,
  });
  server = await new Promise((resolve, reject) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  // Passkeys belong to a name, so the voter comes by name and not by number.
  base = `http://localhost:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: 'admin' }) });
  officer.cookie = res.headers.getSetCookie()[0].split(';')[0];
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    timeout: 90_000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(tmp, { recursive: true, force: true });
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

  const page = await browser.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 400) problems.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
  const device = await page.createCDPSession();
  await device.send('WebAuthn.enable');
  await device.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  /** Clicks what the voter sees by its words. The page may be drawn anew at any moment, so finding and clicking are one step. */
  const click = (selector, words) =>
    page.waitForFunction(
      (sel, want) => {
        const seen = [...document.querySelectorAll(sel)].filter((e) => e.offsetParent && !e.disabled && e.innerText.trim() === want).at(-1);
        seen?.click();
        return Boolean(seen);
      },
      { timeout: 15_000 },
      selector,
      words,
    ).catch(() => assert.fail(`the page has no "${words}"`));
  const reads = (words) =>
    page.waitForFunction((want) => document.querySelector('#main').innerText.includes(want), { timeout: 15_000 }, words).catch(async () => {
      assert.fail(`the page does not say "${words}" but:\n${(await page.$eval('#main', (e) => e.innerText)).slice(0, 1500)}`);
    });
  const tick = (selector) => page.waitForFunction((sel) => {
    const box = document.querySelector(sel);
    if (box && !box.checked) box.click();
    return box?.checked;
  }, { timeout: 15_000 }, selector);
  const tapPin = async () => {
    for (const digit of '4826') await click('#main button', digit);
  };

  await page.goto(`${base}/register?election=${id}`, { waitUntil: 'networkidle0' });
  await tick('#reg-accepted-terms');
  await click('#main [role=tab]', 'Passkey');
  await page.type('#display-name', 'robin');
  await click('#main button', 'Create passkey');

  // Signed in from here on: the page goes on for this voter without a reload.
  await reads('Passkey created.');
  await reads('Set a 4–8 digit PIN now.');
  assert.equal(await page.$eval('#election-select', (e) => e.value), id, 'still the election from the link');
  await tapPin();
  await click('#main button', 'Continue');
  await reads('Enter the same PIN again to confirm.');
  await tapPin();
  await click('#main button', 'Save PIN');
  await reads('Your vote PIN is set.');
  await tick('#attest');
  await click('#main button', 'Request registration (civil review)');
  await reads('Registration submitted for civil review.');

  const { requests } = await api('GET', `/api/elections/${id}/registration-requests`);
  assert.equal(requests.length, 1);
  await api('POST', `/api/elections/${id}/registration-requests/${requests[0].id}/approve`, {});
  await api('POST', `/api/elections/${id}/freeze`, {});

  await page.goto(`${base}/vote/${id}`, { waitUntil: 'networkidle0' });
  await reads('Shall the library open on Sundays?');
  await click('#main label', 'Yes');
  await tick('#swear');
  await click('#main button', 'Next: vote PIN');
  await tapPin();
  await click('#main button', 'Confirm PIN and continue');
  await reads('Your ballot was accepted.');
  const receipt = await page.$eval('#main', (e) => e.innerText);
  assert.match(receipt, /BALLOT HASH\s+0x[0-9a-f]{64}/i);
  assert.doesNotMatch(receipt, /\b(Yes|No)\b/, 'the receipt does not say how they voted');

  assert.equal((await api('GET', `/api/elections/${id}/ballots`)).ballots.length, 1);

  later = 7200;
  await api('POST', `/api/elections/${id}/tally`, {});
  await page.goto(`${base}/elections/${id}`, { waitUntil: 'networkidle0' });
  await reads('Checked in this browser: these counts are what the 1 encrypted ballots add up to.');
  await reads('Yes wins with 1 vote.');
  assert.doesNotMatch(await page.$eval('#main', (e) => e.innerText), /almost live|1970/i, 'nothing is left to wait for');
  assert.deepEqual(problems, []);
});
