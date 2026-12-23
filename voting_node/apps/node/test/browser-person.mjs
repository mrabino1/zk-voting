// NOT FOR PROFIT — civic public good, not a commercial product.
// People with a browser and a passkey, for tests that go through the real pages.
// Requires Chrome (google-chrome or CHROME_PATH). Headless; no display.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import puppeteer from 'puppeteer-core';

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

export const launchChrome = () =>
  puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    timeout: 90_000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });

export const PIN = '4826';

/**
 * One person: their own browser profile, a device that makes passkeys, and what went wrong.
 * `clock.ahead` is the number of seconds by which the test's world is ahead of the real one.
 * `prf: false`: their passkey gives pages no secret bytes, as on many computers.
 */
export async function personIn(browser, base, clock = { ahead: 0 }, { prf = true } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(err.message));
  // "Leave the page?" is asked of a guardian who has not saved the backup of their key.
  page.on('dialog', (dialog) => dialog.accept());
  page.on('response', (res) => {
    if (res.status() >= 400) problems.push(`${res.status()} ${res.request().method()} ${res.url()}`);
  });
  const device = await page.createCDPSession();
  await device.send('WebAuthn.enable');
  await device.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: prf, isUserVerified: true, automaticPresenceSimulation: true },
  });

  /** What the person reads. A word like "null" is a part of the page that is not there. */
  const words = async () => {
    const text = await page.$eval('#main', (e) => e.innerText);
    for (const line of text.split('\n')) {
      if (/^\s*(null|undefined|NaN|\[object \w+\])\s*$/.test(line)) problems.push(`"${line.trim()}" on ${page.url()}`);
    }
    return text;
  };
  let dated = null;
  const person = {
    page,
    problems,
    words,
    close: () => context.close(),

    async go(path) {
      if (dated) await page.removeScriptToEvaluateOnNewDocument(dated.identifier);
      dated = await page.evaluateOnNewDocument((ahead) => {
        const real = Date.now.bind(Date);
        Date.now = () => real() + ahead * 1000;
      }, clock.ahead);
      // Another part of the address behind "#" alone would not load the page anew.
      await page.goto('about:blank');
      await page.goto(base + path, { waitUntil: 'networkidle0' });
    },

    /** Clicks what the person sees by its words. The page may be drawn anew at any moment, so finding and clicking are one step. */
    click: (selector, text) =>
      page
        .waitForFunction(
          (sel, want) => {
            const seen = [...document.querySelectorAll(sel)].filter((e) => e.offsetParent && !e.disabled && e.innerText.trim() === want).at(-1);
            seen?.click();
            return Boolean(seen);
          },
          { timeout: 20_000 },
          selector,
          text,
        )
        .catch(async () => assert.fail(`the page has no "${text}" to click, but:\n${(await words()).slice(0, 1500)}`)),

    reads: (text) =>
      page
        .waitForFunction((want) => document.querySelector('#main')?.innerText.includes(want), { timeout: 20_000 }, text)
        .then(words, async () => assert.fail(`the page does not say "${text}" but:\n${(await words()).slice(0, 1500)}`)),

    tick: (selector) =>
      page.waitForFunction(
        (sel) => {
          const box = document.querySelector(sel);
          if (box && !box.checked) box.click();
          return box?.checked;
        },
        { timeout: 20_000 },
        selector,
      ),

    async tapPin() {
      for (const digit of PIN) await person.click('#main button', digit);
    },

    /** An account with a passkey, on the registration page. The page then goes on for them, without a reload. */
    async register(name, path = '/register') {
      await person.go(path);
      await person.tick('#reg-accepted-terms');
      await person.click('#main [role=tab]', 'Passkey');
      await page.type('#display-name', name);
      await person.click('#main button', 'Create passkey');
      await person.reads('Passkey created.');
    },

    /**
     * From the account to the request for a place on the roll of the election in the link.
     * `pin: false`: for a vote that the voter's own device makes.
     */
    async join(name, electionId, { pin = true } = {}) {
      await person.register(name, `/register?election=${electionId}`);
      assert.equal(await page.$eval('#election-select', (e) => e.value), electionId, 'still the election from the link');
      if (!pin) {
        await person.tick('#attest');
        await person.click('#main button', 'Request registration (civil review)');
        return person.reads('Registration submitted for civil review.');
      }
      await person.reads('Set a 4–8 digit PIN now.');
      await person.tapPin();
      await person.click('#main button', 'Continue');
      await person.reads('Enter the same PIN again to confirm.');
      await person.tapPin();
      await person.click('#main button', 'Save PIN');
      await person.reads('Your vote PIN is set.');
      await person.tick('#attest');
      await person.click('#main button', 'Request registration (civil review)');
      await person.reads('Registration submitted for civil review.');
    },

    /** The same where the voter's own device makes the ballot and proves it. */
    async voteOnDevice(electionId, options) {
      await person.go(`/vote/${electionId}`);
      for (const option of options) await person.click('#main label', option);
      await person.tick('#swear');
      await person.click('#main button', 'Vote with your passkey');
      await page
        .waitForFunction(() => /YOUR BALLOT (IS ON ITS WAY|COUNTS)/i.test(document.querySelector('#main').innerText), { timeout: 90_000 })
        .catch(async () => assert.fail(`no receipt, but:\n${(await words()).slice(0, 1500)}`));
      return words();
    },

    /** Marks one option of each question and hands the ballot in. Resolves with what the receipt page says. */
    async vote(electionId, options) {
      await person.go(`/vote/${electionId}`);
      for (const option of options) await person.click('#main label', option);
      await person.tick('#swear');
      await person.click('#main button', 'Next: vote PIN');
      await person.tapPin();
      await person.click('#main button', 'Confirm PIN and continue');
      await person.reads('Your ballot was accepted.');
      return words();
    },
  };
  return person;
}
