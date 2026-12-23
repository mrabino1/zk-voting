// NOT FOR PROFIT — civic public good, not a commercial product.
// One private key per election: `zkv_secrets` on Postgres, else a 0600 file under DATA_DIR.
// An existing key always wins, so two processes cannot end up with different ones. A node that
// moves from files to Postgres takes the keys of its running elections along on first use.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { migrate, putSecretIfAbsent, readSecret, usingPostgres } from './db.mjs';

/**
 * @param {object} config
 * @param {object} opts
 * @param {string} opts.kind e.g. `vote-pass-rsa`; names the secret and the folder
 * @param {string} opts.electionId
 * @param {() => Promise<object>} [opts.mint] makes a new value; without it a missing key is null
 */
export async function loadElectionSecret(config, { kind, electionId, mint = null }) {
  const id = String(electionId);
  const dir = config?.dataDir ? path.join(config.dataDir, 'election-keys', kind) : null;
  // The id is hashed, so it never becomes a path.
  const file = dir && path.join(dir, `${createHash('sha256').update(id, 'utf8').digest('hex')}.json`);
  const read = async () => {
    if (!file) return null;
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  };
  if (usingPostgres(config)) {
    await migrate(config, { quiet: config.quiet });
    const name = `${kind}:${id}`;
    const stored = await readSecret(config, name);
    if (stored) return JSON.parse(stored);
    const value = (await read()) || (mint && (await mint()));
    return value ? JSON.parse(await putSecretIfAbsent(config, name, JSON.stringify(value))) : null;
  }
  const existing = await read();
  if (existing || !mint) return existing;
  if (!dir) return mint();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const value = await mint();
  try {
    await fs.writeFile(file, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return value;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return read();
  }
}
