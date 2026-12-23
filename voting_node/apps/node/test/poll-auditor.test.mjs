// NOT FOR PROFIT — auditor pack for token polls, offline and with the mock chain.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';

import { CONTRACT_WALLET_UNVERIFIED, verifyPollBundle } from '../../../tools/auditor/verifyPoll.mjs';
import {
  ballotsRootOf,
  canonicalPollParams,
  hashCanonical,
  pollDecisionRule,
  pollWeighting,
  resultHashOf,
} from '../src/pollTypedData.mjs';
import { evaluatePoll, publicPollTally } from '../src/weightedTally.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

async function scheduledPoll(fx) {
  const admin = await login(fx.api, 'admin');
  const created = await fx.api('POST', '/api/polls', {
    jar: admin.jar,
    body: {
      title: 'Audit me',
      pollType: 'plurality',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      startTime: fx.clock.t - 10,
      cutoffTime: fx.clock.t + 400,
      jurisdictionId: 'demo',
    },
  });
  assert.equal(created.status, 201, created.text);
  const scheduled = await fx.api('POST', `/api/polls/${created.json.poll.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
  assert.equal(scheduled.status, 200, scheduled.text);
  return { admin, poll: scheduled.json };
}

async function closeTally(fx, poll, admin) {
  fx.chain.mine({ timestamp: BigInt(fx.clock.t + 400) });
  const close = await fx.chain.blockBeforeTimestamp(fx.clock.t + 400);
  fx.chain.finalizeThrough(close.number + 1n);
  fx.clock.t += 400;
  const tallied = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
  assert.equal(tallied.status, 200, tallied.text);
  return tallied.json;
}

async function signedCast(fx, poll, account) {
  const typed = await fx.api(
    'GET',
    `/api/polls/${poll.id}/typed-data?address=${account.address}&choices=0&issuedAt=${fx.clock.t}`,
  );
  const message = {
    ...typed.json.typedData.message,
    zkVotingChainId: BigInt(typed.json.typedData.message.zkVotingChainId),
    issuedAt: BigInt(typed.json.typedData.message.issuedAt),
  };
  const sig = await account.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollBallot',
    message,
  });
  const cast = await fx.api('POST', `/api/polls/${poll.id}/ballots`, {
    body: { voter: account.address, choices: [0], sig, issuedAt: fx.clock.t },
  });
  assert.equal(cast.status, 201, cast.text);
}

function cliVerify(bundle, extra = []) {
  return (async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-poll-cli-'));
    const file = path.join(dir, 'pack.json');
    await writeFile(file, JSON.stringify(bundle));
    const run = spawnSync(process.execPath, ['tools/auditor/cli.mjs', 'verify', '--file', file, '--offline', ...extra], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    await rm(dir, { recursive: true, force: true });
    return run;
  })();
}

async function talliedPack() {
  const fx = await startPollNode();
  const a = freshAccount();
  fx.chain.mint(a.address, 100n);
  fx.chain.mine({ timestamp: 1_700_000_050n });
  const admin = await login(fx.api, 'admin');
  const created = await fx.api('POST', '/api/polls', {
    jar: admin.jar,
    body: {
      title: 'Audit me',
      pollType: 'plurality',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      startTime: fx.clock.t - 10,
      cutoffTime: fx.clock.t + 400,
      jurisdictionId: 'demo',
    },
  });
  const poll = created.json.poll;
  await fx.api('POST', `/api/polls/${poll.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
  const typed = await fx.api(
    'GET',
    `/api/polls/${poll.id}/typed-data?address=${a.address}&choices=0&issuedAt=${fx.clock.t}`,
  );
  const message = {
    ...typed.json.typedData.message,
    zkVotingChainId: BigInt(typed.json.typedData.message.zkVotingChainId),
    issuedAt: BigInt(typed.json.typedData.message.issuedAt),
  };
  const sig = await a.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollBallot',
    message,
  });
  const cast = await fx.api('POST', `/api/polls/${poll.id}/ballots`, {
    body: { voter: a.address, choices: [0], sig, issuedAt: fx.clock.t },
  });
  assert.equal(cast.status, 201, cast.text);
  fx.chain.mine({ timestamp: BigInt(fx.clock.t + 400) });
  const close = await fx.chain.blockBeforeTimestamp(fx.clock.t + 400);
  fx.chain.finalizeThrough(close.number + 1n);
  fx.clock.t += 400;
  const tallied = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
  assert.equal(tallied.status, 200, tallied.text);
  const pack = await fx.api('GET', `/api/polls/${poll.id}/artifacts`);
  return { fx, bundle: pack.json };
}

describe('token poll auditor', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('offline and rpc verification pass, and tampers fail', async () => {
    const { fx, bundle } = await talliedPack();
    stops.push(() => fx.stop());
    const offline = await verifyPollBundle(bundle, { offline: true });
    assert.equal(offline.ok, true, offline.errors.join('; '));
    assert.equal(offline.status, 'consistent', 'without a chain the weights are only claims');
    assert.match(offline.notChecked.join(' '), /weights/);
    const rpc = await verifyPollBundle(bundle, { offline: false, source: fx.chain });
    assert.equal(rpc.ok, true, rpc.errors.join('; '));
    assert.equal(rpc.status, 'verified');
    assert.deepEqual(rpc.notChecked, []);

    const weight = structuredClone(bundle);
    weight.ballots[0].finalWeight = '1';
    weight.result.resultHash = `0x${'11'.repeat(32)}`;
    const badWeight = await verifyPollBundle(weight, { offline: false, source: fx.chain });
    assert.equal(badWeight.ok, false);

    const touched = structuredClone(bundle);
    touched.ballots[0].touchedBlocks = [999];
    const badTouch = await verifyPollBundle(touched, { offline: false, source: fx.chain });
    assert.equal(badTouch.ok, false);

    const sig = structuredClone(bundle);
    sig.ballots[0].sig = `0x${'ab'.repeat(65)}`;
    const badSig = await verifyPollBundle(sig, { offline: true });
    assert.equal(badSig.ok, false);

    const choice = structuredClone(bundle);
    choice.ballots[0].choices = ['b'];
    const badChoice = await verifyPollBundle(choice, { offline: true });
    assert.equal(badChoice.ok, false);

    const hash = structuredClone(bundle);
    hash.result.resultHash = `0x${'22'.repeat(32)}`;
    const badHash = await verifyPollBundle(hash, { offline: true });
    assert.equal(badHash.ok, false);

    const dup = structuredClone(bundle);
    dup.ballots.push({ ...dup.ballots[0] });
    const badDup = await verifyPollBundle(dup, { offline: true });
    assert.equal(badDup.ok, false);

    const dir = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-poll-auditor-'));
    const file = path.join(dir, 'pack.json');
    await writeFile(file, JSON.stringify(bundle));
    const cli = spawnSync(process.execPath, ['tools/auditor/cli.mjs', 'verify', '--file', file, '--offline'], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      encoding: 'utf8',
    });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    await rm(dir, { recursive: true, force: true });
  });

  test('a pack with changed rules, invented voters or recomputed results does not pass', async () => {
    const { fx, bundle } = await talliedPack();
    stops.push(() => fx.stop());
    const failsWith = async (change, pattern, options = { offline: true }) => {
      const forged = structuredClone(bundle);
      await change(forged);
      const got = await verifyPollBundle(forged, options);
      assert.equal(got.ok, false, String(pattern));
      assert.match(got.errors.join('; '), pattern);
    };
    const online = { offline: false, source: fx.chain };
    /** What a dishonest Node would do: change something, then recompute every hash after it. */
    const rehash = (forged) => {
      forged.params = canonicalPollParams(forged.poll);
      forged.poll.pollParamsHash = hashCanonical(forged.params);
      forged.pollParamsHash = forged.poll.pollParamsHash;
    };
    const recount = (forged) => {
      const counted = forged.ballots
        .filter((b) => b.status === 'counted')
        .map((b) => ({ choices: b.choices, answers: b.answers, weight: BigInt(b.finalWeight) }));
      forged.result = {
        ...publicPollTally({
          pollId: forged.poll.id,
          closeBlock: forged.poll.closeBlock,
          math: evaluatePoll(forged.poll, counted, BigInt(forged.poll.totalSupplyAtClose)),
          withdrawnWeight: 0n,
          ballotsRoot: ballotsRootOf(forged.ballots),
          weighting: pollWeighting(forged.poll),
          decisionRule: pollDecisionRule(forged.poll),
        }),
      };
      forged.result.resultHash = resultHashOf(forged.result);
    };

    // A quorum added after the vote: the hash gives it away, and with a new hash the signatures do.
    await failsWith((f) => (f.poll.quorum = { mode: 'absolute', value: '1000000' }), /pollParamsHash/);
    await failsWith((f) => {
      f.poll.quorum = { mode: 'absolute', value: '1000000' };
      rehash(f);
      recount(f);
    }, /signature does not match voter/);
    // Swapped labels.
    await failsWith((f) => {
      [f.poll.options[0].label, f.poll.options[1].label] = [f.poll.options[1].label, f.poll.options[0].label];
    }, /ballotSpecHash/);
    // A ballot made up from an address that never signed.
    await failsWith((f) => {
      f.ballots.push({ ...f.ballots[0], voter: freshAccount().address, finalWeight: '5000', provisionalWeight: '5000' });
      f.ballotCount = 2;
      recount(f);
    }, /ballotDigest|signature/);
    // More weight than the address held: only the chain knows.
    const heavy = (f) => {
      f.ballots[0].finalWeight = '900';
      f.ballots[0].provisionalWeight = '900';
      f.ballots[0].closeBalance = '900';
      recount(f);
    };
    const claim = structuredClone(bundle);
    heavy(claim);
    assert.equal((await verifyPollBundle(claim, { offline: true })).status, 'consistent', 'offline cannot see it, and says what it did not check');
    await failsWith(heavy, /final weight does not match chain/, online);
    // An honest-looking ballot dropped from the count.
    await failsWith((f) => {
      f.ballots[0].status = 'withdrawn_by_transfer';
      recount(f);
    }, /status withdrawn_by_transfer does not follow/);
    // Another close block, or another supply (a quorum in percent depends on it).
    await failsWith((f) => {
      f.poll.closeBlock += 1;
      recount(f);
    }, /closeBlock is not the last block before the cutoff/, online);
    await failsWith((f) => {
      f.poll.totalSupplyAtClose = '7';
      recount(f);
    }, /total supply does not match chain/, online);
  });

  test('a pack downloaded inside the disclosure hour reports pending disclosure, then verifies', async () => {
    const fx = await startPollNode({ disclosureIntervalSeconds: 3600 });
    stops.push(() => fx.stop());
    const hour = fx.clock.t - (fx.clock.t % 3600);
    fx.clock.t = hour + 10;
    const a = freshAccount();
    fx.chain.mint(a.address, 40n);
    fx.chain.mine({ timestamp: BigInt(fx.clock.t - 5) });
    const { admin, poll } = await scheduledPoll(fx);
    await signedCast(fx, poll, a);

    const open = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
    assert.equal(open.complete, false);
    assert.equal(open.ballotCount, 1);
    assert.equal(open.ballots.length, 0);
    assert.equal(open.pendingDisclosure.undisclosedBallots, 1);
    assert.equal(open.pendingDisclosure.completeAfter, hour + 3600);

    const result = await closeTally(fx, poll, admin);
    assert.ok(fx.clock.t < hour + 3600, 'the tally ran inside the ballot\'s disclosure hour');
    const early = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
    assert.equal(early.result.resultHash, result.resultHash);
    assert.equal(early.complete, false);
    const pending = await verifyPollBundle(early, { offline: true });
    assert.equal(pending.ok, true, pending.errors.join('; '));
    assert.equal(pending.status, 'pending_disclosure');
    assert.equal(pending.complete, false);
    assert.match(pending.pendingDisclosure.note, /pending disclosure/);
    const cliPending = await cliVerify(early);
    assert.equal(cliPending.status, 3, cliPending.stdout + cliPending.stderr);
    assert.match(cliPending.stdout, /pending_disclosure/);

    fx.clock.t = hour + 3600;
    const later = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
    assert.equal(later.complete, true);
    assert.equal(later.pendingDisclosure, null);
    assert.equal(later.ballots.length, 1);
    const full = await verifyPollBundle(later, { offline: true });
    assert.equal(full.ok, true, full.errors.join('; '));
    assert.equal(full.status, 'consistent');
    const cliFull = await cliVerify(later);
    assert.equal(cliFull.status, 0, cliFull.stdout + cliFull.stderr);

    // Hiding a ballot from a pack that says it is complete still fails.
    const cut = structuredClone(later);
    cut.ballots = [];
    cut.ballotCount = 0;
    const bad = await verifyPollBundle(cut, { offline: true });
    assert.equal(bad.ok, false);
  });

  test('ERC-1271 ballots: offline says unverified, --rpc asks the wallet at the block where the Node asked', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const wallet = freshAccount().address;
    let rule = () => true;
    const seen = [];
    fx.chain.setContractWallet(wallet, (hash, sig, block) => {
      seen.push(block);
      return rule(block);
    });
    fx.chain.mint(wallet, 25n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await scheduledPoll(fx);
    const typed = await fx.api('GET', `/api/polls/${poll.id}/typed-data?address=${wallet}&choices=1&issuedAt=${fx.clock.t}`);
    assert.equal(typed.status, 200, typed.text);
    const cast = await fx.api('POST', `/api/polls/${poll.id}/ballots`, {
      body: { voter: wallet, choices: [1], sig: `0x${'ab'.repeat(65)}`, issuedAt: fx.clock.t },
    });
    assert.equal(cast.status, 201, cast.text);
    await closeTally(fx, poll, admin);
    const bundle = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
    assert.equal(bundle.ballots[0].sigKind, 'erc1271');

    const offline = await verifyPollBundle(bundle, { offline: true });
    assert.equal(offline.ok, true, offline.errors.join('; '));
    assert.equal(offline.contractSignatures[0].status, CONTRACT_WALLET_UNVERIFIED);
    assert.equal(offline.summary.contractWalletsUnverified, 1);

    seen.length = 0;
    const atVote = await verifyPollBundle(bundle, { offline: false, source: fx.chain });
    assert.equal(atVote.ok, true, atVote.errors.join('; '));
    assert.deepEqual(atVote.contractSignatures[0], {
      ballot: 0,
      voter: bundle.ballots[0].voter,
      status: 'verified',
      at: 'checked_block',
      block: bundle.ballots[0].sigBlock,
    });
    assert.deepEqual(seen, [BigInt(bundle.ballots[0].sigBlock)], 'asked at the block where the Node asked');

    // A wallet that says yes only today did not say yes when the ballot was cast.
    rule = (block) => block == null;
    const later = await verifyPollBundle(bundle, { offline: false, source: fx.chain });
    assert.equal(later.ok, false);
    // Packs from before sigBlock was kept: the vote block, then the latest one.
    const older = structuredClone(bundle);
    delete older.ballots[0].sigBlock;
    const atLatest = await verifyPollBundle(older, { offline: false, source: fx.chain });
    assert.equal(atLatest.ok, true, atLatest.errors.join('; '));
    assert.equal(atLatest.contractSignatures[0].at, 'latest');

    rule = () => false;
    const rejected = await verifyPollBundle(bundle, { offline: false, source: fx.chain });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.contractSignatures[0].status, 'rejected');
    assert.ok(rejected.errors.some((e) => /erc1271 signature rejected/.test(e)));
  });

  test('auditor export-node and verify-node fetch a poll pack', async () => {
    const { fx, bundle } = await talliedPack();
    stops.push(() => fx.stop());
    const run = promisify(execFile);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'zk-voting-poll-export-'));
    const out = path.join(dir, 'poll-pack.json');
    const exported = await run(
      process.execPath,
      ['tools/auditor/cli.mjs', 'export-node', '--base', fx.base, '--poll', bundle.poll.id, '--out', out],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    assert.match(exported.stderr, /ok=true status=consistent/);
    const saved = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(saved.schema, 'zk-voting.auditor.poll.v1');
    assert.equal(saved.poll.id, bundle.poll.id);
    const verified = await run(
      process.execPath,
      ['tools/auditor/cli.mjs', 'verify-node', '--base', fx.base, '--poll', bundle.poll.id],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const report = JSON.parse(verified.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'consistent');
    assert.ok(report.notChecked.length > 0);
    assert.equal(report.pollId, bundle.poll.id);
    await rm(dir, { recursive: true, force: true });
  });
});

