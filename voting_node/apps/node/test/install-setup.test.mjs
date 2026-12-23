// NOT FOR PROFIT — civic public good, not a commercial product.
// A fork deployed with no hand-typed settings: platform-derived values, the shared install
// volume, the network registry, and the "How will civic votes be counted?" setup step.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { insecurePublicUrl, platformEnv } from '../src/platformEnv.mjs';
import { envLockedRollupSettings, forgetNext, networksForSetup, redactRpc, saveVotingMode, votingSetupStatus } from '../src/votingSetup.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-install-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('platformEnv (Coolify)', () => {
  test('fills the domain, public URL and proxy from Coolify', () => {
    const { env, derived } = platformEnv({ COOLIFY_FQDN: 'vote.example.org', COOLIFY_URL: 'https://vote.example.org' });
    assert.equal(env.VOTE_FQDN, 'vote.example.org');
    assert.equal(env.PUBLIC_BASE_URL, 'https://vote.example.org');
    assert.equal(env.TRUST_PROXY, '1');
    assert.deepEqual(Object.keys(derived).sort(), ['PUBLIC_BASE_URL', 'TRUST_PROXY', 'VOTE_FQDN']);
  });

  test('an explicit variable always wins', () => {
    const { env, derived } = platformEnv({ COOLIFY_FQDN: 'abc.sslip.io', VOTE_FQDN: 'vote.example.org', TRUST_PROXY: 'loopback' });
    assert.equal(env.VOTE_FQDN, 'vote.example.org');
    assert.equal(env.TRUST_PROXY, 'loopback');
    assert.equal(derived.VOTE_FQDN, undefined);
  });

  test('builds DATABASE_URL from the Postgres parts, escaping the password', () => {
    const { env } = platformEnv({ POSTGRES_USER: 'u', POSTGRES_PASSWORD: 'p@ss/w:rd', POSTGRES_DB: 'zk' });
    assert.equal(env.DATABASE_URL, 'postgres://u:p%40ss%2Fw%3Ard@db:5432/zk');
    assert.equal(platformEnv({ DATABASE_URL: 'postgres://x', POSTGRES_USER: 'u', POSTGRES_PASSWORD: 'p', POSTGRES_DB: 'd' }).env.DATABASE_URL, 'postgres://x');
  });

  test('keeps the first of several Coolify domains and flags plain http', () => {
    const { env } = platformEnv({ COOLIFY_FQDN: 'a.example.org,b.example.org', COOLIFY_URL: 'http://a.example.org,http://b.example.org' });
    assert.equal(env.VOTE_FQDN, 'a.example.org');
    assert.equal(insecurePublicUrl(env.PUBLIC_BASE_URL, env.VOTE_FQDN), true);
    assert.equal(insecurePublicUrl('http://localhost:3000', 'localhost'), false);
    assert.equal(insecurePublicUrl('https://a.example.org', 'a.example.org'), false);
  });
});

describe('install volume', () => {
  test('the ballot token is generated once and shared', async () => {
    const a = install.installEnv({ INSTALL_DIR: dir });
    const b = install.installEnv({ INSTALL_DIR: dir });
    assert.match(a.env.L2_BALLOT_TOKEN, /^[0-9a-f]{64}$/);
    assert.equal(a.env.L2_BALLOT_TOKEN, b.env.L2_BALLOT_TOKEN);
    const mode = (await stat(path.join(dir, install.INSTALL_FILES.ballotToken))).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(install.installEnv({ INSTALL_DIR: dir, L2_BALLOT_TOKEN: 'from-env' }).env.L2_BALLOT_TOKEN, 'from-env');
  });

  test('without INSTALL_DIR nothing changes', () => {
    const r = install.installEnv({ FOO: '1' });
    assert.deepEqual(r.env, { FOO: '1' });
    assert.deepEqual(r.sources, {});
  });

  test('the test chain mode fills the local rollup settings with public test keys', () => {
    install.writeVotingConfig(dir, { mode: 'local-test' });
    const { env } = install.installEnv({ INSTALL_DIR: dir });
    assert.equal(env.L1_RPC, 'http://l1:8545');
    assert.equal(env.L1_CHAIN_ID, '31337');
    assert.equal(env.ROLLUP_DEPLOYMENT_FILE, path.join(dir, 'rollup-v2.json'));
    const { isAnvilDevKey } = createRequire(import.meta.url)('@zk-voting/chain-client');
    assert.ok(isAnvilDevKey(env.ROLLUP_PRIVATE_KEY));
    assert.ok(isAnvilDevKey(env.OPERATOR_PRIVATE_KEY));
  });

  test('shared mode generates private keys that are not test keys', async () => {
    const sub = path.join(dir, 'shared');
    install.writeVotingConfig(sub, {
      mode: 'shared',
      network: 'sepolia',
      chainId: 11155111,
      l1Rpc: 'https://rpc.example',
      rollupAddress: '0x' + '1'.repeat(40),
      rollupVersion: 2,
      l2Id: 7,
      deployBlock: 12,
      browserRpcs: ['https://a.example', 'https://b.example'],
      relay: 'https://relay.example',
    });
    const { env } = install.installEnv({ INSTALL_DIR: sub });
    assert.equal(env.ROLLUP_VERSION, '2');
    assert.equal(env.ROLLUP_L2_ID, '7');
    assert.equal(env.ROLLUP_DEPLOY_BLOCK, '12');
    assert.equal(env.L1_BROWSER_RPCS, 'https://a.example,https://b.example');
    assert.equal(env.L2_RELAY_URL, 'https://relay.example');
    assert.match(env.ROLLUP_PRIVATE_KEY, /^0x[0-9a-f]{64}$/);
    assert.match(env.OPERATOR_PRIVATE_KEY, /^0x[0-9a-f]{64}$/);
    assert.notEqual(env.ROLLUP_PRIVATE_KEY, env.OPERATOR_PRIVATE_KEY);
    const { isAnvilDevKey } = createRequire(import.meta.url)('@zk-voting/chain-client');
    assert.equal(isAnvilDevKey(env.ROLLUP_PRIVATE_KEY), false);
    assert.equal(env.ROLLUP_ADDRESS, '0x' + '1'.repeat(40));
    assert.equal(env.L1_CHAIN_ID, '11155111');
    // Saving again keeps the same keys (funds already sent to them stay reachable).
    install.writeVotingConfig(sub, { mode: 'shared', network: 'sepolia', chainId: 11155111, l1Rpc: 'https://rpc2.example', rollupAddress: '0x' + '1'.repeat(40) });
    assert.equal(install.installEnv({ INSTALL_DIR: sub }).env.ROLLUP_PRIVATE_KEY, env.ROLLUP_PRIVATE_KEY);
    const key = (await stat(path.join(sub, install.INSTALL_FILES.nodeKey))).mode & 0o777;
    assert.equal(key, 0o600);
    assert.match(await readFile(path.join(sub, install.INSTALL_FILES.voting), 'utf8'), /rpc2\.example/);
  });
});

describe('settings from an older setup.sh', () => {
  // What it wrote into .env for the built-in chain; nobody typed it.
  const older = () => ({
    L1_RPC: 'http://l1:8545',
    ROLLUP_DEPLOYMENT_FILE: '/deployments/local.json',
    ROLLUP_PRIVATE_KEY: install.LOCAL_TEST_CHAIN.nodeKey,
    OPERATOR_PRIVATE_KEY_SET: '1',
    ZK_VOTING_ALLOW_MOCK_PROOFS: '1',
  });

  test('bring the site to the second rollup, and /setup may change them', async () => {
    const { recordFilled } = await import('../src/platformEnv.mjs');
    const sub = path.join(dir, 'older');
    const env = { INSTALL_DIR: sub, ...older() };
    const r = install.applyInstallEnv(env, { role: 'node' });
    assert.equal(r.mode, 'local-test');
    assert.equal(install.readVotingConfig(sub).mode, 'local-test');
    assert.equal(env.ROLLUP_DEPLOYMENT_FILE, path.join(sub, 'rollup-v2.json'));
    assert.equal(env.ZK_VOTING_ALLOW_MOCK_PROOFS, '');
    recordFilled(r.filled, 'setup');
    try {
      assert.deepEqual(envLockedRollupSettings(env), []);
    } finally {
      recordFilled(r.filled, undefined);
    }
    // The same in the l2 container, with its own key.
    const l2 = install.installEnv({ INSTALL_DIR: sub, ...older(), OPERATOR_PRIVATE_KEY: install.LOCAL_TEST_CHAIN.operatorKey }).env;
    assert.equal(l2.ROLLUP_DEPLOYMENT_FILE, path.join(sub, 'rollup-v2.json'));
  });

  test('but what somebody has typed stays', () => {
    const own = { INSTALL_DIR: path.join(dir, 'typed'), ROLLUP_ADDRESS: '0x' + '2'.repeat(40), ROLLUP_PRIVATE_KEY: install.LOCAL_TEST_CHAIN.nodeKey };
    const { env, mode } = install.installEnv(own, { role: 'node' });
    assert.equal(mode, null);
    assert.equal(env.ROLLUP_ADDRESS, own.ROLLUP_ADDRESS);
    assert.equal(env.L1_RPC, 'http://l1:8545', 'compose used to say this');
  });
});

describe('network registry', () => {
  test('lists the practice chain, the test networks and mainnet', () => {
    const nets = networksForSetup();
    assert.deepEqual(
      nets.map((n) => [n.id, n.chainId, n.available, n.ownContract]),
      [
        ['local-test', 31337, true, false],
        ['sepolia', 11155111, true, true],
        ['hoodi', 560048, true, true],
        ['mainnet', 1, false, false],
      ],
    );
    for (const n of nets.filter((x) => !x.builtIn)) {
      assert.ok(n.browserRpcs.length >= 2 && n.browserRpcs.every((url) => url.startsWith('https://')), n.id);
      if (!n.available) assert.ok(n.availabilityNote.length > 20, `${n.id} explains why it is unavailable`);
    }
  });
});

describe('where civic votes are counted', () => {
  const store = (elections = []) => ({ listElections: () => elections });
  const okRpc = (chainId) => async () => ({ ok: true, json: async () => ({ result: `0x${chainId.toString(16)}` }) });

  test('polls only needs nothing', async () => {
    const sub = path.join(dir, 'polls');
    const saved = await saveVotingMode({ installDir: sub, store: store() }, { mode: 'polls' }, { env: {} });
    assert.deepEqual(saved, { applied: true, mode: 'polls', network: null });
    assert.equal(votingSetupStatus({ installDir: sub, store: store() }, {}).mode, 'polls');
  });

  test('the practice chain must actually be running', async () => {
    const sub = path.join(dir, 'lt');
    await assert.rejects(
      saveVotingMode({ installDir: sub, store: store() }, { mode: 'local-test' }, { env: {}, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }),
      (err) => err.extra.code === 'SETUP_TEST_CHAIN_DOWN',
    );
    const saved = await saveVotingMode({ installDir: sub, store: store() }, { mode: 'local-test' }, { env: {}, fetchImpl: okRpc(31337) });
    assert.equal(saved.applied, true);
  });

  test('a public network is only prepared; what is in use stays', async () => {
    const sub = path.join(dir, 'prepared');
    const deps = { installDir: sub, store: store() };
    install.writeVotingConfig(sub, { mode: 'local-test' });
    const good = { mode: 'shared', network: 'sepolia', l1Rpc: 'https://rpc.example/v2/SECRETKEY123456' };
    const saved = await saveVotingMode(deps, good, { env: {}, fetchImpl: okRpc(11155111) });
    assert.deepEqual(saved, { applied: false, mode: 'shared', network: 'sepolia' });
    const status = votingSetupStatus(deps, {});
    assert.equal(status.mode, 'local-test');
    assert.deepEqual(status.next, { network: 'sepolia', practice: true });
    assert.doesNotMatch(JSON.stringify(status), /SECRETKEY/);
    const next = install.readJsonFile(sub, 'voting-next.json');
    assert.equal(next.browserRpcs.length, 2);
    assert.equal((await stat(path.join(sub, 'voting-next.json'))).mode & 0o777, 0o600);
    // An empty address means the one that is saved.
    await saveVotingMode(deps, { ...good, l1Rpc: '', practice: false }, { env: {}, fetchImpl: okRpc(11155111) });
    assert.equal(install.readJsonFile(sub, 'voting-next.json').l1Rpc, good.l1Rpc);
    assert.equal(votingSetupStatus(deps, {}).next.practice, false);
    forgetNext(deps);
    assert.equal(votingSetupStatus(deps, {}).next, null);
  });

  test('what is not right is said in words', async () => {
    const save = (body, chainId = 11155111) => saveVotingMode({ installDir: path.join(dir, 'w'), store: store() }, { mode: 'shared', network: 'sepolia', l1Rpc: 'https://x', ...body }, { env: {}, fetchImpl: okRpc(chainId) });
    const refused = (code) => (err) => err.extra.code === code;
    await assert.rejects(save({ network: 'mainnet' }, 1), (err) => err.extra.code === 'SETUP_NETWORK_UNAVAILABLE' && /audited/i.test(err.message));
    await assert.rejects(save({ network: 'nowhere' }), refused('SETUP_BAD_NETWORK'));
    await assert.rejects(save({}, 1), refused('SETUP_RPC_WRONG_CHAIN'));
    await assert.rejects(save({ l1Rpc: '' }), refused('SETUP_BAD_RPC'));
    await assert.rejects(save({ l1Rpc: 'http://rpc.example.org' }), refused('SETUP_BAD_RPC'));
    await assert.rejects(save({ browserRpcs: ' ' }), refused('SETUP_BAD_BROWSER_RPC'));
    await assert.rejects(save({ relay: 'ftp://relay' }), refused('SETUP_BAD_RELAY'));
    await assert.rejects(saveVotingMode({ installDir: '', store: store() }, { mode: 'polls' }, { env: {} }), refused('SETUP_NO_INSTALL_DIR'));
    // A node of one's own, next door.
    for (const url of ['http://10.0.0.5:8545', 'http://geth:8545', 'http://192.168.1.4:8545']) await save({ l1Rpc: url });
  });

  test('settings fixed in the environment are left alone', async () => {
    await assert.rejects(
      saveVotingMode({ installDir: path.join(dir, 'e'), store: store() }, { mode: 'polls' }, { env: { ROLLUP_ADDRESS: '0xabc' } }),
      (err) => err.extra.code === 'SETUP_ROLLUP_FIXED_BY_ENV' && err.extra.locked.includes('ROLLUP_ADDRESS'),
    );
  });

  test('nothing moves away from a vote that is going on; counted ones do not hold it', async () => {
    const sub = path.join(dir, 'pub');
    install.writeVotingConfig(sub, { mode: 'local-test' });
    const vote = { id: 'e1', title: 'Charter', rollup: { version: 2, plan: '{}', electionId: 3 } };
    const change = (elections) => saveVotingMode({ installDir: sub, store: store(elections) }, { mode: 'polls' }, { env: {} });
    await assert.rejects(change([vote]), (err) => err.extra.code === 'SETUP_CIVIC_VOTES_UNFINISHED' && /Charter/.test(err.message));
    await change([
      { ...vote, rollup: { ...vote.rollup, result: { status: 'counted' } } },
      { ...vote, cancelled: true },
      // On the first rollup, which stays where it is; and a draft, which goes along.
      { id: 'e2', title: 'Old', rollup: { electionId: 1 } },
      { id: 'e3', title: 'Draft', rollup: { version: 2, room: '0x00' } },
    ]);
    assert.equal(install.readVotingConfig(sub).mode, 'polls');
  });

  test('RPC URLs are shown without provider credentials', () => {
    assert.equal(redactRpc('https://eth-sepolia.example.com/v2/SECRETKEY123456'), 'https://eth-sepolia.example.com/v2/SE…');
    assert.equal(redactRpc('https://rpc.example?key=abc'), 'https://rpc.example/?…');
  });
});

describe('review fixes', () => {
  test('a pinned VOTE_FQDN keeps its own https public URL, not Coolify\'s test domain', () => {
    const { env, derived } = platformEnv({ COOLIFY_FQDN: 'abc.sslip.io', COOLIFY_URL: 'http://abc.sslip.io', VOTE_FQDN: 'vote.city.org' });
    assert.equal(env.PUBLIC_BASE_URL, undefined);
    assert.equal(derived.PUBLIC_BASE_URL, undefined);
  });

  test('an unusable Coolify domain is skipped instead of failing start-up', () => {
    assert.equal(platformEnv({ COOLIFY_FQDN: '10.0.0.5' }).env.VOTE_FQDN, undefined);
    assert.equal(platformEnv({ COOLIFY_FQDN: 'https://vote.example.org:443/x' }).env.VOTE_FQDN, 'vote.example.org');
  });

  test('the practice chain never waives the eligibility proofs of polls', () => {
    const sub = path.join(dir, 'roles');
    install.writeVotingConfig(sub, { mode: 'local-test' });
    for (const role of ['node', 'l2']) assert.equal(install.installEnv({ INSTALL_DIR: sub }, { role }).env.ZK_VOTING_ALLOW_MOCK_PROOFS, undefined);
  });

  test('an operator key set for l2 locks the rollup choice', async () => {
    await assert.rejects(
      saveVotingMode({ installDir: path.join(dir, 'opk'), store: { listElections: () => [] } }, { mode: 'polls' }, { env: { OPERATOR_PRIVATE_KEY_SET: '1' } }),
      (err) => err.extra.code === 'SETUP_ROLLUP_FIXED_BY_ENV' && err.extra.locked.includes('OPERATOR_PRIVATE_KEY'),
    );
  });

  test('a leftover empty secret file does not wedge start-up', async () => {
    const { writeFileSync } = await import('node:fs');
    const sub = await mkdtemp(path.join(os.tmpdir(), 'zkv-empty-'));
    writeFileSync(path.join(sub, install.INSTALL_FILES.ballotToken), '');
    const token = install.sharedSecret(sub, install.INSTALL_FILES.ballotToken);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal(install.sharedSecret(sub, install.INSTALL_FILES.ballotToken), token);
    await rm(sub, { recursive: true, force: true });
  });
});
