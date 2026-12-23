// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin → Backup: the encrypted archive format, who may download it, and restoring it.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { after, before, describe, test } from 'node:test';

import pg from 'pg';

import { createApp } from '../src/server.mjs';
import { closePools, migrate } from '../src/db.mjs';
import { createDecryptStream, createEncryptStream } from '../src/backup/crypto.mjs';
import { backupEntries } from '../src/backup/collect.mjs';
import { readTar, tarStream } from '../src/backup/tar.mjs';
import { extractBackup, restoreBackup, restoreDatabase, safeEntryName } from '../src/backup/restore.mjs';
import { main as restoreScript } from '../scripts/restore-backup.mjs';

const pgMode = Boolean(process.env.TEST_DATABASE_URL);
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const PASS = 'correct horse battery staple';

async function encrypt(data, opts = {}) {
  return buffer(Readable.from([data]).pipe(createEncryptStream(PASS, { kdf: FAST, ...opts })));
}
async function decrypt(data, passphrase = PASS) {
  return buffer(Readable.from([data]).pipe(createDecryptStream(passphrase)));
}

describe('backup encryption', () => {
  test('round trip, across many chunks and for empty input', async () => {
    const big = randomBytes(300_000);
    const enc = await encrypt(big, { chunkSize: 4096 });
    assert.ok(!enc.includes(big.subarray(0, 64)), 'no plaintext in the file');
    assert.deepEqual(await decrypt(enc), big);
    assert.deepEqual(await decrypt(await encrypt(Buffer.alloc(0))), Buffer.alloc(0));
  });

  test('a wrong passphrase, a changed byte, a cut or an appended tail is refused', async () => {
    const enc = await encrypt(randomBytes(10_000), { chunkSize: 1024 });
    await assert.rejects(decrypt(enc, 'another long passphrase'), { code: 'BAD_PASSPHRASE' });
    const flipped = Buffer.from(enc);
    flipped[enc.length - 40] ^= 1;
    await assert.rejects(decrypt(flipped), { code: 'DAMAGED' });
    // Cut at a record boundary: every remaining record still authenticates.
    const headerEnd = 12 + enc.readUInt32BE(8);
    const recordSize = 5 + 1024 + 16;
    await assert.rejects(decrypt(enc.subarray(0, headerEnd + 3 * recordSize)), { code: 'TRUNCATED' });
    await assert.rejects(decrypt(Buffer.concat([enc, Buffer.from('x')])), { code: 'DAMAGED' });
    await assert.rejects(decrypt(Buffer.from('not a backup at all')), { code: 'NOT_A_BACKUP' });
  });

  test('weak passphrases are refused, and the header cannot ask for an unbounded KDF', async () => {
    assert.throws(() => createEncryptStream('short'), { code: 'WEAK_PASSPHRASE' });
    const enc = await encrypt(Buffer.from('x'));
    const len = enc.readUInt32BE(8);
    const header = JSON.parse(enc.subarray(12, 12 + len).toString());
    header.kdf.N = 2 ** 30;
    const h = Buffer.from(JSON.stringify(header));
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(h.length);
    await assert.rejects(decrypt(Buffer.concat([enc.subarray(0, 8), lenBuf, h, enc.subarray(12 + len)])), { code: 'BAD_HEADER' });
  });

  test('tar round trip, with long names', async () => {
    const files = [
      { name: 'manifest.json', size: 2, body: Buffer.from('{}') },
      { name: `node-data/${'deep/'.repeat(30)}file.bin`, size: 1000, body: randomBytes(1000) },
      { name: 'node-data/empty', size: 0, body: Buffer.alloc(0) },
    ];
    const tar = await buffer(Readable.from(tarStream(files)));
    const seen = [];
    await readTar(Readable.from([tar]), ({ name }) => {
      const chunks = [];
      return { write: (b) => chunks.push(b), end: () => seen.push({ name, body: Buffer.concat(chunks) }) };
    });
    assert.deepEqual(seen.map((s) => s.name), files.map((f) => f.name));
    assert.deepEqual(seen[1].body, files[1].body);
  });

  test('entry names cannot escape the restore directory', () => {
    for (const bad of ['../x', 'node-data/../../etc/passwd', '/etc/passwd', 'install/a/b', 'database/users.jsonl', 'other/file', 'node-data/']) {
      assert.equal(safeEntryName(bad), false, bad);
    }
    for (const good of ['manifest.json', 'node-data/ceremonies/1/final.zkey', 'install/voting.json', 'database/zkv_rows.jsonl']) {
      assert.equal(safeEntryName(good), true, good);
    }
  });
});

// ------------------------------------------------------------------- HTTP

let tmp;
let base;
let server;
let dataDir;
let installDir;

function cookieJar() {
  const jar = { cookies: {}, csrf: null };
  jar.header = () => Object.entries(jar.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  return jar;
}

async function api(method, url, { jar, body, csrf = true } = {}) {
  const headers = {};
  if (jar) headers.cookie = jar.header();
  if (jar?.csrf && csrf && method !== 'GET') headers['x-csrf-token'] = jar.csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    if (jar && i > 0) jar.cookies[pair.slice(0, i)] = pair.slice(i + 1);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, bytes, json };
}

async function login(handle, role) {
  const jar = cookieJar();
  const r = await api('POST', '/api/auth/dev-login', { jar, body: role ? { handle, role } : { handle } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  jar.csrf = (await api('GET', '/api/site-admin/me', { jar })).json.csrfToken;
  return jar;
}

describe('site admin backup over HTTP', () => {
  let superJar;
  let adminJar;
  let voterJar;
  let store;
  const zkey = randomBytes(150_000);

  before(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-backup-'));
    dataDir = path.join(tmp, 'data');
    installDir = path.join(tmp, 'install');
    await mkdir(path.join(dataDir, 'ceremonies', 'e1'), { recursive: true });
    await writeFile(path.join(dataDir, 'ceremonies', 'e1', 'final.zkey'), zkey);
    await mkdir(path.join(dataDir, 'leases'), { recursive: true });
    await writeFile(path.join(dataDir, 'leases', 'other.epoch'), '7\n');
    await writeFile(path.join(dataDir, 'half-written.tmp'), 'x');
    await mkdir(installDir, { recursive: true });
    await writeFile(path.join(installDir, 'voting.json'), '{"version":1,"mode":"polls"}\n');
    await writeFile(path.join(installDir, 'operator.key'), `0x${'11'.repeat(32)}\n`, { mode: 0o600 });
    await writeFile(path.join(installDir, 'l2-ballot-token'), 'secret-token\n', { mode: 0o600 });
    const created = await createApp({ dataDir, installDir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0 });
    store = created.store;
    server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
    superJar = await login('admin');
    adminJar = await login('pat', 'platform_admin');
    voterJar = await login('val', 'voter');
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  });

  test('only a super admin may export, with CSRF', async () => {
    assert.equal((await api('GET', '/api/site-admin/backup')).status, 401);
    assert.equal((await api('POST', '/api/site-admin/backup', { body: { passphrase: PASS } })).status, 401);
    for (const jar of [voterJar, adminJar]) {
      const r = await api('POST', '/api/site-admin/backup', { jar, body: { passphrase: PASS } });
      assert.equal(r.status, 403);
      assert.equal(r.json.code, 'CAPABILITY');
    }
    const noCsrf = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS }, csrf: false });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json.code, 'CSRF');
    const info = await api('GET', '/api/site-admin/backup', { jar: superJar });
    assert.equal(info.status, 200);
    assert.equal(info.json.backend, pgMode ? 'postgres' : 'json');
    assert.deepEqual(info.json.installKeys.sort(), ['l2-ballot-token', 'operator.key']);
    const weak = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: 'short' } });
    assert.equal(weak.json.code, 'WEAK_PASSPHRASE');
    const unacked = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS, includeKeys: true } });
    assert.equal(unacked.json.code, 'KEYS_NOT_ACKNOWLEDGED');
  });

  test('a backup downloads encrypted, restores, and leaves the keys out unless asked', async () => {
    const r = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="zk-voting-backup-\d{8}-\d{6}\.zkvbackup"$/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.ok(!r.bytes.includes(Buffer.from('ceremonies')), 'names are encrypted too');
    const file = path.join(tmp, 'b1.zkvbackup');
    await writeFile(file, r.bytes);

    // Nothing was written next to the app's files.
    assert.deepEqual((await readdir(dataDir)).filter((f) => /backup/i.test(f)), []);

    const target = path.join(tmp, 'restore1');
    const result = await restoreBackup(file, PASS, { dataDir: path.join(target, 'data'), installDir: path.join(target, 'install') });
    assert.equal(result.manifest.backend, pgMode ? 'postgres' : 'json');
    assert.equal(result.manifest.includesInstallKeys, false);
    assert.deepEqual(result.manifest.installKeysWithheld.sort(), ['l2-ballot-token', 'operator.key']);
    assert.deepEqual(await readFile(path.join(target, 'data', 'ceremonies', 'e1', 'final.zkey')), zkey);
    if (pgMode) {
      // The database section is skipped here (no DATABASE_URL given); check the dump itself.
      const x = await extractBackup(file, PASS, { into: path.join(tmp, 'x1') });
      assert.ok(x.entries.some((e) => e.name === 'database/zkv_rows.jsonl'));
      const rows = await readFile(path.join(tmp, 'x1', 'database', 'zkv_rows.jsonl'), 'utf8');
      assert.match(rows, /"handle": ?"admin"/);
      assert.match(rows, /backup\.export/, 'the export is in the audit log, and in the backup');
      assert.ok(result.skipped.some((s) => s.startsWith('database')));
    } else {
      const restoredStore = JSON.parse(await readFile(path.join(target, 'data', 'zk-voting.json'), 'utf8'));
      assert.ok(restoredStore.users.some((u) => u.handle === 'admin'));
      assert.ok(restoredStore.siteAudit.some((e) => e.reason === 'backup.export'), 'the export is in the audit log, and in the backup');
    }
    await assert.rejects(stat(path.join(target, 'data', 'leases')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(target, 'data', 'half-written.tmp')), { code: 'ENOENT' });
    assert.deepEqual(await readdir(path.join(target, 'install')), ['voting.json']);

    // A second restore over the same files is refused without --force.
    await assert.rejects(restoreBackup(file, PASS, { dataDir: path.join(target, 'data') }), { code: 'NOT_EMPTY' });
    await assert.rejects(extractBackup(file, 'the wrong passphrase!!'), { code: 'BAD_PASSPHRASE' });

    const withKeys = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS, includeKeys: true, acknowledgeKeys: true } });
    assert.equal(withKeys.status, 200);
    const file2 = path.join(tmp, 'b2.zkvbackup');
    await writeFile(file2, withKeys.bytes);
    const target2 = path.join(tmp, 'restore2');
    await restoreBackup(file2, PASS, { dataDir: path.join(target2, 'data'), installDir: path.join(target2, 'install') });
    assert.equal(await readFile(path.join(target2, 'install', 'l2-ballot-token'), 'utf8'), 'secret-token\n');
    assert.equal((await stat(path.join(target2, 'install', 'operator.key'))).mode & 0o777, 0o600);

    const audit = store.data.siteAudit.filter((e) => e.scope === 'backup');
    assert.deepEqual(audit.map((e) => [e.reason, e.after.includeKeys]), [['backup.export', false], ['backup.export', true]]);
    assert.ok(!JSON.stringify(audit).includes(PASS), 'the passphrase is never logged');
  });

  test('exports are rate limited and the refusal is audited', async () => {
    // Two exports above; the third is allowed, the fourth is not.
    assert.equal((await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS } })).status, 200);
    const r = await api('POST', '/api/site-admin/backup', { jar: superJar, body: { passphrase: PASS } });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal(store.data.siteAudit.at(-1).reason, 'backup.export_limited');
  });
});

// --------------------------------------------------------------- Postgres

const pgUrl = process.env.TEST_DATABASE_URL || '';

describe('backup of the Postgres store', { skip: pgUrl ? false : 'TEST_DATABASE_URL unset' }, () => {
  test('the logical dump restores row for row into an empty database', async () => {
    const config = { databaseUrl: pgUrl };
    const admin = new pg.Client({ connectionString: pgUrl });
    await admin.connect();
    const drop = async () => {
      const { rows } = await admin.query("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'zkv\\_%'");
      for (const r of rows) await admin.query(`DROP TABLE "${r.tablename}" CASCADE`);
    };
    const snapshot = async () => (await admin.query("SELECT ns, collection, key, pos, doc, is_deleted FROM zkv_rows ORDER BY ns, collection, key")).rows;
    try {
      await drop();
      await closePools(); // forget the migrations an earlier suite ran on this URL
      await migrate(config, { quiet: true });
      await admin.query("INSERT INTO zkv_collections (ns, name, kind) VALUES ('store', 'users', 'array')");
      await admin.query(
        "INSERT INTO zkv_rows (ns, collection, key, pos, doc) VALUES ('store', 'users', '0', 0, $1), ('store', 'users', '1', 1, $2)",
        [JSON.stringify({ handle: 'a', note: 'quote \' and unicode ✓' }), JSON.stringify({ handle: 'b', credentials: [] })],
      );
      // A document that is JSON's null: every site has some.
      await admin.query("INSERT INTO zkv_rows (ns, collection, key, pos, doc) VALUES ('store', 'outcomeReportTemplate', '', 0, 'null')");
      await admin.query("INSERT INTO zkv_secrets (name, value) VALUES ('receipt-pdf', 's3cret')");
      const before = await snapshot();

      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'zkv-pgbackup-'));
      await mkdir(path.join(tmpDir, 'data'));
      const summary = {};
      const tar = Readable.from(tarStream(backupEntries({ config: { ...config, dataDir: path.join(tmpDir, 'data') }, env: {}, summary })));
      const dir = path.join(tmpDir, 'x');
      await mkdir(path.join(dir, 'database'), { recursive: true });
      await readTar(tar, ({ name }) => {
        const chunks = [];
        return { write: (b) => chunks.push(b), end: () => writeFile(path.join(dir, name), Buffer.concat(chunks)) };
      });
      assert.equal(summary.tables.zkv_rows, 3);

      await assert.rejects(restoreDatabase(dir, config), { code: 'NOT_EMPTY' });
      await drop();
      await closePools();
      const restored = await restoreDatabase(dir, config);
      assert.equal(restored.rows.zkv_rows, 3);
      assert.deepEqual(await snapshot(), before);
      assert.equal((await admin.query("SELECT value FROM zkv_secrets WHERE name = 'receipt-pdf'")).rows[0].value, 's3cret');
      // --force replaces what is there.
      await admin.query("INSERT INTO zkv_rows (ns, collection, key, pos, doc) VALUES ('store', 'users', '9', 9, '{}')");
      await closePools();
      await restoreDatabase(dir, config, { force: true });
      assert.deepEqual(await snapshot(), before);
      await rm(tmpDir, { recursive: true, force: true });
    } finally {
      await admin.end();
      await closePools();
    }
  });

  test('the script puts a whole site back, from what the container knows', async () => {
    const admin = new pg.Client({ connectionString: pgUrl });
    await admin.connect();
    const drop = async () => {
      const { rows } = await admin.query("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'zkv\\_%'");
      for (const r of rows) await admin.query(`DROP TABLE "${r.tablename}" CASCADE`);
    };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-pgsite-'));
    const file = path.join(dir, 'site.zkvbackup');
    const passphrase = path.join(dir, 'passphrase');
    const open = async () => {
      const created = await createApp({ dataDir: path.join(dir, 'data'), installDir: path.join(dir, 'install'), allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0 });
      const listening = await new Promise((resolve) => {
        const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
      });
      base = `http://127.0.0.1:${listening.address().port}`;
      return { store: created.store, close: () => new Promise((resolve) => listening.close(resolve)) };
    };
    try {
      await drop();
      await closePools();
      await mkdir(path.join(dir, 'install'), { recursive: true });
      const site = await open();
      const made = await api('POST', '/api/site-admin/backup', { jar: await login('admin'), body: { passphrase: PASS } });
      assert.equal(made.status, 200);
      await writeFile(file, made.bytes);
      await writeFile(passphrase, `${PASS}\n`);
      await site.close();
      await drop();
      await closePools();
      await rm(path.join(dir, 'data'), { recursive: true, force: true });

      const at = new URL(pgUrl);
      const container = {
        DATA_DIR: path.join(dir, 'data'),
        POSTGRES_USER: decodeURIComponent(at.username),
        POSTGRES_PASSWORD: decodeURIComponent(at.password),
        POSTGRES_DB: at.pathname.slice(1),
        POSTGRES_HOST: at.hostname,
        POSTGRES_PORT: at.port || '5432',
      };
      const said = [];
      const { log, error } = console;
      console.log = (line) => said.push(line);
      console.error = () => {};
      try {
        await assert.rejects(restoreScript(['--restore', '--passphrase-file', passphrase, file], { DATA_DIR: container.DATA_DIR }), { code: 'NO_DATABASE' });
        assert.equal(await restoreScript(['--restore', '--passphrase-file', passphrase, file], container), 0);
      } finally {
        Object.assign(console, { log, error });
      }
      assert.match(said.join('\n'), /Database: .*zkv_rows \d+/);
      await closePools();
      const again = await open();
      assert.ok(again.store.data.users.some((u) => u.handle === 'admin'), 'the people are there');
      assert.ok(again.store.data.siteAudit.some((e) => e.reason === 'backup.export'));
      await again.close();
    } finally {
      await drop();
      await admin.end();
      await closePools();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
