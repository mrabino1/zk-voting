// NOT FOR PROFIT — civic public good, not a commercial product.
// Decrypt and restore a node backup (see collect.mjs). Used by scripts/restore-backup.mjs.
//
// The whole archive is decrypted and checked into a private temporary directory first, so
// a wrong passphrase or a damaged file changes nothing. Only then are the database rows
// and the files put back, and only into an empty database and over no existing file,
// unless `force` is given.

import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { MIGRATIONS, closePools, getPool, migrate } from '../db.mjs';
import { createDecryptStream } from './crypto.mjs';
import { MANIFEST_FORMAT } from './collect.mjs';
import { readTar } from './tar.mjs';

const NAME_RE = /^(manifest\.json|database\/zkv_[a-z0-9_]+\.jsonl|node-data\/[^\0]+|install\/[^/\0]+)$/;
/** Restored by migrate(), or owned by the running container: never copied back. */
const SKIP_TABLES = new Set(['zkv_schema_migrations', 'zkv_writer']);
const COLUMN_RE = /^[a-z_][a-z0-9_]*$/;

export function safeEntryName(name) {
  const n = String(name);
  if (!NAME_RE.test(n)) return false;
  const parts = n.split('/');
  return !parts.some((p) => p === '' || p === '.' || p === '..') && !path.isAbsolute(n) && !n.includes('\\');
}

/** Decrypt `file` into a new private directory. Returns `{ dir, entries }`. */
export async function extractBackup(file, passphrase, { into } = {}) {
  const dir = into || (await mkdtemp(path.join(os.tmpdir(), 'zkv-restore-')));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const entries = [];
  const decrypt = createDecryptStream(passphrase);
  const gunzip = createGunzip();
  const source = createReadStream(file).pipe(decrypt).pipe(gunzip);
  const fail = (err) => gunzip.destroy(err);
  decrypt.on('error', fail);
  try {
    await readTar(source, async ({ name, size }) => {
      if (!safeEntryName(name)) throw new Error(`unexpected entry in the backup: ${JSON.stringify(name)}`);
      const target = path.join(dir, name);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const out = createWriteStream(target, { mode: 0o600, flags: 'wx' });
      entries.push({ name, size });
      return {
        write: (buf) => (out.write(buf) ? undefined : new Promise((r) => out.once('drain', r))),
        end: () => new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve()))),
      };
    });
  } catch (err) {
    if (!into) await rm(dir, { recursive: true, force: true });
    throw err;
  }
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => 'null'));
  if (manifest?.format !== MANIFEST_FORMAT) {
    if (!into) await rm(dir, { recursive: true, force: true });
    throw new Error('the backup has no valid manifest');
  }
  return { dir, entries, manifest };
}

async function filesUnder(root, rel = '') {
  const out = [];
  let names;
  try {
    names = await readdir(path.join(root, rel));
  } catch (err) {
    if (err.code === 'ENOENT') return out;
    throw err;
  }
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name;
    if ((await stat(path.join(root, r))).isDirectory()) out.push(...(await filesUnder(root, r)));
    else out.push(r);
  }
  return out;
}

const exists = (p) => stat(p).then(() => true, () => false);

/** Existing files that a restore of `section` into `target` would replace. */
export async function fileConflicts(dir, section, target) {
  const conflicts = [];
  for (const rel of await filesUnder(path.join(dir, section))) {
    if (await exists(path.join(target, rel))) conflicts.push(path.join(target, rel));
  }
  return conflicts;
}

/** Copy one extracted section into `target` (write to a temp name, then rename). */
export async function restoreFiles(dir, section, target, { mode } = {}) {
  const restored = [];
  for (const rel of await filesUnder(path.join(dir, section))) {
    const to = path.join(target, rel);
    await mkdir(path.dirname(to), { recursive: true });
    const tmp = `${to}.restore-${process.pid}.tmp`;
    await pipeline(createReadStream(path.join(dir, section, rel)), createWriteStream(tmp, { mode: mode ?? 0o640 }));
    await rename(tmp, to);
    restored.push(rel);
  }
  return restored;
}

async function readJsonl(file) {
  const text = await readFile(file, 'utf8');
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** Highest migration the dumped database had applied. */
async function dumpSchemaVersion(dir) {
  const file = path.join(dir, 'database', 'zkv_schema_migrations.jsonl');
  if (!(await exists(file))) return 0;
  return Math.max(0, ...(await readJsonl(file)).map((r) => Number(r.version) || 0));
}

async function zkvTables(client) {
  const { rows } = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'zkv\\_%'",
  );
  return rows.map((r) => r.tablename).filter((t) => /^zkv_[a-z0-9_]+$/.test(t));
}

/**
 * Load the dumped tables into `config.databaseUrl`. The database must hold no node data,
 * unless `force`, which drops the node's tables (zkv_*) first. The schema is brought to
 * the dump's version, the rows are inserted, and the remaining migrations then run, so a
 * backup from an older release is upgraded the same way a running node would be.
 */
export async function restoreDatabase(dir, config, { force = false } = {}) {
  const dumpVersion = await dumpSchemaVersion(dir);
  const latest = Math.max(0, ...MIGRATIONS.map((m) => m.version));
  if (dumpVersion > latest) {
    throw new Error(`the backup is from a newer release (schema ${dumpVersion}; this release knows ${latest}); restore it with that release`);
  }
  const pool = getPool(config);
  const client = await pool.connect();
  const counts = {};
  try {
    const tables = await zkvTables(client);
    if (tables.includes('zkv_rows')) {
      const { rows } = await client.query('SELECT count(*)::int AS n FROM zkv_rows');
      if (rows[0].n > 0 && !force) {
        throw Object.assign(new Error('the database already holds node data; restore into an empty database, or pass --force to replace it'), {
          code: 'NOT_EMPTY',
        });
      }
    }
    await client.query('BEGIN');
    if (force) for (const t of tables) await client.query(`DROP TABLE IF EXISTS "${t}" CASCADE`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS zkv_schema_migrations (
        version     integer     PRIMARY KEY,
        name        text        NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows: done } = await client.query('SELECT version FROM zkv_schema_migrations');
    const applied = new Set(done.map((r) => Number(r.version)));
    for (const m of MIGRATIONS) {
      if (m.version > dumpVersion || applied.has(m.version)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO zkv_schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
    }
    const files = (await readdir(path.join(dir, 'database')).catch(() => [])).filter((f) => f.endsWith('.jsonl')).sort();
    const present = new Set(await zkvTables(client));
    for (const f of files) {
      const table = f.slice(0, -'.jsonl'.length);
      if (SKIP_TABLES.has(table)) continue;
      if (!present.has(table)) throw new Error(`the backup has table ${table}, which this schema does not`);
      const rows = await readJsonl(path.join(dir, 'database', f));
      counts[table] = rows.length;
      if (!rows.length) continue;
      const columns = Object.keys(rows[0]);
      if (!columns.every((c) => COLUMN_RE.test(c))) throw new Error(`unexpected column in ${table}`);
      const list = columns.map((c) => `"${c}"`).join(', ');
      // A document can be JSON's null. json_populate_recordset makes SQL's NULL of that, which
      // is no document, and which the table refuses.
      const { rows: documents } = await client.query(
        `SELECT column_name AS name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1 AND data_type = 'jsonb' AND is_nullable = 'NO'`,
        [table],
      );
      const never = new Set(documents.map((d) => d.name));
      const values = columns.map((c) => (never.has(c) ? `COALESCE("${c}", 'null'::jsonb)` : `"${c}"`)).join(', ');
      if (force) await client.query(`DELETE FROM "${table}"`);
      for (let i = 0; i < rows.length; i += 500) {
        await client.query(`INSERT INTO "${table}" (${list}) SELECT ${values} FROM json_populate_recordset(NULL::"${table}", $1::json)`, [
          JSON.stringify(rows.slice(i, i + 500)),
        ]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await migrate(config, { quiet: true });
  return { schemaVersion: dumpVersion, rows: counts };
}

/**
 * Restore a backup file. `targets`: `{ databaseUrl, dataDir, installDir }`; a section is
 * skipped when its target is not given; a database only with `filesOnly`. Refuses before
 * changing anything when a target already holds data, unless `force`.
 */
export async function restoreBackup(file, passphrase, { databaseUrl, dataDir, installDir, force = false, filesOnly = true, log = () => {} } = {}) {
  const { dir, manifest } = await extractBackup(file, passphrase);
  const result = { manifest, database: null, nodeData: [], install: [], skipped: [] };
  try {
    const hasDb = await exists(path.join(dir, 'database'));
    const hasInstall = await exists(path.join(dir, 'install'));
    if (hasDb && !databaseUrl && !filesOnly) {
      throw Object.assign(new Error('this backup has a database, and there is no DATABASE_URL to put it into. Name one, or restore the rest with --files-only'), { code: 'NO_DATABASE' });
    }
    if (hasDb && !databaseUrl) result.skipped.push('database (set DATABASE_URL to restore it)');
    if (hasInstall && !installDir) result.skipped.push('install volume files (set INSTALL_DIR to restore them)');
    if (!dataDir) result.skipped.push('node-data files (set DATA_DIR to restore them)');
    if (!force) {
      const conflicts = [
        ...(dataDir ? await fileConflicts(dir, 'node-data', dataDir) : []),
        ...(installDir && hasInstall ? await fileConflicts(dir, 'install', installDir) : []),
      ];
      if (conflicts.length) {
        throw Object.assign(
          new Error(`${conflicts.length} file(s) already exist, for example ${conflicts[0]}; restore into empty volumes, or pass --force to replace them`),
          { code: 'NOT_EMPTY' },
        );
      }
    }
    if (hasDb && databaseUrl) {
      log('restoring the database…');
      result.database = await restoreDatabase(dir, { databaseUrl }, { force });
    }
    if (dataDir) {
      log('restoring node-data files…');
      result.nodeData = await restoreFiles(dir, 'node-data', dataDir);
    }
    if (installDir && hasInstall) {
      log('restoring install volume files…');
      result.install = await restoreFiles(dir, 'install', installDir, { mode: 0o600 });
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (databaseUrl) await closePools();
  }
}
