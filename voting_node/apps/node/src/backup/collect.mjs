// NOT FOR PROFIT — civic public good, not a commercial product.
// What goes into a node backup, and the encrypted stream that carries it.
//
//   manifest.json                what is inside and where it came from
//   database/<table>.jsonl       a logical dump of the node's Postgres tables (zkv_*), one
//                                row_to_json row per line, read in one REPEATABLE READ snapshot
//   node-data/…                  the files in DATA_DIR (ceremony artifacts, plugin uploads,
//                                and the JSON store when there is no Postgres); the writer
//                                lease and temporary files are left out
//   install/voting.json          the voting mode chosen on /setup (no secrets)
//   install/…                    the install volume's keys (node.key, operator.key, the L2
//                                ballot token), ONLY when the admin asks for them
//
// Nothing is written to disk: the archive is built, gzipped and encrypted as it streams.

import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

import { MIGRATIONS, getPool, usingPostgres } from '../db.mjs';
import { createEncryptStream } from './crypto.mjs';
import { tarStream } from './tar.mjs';

const require = createRequire(import.meta.url);

export const MANIFEST_FORMAT = 'zk-voting-backup-manifest';
export const VOTING_FILE = 'voting.json';
const TABLE_RE = /^zkv_[a-z0-9_]+$/;
/** Never in a backup: the writer lease belongs to the running container. */
const SKIP_DIRS = new Set(['leases', 'node_modules', '.git']);
const SKIP_FILE = (name) => name.endsWith('.tmp') || name.startsWith('.');

function installDir(env) {
  try {
    return require('@zk-voting/chain-client/install').installDir(env);
  } catch {
    return String(env.INSTALL_DIR || '').trim();
  }
}

/** Regular files under `root`, depth first, as `{ rel, abs, size, mode, mtime }`. */
export async function listFiles(root, { exclude = [] } = {}) {
  const out = [];
  const excluded = exclude.filter(Boolean).map((p) => path.resolve(p));
  async function walk(dir, rel) {
    let names;
    try {
      names = await readdir(dir);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const name of names.sort()) {
      const abs = path.join(dir, name);
      if (excluded.some((x) => abs === x || abs.startsWith(`${x}${path.sep}`))) continue;
      const st = await lstat(abs);
      const r = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) await walk(abs, r);
      } else if (st.isFile() && !SKIP_FILE(name)) {
        out.push({ rel: r, abs, size: st.size, mode: st.mode & 0o777, mtime: Math.floor(st.mtimeMs / 1000) });
      }
    }
  }
  await walk(path.resolve(root), '');
  return out;
}

const fileEntry = (name, f) => ({
  name,
  size: f.size,
  mode: f.mode,
  mtime: f.mtime,
  body: () => (f.size ? createReadStream(f.abs, { start: 0, end: f.size - 1 }) : []),
});

/** The install volume's files: voting.json always, the rest only with `includeKeys`. */
export async function installFiles(env, { includeKeys }) {
  const dir = installDir(env);
  if (!dir) return { dir: null, files: [], withheld: [] };
  const all = (await listFiles(dir)).filter((f) => !f.rel.includes('/'));
  const files = all.filter((f) => includeKeys || f.rel === VOTING_FILE);
  const withheld = all.filter((f) => !files.includes(f)).map((f) => f.rel);
  return { dir, files, withheld };
}

/** One table at a time, inside the caller's snapshot transaction. */
async function dumpTable(client, table) {
  const lines = [];
  await client.query(`DECLARE zkv_backup_cursor NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS j FROM "${table}" t`);
  try {
    for (;;) {
      const { rows } = await client.query('FETCH 500 FROM zkv_backup_cursor');
      if (!rows.length) break;
      for (const r of rows) lines.push(r.j);
    }
  } finally {
    await client.query('CLOSE zkv_backup_cursor');
  }
  return { body: Buffer.from(lines.length ? `${lines.join('\n')}\n` : '', 'utf8'), rows: lines.length };
}

/** Entries of the Postgres dump. Holds one snapshot for all tables. */
async function* databaseEntries(config, summary) {
  const client = await getPool(config).connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'zkv\\_%' ORDER BY tablename",
    );
    const tables = rows.map((r) => r.tablename).filter((t) => TABLE_RE.test(t));
    for (const table of tables) {
      const { body, rows: count } = await dumpTable(client, table);
      summary.tables[table] = count;
      yield { name: `database/${table}.jsonl`, size: body.length, body };
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Everything the backup contains, as tar entries. `summary` is filled as it goes (for the
 * audit log and the response); it is complete once the generator finishes.
 */
export async function* backupEntries({ config, env = process.env, includeKeys = false, now = new Date(), summary = {} }) {
  const postgres = usingPostgres(config);
  const install = await installFiles(env, { includeKeys });
  const dataFiles = await listFiles(config.dataDir, { exclude: [install.dir] });
  Object.assign(summary, {
    backend: postgres ? 'postgres' : 'json',
    tables: {},
    nodeDataFiles: dataFiles.length,
    installFiles: install.files.map((f) => f.rel),
    installKeysWithheld: install.withheld,
  });
  const manifest = Buffer.from(
    `${JSON.stringify(
      {
        format: MANIFEST_FORMAT,
        version: 1,
        createdAt: now.toISOString(),
        backend: summary.backend,
        schemaVersion: Math.max(0, ...MIGRATIONS.map((m) => m.version)),
        includesInstallKeys: Boolean(includeKeys),
        installKeysWithheld: install.withheld,
        notIncluded: [
          'the L2 operator state (l2-data volume): rebuild it from L1 with l2/rollup/scripts/rebuild-from-l1.mjs, or back it up separately',
          'secrets kept only in environment variables (.env or the Coolify panel)',
        ],
      },
      null,
      2,
    )}\n`,
  );
  yield { name: 'manifest.json', size: manifest.length, body: manifest };
  if (postgres) yield* databaseEntries(config, summary);
  for (const f of dataFiles) yield fileEntry(`node-data/${f.rel}`, f);
  for (const f of install.files) yield fileEntry(`install/${f.rel}`, { ...f, mode: 0o600 });
}

/** The encrypted backup as a readable stream: tar → gzip → AES-256-GCM. */
export function createBackupStream({ passphrase, kdf, ...opts }) {
  const encrypt = createEncryptStream(passphrase, kdf ? { kdf } : {});
  const gzip = createGzip({ level: 6 });
  const tar = Readable.from(tarStream(backupEntries(opts)));
  const fail = (err) => encrypt.destroy(err);
  tar.on('error', fail);
  gzip.on('error', fail);
  tar.pipe(gzip).pipe(encrypt);
  return encrypt;
}

export function backupFileName(now = new Date()) {
  return `zk-voting-backup-${now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}.zkvbackup`;
}
