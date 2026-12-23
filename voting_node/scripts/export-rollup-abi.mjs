// NOT FOR PROFIT — civic public good, not a commercial product.
// Copy the ZkVotingRollup, ZkVotingRollupV2 and verifier ABIs from the Foundry build into
// packages/chain-client/abi/, and the code of the v2 contracts into packages/chain-client/contracts/:
// with it a site can put them on its built-in chain or a testnet without a compiler
// (l2/rollup/v2/deploy.mjs). Run after `forge build` whenever a contract changes;
// packages/chain-client/test/abi.test.js fails while a copy is stale.
//
//   (cd ../smart-contracts && forge build) && node scripts/export-rollup-abi.mjs
//
// Whoever builds the same source with the compiler that foundry.toml names gets the same code,
// byte for byte, so anybody can check these files.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../smart-contracts/out');
const dest = path.resolve(here, '../packages/chain-client/abi');
mkdirSync(dest, { recursive: true });

for (const [file, name] of [
  ['ZkVotingRollup.sol', 'ZkVotingRollup'],
  ['ZkVotingRollupV2.sol', 'ZkVotingRollupV2'],
  ['Guardians.sol', 'Guardians'],
  ['MockBatchVerifier.sol', 'MockBatchVerifier'],
  ['DesertVerifier.sol', 'DesertVerifier'],
]) {
  const artifact = JSON.parse(readFileSync(path.join(out, file, `${name}.json`), 'utf8'));
  writeFileSync(path.join(dest, `${name}.json`), `${JSON.stringify(artifact.abi, null, 2)}\n`);
  console.log(`abi/${name}.json`);
}

/** What l2/rollup/v2/deploy.mjs puts on a chain. */
const code = {};
let compiler = '';
for (const name of ['ZkVotingRollupV2', 'FriBatchVerifier', 'FriForcedBallotVerifier', 'FriResultVerifier', 'MockProofLedger']) {
  const artifact = JSON.parse(readFileSync(path.join(out, `${name}.sol`, `${name}.json`), 'utf8'));
  if (Object.keys(artifact.bytecode.linkReferences || {}).length) throw new Error(`${name} needs a library`);
  code[name] = artifact.bytecode.object;
  compiler = artifact.metadata.compiler.version;
}
mkdirSync(path.resolve(dest, '../contracts'), { recursive: true });
const notice = 'NOT FOR PROFIT — civic public good. Code of the contracts in smart-contracts/src, made by scripts/export-rollup-abi.mjs. Not audited: test chains only.';
writeFileSync(path.resolve(dest, '../contracts/v2.json'), `${JSON.stringify({ $comment: notice, compiler, code }, null, 1)}\n`);
console.log('contracts/v2.json');
