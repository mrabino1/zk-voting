#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Builds client.wasm from prover/client. Needs Rust (https://rustup.rs); the version is pinned
// in prover/client/rust-toolchain.toml, and so are all libraries. Everybody who builds the same
// source gets the same file, byte for byte: compare the hash with the one a site publishes.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const crate = path.resolve(here, '../../prover/client');
const target = process.env.CARGO_TARGET_DIR || path.join(crate, 'target');
const home = process.env.CARGO_HOME || path.join(process.env.HOME || '', '.cargo');

execFileSync('cargo', ['build', '--release', '--locked'], {
  cwd: crate,
  stdio: 'inherit',
  // The paths of this machine must not get into the file.
  env: {
    ...process.env,
    RUSTFLAGS: `-C target-feature=+simd128 --remap-path-prefix=${home}=/cargo --remap-path-prefix=${path.resolve(crate, '..')}=/src`,
  },
});
const to = path.join(here, 'client.wasm');
copyFileSync(path.join(target, 'wasm32-unknown-unknown/release/zk_voting_client.wasm'), to);
const file = readFileSync(to);
console.log(`client.wasm: ${file.length} bytes, sha256 ${createHash('sha256').update(file).digest('hex')}`);
