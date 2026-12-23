// NOT FOR PROFIT — civic public good, not a commercial product.
// A site that has moved to the second rollup while votes are still on the first: one operator
// process serves both, also while the second is not there.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { deployV2, startL2 } from '../v2/deploy.mjs';
import { CLERK_KEY, deployLocal, startAnvil } from './helpers/anvil.mjs';
import { skipV2 } from './helpers/v2.mjs';

const MAIN = fileURLToPath(new URL('../main.mjs', import.meta.url));
const install = createRequire(import.meta.url)('../../../packages/chain-client/install.js');

function operator(env) {
  const port = 19900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ZKV_PROVER_BIN: process.env.ZKV_PROVER_BIN || '', L2_RPC_PORT: String(port), L2_RPC_HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const get = async (url) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`);
    return { status: res.status, body: await res.json() };
  };
  return {
    get,
    out: () => out,
    async ready() {
      for (let i = 0; i < 300; i += 1) {
        const health = await get('/health').catch(() => null);
        if (health) return health.body;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`the operator does not answer\n${out}`);
    },
    stop: () => new Promise((r) => (child.exitCode != null ? r() : (child.on('exit', r), child.kill()))),
  };
}

test('the first rollup goes on next to the second', { skip: skipV2, timeout: 120_000 }, async () => {
  const anvil = await startAnvil();
  const [installDir, dataDir] = [mkdtempSync(path.join(tmpdir(), 'both-install-')), mkdtempSync(path.join(tmpdir(), 'both-data-'))];
  let running;
  try {
    const first = deployLocal(anvil.rpcUrl);
    install.writeJsonFile(installDir, 'first.json', { chainId: 31337, rollup: first.rollup });
    install.writeVotingConfig(installDir, { mode: 'local-test' });
    const env = {
      INSTALL_DIR: installDir,
      L2_DATA_DIR: dataDir,
      L2_STANDBY_WHEN_UNCONFIGURED: 'true',
      L1_RPC: anvil.rpcUrl,
      ROLLUP_V1_DEPLOYMENT_FILE: path.join(installDir, 'first.json'),
    };
    // The site has not put the second one there yet.
    running = operator(env);
    assert.equal((await running.ready()).status, 'standby', running.out());
    assert.equal((await running.get('/v1/status')).body.rollup.toLowerCase(), first.rollup.toLowerCase());
    assert.equal((await running.get('/v2/status')).status, 503);
    await running.stop();

    const common = { rpcUrl: anvil.rpcUrl, chainId: 31337, privateKey: CLERK_KEY };
    const { rollup, deployBlock } = await deployV2({ ...common, mock: true });
    const { OPERATOR_ADDRESS } = await import('./helpers/anvil.mjs');
    const l2Id = await startL2({ ...common, rollup, operator: OPERATOR_ADDRESS });
    install.writeJsonFile(installDir, install.INSTALL_FILES.localRollup, { chainId: 31337, rollupVersion: 2, rollup, l2Id, deployBlock });
    running = operator(env);
    const health = await running.ready();
    assert.deepEqual([health.status, health.rollupVersion, health.l2Id], ['ok', 2, l2Id], running.out());
    assert.equal((await running.get('/v2/status')).body.rollup, rollup);
    assert.equal((await running.get('/v1/status')).body.rollup.toLowerCase(), first.rollup.toLowerCase());
  } finally {
    await running?.stop();
    await anvil.stop();
    for (const dir of [installDir, dataDir]) rmSync(dir, { recursive: true, force: true });
  }
});
