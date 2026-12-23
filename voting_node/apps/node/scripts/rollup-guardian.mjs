#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Guardian CLI for civic votes on the rollup (smart-contracts/docs/ROLLUP.md).
// Your identity secret, polynomial and share stay in --me (keep it offline and backed up).
// The node relays your signed commitment and decryption shares to L1; it cannot forge them.
// The steps are the same code as the browser page /guardian/:electionId (public/guardian-core.js).
//
//   rollup-guardian init    --me me.json                       → prints your identity key
//   rollup-guardian commit  --me me.json --node URL --election ID --index N --api-key KEY
//   rollup-guardian receive --me me.json --node URL --election ID --index N --api-key KEY
//   rollup-guardian decrypt --me me.json --node URL --election ID --index N --api-key KEY
//   rollup-guardian check   --me me.json --rpc URL --rollup 0x… --l1-election N --index N
//
// The node tells you which vote and which keys are on Ethereum. `check` asks Ethereum itself,
// through an RPC you choose: is your key there for your seat? With --rpc and --rollup, commit,
// receive and decrypt do the same check first. Get the rollup address from somewhere other
// than the node. Whoever controls enough guardian keys can open every ballot.
//
//   rollup-guardian backup  --me me.json --out backup.json     (passphrase from GUARDIAN_PASSPHRASE)
//   rollup-guardian restore --me me.json --in backup.json      (passphrase from GUARDIAN_PASSPHRASE)

import { readFile, writeFile } from 'node:fs/promises';

import * as bc from '../public/ballot-crypto.js';
import * as core from '../public/guardian-core.js';
import { committeeProblems, readCommittee } from '../src/rollup/committee.mjs';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) out._.push(argv[i]);
    else out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i];
  }
  return out;
}

const a = args(process.argv.slice(2));
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
const load = async () => core.parse(await readFile(a.me, 'utf8'));
const save = async (me) => writeFile(a.me, core.serialize(me), { mode: 0o600 });

async function api(path, body) {
  const res = await fetch(new URL(`/api/elections/${a.election}/rollup${path}`, a.node), {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(a['api-key'] ? { authorization: `Bearer ${a['api-key']}` } : {}) },
    body: body ? JSON.stringify(bc.toJSONSafe(body)) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) die(`${res.status} ${json.error || ''} ${json.code || ''}`.trim());
  return bc.fromJSONSafe(json);
}

function passphrase() {
  const p = process.env.GUARDIAN_PASSPHRASE || '';
  if (!p) die('set GUARDIAN_PASSPHRASE (at least 10 characters)');
  return p;
}

/** Read the committee from Ethereum and stop when it is not what this guardian agreed to. */
async function checkOnL1(me, index, { electionId, view = null }) {
  const committee = await readCommittee({ rpc: a.rpc, rollup: a.rollup, electionId });
  console.log(`chain ${committee.chainId}, rollup ${committee.rollup}, election ${electionId}: ${committee.status}, ${committee.threshold} of ${committee.guardians.length} guardians open the count`);
  for (const g of committee.guardians) {
    console.log(`guardian ${g.index}  ${core.keyFingerprint(g.key)}${g.index === index ? '  (your seat)' : ''}`);
  }
  const problems = committeeProblems({ committee, me, index, view });
  if (problems.length) die(problems.join('\n'));
  console.log(`your key is on Ethereum for seat ${index}. Compare the other keys with the other guardians.`);
}

async function main() {
  const cmd = a._[0];
  if (!a.me) die('--me <file> is required');
  if (cmd === 'init') {
    const me = core.newIdentity({ suite: a.suite || core.DEFAULT_SUITE });
    await save(me);
    console.log(JSON.stringify({ identityKey: core.publicKeyOf(me) }));
    return;
  }
  if (cmd === 'backup') {
    if (!a.out) die('--out <file> is required');
    await writeFile(a.out, `${JSON.stringify(await core.encryptBackup(await load(), passphrase()), null, 2)}\n`, { mode: 0o600 });
    console.log(`encrypted backup written to ${a.out}`);
    return;
  }
  if (cmd === 'restore') {
    if (!a.in) die('--in <file> is required');
    await save(await core.decryptBackup(await readFile(a.in, 'utf8'), passphrase()));
    console.log(`guardian file restored to ${a.me}`);
    return;
  }
  if (cmd === 'check') {
    for (const k of ['rpc', 'rollup', 'l1-election', 'index']) if (!a[k]) die(`--${k} is required`);
    await checkOnL1(await load(), Number(a.index), { electionId: Number(a['l1-election']) });
    return;
  }
  if (!['commit', 'receive', 'decrypt'].includes(cmd)) die('commands: init | check | commit | receive | decrypt | backup | restore');
  for (const k of ['node', 'election', 'index']) if (!a[k]) die(`--${k} is required`);
  const index = Number(a.index);
  const me = await load();
  if (a.rpc || a.rollup) {
    if (!a.rpc || !a.rollup) die('--rpc and --rollup belong together');
    const view = await api('');
    if (!view.published) die('this vote is not on L1 yet');
    await checkOnL1(me, index, { electionId: Number(view.l1.electionId), view });
  }
  try {
    await core.runStep(cmd, { api, me, index, save, log: (m) => console.log(m) });
  } catch (err) {
    die(/not guardian/.test(err.message) ? '--index does not match your identity key' : err.message);
  }
}

await main();
