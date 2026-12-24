// NOT FOR PROFIT — civic public good, not a commercial product.
// A page loads the reader's language and English, which stands in for what is missing, and no other;
// and its own scripts find the texts there, so that nothing is drawn in English first.
// Requires Chrome (google-chrome or CHROME_PATH). Headless; no display.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { launchChrome } from './browser-person.mjs';
import { HTML_LANG, RTL_LOCALES } from '../public/i18n.js';
import { createApp } from '../src/server.mjs';

let tmp;
let server;
let base;
let config;
let browser;

/**
 * A reader with their own browser, what they loaded, and what went wrong. `lost`: does not arrive.
 * `slow`: arrives when the test says so.
 */
async function reader({ stored = null, lost = null, slow = null } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const it = { page, languages: [], problems: [], lost, close: () => context.close() };
  page.on('pageerror', (err) => it.problems.push(err.message));
  page.on('console', (m) => m.type() === 'error' && !/ERR_FAILED/.test(m.text()) && it.problems.push(m.text()));
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const name = /\/locales\/(\w+)\.js/.exec(req.url())?.[1];
    if (name) it.languages.push(name);
    if (slow?.test(req.url())) it.arrive = () => req.continue();
    else if (it.lost?.test(req.url())) req.abort();
    else req.continue();
  });
  // Counts how often the page changes its language after it was drawn.
  await page.evaluateOnNewDocument((code) => {
    if (code && !localStorage.getItem('zk_voting_lang')) localStorage.setItem('zk_voting_lang', code);
    window.changes = [];
    window.addEventListener('zk-voting:locale', (e) => window.changes.push(e.detail.locale));
  }, stored);
  it.go = async (where = '/elections') => {
    it.languages = [];
    await page.goto(base + where, { waitUntil: 'networkidle0' });
    return it.now();
  };
  it.now = () =>
    page.evaluate(() => ({
      locale: window.ZkVotingI18n.getLocale(),
      lang: document.documentElement.lang,
      dir: document.documentElement.dir || 'ltr',
      changes: window.changes,
      saved: localStorage.getItem('zk_voting_lang'),
    }));
  return it;
}

describe('the languages of a page', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-languages-'));
    const created = await createApp({ dataDir: tmp, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, disclosureIntervalSeconds: 0 });
    config = created.config;
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"handle":"admin"}' });
    browser = await launchChrome();
  });
  after(async () => {
    await browser?.close();
    server?.closeAllConnections?.();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    await rm(tmp, { recursive: true, force: true });
  });
  beforeEach(() => {
    config.defaultLanguage = 'en';
    config.languages = [];
  });

  test('English alone at first; one more when somebody chooses it; and then that one from the start', async () => {
    const ana = await reader();
    assert.deepEqual(await ana.go(), { locale: 'en', lang: 'en', dir: 'ltr', changes: [], saved: null });
    assert.deepEqual(ana.languages, ['en']);

    await ana.page.click('[data-testid="language-toggle"]');
    await ana.page.click('[data-testid="language-option-es"]');
    await ana.page.waitForFunction(() => document.documentElement.lang === 'es');
    assert.deepEqual(await ana.now(), { locale: 'es', lang: 'es', dir: 'ltr', changes: ['es'], saved: 'es' });
    assert.deepEqual(ana.languages, ['en', 'es']);
    const focus = await ana.page.evaluate(() => [document.activeElement.dataset.testid, document.querySelector('#lang-menu').hidden]);
    assert.deepEqual(focus, ['language-toggle', true], 'the menu closed, and the keyboard is where it was');

    // Her next visit: nothing changes after it was drawn, on pages of new and of old scripts.
    for (const where of ['/elections', '/explorer', '/office', '/guardian']) {
      const now = await ana.go(where);
      assert.deepEqual([now.locale, now.lang, now.changes], ['es', 'es', []], where);
      assert.deepEqual(ana.languages.sort(), ['en', 'es'], where);
    }
    assert.deepEqual(ana.problems, []);
    await ana.close();
  });

  test('a site with a first language of its own, and one that has only some of them', async () => {
    config.defaultLanguage = 'ar';
    const omar = await reader();
    assert.deepEqual(await omar.go(), { locale: 'ar', lang: 'ar', dir: 'rtl', changes: [], saved: null }, 'nobody chose, so nothing is kept');
    assert.deepEqual(omar.languages.sort(), ['ar', 'en']);
    await omar.close();

    const lee = await reader({ stored: 'ko' });
    const korean = { locale: 'ko', lang: 'ko', dir: 'ltr', changes: [], saved: 'ko' };
    assert.deepEqual(await lee.go(), korean);
    // The site drops Korean, and later also Arabic, which was its first language.
    config.languages = ['fr', 'ar'];
    assert.deepEqual(await lee.go(), { ...korean, locale: 'ar', lang: 'ar', dir: 'rtl' });
    assert.deepEqual(lee.languages.sort(), ['ar', 'en']);
    config.defaultLanguage = 'en';
    config.languages = ['fr', 'pt'];
    assert.deepEqual(await lee.go(), { ...korean, locale: 'fr', lang: 'fr' });
    assert.deepEqual(lee.languages.sort(), ['en', 'fr']);
    assert.deepEqual([...omar.problems, ...lee.problems], []);
    await lee.close();
  });

  test('both scripts know the same ten languages', async () => {
    const looks = Object.entries(HTML_LANG).map(([code, tag]) => async () => {
      const one = await reader({ stored: code });
      const now = await one.go('/explorer');
      assert.deepEqual([now.locale, now.lang, now.dir, now.changes, one.problems], [code, tag, RTL_LOCALES.includes(code) ? 'rtl' : 'ltr', [], []]);
      await one.close();
    });
    // Whatever else stands there is not put into the page.
    for (const odd of ['toString', '"></script><script>window.odd = 1</script>', 'es ']) {
      looks.push(async () => {
        const one = await reader({ stored: odd });
        const now = await one.go('/explorer');
        assert.deepEqual([now.locale, now.lang, now.changes, one.languages, one.problems], ['en', 'en', [], ['en'], []]);
        assert.equal(await one.page.evaluate(() => window.odd), undefined);
        await one.close();
      });
    }
    // Four readers at a time.
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (looks.length) await looks.pop()();
    }));
  });

  test('a language that does not arrive: the page works in English, and the reader can try again', async () => {
    const ana = await reader({ stored: 'es', lost: /\/locales\/es\.js/ });
    const english = { locale: 'en', lang: 'en', dir: 'ltr', changes: [], saved: 'es' };
    assert.deepEqual(await ana.go(), english, 'and her choice is kept for the next page');
    assert.ok((await ana.page.$eval('#main', (e) => e.innerText)).length > 40, 'the page is there');

    await ana.page.click('[data-testid="language-toggle"]');
    // Spanish still does not come: the menu stays open. French does.
    await ana.page.click('[data-testid="language-option-es"]');
    await ana.page.waitForFunction(() => !document.querySelector('[data-testid="language-option-es"]').hasAttribute('aria-busy'));
    assert.deepEqual(await ana.page.evaluate(() => [document.documentElement.lang, document.querySelector('#lang-menu').hidden]), ['en', false]);
    await ana.page.click('[data-testid="language-option-fr"]');
    await ana.page.waitForFunction(() => document.documentElement.lang === 'fr');
    ana.lost = null;
    await ana.page.evaluate(() => localStorage.setItem('zk_voting_lang', 'es'));
    assert.equal((await ana.go()).locale, 'es');
    assert.deepEqual(ana.problems, []);
    await ana.close();
  });

  test('on a slow line the menu shows that a language is on its way, and the last choice wins', async () => {
    const ana = await reader({ slow: /\/locales\/ko\.js/ });
    await ana.go();
    await ana.page.click('[data-testid="language-toggle"]');
    await ana.page.click('[data-testid="language-option-ko"]');
    const waiting = await ana.page.$eval('[data-testid="language-option-ko"]', (e) => [e.getAttribute('aria-busy'), getComputedStyle(e).opacity]);
    assert.deepEqual(waiting, ['true', '0.6']);
    await ana.page.click('[data-testid="language-option-pt"]');
    await ana.page.waitForFunction(() => document.documentElement.lang === 'pt-BR');
    ana.arrive();
    await ana.page.waitForNetworkIdle();
    assert.deepEqual(await ana.now(), { locale: 'pt', lang: 'pt-BR', dir: 'ltr', changes: ['pt'], saved: 'pt' }, 'Korean came later, and changed nothing');
    assert.deepEqual(ana.problems, []);
    await ana.close();
  });

  test('a page without the first script, such as one of a fork, still gets there', async () => {
    const ana = await reader({ stored: 'es', lost: /lang-init\.js/ });
    await ana.go('/explorer');
    await ana.page.waitForFunction(() => document.documentElement.lang === 'es');
    assert.deepEqual(await ana.now(), { locale: 'es', lang: 'es', dir: 'ltr', changes: ['es'], saved: 'es' });
    assert.deepEqual(ana.problems, []);
    await ana.close();
  });
});
