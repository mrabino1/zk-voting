// NOT FOR PROFIT — a token poll on a real Ethereum node (Anvil) with the real vote token:
// deploy, delegate, vote, sell, tally, and check the published pack against the chain.
// The other token tests use a chain in memory; this one is about the wire.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createPublicClient, createWalletClient, http, parseAbi, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

import { ballotTypedData } from '../src/pollTypedData.mjs';
import { createApp } from '../src/server.mjs';
import { createTokenRegistry } from '../src/tokenSource.mjs';
import { verifyPollBundle } from '../../../tools/auditor/verifyPoll.mjs';
import { CLERK_KEY, CONTRACTS, DEV_KEY, OPERATOR_KEY, foundryAvailable, startAnvil } from '../../../l2/rollup/test/helpers/anvil.mjs';
import { apiFor, listen, login } from './poll-fixture.mjs';

const skip = foundryAvailable() ? false : process.env.CI === 'true' ? false : 'Foundry not installed';
const ABI = parseAbi(['function transfer(address,uint256) returns (bool)', 'function delegate(address)']);
const forge = [process.env.FORGE_BIN, path.join(os.homedir(), '.foundry/bin/forge'), 'forge'].filter(Boolean);

describe('token polls on Anvil', { skip }, () => {
  const [owner, alice, bob] = [DEV_KEY, OPERATOR_KEY, CLERK_KEY].map((key) => privateKeyToAccount(key));
  const clock = { t: 0 };
  let anvil;
  let node;
  let token;
  let startBlock;

  const send = async (account, functionName, args) => {
    const wallet = createWalletClient({ account, chain: foundry, transport: http(anvil.rpcUrl) });
    const hash = await wallet.writeContract({ address: token, abi: ABI, functionName, args });
    await createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) }).waitForTransactionReceipt({ hash });
  };
  const finalize = () => anvil.rpc('anvil_mine', ['0x46']);

  before(async () => {
    anvil = await startAnvil();
    await anvil.rpc('anvil_mine', ['0x5']);
    let out = '';
    for (const bin of forge) {
      try {
        out = execFileSync(
          bin,
          ['create', 'src/token/SignalVotesToken.sol:SignalVotesToken', '--rpc-url', anvil.rpcUrl, '--private-key', DEV_KEY,
            '--broadcast', '--json', '--constructor-args', 'Signal', 'SIG', owner.address, parseEther('1000').toString()],
          { cwd: CONTRACTS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        );
        break;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    const deployed = JSON.parse(out.slice(out.indexOf('{')));
    token = deployed.deployedTo;
    startBlock = BigInt(await anvil.rpc('eth_blockNumber'));
    await send(owner, 'transfer', [alice.address, parseEther('100')]);
    await send(owner, 'transfer', [bob.address, parseEther('50')]);
    await send(alice, 'delegate', [bob.address]);
    await send(bob, 'delegate', [bob.address]);
    await finalize();
    clock.t = await anvil.now();
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-anvil-poll-'));
    // The same node twice: two endpoints that must agree on every answer.
    const tokenRpcs = { 31337: { primary: anvil.rpcUrl, secondary: `${anvil.rpcUrl}/` } };
    const created = await createApp({
      dataDir,
      pollsEnabled: true,
      allowDevLogin: true,
      nowFn: () => clock.t,
      disclosureIntervalSeconds: 0,
      tokenRegistry: createTokenRegistry({ tokenRpcs, headTtlMs: 0 }),
      votingTokenAddress: token,
      votingTokenChainId: 31337,
      votingTokenStartBlock: startBlock.toString(),
    });
    const server = await listen(created.app);
    node = { ...created, server, dataDir, api: apiFor(`http://127.0.0.1:${server.address().port}`) };
  });

  after(async () => {
    if (node) {
      await node.pollTally.idle();
      await new Promise((resolve) => node.server.close(resolve));
      await rm(node.dataDir, { recursive: true, force: true });
    }
    anvil?.stop();
  });

  async function openPoll(jar, extra) {
    const created = await node.api('POST', '/api/polls', {
      jar,
      body: {
        title: 'Real chain', pollType: 'plurality', startTime: clock.t, cutoffTime: clock.t + 600,
        options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }], ...extra,
      },
    });
    assert.equal(created.status, 201, created.text);
    const scheduled = await node.api('POST', `/api/polls/${created.json.poll.id}/schedule`, { jar, body: { startNow: true } });
    assert.equal(scheduled.status, 200, scheduled.text);
    return scheduled.json;
  }

  async function cast(poll, account, choiceIndexes) {
    const issuedAt = clock.t;
    const sig = await account.signTypedData(ballotTypedData(poll, { voter: account.address, choiceIndexes, issuedAt }));
    return node.api('POST', `/api/polls/${poll.id}/ballots`, { body: { voter: account.address, choices: choiceIndexes, issuedAt, sig } });
  }

  test('delegated votes and held balances: cast, sell, tally, audit', async () => {
    const { jar } = await login(node.api, 'admin');
    const votes = await openPoll(jar, { weightSource: 'erc20_votes' });
    assert.equal(votes.snapshotLeafCount, 1, 'only bob has power: alice delegated to bob, the owner to nobody');
    const hold = await openPoll(jar, {});

    assert.equal((await cast(votes, bob, [0])).status, 201);
    const undelegated = await cast(votes, alice, [1]);
    assert.equal(undelegated.json.code, 'NO_POWER', undelegated.text);
    assert.equal((await cast(hold, alice, [0])).status, 201);
    assert.equal((await cast(hold, bob, [1])).status, 201);
    await send(alice, 'transfer', [owner.address, parseEther('60')]);

    const directory = await node.api('GET', '/api/delegates');
    assert.equal(directory.json.delegatorCounts, 'ready', directory.text);

    await anvil.warp(700);
    await finalize();
    clock.t = await anvil.now();
    const counts = {};
    for (const [name, poll] of Object.entries({ votes, hold })) {
      const tallied = await node.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar });
      assert.equal(tallied.status, 200, tallied.text);
      counts[name] = tallied.json.counts;
      const pack = (await node.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
      const report = await verifyPollBundle(pack, { offline: false, rpcUrl: anvil.rpcUrl });
      assert.equal(report.status, 'verified', report.errors.join('; '));
    }
    assert.deepEqual(counts.votes, { a: parseEther('150').toString(), b: '0', abstain: '0' });
    assert.deepEqual(counts.hold, { a: parseEther('40').toString(), b: parseEther('50').toString(), abstain: '0' });
  });
});
