// NOT FOR PROFIT — civic public good, not a commercial product.
// What makes a site hold civic votes without anybody typing a setting: the contract on its
// practice chain, and an L2 of its own on a public network, for which a local chain stands in.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { createPublicClient, createWalletClient, http, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

import { createRollupClientV2 } from '../src/rollup/clientV2.mjs';
import { ensureLocalRollup } from '../src/rollup/localChain.mjs';
import { gasOfAnElection, lasts, Purse } from '../src/rollup/purse.mjs';
import { nextStatus, saveVotingMode, startNext, votingSetupStatus } from '../src/votingSetup.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');
let anvils = null;
try {
  anvils = await import('../../../l2/rollup/test/helpers/anvil.mjs');
} catch {
  /* the L2 workspace is not here */
}
const skip = anvils?.foundryAvailable() ? false : 'Foundry not installed';

let dir;
let anvil;
let pub;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-own-'));
  if (skip) return;
  anvil = await anvils.startAnvil();
  pub = createPublicClient({ transport: http(anvil.rpcUrl), cacheTime: 0 });
  // The registry's way to add a network: here the local chain, as if it were a public one.
  const file = path.join(dir, 'networks.json');
  await writeFile(file, JSON.stringify({ networks: [{ id: 'town', name: 'Town chain', chainId: 31337, kind: 'test', builtIn: false, civicVotes: { available: true }, rollup: { address: null, version: 2 }, browserRpcs: [anvil.rpcUrl] }] }));
  process.env.ZK_VOTING_NETWORKS_FILE = file;
});
after(async () => {
  delete process.env.ZK_VOTING_NETWORKS_FILE;
  await anvil?.stop();
  await rm(dir, { recursive: true, force: true });
});

const send = async (to, ether) => {
  const wallet = createWalletClient({ account: privateKeyToAccount(anvils.DEV_KEY), chain: foundry, transport: http(anvil.rpcUrl) });
  await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to, value: parseEther(ether) }) });
};

test('the site puts the contract on its practice chain, once', { skip, timeout: 60_000 }, async () => {
  const at = path.join(dir, 'practice');
  install.writeVotingConfig(at, { mode: 'local-test' });
  const stamp = install.votingConfigStamp(at);
  const first = await ensureLocalRollup({ dir: at, rpcUrl: anvil.rpcUrl });
  assert.equal(first.made, true);
  assert.notEqual(install.votingConfigStamp(at), stamp, 'the l2 container sees that there is something new');
  const { env } = install.installEnv({ INSTALL_DIR: at }, { role: 'node' });
  const client = createRollupClientV2({ version: 2, l1Rpc: anvil.rpcUrl, chainId: 31337, address: first.record.rollup, l2Id: first.record.l2Id, privateKey: env.ROLLUP_PRIVATE_KEY });
  assert.equal(await client.isMock(), true);
  assert.equal(await client.isOperator(privateKeyToAccount(env.OPERATOR_PRIVATE_KEY).address), true);

  const block = await pub.getBlockNumber();
  assert.deepEqual(await ensureLocalRollup({ dir: at, rpcUrl: anvil.rpcUrl }), { record: first.record, made: false });
  assert.equal(await pub.getBlockNumber(), block, 'nothing is sent the second time');
  // The chain has lost its state: the record names a contract that is not there.
  install.writeJsonFile(at, install.INSTALL_FILES.localRollup, { ...first.record, rollup: '0x00000000000000000000000000000000000000aa' });
  assert.equal((await ensureLocalRollup({ dir: at, rpcUrl: anvil.rpcUrl })).made, true);
  await assert.rejects(ensureLocalRollup({ dir: at, rpcUrl: 'http://127.0.0.1:1', waitMs: 0 }), /does not answer/);
});

test('a public network: choose it, send ETH, start the L2, and it is in use', { skip, timeout: 120_000 }, async () => {
  const deps = { installDir: path.join(dir, 'public'), store: { listElections: () => [] } };
  install.writeVotingConfig(deps.installDir, { mode: 'polls' });
  const env = {};
  assert.deepEqual(await saveVotingMode(deps, { mode: 'shared', network: 'town', l1Rpc: anvil.rpcUrl, practice: true }, { env }), { applied: false, mode: 'shared', network: 'town' });

  let next = await nextStatus(deps, { env });
  assert.equal(next.enough, false);
  assert.equal(next.ownContract, true);
  assert.ok(BigInt(next.neededWei) > BigInt(next.startWei));
  await assert.rejects(startNext(deps, { env }), (err) => err.extra.code === 'SETUP_NOT_FUNDED');
  await send(next.account, '1');
  next = await nextStatus(deps, { env });
  assert.equal(next.enough, true);

  let done = null;
  const work = startNext(deps, { env, onDone: (made) => (done = made) });
  // Not before the first step: nothing is said twice, and nobody can press the button twice.
  await new Promise((r) => setTimeout(r, 30));
  assert.match(String((await nextStatus(deps, { env }).catch(() => ({ doing: 'over' }))).doing), /contract|l2|over/);
  await work;
  assert.ok(done.l2Id >= 1);
  assert.equal(votingSetupStatus(deps, env).next, null);
  const status = votingSetupStatus(deps, env);
  assert.deepEqual([status.mode, status.network, status.l2Id, status.contract, status.practice], ['shared', 'town', done.l2Id, done.contract, true]);

  // What the two containers start with.
  const site = install.installEnv({ INSTALL_DIR: deps.installDir }, { role: 'node' }).env;
  const l2 = install.installEnv({ INSTALL_DIR: deps.installDir }).env;
  const client = createRollupClientV2({ version: Number(site.ROLLUP_VERSION), l1Rpc: site.L1_RPC, chainId: Number(site.L1_CHAIN_ID), address: site.ROLLUP_ADDRESS, l2Id: Number(site.ROLLUP_L2_ID), privateKey: site.ROLLUP_PRIVATE_KEY });
  const operator = privateKeyToAccount(l2.OPERATOR_PRIVATE_KEY).address;
  assert.equal(await client.isOperator(operator), true);

  // The purse: one account is filled by people, the other by it.
  client.l2Status = async () => ({ operator });
  const purse = new Purse({ client, nowFn: () => 1e6 });
  const paid = await purse.share();
  assert.equal(paid.to, operator);
  const look = await purse.look();
  assert.ok(look.operatorWei * 10n >= gasOfAnElection(true).operator * BigInt(look.gasPriceWei) * 14n);
  assert.equal(look.level, 'ok');
  assert.equal(await purse.share({ force: true }), null, 'it has enough now');
  // While people vote it may make a batch every now and then, and gets the money for that beforehand.
  const more = await purse.share({ force: true, going: 1 });
  assert.equal(more.to, operator);
  const full = gasOfAnElection(true, { full: true }).operator;
  assert.ok(full > gasOfAnElection(true).operator * 2n);
  assert.ok((await purse.look()).operatorWei * 10n >= full * BigInt(look.gasPriceWei) * 14n);
  client.l2Status = async () => ({ operator: '0x00000000000000000000000000000000000000aa' });
  assert.equal(await new Purse({ client, nowFn: () => 1e6 }).share(), null, 'nobody else is paid, whoever claims to be the operator');

  // Other servers may be named later without starting anything again.
  assert.deepEqual(await saveVotingMode(deps, { mode: 'shared', network: 'town', l1Rpc: '', relay: 'https://relay.example' }, { env }), { applied: true, mode: 'shared', network: 'town' });
  assert.equal(install.installEnv({ INSTALL_DIR: deps.installDir }, { role: 'node' }).env.L2_RELAY_URL, 'https://relay.example');
  assert.equal(votingSetupStatus(deps, env).l2Id, done.l2Id);
});

test('it goes on where it stopped', { skip, timeout: 60_000 }, async () => {
  const deps = { installDir: path.join(dir, 'stopped'), store: { listElections: () => [] } };
  await saveVotingMode(deps, { mode: 'shared', network: 'town', l1Rpc: anvil.rpcUrl, practice: true }, { env: {} });
  const { account } = await nextStatus(deps, { env: {} });
  await send(account, '1');
  // Two parts of the contract are there; then the server went down.
  const file = install.INSTALL_FILES.nextVoting;
  const { deployV2 } = await import('../../../l2/rollup/v2/deploy.mjs');
  await deployV2({
    rpcUrl: anvil.rpcUrl,
    chainId: 31337,
    privateKey: install.ensureKey(deps.installDir, 'node'),
    mock: true,
    env: {},
    onStep: (making) => {
      install.writeJsonFile(deps.installDir, file, { ...install.readJsonFile(deps.installDir, file), making });
      if (making.forcedBallots) throw new Error('power cut');
    },
  }).catch(() => {});
  const { batches } = install.readJsonFile(deps.installDir, file).making;
  const before = await pub.getTransactionCount({ address: account });
  let done;
  await startNext(deps, { env: {}, onDone: (made) => (done = made) });
  assert.equal((await pub.getTransactionCount({ address: account })) - before, 4, 'two parts, the L2, its operator');
  assert.ok(done.contract && batches);
});

test('how long money lasts', () => {
  const gasPriceWei = 10n ** 9n;
  const one = BigInt(lasts({ balanceWei: 0n, gasPriceWei, practice: false }).electionWei);
  assert.deepEqual(
    [one, one * 3n, one / 2n, one / 10n].map((balanceWei) => {
      const { level, electionsLeft } = lasts({ balanceWei, gasPriceWei, practice: false });
      return [level, electionsLeft];
    }),
    [['ok', 1], ['ok', 3], ['low', 0.5], ['empty', 0.1]],
  );
});

test('the overview says who has to make the proofs', async () => {
  const { siteOverview } = await import('../src/siteOverview.mjs');
  const { addMachine, setHere } = await import('../src/provers.mjs');
  const deps = { installDir: path.join(dir, 'overview'), config: {}, store: { data: { users: [] }, listElections: () => [] } };
  const settled = { mode: 'shared', network: 'sepolia', chainId: 11155111, l1Rpc: 'https://rpc.example', rollupAddress: `0x${'11'.repeat(20)}`, rollupVersion: 2, l2Id: 1, deployBlock: 1 };
  const line = (id) => siteOverview(deps).todo.find((t) => t.id === id);
  install.writeVotingConfig(deps.installDir, { ...settled, practice: true });
  setHere(deps, false);
  assert.equal(line('proofs'), undefined, 'a practice contract wants none');
  assert.match(line('voting').text, /for practice: the contract there takes/);
  install.writeVotingConfig(deps.installDir, settled);
  assert.match(line('proofs').text, /^Nobody makes the proofs/);
  addMachine(deps, 'box');
  assert.equal(line('proofs'), undefined);
  assert.equal(siteOverview(deps).todo.filter((t) => t.id === 'voting').length, 1);
});
