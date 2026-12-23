#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Decrypt and restore a backup downloaded from Site admin → Backup.
//
//   node scripts/restore-backup.mjs --list    FILE     show what is inside
//   node scripts/restore-backup.mjs --extract DIR FILE decrypt into DIR (manifest.json,
//                                                      database/*.jsonl, node-data/, install/)
//   node scripts/restore-backup.mjs --restore FILE     put it back: the database into
//                                                      DATABASE_URL, files into DATA_DIR and
//                                                      INSTALL_DIR (stop the node first)
//
// Options:
//   --passphrase-file F  read the passphrase from F (else BACKUP_PASSPHRASE, else a prompt)
//   --force              replace existing data: drops the node's tables (zkv_*) in that
//                        database and overwrites existing files
//   --files-only         leave the database of the backup out
//   --data-dir D / --install-dir D / --database-url U   override DATA_DIR / INSTALL_DIR /
//                        DATABASE_URL. In the node's container all three are known already
//
// The archive is decrypted and checked completely before anything is changed.

import { readFileSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { extractBackup, restoreBackup } from '../src/backup/restore.mjs';
import { platformEnv } from '../src/platformEnv.mjs';

async function promptHidden(question) {
  if (!process.stdin.isTTY) throw new Error('no passphrase: set BACKUP_PASSPHRASE or pass --passphrase-file');
  process.stderr.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let value = '';
  return new Promise((resolve, reject) => {
    const onData = (buf) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stderr.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          process.stdin.setRawMode(false);
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

export async function main(argv = process.argv.slice(2), given = process.env) {
  // The container has POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB. The node makes DATABASE_URL of them.
  const { env } = platformEnv(given);
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      list: { type: 'boolean', default: false },
      extract: { type: 'string' },
      restore: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'files-only': { type: 'boolean', default: false },
      'passphrase-file': { type: 'string' },
      'data-dir': { type: 'string' },
      'install-dir': { type: 'string' },
      'database-url': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const file = positionals[0];
  const modes = [values.list, values.extract != null, values.restore].filter(Boolean).length;
  if (values.help || !file || modes !== 1) {
    console.error(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return values.help ? 0 : 1;
  }
  const passphrase = values['passphrase-file']
    ? readFileSync(values['passphrase-file'], 'utf8').replace(/\r?\n$/, '')
    : env.BACKUP_PASSPHRASE || (await promptHidden('Backup passphrase: '));

  if (values.list) {
    const { dir, entries, manifest } = await extractBackup(file, passphrase);
    const { rm } = await import('node:fs/promises');
    await rm(dir, { recursive: true, force: true });
    console.log(JSON.stringify({ manifest, entries }, null, 2));
    return 0;
  }
  if (values.extract != null) {
    await mkdir(values.extract, { recursive: true, mode: 0o700 });
    if ((await readdir(values.extract)).length) throw new Error(`${values.extract} is not empty`);
    const { entries } = await extractBackup(file, passphrase, { into: values.extract });
    console.log(`Decrypted ${entries.length} entries into ${values.extract}. It holds personal data and maybe keys: delete it when done.`);
    return 0;
  }
  const result = await restoreBackup(file, passphrase, {
    databaseUrl: values['files-only'] ? '' : (values['database-url'] ?? env.DATABASE_URL),
    filesOnly: values['files-only'],
    dataDir: values['data-dir'] ?? env.DATA_DIR,
    installDir: values['install-dir'] ?? env.INSTALL_DIR,
    force: values.force,
    log: (m) => console.error(m),
  });
  console.log(`Backup from ${result.manifest.createdAt} restored.`);
  if (result.database) console.log(`Database: ${Object.entries(result.database.rows).map(([t, n]) => `${t} ${n}`).join(', ') || 'no rows'}.`);
  console.log(`node-data files: ${result.nodeData.length}. install files: ${result.install.length}.`);
  for (const s of result.skipped) console.log(`Skipped: ${s}.`);
  if (!result.manifest.includesInstallKeys && result.manifest.installKeysWithheld?.length) {
    console.log(`Not in this backup (by choice): ${result.manifest.installKeysWithheld.join(', ')}. Copy them from your own records.`);
  }
  console.log('The L2 operator state is not in a node backup. See docs/self-hosting/backups.md.');
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(`restore failed: ${err.message}`);
      process.exitCode = 1;
    },
  );
}
