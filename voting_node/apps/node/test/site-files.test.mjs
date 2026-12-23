// NOT FOR PROFIT — civic public good, not a commercial product.
// Pictures and fonts that somebody uploads: what is taken, what is refused, and where they appear.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import zlib from 'node:zlib';

import { createFiles, kindOf, LIMITS, sizeOf, withoutTags } from '../src/files.mjs';
import { createApp } from '../src/server.mjs';

/** A real PNG of one colour; `seed` makes each another file. */
function png(width, height, seed = 0) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * Math.min(height, 64), seed);
  for (let y = 0; y < Math.min(height, 64); y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const segment = (marker, data) => {
  const out = Buffer.alloc(4 + data.length);
  out.set([0xff, marker], 0);
  out.writeUInt16BE(2 + data.length, 2);
  data.copy(out, 4);
  return out;
};
const jpeg = (...extra) => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0')), ...extra, segment(0xc0, Buffer.from([8, 0, 40, 0, 60, 1, 1, 0x11, 0])), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9])]);
const font = Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(200, 7)]);

describe('what a file is', () => {
  test('its bytes say it, not its name', () => {
    assert.equal(kindOf(png(1, 1)), 'png');
    assert.equal(kindOf(jpeg()), 'jpg');
    assert.equal(kindOf(font), 'woff2');
    for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'GIF89a......', '<!doctype html><script>', 'MZ', '']) assert.equal(kindOf(Buffer.from(bad)), null, bad);
  });
  test('its size, without unpacking it', () => {
    assert.deepEqual(sizeOf('png', png(300, 20)), [300, 20]);
    assert.deepEqual(sizeOf('jpg', jpeg(segment(0xe1, Buffer.alloc(100)))), [60, 40]);
    assert.equal(sizeOf('png', png(300, 20).subarray(0, 20)), null);
  });
  test('a photo loses what the camera wrote into it, and nothing else', () => {
    const icc = segment(0xe2, Buffer.from('ICC_PROFILE\0'));
    const photo = jpeg(segment(0xe1, Buffer.from('Exif\0\0GPS 52.5200 13.4050')), icc, segment(0xfe, Buffer.from('by Jane')));
    const clean = withoutTags(photo);
    assert.equal(clean.includes('GPS') || clean.includes('Jane'), false);
    assert.deepEqual(clean, jpeg(icc));
  });
});

describe('in the site', () => {
  let dir;
  let created;
  let server;
  let base;
  let admin;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-files-'));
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
      const raw = Buffer.isBuffer(body);
      const answer = await fetch(base + url, { method, headers: { cookie, 'content-type': raw ? 'application/octet-stream' : 'application/json', 'x-csrf-token': csrfToken }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) });
      return { status: answer.status, json: await answer.json() };
    };
  };
  const upload = (bytes, name = 'x') => admin('POST', `/api/site-admin/files?name=${encodeURIComponent(name)}`, bytes);

  test('an upload has an address for good, and nothing at it can run', async () => {
    const bytes = png(120, 40, 1);
    const { status, json } = await upload(bytes, '../../Our <logo>.png');
    assert.equal(status, 201, json.error);
    assert.equal(json.file.sha, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(json.file.name, '....Our logo.png');
    assert.deepEqual([json.file.width, json.file.height, json.file.by], [120, 40, 'admin']);
    const res = await fetch(base + json.file.url);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.match(res.headers.get('cache-control'), /immutable/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'; sandbox/);
    assert.equal((await fetch(`${base}/files/${json.file.sha}.html`)).status, 404);
    assert.equal((await fetch(`${base}/files/..%2f..%2fzk-voting.json`)).status, 404);
    // The same again is the same file.
    assert.equal((await upload(bytes)).json.file.at, json.file.at);
    assert.deepEqual(await readdir(path.join(dir, 'files')), [json.file.sha]);
  });

  test('who may, and what is refused', async () => {
    const alice = await person('alice');
    assert.equal((await alice('POST', '/api/site-admin/files', png(1, 1, 9))).status, 403);
    assert.equal((await fetch(`${base}/api/site-admin/files`, { method: 'POST', body: png(1, 1, 9) })).status, 401);
    assert.match((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).json.error, /PNG, JPEG, WebP/);
    assert.match((await upload(Buffer.from('%PDF-1.7'))).json.error, /A picture/);
    assert.match((await upload(png(LIMITS.side + 1, 10))).json.error, /at most 4096 by 4096/);
    assert.equal((await upload(Buffer.concat([png(10, 10), Buffer.alloc(LIMITS.picture)]))).status, 400);
    assert.equal((await upload(Buffer.concat([png(10, 10), Buffer.alloc(3 * LIMITS.picture)]))).status, 413);
  });

  test('icon, picture for links and fonts are on every page as soon as they are saved', async () => {
    const icons = {};
    for (const n of [32, 180, 192, 512]) icons[n] = (await upload(png(n, n, 3))).json.file.sha;
    const share = (await upload(png(1200, 630, 4))).json.file.sha;
    const own = (await upload(font, 'Town Sans.woff2')).json.file.sha;
    const { layout } = (await (await fetch(`${base}/api/layout`)).json());
    assert.ok(layout);
    const saved = (await admin('GET', '/api/site-admin/layout')).json.saved;
    const put = await admin('PUT', '/api/site-admin/layout', { layout: { ...saved, assets: { icons, share, fonts: { text: own } }, theme: { light: { canvas: '#fffbe8' }, dark: {} } } });
    assert.equal(put.status, 200, put.json.error);

    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes(`<link rel="apple-touch-icon" href="/files/${icons[180]}.png"`));
    assert.equal(html.match(/rel="icon"/g).length, 2);
    assert.ok(html.includes(`<meta property="og:image" content="https://vote.example.org/files/${share}.png"/>`));
    const manifest = await (await fetch(`${base}/site.webmanifest`)).json();
    assert.ok(manifest.icons.every((i) => i.src.startsWith('/files/')));
    assert.equal(manifest.background_color, '#fffbe8');
    const css = await (await fetch(base + /href="(\/api\/layout\/theme-[0-9a-f]+\.css[^"]*)"/.exec(html)[1])).text();
    assert.ok(css.includes(`url(data:font/woff2;base64,${font.toString('base64')})`), 'in the stylesheet itself: no request can tell an answer');
    assert.match(css, /--font-sans: "site-text"/);
    // Without the site's own look, when something is wrong with it.
    assert.doesNotMatch(await (await fetch(`${base}/?safe_mode=1`)).text(), /theme-[0-9a-f]+\.css/);

    const used = await admin('DELETE', `/api/site-admin/files/${share}`);
    assert.equal(used.status, 409);
    assert.match(used.json.error, /in use: the look of the site/);
    // What the request leaves out stays.
    await admin('PUT', '/api/site-admin/layout', { layout: { ...saved, assets: undefined } });
    assert.equal(created.layoutService.saved().assets.share, share);
    await admin('PUT', '/api/site-admin/layout', { layout: { ...saved, assets: { icons: {}, share: '', fonts: {} } } });
    assert.equal((await admin('DELETE', `/api/site-admin/files/${share}`)).status, 200);
    assert.equal((await fetch(`${base}/files/${share}.png`)).status, 404);
    assert.equal((await admin('PUT', '/api/site-admin/layout', { layout: { ...saved, assets: { share } } })).status, 400, 'a file that is gone');
    assert.equal((await admin('PUT', '/api/site-admin/layout', { layout: { ...saved, assets: { icons: { 32: icons[32] } } } })).status, 400, 'an icon in one size only');
  });

  test('there is an end to it', async () => {
    const store = { data: { files: Object.fromEntries(Array.from({ length: LIMITS.count }, (_, i) => [String(i), { bytes: 1, kind: 'picture', at: '' }])) }, persist: async () => {} };
    await assert.rejects(createFiles({ store, config: { dataDir: dir } }).add(png(5, 5, 8)), /no room/);
  });
});
