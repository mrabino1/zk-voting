#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Rebuild the L2 operator's state file (rollup-operator.json on the l2-data volume) from L1.
// Stop the l2 service first: two writers of one state file would corrupt it.
//
//   node l2/rollup/scripts/rebuild-from-l1.mjs [options]
//
// Options:
//   --data-dir DIR         where rollup-operator.json lives (default L2_DATA_DIR or ./data)
//   --force                replace an existing state file (it is kept as .bak-<time>)
//   --dry-run              replay and report; write nothing
//   --from-block N         first L1 block to scan (default ROLLUP_DEPLOY_BLOCK or 0)
//   --log-page N           blocks per eth_getLogs call (default 10000)
//   --ballots-from FILE    an older rollup-operator.json (repeatable): supplies the encrypted
//                          vectors of open elections and re-queues its unbatched ballots
//   --node-receipts FILE   the node's receipts (scripts/export-l2-receipts.mjs; "-" = stdin):
//                          ballots that are lost are marked so the voter can cast again
//   --json                 print the report as JSON
//
// Environment: L1_RPC, L1_RPC_AUTH_TOKEN, L1_CHAIN_ID, ROLLUP_ADDRESS or
// ROLLUP_DEPLOYMENT_FILE, L2_DATA_DIR, ROLLUP_DEPLOY_BLOCK, INSTALL_DIR (as for the operator).
// No private key is needed: the tool only reads L1.
//
// Exit codes: 0 written (or dry run ok), 1 usage / refused, 2 cannot rebuild to the L1 root.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

import { redactL1RpcAuth } from '../../l1RpcAuth.js';

const require = createRequire(import.meta.url);

export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'data-dir': { type: 'string' },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'from-block': { type: 'string' },
      'log-page': { type: 'string' },
      'ballots-from': { type: 'string', multiple: true, default: [] },
      'node-receipts': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  return values;
}

function printReport(report, ok) {
  const lines = [];
  lines.push(`Rollup ${report.rollup}, L1 block ${report.head}${report.desertMode ? ' (DESERT MODE)' : ''}`);
  lines.push(`Replayed ${report.batches} batch(es) (${report.executed} executed), ${report.elections} election(s), ${report.ballotsFromL1} ballot(s) in pubdata.`);
  if (report.vectorsFromOldFiles) lines.push(`${report.vectorsFromOldFiles} ballot vector(s) came from older state files.`);
  for (const s of report.sourcesSkipped || []) lines.push(`Skipped ${s.file}: ${s.reason}.`);
  for (const u of report.unrecoverableElections) {
    lines.push(
      `CANNOT REBUILD election ${u.electionId}: it is still open and ${u.ballotsWithoutVector} ballot(s) have no encrypted vector ` +
        'in any file given. L1 never stores those vectors. Pass an older rollup-operator.json with --ballots-from.',
    );
  }
  for (const e of report.errors) lines.push(`ERROR: ${e}`);
  if (report.requeued.length) lines.push(`Queued again (were waiting for a batch in an older file): ${report.requeued.length} ballot(s).`);
  for (const n of report.notRequeued) lines.push(`Not queued again: election ${n.electionId}, nullifier ${n.nullifier}: ${n.reason}.`);
  if (report.lostBallots.length) {
    const again = report.lostBallots.filter((b) => b.canCastAgain).length;
    lines.push(
      `${report.lostBallots.length} ballot(s) the node took were never batched and are lost. ` +
        `${again} of them are in open elections: those voters can cast again (their receipt now says "rejected").`,
    );
    for (const b of report.lostBallots.filter((x) => !x.canCastAgain)) {
      lines.push(`  election ${b.electionId}, nullifier ${b.nullifier}: ${b.reason || 'the election is closed'}; this ballot cannot be recovered.`);
    }
  } else {
    lines.push('Ballots that were never batched and are in no file given here cannot be recovered. Pass --node-receipts to find them.');
  }
  if (ok && report.written) {
    lines.push(`Wrote ${report.file} (state root ${report.stateRoot}, equal to the latest root on L1).`);
    if (report.backup) lines.push(`The previous file was kept as ${report.backup}.`);
  } else if (ok) {
    lines.push('Dry run: the rebuilt state matches the latest root on L1. Nothing was written.');
  } else {
    lines.push('Nothing was written.');
  }
  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2), env = process.env, out = console) {
  let args;
  try {
    args = parseCli(argv);
  } catch (err) {
    out.error(err.message);
    return 1;
  }
  if (args.help) {
    out.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return 0;
  }
  const install = require('../../../packages/chain-client/install.js');
  install.applyInstallEnv(env);
  const { readDeployment } = require('../../../packages/chain-client/index.js');
  const deployment = readDeployment(env.ROLLUP_DEPLOYMENT_FILE);
  const rollup = env.ROLLUP_ADDRESS || deployment?.rollup;
  if (!env.L1_RPC || !rollup) {
    out.error('L1_RPC and ROLLUP_ADDRESS (or ROLLUP_DEPLOYMENT_FILE) are required');
    return 1;
  }
  const { createL1, readL1ChainId } = await import('../l1.mjs');
  const { parseNodeReceipts, rebuildFromL1 } = await import('../rebuild.mjs');
  try {
    const chainId = env.L1_CHAIN_ID ? Number(env.L1_CHAIN_ID) : Number(await readL1ChainId(env.L1_RPC, env));
    const l1 = createL1({ rpcUrl: env.L1_RPC, chainId, rollup, env });
    let nodeReceipts = [];
    if (args['node-receipts']) {
      const text = args['node-receipts'] === '-' ? readFileSync(0, 'utf8') : readFileSync(args['node-receipts'], 'utf8');
      nodeReceipts = parseNodeReceipts(text);
    }
    const fromBlock = BigInt(args['from-block'] ?? env.ROLLUP_DEPLOY_BLOCK ?? deployment?.deployBlock ?? 0);
    const { ok, report } = await rebuildFromL1(l1, {
      chainId,
      dataDir: args['data-dir'] || env.L2_DATA_DIR || './data',
      force: args.force,
      dryRun: args['dry-run'],
      sources: args['ballots-from'],
      nodeReceipts,
      fromBlock,
      step: args['log-page'] ? BigInt(args['log-page']) : undefined,
    });
    out.log(args.json ? JSON.stringify(report, null, 2) : printReport(report, ok));
    return ok ? 0 : 2;
  } catch (err) {
    out.error(redactL1RpcAuth(err.shortMessage || err.message, env));
    return err.code === 'EXISTS' ? 1 : 2;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
