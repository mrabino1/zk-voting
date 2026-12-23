#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Print the node's L2 ballot receipts as JSON, for the operator's rebuild tool
// (l2/rollup/scripts/rebuild-from-l1.mjs --node-receipts). Read-only.
//
// The node keeps one receipt per ballot it handed to the L2: the L1 election id, the
// nullifier and the ballot commitment. It never keeps the encrypted vector, so it cannot
// resend a ballot. The rebuild tool uses this list to find ballots that never reached a
// batch and to let those voters cast again.
//
//   docker compose exec -T node node scripts/export-l2-receipts.mjs > node-receipts.json
//
// Reads DATABASE_URL (Postgres) or, without it, DATA_DIR/zk-voting.json.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { platformEnv } from '../src/platformEnv.mjs';

/** `[{ electionId, nullifier, commitment }]` from the node's elections. */
export function receiptsFromElections(elections) {
  const out = [];
  for (const e of Object.values(elections || {})) {
    const r = e?.rollup;
    if (!r?.electionId || !r.receipts) continue;
    for (const [nullifier, receipt] of Object.entries(r.receipts)) {
      out.push({ electionId: Number(r.electionId), nullifier: String(nullifier), commitment: receipt?.commitment != null ? String(receipt.commitment) : null });
    }
  }
  return out;
}

export async function loadElections(env = process.env) {
  const databaseUrl = String(platformEnv(env).env.DATABASE_URL || '').trim();
  if (databaseUrl) {
    const { closePools, getPool } = await import('../src/db.mjs');
    try {
      const { rows } = await getPool({ databaseUrl }).query(
        "SELECT doc FROM zkv_rows WHERE ns = 'store' AND collection = 'elections' AND is_deleted = false",
      );
      return rows.map((r) => r.doc);
    } finally {
      await closePools();
    }
  }
  const file = path.join(env.DATA_DIR || './data', 'zk-voting.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  return data.elections || [];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const receipts = receiptsFromElections(await loadElections());
    process.stdout.write(`${JSON.stringify({ receipts }, null, 2)}\n`);
    console.error(`${receipts.length} receipt(s) exported`);
  } catch (err) {
    console.error(`export failed: ${err.message}`);
    process.exitCode = 1;
  }
}
