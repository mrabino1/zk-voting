// NOT FOR PROFIT — civic public good, not a commercial product.
// An election on a v2 rollup for tests: Anvil, the contracts, an operator with the real prover
// service, and people who use the same tools as in real life.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { clientBuilt, nodeClient } from '../../../../packages/ballot/node.js';
import { DEFAULT_BINARY } from '../../prover.mjs';
import { createApi } from '../../server.mjs';
import { desk } from '../../v2/desk.mjs';
import { startV2 } from '../../v2/start.mjs';
import { CLERK_ADDRESS, CLERK_KEY, OPERATOR_ADDRESS, OPERATOR_KEY, deployV2, foundryAvailable, startAnvil } from './anvil.mjs';

const binary = process.env.ZKV_PROVER_BIN || DEFAULT_BINARY;

/** Why these tests cannot run here, or false. */
export const skipV2 = !foundryAvailable()
  ? 'Foundry (anvil, forge) not installed'
  : !existsSync(binary)
    ? 'zkv_prover not built (npm run prover:build)'
    : !clientBuilt()
      ? 'client.wasm not built (npm run ballot:build)'
      : false;

/** Waits until `f` gives something. */
export async function until(f, { tries = 600, ms = 50, what = 'it' } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const got = await f();
    if (got) return got;
    await new Promise((r) => setTimeout(r, ms));
  }
  throw new Error(`waited too long for ${what}`);
}

/** @param {{ verifier?: 'mock' | 'fri', env?: Record<string, string> }} [options] */
export async function startWorld({ verifier = 'mock', env = {} } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'zkv-v2-'));
  const anvil = await startAnvil();
  const record = deployV2(anvil.rpcUrl, { verifier, operator: OPERATOR_ADDRESS, clerk: CLERK_ADDRESS });
  const client = await nodeClient();
  const lines = [];
  const closers = [];
  const place = { chainId: 31337, rollup: record.rollup, l2Id: Number(record.l2Id) };

  const world = {
    home,
    anvil,
    record,
    client,
    place,
    lines,
    /** An operator with its own files and address. Without `key` it only watches. */
    async operator({ key = OPERATOR_KEY, name = 'operator', more = {} } = {}) {
      const started = await startV2({
        env: { L1_RPC: anvil.rpcUrl, ROLLUP_ADDRESS: record.rollup, L2_DATA_DIR: path.join(home, name), ZKV_PROVER_BIN: binary, ...env, ...more },
        chainId: 31337,
        privateKey: key,
        deployment: { deployBlock: Number(record.deployBlock), l2Id: Number(record.l2Id) },
        log: (...a) => lines.push(`${name}: ${a.join(' ')}`),
        deps: { exit: (code) => lines.push(`${name}: exit ${code}`) },
      });
      const server = createApi(started.operator);
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const it = {
        op: started.operator,
        l1: started.l1,
        url: `http://127.0.0.1:${server.address().port}`,
        async stop() {
          server.closeAllConnections();
          await new Promise((r) => server.close(r));
          await started.operator.prover.stop();
        },
      };
      closers.push(it.stop);
      return it;
    },
    /** Makes an election with three guardians and the voters' entries; returns what it takes to use it. */
    async election(operator, { voters = 4, questions = [3, 2], startsIn = 3600, lasts = 3600, leastBallots = 5 } = {}) {
      const dir = mkdtempSync(path.join(home, 'election-'));
      const text = JSON.stringify({
        title: 'Test',
        questions: questions.map((n, i) => ({ text: `Question ${i + 1}`, options: Array.from({ length: n }, (_, k) => `Option ${k + 1}`) })),
        sealKey: operator.op.sealKeys.publicKey,
      });
      writeFileSync(path.join(dir, 'manifest.json'), text);
      const guardians = Array.from({ length: 3 }, () => generatePrivateKey());
      const base = { L1_RPC: anvil.rpcUrl, ROLLUP_ADDRESS: record.rollup, ROLLUP_L2_ID: String(record.l2Id), L2_OPERATOR: operator.url };
      const said = [];
      const say = (l) => said.push(l);
      const clerk = (...argv) => desk(argv, { ...base, CLERK_PRIVATE_KEY: CLERK_KEY }, say);
      const guardian = (i, ...argv) =>
        desk(argv, { ...base, GUARDIAN_PRIVATE_KEY: guardians[i], GUARDIAN_HOME: path.join(home, `guardian-${guardians[i].slice(2, 8)}`) }, say);
      const start = (await anvil.now()) + startsIn;
      const addresses = guardians.map((k) => privateKeyToAccount(k).address).join(',');
      await clerk('plan', dir, '--guardians', addresses, '--threshold', '2', '--start', String(start), '--end', String(start + lasts), '--least-ballots', String(leastBallots));
      const people = Array.from({ length: voters }, () => client.call('newVoter'));
      const e = { dir, start, end: start + lasts, guardian, guardians, clerk, people, said, manifest: text };
      /** After a restart the operator has another address. */
      e.use = (other) => {
        base.L2_OPERATOR = other.url;
      };
      e.create = async () => {
        for (const step of ['join', 'deal', 'sign']) for (let i = 0; i < 3; i += 1) await guardian(i, step, dir);
        await clerk('create', dir);
        writeFileSync(path.join(dir, 'entries.txt'), people.map((p) => p.entry).join('\n'));
        // The operator reads L1 while the clerk waits for it.
        const following = setInterval(() => operator.op.tick().catch(() => {}), 200);
        await clerk('roll', dir, path.join(dir, 'entries.txt')).finally(() => clearInterval(following));
        await until(() => !operator.op.busy);
        e.id = JSON.parse(readFileSync(path.join(dir, 'election.json'), 'utf8')).election;
        return e;
      };
      return e;
    },
    async close() {
      for (const c of closers) await c().catch(() => {});
      anvil.stop();
      rmSync(home, { recursive: true, force: true });
    },
  };
  return world;
}
