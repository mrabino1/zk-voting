#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Independent auditor CLI. Export public artifacts and verify invariants
// without the Node private DB (apps/node/data/zk-voting.json).

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exportFromNode, exportPollFromNode } from './export.mjs';
import { auditRollupElection } from './rollup.mjs';
import { verifyAuditorBundle, AUDITOR_SCHEMA } from './verify.mjs';
import { auditVote, report } from './vote.mjs';
import { verifyPollBundle, POLL_AUDITOR_SCHEMA } from './verifyPoll.mjs';

function usage() {
  return `ZK-Voting auditor (NOT FOR PROFIT)

Verify a public election without the Node private database.

Civic votes (needs an Ethereum server that you trust; URL is any page of that vote):
  node tools/auditor/cli.mjs verify-vote URL --rpc URL [--contract 0x…] [--json]
  Exit code 0 in order, 2 not in order, 3 in order but only practice, 1 it could not be checked.

Civic votes on the first contract, from before December 2026 (ZkVotingRollup):
  node tools/auditor/cli.mjs verify-rollup --rpc URL --rollup 0x… --election N [--from-block B]

Polls (public packs from a Node, or a saved file):
  node tools/auditor/cli.mjs verify --file bundle.json
  node tools/auditor/cli.mjs export-node --base http://127.0.0.1:3000 --election <id> [--out bundle.json]
  node tools/auditor/cli.mjs verify-node --base http://127.0.0.1:3000 --election <id>
  node tools/auditor/cli.mjs fixture

ERC-20 token polls:
  node tools/auditor/cli.mjs export-node --base http://127.0.0.1:3000 --poll <id> [--out poll-pack.json]
  node tools/auditor/cli.mjs verify-node --base http://127.0.0.1:3000 --poll <id> [--rpc URL]
  node tools/auditor/cli.mjs verify --file poll-pack.json [--rpc URL]
  Without --rpc the answer is at most "consistent": the token weights are what the Node says.
  With --rpc they are read from Ethereum again, and the answer can be "verified".
  Exit code 0 verified or consistent, 2 failed, 3 pending disclosure (some ballots are not public yet).

Schema: ${AUDITOR_SCHEMA}
`;
}

function arg(flag, argv, fallback) {
  const i = argv.indexOf(flag);
  if (i === -1 || i === argv.length - 1) return fallback;
  return argv[i + 1];
}

function printResult(result, bundle) {
  const payload = {
    ok: result.ok,
    nfp: true,
    schema: bundle?.schema || AUDITOR_SCHEMA,
    ...(result.status ? { status: result.status, complete: result.complete } : {}),
    errors: result.errors,
    checks: result.checks,
    summary: result.summary,
    ...(result.notChecked?.length ? { notChecked: result.notChecked } : {}),
    ...(result.notes?.length ? { notes: result.notes } : {}),
    ...(result.pendingDisclosure ? { pendingDisclosure: result.pendingDisclosure } : {}),
    ...(result.contractSignatures?.length ? { contractSignatures: result.contractSignatures } : {}),
    electionId: bundle?.electionId,
    ...(bundle?.schema === POLL_AUDITOR_SCHEMA ? { pollId: bundle?.poll?.id } : {}),
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  if (!result.ok) return 2;
  return result.status === 'pending_disclosure' ? 3 : 0;
}

async function verifyPollWith(bundle, argv) {
  const rpc = arg('--rpc', argv, '');
  const offline = argv.includes('--offline') || !rpc;
  return verifyPollBundle(bundle, { offline, rpcUrl: rpc });
}

async function readJson(filePath) {
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

function sampleBundle() {
  return {
    schema: AUDITOR_SCHEMA,
    nfp: true,
    product: 'ZK-Voting',
    chainId: 27427,
    electionId: '1',
    contracts: {
      factory: '0x1111111111111111111111111111111111111111',
      ballotInbox: '0x2222222222222222222222222222222222222222',
      verifier: '0x3333333333333333333333333333333333333333',
    },
    roots: {
      eligibleRoot: `0x${'11'.repeat(32)}`,
      disqualificationRoot: `0x${'00'.repeat(32)}`,
      ballotSpecHash: `0x${'ab'.repeat(32)}`,
    },
    window: { startTime: 1_700_000_000, cutoffTime: 1_700_086_400 },
    rollFrozen: true,
    publicAcceptedBallots: 2,
    acceptedBallots: 2,
    disclosedBallots: [
      {
        nullifier: `0x${'01'.repeat(32)}`,
        ballotHash: `0x${'aa'.repeat(32)}`,
        electionId: '1',
        relayer: 'node',
      },
      {
        nullifier: `0x${'02'.repeat(32)}`,
        ballotHash: `0x${'bb'.repeat(32)}`,
        electionId: '1',
        relayer: 'node',
      },
    ],
    tally: { counts: [1, 1], postedAt: '2026-09-14T00:00:00.000Z' },
    coercion: {
      policy: 'one-ballot-per-nullifier',
      receiptsProveChoice: false,
    },
  };
}

async function main(argv) {
  const cmd = argv[0] || 'help';
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    process.stdout.write(usage());
    return 0;
  }

  if (cmd === 'fixture') {
    const out = arg('--out', argv);
    const bundle = sampleBundle();
    const text = `${JSON.stringify(bundle, null, 2)}\n`;
    if (out) await writeFile(out, text);
    else process.stdout.write(text);
    return 0;
  }

  if (cmd === 'verify') {
    const file = arg('--file', argv) || arg('-f', argv);
    if (!file) {
      process.stderr.write('verify requires --file bundle.json\n');
      return 1;
    }
    const bundle = await readJson(path.resolve(file));
    if (bundle?.schema === POLL_AUDITOR_SCHEMA) {
      return printResult(await verifyPollWith(bundle, argv), bundle);
    }
    return printResult(verifyAuditorBundle(bundle), bundle);
  }

  if (cmd === 'export-node' || cmd === 'verify-node') {
    const base = arg('--base', argv) || arg('--node', argv) || 'http://127.0.0.1:3000';
    const pollId = arg('--poll', argv);
    if (pollId) {
      const pack = await exportPollFromNode(base, pollId);
      if (cmd === 'verify-node') return printResult(await verifyPollWith(pack, argv), pack);
      const out = arg('--out', argv);
      const text = `${JSON.stringify(pack, null, 2)}\n`;
      if (out) {
        await writeFile(out, text);
        const result = await verifyPollWith(pack, argv);
        process.stderr.write(`wrote ${out} ok=${result.ok} status=${result.status}\n`);
      } else process.stdout.write(text);
      return 0;
    }
    const election = arg('--election', argv) || arg('--id', argv);
    if (!election) {
      process.stderr.write('export-node requires --election <id> or --poll <id>\n');
      return 1;
    }
    const bundle = await exportFromNode(base, election);
    if (cmd === 'export-node') {
      const out = arg('--out', argv);
      const text = `${JSON.stringify(bundle, null, 2)}\n`;
      if (out) await writeFile(out, text);
      else process.stdout.write(text);
      if (out) {
        const result = verifyAuditorBundle(bundle);
        process.stderr.write(`wrote ${out} ok=${result.ok}\n`);
      }
      return 0;
    }
    return printResult(verifyAuditorBundle(bundle), bundle);
  }

  if (cmd === 'verify-vote') {
    const rpc = arg('--rpc', argv) || process.env.L1_RPC;
    const page = argv[1];
    if (!rpc || !page || page.startsWith('--')) {
      process.stderr.write('verify-vote requires the address of a page of the vote, and --rpc URL (or L1_RPC)\n');
      return 1;
    }
    const result = await auditVote({ page, rpc, contract: arg('--contract', argv, '') }).catch((err) => {
      process.stderr.write(`This vote could not be checked. ${err.message}\n`);
    });
    if (!result) return 1;
    process.stdout.write(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : report(result));
    if (!result.ok) return 2;
    return result.practice ? 3 : 0;
  }

  if (cmd === 'verify-rollup') {
    const rpc = arg('--rpc', argv) || process.env.L1_RPC;
    const rollup = arg('--rollup', argv) || process.env.ROLLUP_ADDRESS;
    const election = arg('--election', argv) || arg('--id', argv);
    if (!rpc || !rollup || election == null) {
      process.stderr.write('verify-rollup requires --rpc URL (or L1_RPC), --rollup 0x… (or ROLLUP_ADDRESS) and --election N\n');
      return 1;
    }
    const result = await auditRollupElection({ rpc, rollup, electionId: Number(election), fromBlock: BigInt(arg('--from-block', argv, '0')) });
    process.stdout.write(`${JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`);
    return result.ok ? 0 : 2;
  }

  process.stderr.write(usage());
  return 1;
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cli.mjs');
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`${err.stack || err.message || err}\n`);
      process.exit(1);
    });
}

export { main, sampleBundle };
