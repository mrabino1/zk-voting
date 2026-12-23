// NOT FOR PROFIT — civic public good, not a commercial product.
// Putting the v2 contracts on a chain from the code in the repository, as a site does it on /setup.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createPublicClient, http } from 'viem';

import { deployV2, DEPLOY_GAS, startL2 } from '../v2/deploy.mjs';
import { createL1V2 } from '../v2/l1.mjs';
import { CLERK_ADDRESS, CLERK_KEY, DEV_KEY, foundryAvailable, OPERATOR_ADDRESS, startAnvil } from './helpers/anvil.mjs';

const skip = foundryAvailable() ? false : 'Foundry not installed';
let anvil;
let pub;
before(async () => {
  if (skip) return;
  anvil = await startAnvil();
  pub = createPublicClient({ transport: http(anvil.rpcUrl), cacheTime: 0 });
});
after(() => anvil?.stop());

const base = () => ({ rpcUrl: anvil.rpcUrl, chainId: 31337, privateKey: CLERK_KEY });
/** Gas that an account has paid for since a block. */
async function gasSince(block, from) {
  let gas = 0n;
  for (let n = block + 1n; n <= (await pub.getBlockNumber()); n += 1n) {
    const { transactions } = await pub.getBlock({ blockNumber: n, includeTransactions: true });
    for (const tx of transactions) if (tx.from.toLowerCase() === from.toLowerCase()) gas += (await pub.getTransactionReceipt({ hash: tx.hash })).gasUsed;
  }
  return gas;
}

test('with real verifiers, and an L2 with its own operator', { skip, timeout: 60_000 }, async () => {
  const start = await pub.getBlockNumber();
  const steps = [];
  const made = await deployV2({ ...base(), onStep: (done) => steps.push(Object.keys(done).length) });
  assert.equal(made.governor, CLERK_ADDRESS);
  assert.deepEqual(steps, [2, 3, 4, 5]);
  const spent = await gasSince(start, CLERK_ADDRESS);
  assert.ok(spent < DEPLOY_GAS.proofs && spent > (DEPLOY_GAS.proofs * 8n) / 10n, `gas ${spent}`);

  const id = await startL2({ ...base(), rollup: made.rollup, operator: OPERATOR_ADDRESS });
  assert.ok((await gasSince(start, CLERK_ADDRESS)) - spent < DEPLOY_GAS.startL2);
  const l1 = createL1V2({ ...base(), rollup: made.rollup, l2Id: id });
  assert.equal((await l1.read('getL2', [id])).admin, CLERK_ADDRESS);
  assert.equal(await l1.read('isOperator', [id, OPERATOR_ADDRESS]), true);
  assert.equal(await l1.read('isClerk', [id, CLERK_ADDRESS]), true);
  assert.equal(await l1.isMock(), false);
  // Asked again, as after a restart: the same L2, and nothing is sent.
  const now = await pub.getBlockNumber();
  assert.equal(await startL2({ ...base(), rollup: made.rollup, operator: OPERATOR_ADDRESS }), id);
  assert.equal(await pub.getBlockNumber(), now);
  // Another site on the same contract gets an L2 of its own.
  assert.equal(await startL2({ ...base(), privateKey: DEV_KEY, rollup: made.rollup }), id + 1);
});

test('for practice, and after a stop in the middle', { skip, timeout: 60_000 }, async () => {
  const start = await pub.getBlockNumber();
  let done = null;
  await assert.rejects(
    deployV2({
      ...base(),
      mock: true,
      onStep: (d) => {
        done = d;
        if (d.results) throw new Error('the machine stops here');
      },
    }),
    /stops here/,
  );
  const between = await pub.getBlockNumber();
  const made = await deployV2({ ...base(), mock: true, done });
  assert.equal(await pub.getBlockNumber(), between + 1n, 'only what was missing');
  assert.equal(made.deployBlock, Number(start) + 1);
  assert.ok((await gasSince(start, CLERK_ADDRESS)) < DEPLOY_GAS.mock);
  const l1 = createL1V2({ ...base(), rollup: made.rollup, l2Id: await startL2({ ...base(), rollup: made.rollup }) });
  assert.equal(await l1.isMock(), true);
});

test('never on a chain where a vote could be meant seriously', async () => {
  await assert.rejects(deployV2({ rpcUrl: 'http://127.0.0.1:1', chainId: 1, privateKey: DEV_KEY }), /test chains only/);
});
