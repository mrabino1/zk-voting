#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Builds client.wasm from prover/client. Needs Rust (https://rustup.rs); the version is pinned
// in prover/client/rust-toolchain.toml, and so are all libraries.
//
// On Linux everybody who builds the same source gets the same file, byte for byte. Its hash is in
// integrity.js, and browsers run no other file: so whoever trusts the source can check what a site
// serves. The file is in the repository, so that an install needs no Rust for it. After a change to
// the source: `npm run ballot:build -- --record`.
//
// For that it is built in one fixed place, because Cargo mixes the place of the source into its
// output.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLACE = '/tmp/zk-voting-client';
const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, '../../prover');
const cargoHome = process.env.CARGO_HOME || path.join(process.env.HOME || '', '.cargo');

if (!existsSync(PLACE)) mkdirSync(PLACE, { mode: 0o700 });
if (statSync(PLACE).uid !== process.getuid()) throw new Error(`${PLACE} belongs to somebody else; remove it first`);
rmSync(`${PLACE}/prover`, { recursive: true, force: true });
// With their times, so that only what has changed is built again.
cpSync(source, `${PLACE}/prover`, { recursive: true, preserveTimestamps: true, filter: (f) => path.basename(f) !== 'target' });

execFileSync('cargo', ['build', '--release', '--locked'], {
  cwd: `${PLACE}/prover/client`,
  stdio: 'inherit',
  env: {
    ...process.env,
    CARGO_TARGET_DIR: `${PLACE}/target`,
    RUSTFLAGS: `-C target-feature=+simd128 --remap-path-prefix=${cargoHome}=/cargo`,
  },
});
const to = path.join(here, 'client.wasm');
copyFileSync(`${PLACE}/target/wasm32-unknown-unknown/release/zk_voting_client.wasm`, to);
const file = readFileSync(to);
const hash = createHash('sha256').update(file);
const integrity = `sha256-${hash.copy().digest('base64')}`;
console.log(`client.wasm: ${file.length} bytes, sha256 ${hash.digest('hex')}`);

const record = path.join(here, 'integrity.js');
const text = `/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * The hash of client.wasm (\`npm run ballot:build -- --record\` writes it). Browsers run no other file.
 */
export const INTEGRITY = '${integrity}';
`;
if (process.argv.includes('--record')) writeFileSync(record, text);
else if (readFileSync(record, 'utf8') !== text) {
  console.error('This is not the client that integrity.js names. If you have changed the source, run it again with -- --record.');
  process.exitCode = 1;
}
