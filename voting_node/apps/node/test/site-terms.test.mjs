// NOT FOR PROFIT — civic public good, not a commercial product.
// A site's own Terms of Use: from the template to a version that counts, and what becomes of what
// people have agreed to before.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { fontHas } from '../src/pdf.mjs';
import { createApp } from '../src/server.mjs';
import { getTermsDocument } from '../src/terms.mjs';
import { blanksIn } from '../src/termsVersions.mjs';
import { blankLabel } from '../public/site-terms.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const OWN = '# Terms of the town\n\n## 1. Who we are\n\nThe town of Springfield runs this site. Write to clerk@springfield.example.\n\n- You may vote once.\n- We keep your registration for one year.\n';

test('gaps are found, links and notes in brackets are not', () => {
  assert.deepEqual(blanksIn('We are [OPERATOR LEGAL NAME], a [ENTITY TYPE, e.g. municipality]. See [Our page](https://x) and [1]. [OPERATOR LEGAL NAME]'), ['[OPERATOR LEGAL NAME]', '[ENTITY TYPE, e.g. municipality]']);
  assert.ok(blanksIn(getTermsDocument().markdown).length > 15);
  assert.equal(blankLabel('[OPERATOR LEGAL NAME]'), 'Operator legal name');
  assert.equal(blankLabel('[ENTITY TYPE, e.g. municipality]'), 'Entity type, e.g. municipality');
  assert.equal(fontHas('Señor Müller – “ok”'), true);
  assert.equal(fontHas('条款'), false);
  assert.equal(fontHas('Điều khoản'), false, 'a legal text must not lose its accents');
});

describe('in the site', () => {
  let dir;
  let created;
  let server;
  let base;
  let admin;
  let alice;
  const start = async () => {
    created = await createApp({ dataDir: dir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0, publicBaseUrl: 'https://vote.example.org' });
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    created.writer?.release();
  };
  const person = async (handle) => {
    const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle }) });
    const cookie = res.headers.getSetCookie()[0].split(';')[0];
    const { csrfToken } = await (await fetch(`${base}/api/site-admin/me`, { headers: { cookie } })).json();
    return async (method, url, body) => {
      const answer = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: body === undefined ? undefined : JSON.stringify(body) });
      const bytes = Buffer.from(await answer.arrayBuffer());
      return { status: answer.status, headers: answer.headers, bytes, json: (() => { try { return JSON.parse(bytes); } catch { return null; } })() };
    };
  };
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-terms-'));
    await start();
    admin = await person('admin');
    alice = await person('alice');
  });
  after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const publish = (more) => admin('POST', '/api/site-admin/terms/publish', { title: 'Terms of the town', markdown: OWN, ...more });

  test('a new site has the template, and it cannot be published with its gaps', async () => {
    const { json } = await admin('GET', '/api/site-admin/terms');
    assert.equal(json.template, true);
    assert.doesNotMatch(json.draft.markdown, /PLACEHOLDER TEMPLATE/);
    assert.ok(json.blanks.includes('[OPERATOR LEGAL NAME]'));
    const refused = await publish({ markdown: json.draft.markdown });
    assert.equal(refused.json.code, 'TERMS_BLANKS');
    assert.match(refused.json.error, /Still to fill in: \[/);
    assert.equal((await alice('GET', '/api/site-admin/terms')).status, 403);
    assert.equal((await fetch(`${base}/api/site-admin/terms`)).status, 401);
    const { todo } = (await admin('GET', '/api/site-admin/overview')).json;
    assert.equal(todo.find((t) => t.id === 'terms').ok, false);
  });

  test('its own text counts everywhere, and people are asked for it', async () => {
    assert.equal((await alice('POST', '/api/terms/accept', { acceptedTerms: true })).status, 200);
    assert.equal((await alice('GET', '/api/terms')).json.accepted, true);
    const template = getTermsDocument();

    await admin('PUT', '/api/site-admin/terms/draft', { title: 'Terms of the town', markdown: OWN });
    assert.equal((await admin('GET', '/api/terms')).json.version, template.version, 'a draft changes nothing');
    const look = await admin('POST', '/api/site-admin/terms/look', { title: 'x', markdown: OWN });
    assert.deepEqual([look.json.blanks, look.json.printable], [[], true]);

    const done = await publish({ changes: 'Our own text.', askAgain: false });
    assert.equal(done.status, 200, done.json.error);
    assert.equal(done.json.published, String(Number(template.version) + 1));
    assert.equal(done.json.template, false);
    const now = (await alice('GET', '/api/terms')).json;
    assert.deepEqual([now.title, now.accepted], ['Terms of the town', false], 'the first own text is always asked for');
    const pdf = await (await fetch(`${base}/terms.pdf`)).arrayBuffer();
    assert.equal(sha(Buffer.from(pdf)), now.pdfSha256);

    assert.equal((await alice('POST', '/api/terms/accept', { acceptedTerms: true, plainTextSha256: 'f'.repeat(64) })).json.code, 'TERMS_CHANGED');
    assert.equal((await alice('POST', '/api/terms/accept', { acceptedTerms: true, plainTextSha256: now.plainTextSha256 })).status, 200);
    assert.equal((await alice('GET', '/api/terms')).json.accepted, true);
  });

  test('a correction does not ask again; a real change does; every version stays', async () => {
    assert.match((await publish()).json.error, /Nothing has changed/);
    await publish({ markdown: OWN.replace('one year', 'a year'), askAgain: false });
    assert.equal((await alice('GET', '/api/terms')).json.accepted, true);
    await publish({ markdown: OWN.replace('one year', 'two years'), changes: 'We keep registrations for two years.', askAgain: true });
    assert.equal((await alice('GET', '/api/terms')).json.accepted, false);

    const { versions } = await (await fetch(`${base}/api/terms/versions`)).json();
    assert.deepEqual(versions.map((v) => v.askAgain), [true, false, true]);
    assert.equal(JSON.stringify(versions).includes('publishedBy'), false);
    const old = versions.at(-1);
    const page = await (await fetch(`${base}/api/terms/versions/${old.version}`)).json();
    assert.ok(page.blocks.some((b) => b.items?.includes('We keep your registration for one year.')));
    const file = Buffer.from(await (await fetch(`${base}/api/terms/versions/${old.version}.file`)).arrayBuffer());
    assert.equal(sha(file), old.pdfSha256);
    assert.equal((await fetch(`${base}/api/terms/versions/99`)).status, 404);
  });

  test('after a restart the same bytes count, not newly made ones', async () => {
    const { pdfSha256 } = (await admin('GET', '/api/terms')).json;
    await stop();
    await start();
    admin = await person('admin');
    alice = await person('alice');
    assert.equal((await admin('GET', '/api/terms')).json.pdfSha256, pdfSha256);
    assert.equal(sha(Buffer.from(await (await fetch(`${base}/terms.pdf`)).arrayBuffer())), pdfSha256);
  });

  test('in a script that the PDF font does not have, people get the text itself', async () => {
    const markdown = '# 使用条款\n\n## 1. 我们是谁\n\n本网站由春田镇运营。如有疑问，请写信给我们。我们只保存您的登记信息一年，之后会将其删除。每位选民只能投一票，任何人都不得询问您如何投票。\n';
    const done = await publish({ title: '使用条款', markdown });
    assert.equal(done.status, 200, done.json.error);
    const res = await fetch(`${base}/terms.pdf`);
    assert.match(res.headers.get('content-type'), /text\/plain/);
    assert.equal(Buffer.from(await res.arrayBuffer()).toString('utf8'), markdown);
    const user = created.store.getUserByHandle('alice');
    await created.terms.accept({ user, email: 'alice@example.org', source: 'test' });
    const mail = created.mailer.sent.findLast((m) => m.meta.purpose === 'terms-pdf');
    assert.match(mail.attachments[0].filename, /\.txt$/);
    assert.equal(mail.attachments[0].content.toString('utf8'), markdown);
  });
});
