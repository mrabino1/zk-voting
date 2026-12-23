// NOT FOR PROFIT — civic public good, not a commercial product.
// Landing page builder in a real browser: the default sections render the
// same DOM as the built-in home (and ?safe_mode=1), a published landing keeps
// one h1, custom header / footer HTML is rebuilt safely, custom CSS applies on
// public pages but not on operator screens, and the editor renders.
// Requires Chrome (google-chrome or CHROME_PATH), like test/a11y.test.mjs.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import puppeteer from 'puppeteer-core';

import { createApp } from '../src/server.mjs';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core');

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const bin of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('bash', ['-lc', `command -v ${bin}`], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {
      /* next */
    }
  }
  throw new Error('Chrome is required. Set CHROME_PATH or install google-chrome.');
}

let tmp;
let server;
let base;
let browser;
let adminCookie;
let csrf;

async function login(handle, role) {
  const res = await fetch(`${base}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(role ? { handle, role } : { handle }),
  });
  const set = res.headers.getSetCookie();
  const pair = (set[0] || '').split(';')[0];
  const i = pair.indexOf('=');
  return { name: pair.slice(0, i).trim(), value: decodeURIComponent(pair.slice(i + 1).trim()) };
}

async function adminApi(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie: `${adminCookie.name}=${adminCookie.value}`, 'x-csrf-token': csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  assert.ok(res.ok, `${method} ${url}: ${json?.error}`);
  return json;
}

/** Each page gets its own browser context, so one page's session never leaks into the next. */
async function newPage() {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const close = page.close.bind(page);
  page.close = async () => {
    await close();
    await context.close();
  };
  return page;
}

/** `clock` fixes the page's time (ms). The sample elections on the home page count from now. */
async function openPage(url, { cookie, clock } = {}) {
  const page = await newPage();
  if (clock) await page.evaluateOnNewDocument((ms) => (Date.now = () => ms), clock);
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  if (cookie) await page.setCookie({ name: cookie.name, value: cookie.value, url: base, httpOnly: true });
  await page.goto(base + url, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction(() => {
    const text = document.querySelector('#main')?.innerText || '';
    return text.length > 20 && !/^Loading/.test(text.trim());
  }, { timeout: 15000 });
  return { page, errors };
}

/** <main> markup without the builder's data-section hooks. */
async function mainMarkup(page) {
  return page.evaluate(() => {
    const clone = document.querySelector('#main').cloneNode(true);
    for (const el of clone.querySelectorAll('[data-section]')) el.removeAttribute('data-section');
    return clone.innerHTML;
  });
}

describe('landing page builder in the browser', () => {
  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-landing-browser-'));
    const created = await createApp({
      dataDir: tmp,
      allowDevLogin: true,
      adminHandle: 'admin',
      quiet: true,
      port: 0,
      landingFile: path.join(tmp, 'landing.json'),
      customCssFile: path.join(tmp, 'custom.css'),
      customHeaderFile: path.join(tmp, 'header.html'),
      customFooterFile: path.join(tmp, 'footer.html'),
    });
    server = await new Promise((resolve, reject) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });
    base = `http://127.0.0.1:${server.address().port}`;
    adminCookie = await login('admin');
    const me = await fetch(`${base}/api/site-admin/me`, { headers: { cookie: `${adminCookie.name}=${adminCookie.value}` } });
    csrf = (await me.json()).csrfToken;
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

  test('the default sections render exactly the built-in home (and safe mode)', async () => {
    // One clock for both pages: they are opened a moment apart, and the minute may change meanwhile.
    const clock = Date.now();
    const live = await openPage('/', { clock });
    const builtin = await openPage('/?safe_mode=1', { clock });
    const a = await mainMarkup(live.page);
    const b = await mainMarkup(builtin.page);
    assert.equal(a, b);
    const headings = await live.page.$$eval('#main h1, #main h2', (els) => els.map((e) => `${e.tagName}:${e.textContent}`));
    assert.equal(headings.filter((x) => x.startsWith('H1')).length, 1);
    assert.ok(headings.includes('H2:How a vote works'));
    assert.ok(headings.includes('H2:Open elections calendar'));
    assert.deepEqual(live.errors, []);
    await live.page.close();
    await builtin.page.close();
  });

  test('no plugin code runs on a page with a ballot, also when it is reached from one with plugins', async () => {
    const auth = { cookie: `${adminCookie.name}=${adminCookie.value}`, 'content-type': 'application/json', 'x-csrf-token': csrf };
    const enabled = await fetch(`${base}/api/site-admin/plugins/announcement-banner/enable`, { method: 'POST', headers: auth, body: JSON.stringify({ acceptPermissions: ['client', 'routes', 'storage', 'admin_pages', 'menu'] }) });
    assert.equal(enabled.status, 200, await enabled.text());
    const { page } = await openPage('/faq');
    const requested = [];
    page.on('request', (r) => requested.push(new URL(r.url()).pathname));
    const plugins = () => page.evaluate(() => document.documentElement.dataset.plugins);
    await page.waitForFunction(() => document.documentElement.dataset.plugins === 'loaded');
    await page.evaluate(() => (window.__sameDocument = true));
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle0' }),
      page.evaluate(async () => (await import(document.querySelector('script[src*="app.js"]').src.replace('app.js', 'router.js'))).navigate('/vote/none')),
    ]);
    assert.equal(await page.evaluate(() => window.__sameDocument), undefined, 'the ballot page is a fresh document');
    assert.equal(await plugins(), 'kept-out');
    assert.deepEqual(requested.filter((p) => p.startsWith('/plugins-assets/')), []);
    await fetch(`${base}/api/site-admin/plugins/announcement-banner/disable`, { method: 'POST', headers: auth, body: '{}' });
    await page.close();
  });

  test('a published landing: one h1, safe HTML, custom CSS, languages, and safe mode', async () => {
    await adminApi('PUT', '/api/landing/draft', {
      landing: {
        sections: [
          { id: 'welcome', type: 'hero', props: { heading: 'Springfield votes', subheading: 'Private and checkable.', align: 'center', buttons: [{ label: 'Register', href: '/register' }] } },
          { id: 'intro', type: 'intro', props: { heading: 'Second heading' } },
          { id: 'cta-row', type: 'cta_row' },
          { id: 'news', type: 'rich_text', props: { markdown: '## News\n\nThe **ballot** opens [soon](/faq).\n\n[bad](javascript:alert(1))' } },
          { id: 'news-es', type: 'rich_text', langs: ['es'], props: { markdown: 'Solo en español' } },
          { id: 'cards', type: 'features', props: { columns: 2, items: [{ icon: '🔒', title: 'Private' }, { title: 'Checkable', href: '/receipt' }] } },
          { id: 'numbers', type: 'stats', props: { items: ['open_elections', 'total_elections'] } },
          { id: 'snippet', type: 'html', anchor: 'hours', cssClass: 'hours-box', props: { html: '<p class="x">Hours<img src=x onerror="window.__pwned=1"></p>' } },
          { id: 'calendar', type: 'calendar' },
        ],
      },
      css: '.landing-hero h1 { letter-spacing: 3px; }',
      headerHtml: '<p class="city-notice">Hello city <a href="/faq">FAQ</a></p>',
      footerHtml: '<p class="city-footer">Footer</p>',
    });
    await adminApi('POST', '/api/landing/publish', {});

    const { page, errors } = await openPage('/');
    const info = await page.evaluate(() => ({
      h1: [...document.querySelectorAll('h1')].map((e) => e.textContent),
      introTag: document.querySelector('[data-section="intro"]')?.tagName,
      header: document.querySelector('[data-custom-html="header"]')?.innerHTML,
      footer: document.querySelector('[data-custom-html="footer"] .city-footer')?.textContent,
      spacing: getComputedStyle(document.querySelector('.landing-hero h1')).letterSpacing,
      es: document.body.innerText.includes('Solo en español'),
      badLink: [...document.querySelectorAll('#main a')].some((a) => a.getAttribute('href')?.startsWith('javascript')),
      hours: document.getElementById('hours')?.className,
      pwned: window.__pwned || 0,
      stats: [...document.querySelectorAll('.landing-stat dt')].map((e) => e.textContent),
      // Top to bottom: site header, custom header, page, footer (they once swapped on wide screens).
      tops: ['.site-header', '[data-custom-html="header"]', '#main', '.site-footer'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top)),
    }));
    assert.deepEqual([...info.tops].sort((a, b) => a - b), info.tops);
    assert.deepEqual(info.h1, ['Springfield votes']);
    assert.equal(info.introTag, 'H2');
    assert.equal(info.header, '<p class="city-notice">Hello city <a href="/faq">FAQ</a></p>');
    assert.equal(info.footer, 'Footer');
    assert.equal(info.spacing, '3px');
    assert.equal(info.es, false);
    assert.equal(info.badLink, false);
    assert.match(info.hours, /landing-html/);
    assert.match(info.hours, /hours-box/);
    assert.equal(info.pwned, 0);
    assert.deepEqual(info.stats, ['Open elections', 'All elections']);
    assert.deepEqual(errors, []);

    // The page's policy refuses injected scripts, so evaluate axe instead of adding a tag.
    await page.evaluate(await readFile(axePath, 'utf8'));
    const violations = await page.evaluate(async () => {
      const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
      return out.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
    });
    assert.deepEqual(violations, []);
    await page.close();

    const safe = await openPage('/?safe_mode=1');
    const safeInfo = await safe.page.evaluate(() => ({
      css: Boolean(document.querySelector('link[data-custom-css]')),
      header: Boolean(document.querySelector('[data-custom-html]')),
      hero: Boolean(document.querySelector('.landing-hero')),
      banner: document.getElementById('site-mode-banner')?.textContent || '',
    }));
    assert.deepEqual({ ...safeInfo, banner: Boolean(safeInfo.banner) }, { css: false, header: false, hero: false, banner: true });
    await safe.page.close();
  });

  test('the browser re-walk drops XSS even if unsanitized HTML reached it', async () => {
    const { page } = await openPage('/?safe_mode=1');
    const out = await page.evaluate(async () => {
      const { safeHtmlFragment } = await import('/safe-html.js');
      const vectors = [
        '<img src=x onerror="window.__x=1">',
        '<svg onload="window.__x=2"><circle/></svg>',
        '<a href="javascript:window.__x=3">a</a>',
        '<a href="jav&#x09;ascript:window.__x=4">a</a>',
        '<iframe srcdoc="<script>parent.__x=5</script>"></iframe>',
        '<math><mtext><table><mglyph><style><img src=x onerror="window.__x=6">',
        '<noscript><p title="</noscript><img src=x onerror=window.__x=7>"></noscript>',
        '<p style="background:url(javascript:alert(1))" onclick="window.__x=8" id="main">t</p>',
        '<form><input name="x"></form><template><img src=x onerror=window.__x=9></template>',
      ];
      const host = document.createElement('div');
      document.body.append(host);
      for (const v of vectors) host.append(safeHtmlFragment(v));
      await new Promise((r) => setTimeout(r, 300));
      return { html: host.innerHTML, x: window.__x || 0 };
    });
    assert.equal(out.x, 0);
    assert.doesNotMatch(out.html, /onerror|onload|onclick|javascript:|<svg|<iframe|<style|<form|<input|style=|id="main"/i);
    await page.close();
  });

  test('operator screens never get the custom stylesheet or HTML', async () => {
    const { page } = await openPage('/office', { cookie: adminCookie });
    const state = await page.evaluate(() => ({
      link: document.querySelector('link[data-custom-css]'),
      header: document.querySelector('[data-custom-html="header"]')?.hidden ?? true,
    }));
    assert.equal(state.link, null);
    assert.equal(state.header, true);
    await page.close();
  });

  test('the draft preview is for editors only', async () => {
    await adminApi('PUT', '/api/landing/draft', { landing: { sections: [{ id: 'draft-hero', type: 'hero', props: { heading: 'Draft only', subheading: 'This text is only in the unpublished draft.' } }] } });
    const anon = await openPage('/?landingPreview=1');
    assert.equal(await anon.page.$eval('h1', (e) => e.textContent), 'Springfield votes');
    await anon.page.close();
    const editor = await openPage('/public?landingPreview=1', { cookie: adminCookie });
    assert.equal(await editor.page.$eval('h1', (e) => e.textContent), 'Draft only');
    assert.ok(await editor.page.$('#site-mode-banner'));
    await editor.page.close();
  });

  test('the site-admin editor lists sections and opens a generated form', async () => {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await page.setCookie({ name: adminCookie.name, value: adminCookie.value, url: base, httpOnly: true });
    await page.goto(`${base}/site-admin/landing`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('.sa-section-list li');
    const rows = await page.$$eval('.sa-section-list li', (els) => els.length);
    assert.equal(rows, 1);
    const edit = await page.$('.sa-section-list li button');
    await edit.click();
    await page.waitForSelector('.sa-section-form');
    const labels = await page.$$eval('.sa-section-form label', (els) => els.map((e) => e.textContent));
    assert.ok(labels.some((l) => l.startsWith('Heading')));
    await page.goto(`${base}/site-admin/customize`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#sa-custom-css');
    assert.match(await page.$eval('#sa-custom-css', (e) => e.value), /letter-spacing/);
    assert.equal(await page.$('link[data-custom-css]'), null);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
