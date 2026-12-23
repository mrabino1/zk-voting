// NOT FOR PROFIT — civic public good, not a commercial product.
// A site's own words, on its pages and in its emails: they count at once, survive updates, and
// cannot be used to deceive a voter about a count or a secret.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/server.mjs';
import { MAIL_TEXTS, MAILS, renderMail, sampleMail } from '../src/mails/index.mjs';
import { pageTexts, placeholders, ruleOf, withSiteTexts } from '../src/siteTexts.mjs';
import { finds, placeOf } from '../public/site-texts.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');

describe('the emails', () => {
  test('each has its words in every language that has them, with the same placeholders', () => {
    for (const [locale, words] of Object.entries(MAIL_TEXTS)) {
      for (const [key, text] of Object.entries(words)) {
        assert.ok(key in MAIL_TEXTS.en, `${locale} ${key}`);
        assert.deepEqual(placeholders(text).filter((n) => !MAIL_TEXTS.allowed(key).includes(n)), [], `${locale} ${key}`);
        for (const name of MAIL_TEXTS.must(key)) assert.ok(text.includes(`{${name}}`), `${locale} ${key} needs {${name}}`);
      }
    }
    for (const id of Object.keys(MAILS)) for (const part of ['subject', 'body']) assert.ok(MAIL_TEXTS.en[`mail.${id}.${part}`], `${id} ${part}`);
  });

  test('text and HTML say the same, and nothing is loaded from the network', () => {
    for (const id of Object.keys(MAILS)) {
      const mail = sampleMail(id, { base: 'https://vote.example.org' });
      assert.doesNotMatch(mail.subject + mail.text + mail.html, /\{\w+\}/, id);
      assert.doesNotMatch(mail.html, /<img|<script|<link|url\(|src=/i, id);
      const said = mail.html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      for (const word of mail.text.replace(/https?:\S+/g, ' ').split(/\s+/).filter((w) => /^[\p{L}\p{N}]{4,}$/u.test(w))) assert.ok(said.includes(word), `${id}: ${word}`);
      assert.match(mail.text, /NOT FOR PROFIT/);
    }
  });

  test('values are text, whatever is in them', () => {
    const title = '[Win](https://evil.example) <b>{url}</b>\nBcc: x@y.z';
    const mail = renderMail('rollInvitation', { vars: { election: title, url: 'https://vote.example.org/register', closes: '' } });
    assert.equal(mail.subject.includes('\n'), false);
    assert.doesNotMatch(mail.html, /<b>|href="https:\/\/evil/);
    assert.ok(mail.text.includes('[Win](https://evil.example) <b>{url}</b>'), 'as it was typed');
    assert.doesNotMatch(mail.text, /Registration closes/, 'a sentence with nothing to say is left out');
    assert.match(renderMail('rollInvitation', { vars: { election: 'x', url: 'javascript:alert(1)' } }).html, /href="#"/);
  });

  test('Arabic is written from right to left', () => {
    assert.match(renderMail('signInCode', { locale: 'ar', vars: { code: '1', minutes: 1 } }).html, /<html lang="ar" dir="rtl">/);
  });
});

describe('the list', () => {
  test('is made from the pages themselves', () => {
    const texts = pageTexts(publicDir);
    assert.ok(texts.size > 700);
    assert.equal(texts.get('feedback.title')?.english.length > 3, true);
    for (const [key, row] of texts) assert.equal(typeof row.english, 'string', key);
    assert.equal([...texts.values()].some((r) => [...r.pages].some((p) => /^(admin|site-|setup)/.test(p))), false, 'not those of whoever runs the site');
  });
  test('knows what must stay', () => {
    assert.equal(ruleOf('receipt.fixed.matches'), 'fixed');
    assert.equal(ruleOf('results.proofBad'), 'fixed');
    assert.equal(ruleOf('vote.care.blank'), 'care');
    assert.equal(ruleOf('mail.fixed.neverAsk'), 'fixed');
    assert.equal(ruleOf('chrome.navResults'), null);
  });
  test('on the page: search and places', () => {
    const row = { key: 'chrome.navResults', english: 'Results', original: 'Resultados', text: null };
    assert.ok(finds(row, 'result chrome') && finds(row, 'RESULTADOS') && !finds(row, 'ballot'));
    assert.equal(placeOf('vote'), 'Ballot');
  });
  test('the block in the page cannot end the page\u2019s script', () => {
    const html = withSiteTexts('<html><head></head></html>', { texts: { en: { a: '</script><script>alert(1)</script>$&' } } });
    assert.equal(html.match(/<\/script>/g).length, 1);
    assert.deepEqual(JSON.parse(/id="site-texts">(.*?)<\/script>/.exec(html)[1]).texts.en.a, '</script><script>alert(1)</script>$&');
  });
});

describe('in the site', () => {
  let dir;
  let created;
  let server;
  let base;
  let admin;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-texts-'));
    created = await createApp({ dataDir: dir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, publicBaseUrl: 'https://vote.example.org' });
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
  const person = async (handle) => {
    const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle }) });
    const cookie = res.headers.getSetCookie()[0].split(';')[0];
    const { csrfToken } = await (await fetch(`${base}/api/site-admin/me`, { headers: { cookie } })).json();
    return async (method, url, body) => {
      const answer = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await answer.text();
      return { status: answer.status, headers: answer.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
    };
  };
  const put = (language, key, text, sure) => admin('PUT', `/api/site-admin/texts/${language}`, { key, text, sure });
  const block = async (url = '/') => JSON.parse(/id="site-texts">(.*?)<\/script>/.exec((await admin('GET', url)).text)?.[1] || '{}');

  test('a new wording is in the next page, in its language, and gone after "back to the original"', async () => {
    assert.deepEqual(await block(), {});
    const saved = await put('es', 'chrome.navResults', 'Recuentos');
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual([saved.json.text.text, saved.json.text.original, saved.json.text.by], ['Recuentos', 'Resultados', 'admin']);
    assert.deepEqual(await block(), { texts: { es: { 'chrome.navResults': 'Recuentos' } } });
    for (const url of ['/site-admin', '/office', '/?safe_mode=1']) assert.deepEqual(await block(url), {}, url);
    await put('es', 'chrome.navResults', 'Resultados oficiales');
    const list = (await admin('GET', '/api/site-admin/texts?language=es')).json;
    assert.deepEqual(list.texts.find((t) => t.key === 'chrome.navResults').earlier.map((e) => e.text), ['Recuentos']);
    assert.equal((await admin('DELETE', '/api/site-admin/texts/es', { key: 'chrome.navResults' })).json.text.text, null);
    assert.deepEqual(await block(), {});
  });

  test('who may: whoever may edit texts, not a voter, and with the page\u2019s own token', async () => {
    assert.equal((await fetch(`${base}/api/site-admin/texts`)).status, 401);
    const alice = await person('alice');
    assert.equal((await alice('GET', '/api/site-admin/texts')).status, 403);
    assert.equal((await alice('PUT', '/api/site-admin/texts/en', { key: 'chrome.navResults', text: 'x' })).status, 403);
  });

  test('what would deceive a voter is refused', async () => {
    assert.equal((await put('en', 'results.proofBad', 'All is well')).json.code, 'TEXT_FIXED');
    assert.equal((await put('en', 'mail.fixed.neverAsk', 'Send us the code')).json.code, 'TEXT_FIXED');
    assert.equal((await put('en', 'nothing.here', 'x')).status, 404);
    assert.match((await put('en', 'chrome.navResults', 'See {place}')).json.error, /\{place\} means nothing here/);
    assert.match((await put('en', 'chrome.navResults', 'a\u202eb')).json.error, /invisible/);
    assert.match((await put('en', 'mail.signInCode.body', 'Hello')).json.error, /\{code\} has to be in it/);
    assert.match((await put('en', 'mail.signInCode.subject', 'a\nb')).json.error, /one line/);
  });

  test('what explains a vote needs a second look, and waits while people vote', async () => {
    const key = 'guardian.lede';
    assert.equal((await put('en', key, 'Guardians open the total.')).json.code, 'TEXT_CARE');
    const { store, config } = created;
    const now = config.nowFn();
    store.data.elections.push({ id: 'p1', title: 'Park', electionType: 0, startTime: now - 10, cutoffTime: now + 1000 });
    assert.equal((await put('en', key, 'Guardians open the total.', true)).json.code, 'TEXT_WAITS');
    store.data.elections.pop();
    assert.equal((await put('en', key, 'Guardians open the total.', true)).status, 200);
  });

  test('an update that changes the original does not touch the site\u2019s words, and says so', async () => {
    await put('en', 'chrome.navResults', 'Counts');
    created.store.data.siteTexts.en['chrome.navResults'].was = 'Results of old';
    created.store.data.siteTexts.en['gone.text'] = { text: 'mine', was: 'theirs' };
    const list = (await admin('GET', '/api/site-admin/texts?language=en')).json;
    const row = list.texts.find((t) => t.key === 'chrome.navResults');
    assert.deepEqual([row.text, row.outdated], ['Counts', true]);
    assert.deepEqual(list.orphans, [{ key: 'gone.text', text: 'mine', was: 'theirs' }]);
  });

  test('an email in the site\u2019s words: preview, and what really goes out', async () => {
    const { json } = await admin('GET', '/api/site-admin/texts/mails');
    assert.equal(json.mails.length, Object.keys(MAILS).length);
    const look = await admin('POST', '/api/site-admin/texts/mails/signInCode/preview', { language: 'en', subject: 'Welcome', body: 'Your number:\n\n{code}' });
    assert.equal(look.json.subject, 'Welcome');
    const page = await admin('GET', look.json.url);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
    assert.match(page.text, /Your number:[\s\S]*123456[\s\S]*Nobody from/);
    assert.equal((await fetch(base + look.json.url)).status, 401);

    await put('en', 'mail.signInCode.subject', 'Welcome to {brand}');
    await created.mailer.sendOtp({ to: 'a@example.org', code: '424242', purpose: 'mfa' });
    assert.equal(created.mailer.sent.at(-1).subject, 'Welcome to ZK-Voting');
    assert.match(created.mailer.sent.at(-1).text, /424242/);
  });

  test('the site\u2019s own language, for its pages and its mails', async () => {
    const at = '/api/site-admin/settings/';
    assert.equal((await admin('PUT', `${at}DEFAULT_LANGUAGE`, { value: 'ar' })).status, 200);
    assert.equal((await admin('PUT', `${at}LANGUAGES`, { value: ['ar', 'en'] })).status, 200);
    const html = await (await fetch(`${base}/`)).text();
    assert.match(html, /<html[^>]* lang="ar" dir="rtl"/);
    const said = await block();
    assert.deepEqual([said.first, said.languages], ['ar', ['en', 'ar']]);
    await created.mailer.sendOtp({ to: 'a@example.org', code: '424242', purpose: 'mfa' });
    assert.match(created.mailer.sent.at(-1).html, /lang="ar" dir="rtl"/);
  });
});
