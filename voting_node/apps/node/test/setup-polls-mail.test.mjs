// NOT FOR PROFIT — civic public good, not a commercial product.
// /setup steps for token polls (ERC-20) and email, the token-poll and SMTP variables the
// install volume fills, and the shared network's wait for the governor (jurisdiction id
// saved automatically). Nothing here may return a password, secret key or full RPC URL.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';

import { encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { createApp } from '../src/server.mjs';
import { mailSetupStatus, parseMailSettings, saveMailSetup, sendSetupTestMail } from '../src/mailSetup.mjs';
import { createMailer, mailTransport, smtpTransportOptions } from '../src/mailer.mjs';
import { checkTokenSetup, findTokenStartBlock, pollsSetupStatus, savePollsSetup } from '../src/pollsSetup.mjs';
import { approvalStatus, CLERK_SET_TOPIC } from '../src/votingSetup.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');
const here = path.dirname(fileURLToPath(import.meta.url));

const TOKEN = '0x1111111111111111111111111111111111111111';
const RPC = 'https://mainnet.example/v2/PROVIDERKEY0123456789';
const RPC2 = 'https://other.example/rpc/SECONDKEY987654321';

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-setup-pm-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A token source whose answers each test chooses. */
function fakeSource({ deployedAt = 1234n, latest = 2_000_000n, archive = true, votes = true, erc20 = true } = {}) {
  return {
    kind: 'fake',
    async probeToken(addr) {
      if (!erc20) {
        const err = new Error('token is not a readable ERC-20');
        err.status = 400;
        err.extra = { code: 'TOKEN_UNSUPPORTED' };
        throw err;
      }
      return { address: addr, symbol: 'GOV', decimals: 18, totalSupply: 10n ** 24n };
    },
    async latestBlock() {
      return { number: latest };
    },
    async clockMode() {
      if (!votes) throw new Error('execution reverted');
      return 'mode=blocknumber&from=default';
    },
    async balanceAt(_t, _a, block) {
      if (!archive && BigInt(block) < latest - 128n) throw new Error('missing trie node abc (path )');
      return 0n;
    },
    async hasCode(_addr, block) {
      if (!archive && block !== undefined && BigInt(block) < latest - 128n) throw new Error('missing trie node');
      return block === undefined || BigInt(block) >= deployedAt;
    },
  };
}

const hooksFor = (source, chainId = 1) => ({ chainIdOf: async () => chainId, sourceFor: () => source });
const deps = (sub, extra = {}) => ({ installDir: path.join(dir, sub), config: { production: true }, ...extra });

describe('install volume: token polls and email (node only)', () => {
  test('polls.json and mail.json fill the node, never the l2, and the environment wins', () => {
    const sub = path.join(dir, 'env');
    install.writeJsonFile(sub, install.INSTALL_FILES.polls, {
      enabled: true,
      tokenAddress: TOKEN,
      chainId: 1,
      startBlock: '1234',
      rpc1: RPC,
      rpc2: RPC2,
    });
    install.writeJsonFile(sub, install.INSTALL_FILES.mail, {
      transport: 'smtp',
      from: 'no-reply@vote.example.org',
      smtp: { host: 'smtp.example.org', port: 587, secure: false, user: 'u', password: 'pw-secret' },
    });
    const node = install.installEnv({ INSTALL_DIR: sub, TOKEN_RPC_1: '' }, { role: 'node' }).env;
    assert.equal(node.POLLS_ENABLED, '1');
    assert.equal(node.VOTING_TOKEN_ADDRESS, TOKEN);
    assert.equal(node.VOTING_TOKEN_START_BLOCK, '1234');
    assert.equal(node.TOKEN_RPC_1, RPC);
    assert.equal(node.TOKEN_RPC_1_2, RPC2);
    assert.equal(node.SMTP_HOST, 'smtp.example.org');
    assert.equal(node.SMTP_PASSWORD, 'pw-secret');
    assert.equal(node.SMTP_FROM, 'no-reply@vote.example.org');
    const l2 = install.installEnv({ INSTALL_DIR: sub }).env;
    assert.equal(l2.POLLS_ENABLED, undefined);
    assert.equal(l2.SMTP_PASSWORD, undefined);
    const pinned = install.installEnv({ INSTALL_DIR: sub, VOTING_TOKEN_ADDRESS: '0x2222222222222222222222222222222222222222' }, { role: 'node' }).env;
    assert.equal(pinned.VOTING_TOKEN_ADDRESS, '0x2222222222222222222222222222222222222222');
  });

  test('both compose files pass the token-poll and SMTP variables to the node', async () => {
    for (const name of ['docker-compose.coolify.yml', 'docker-compose.yml']) {
      const text = await readFile(path.join(here, '../../..', name), 'utf8');
      for (const v of ['POLLS_ENABLED', 'VOTING_TOKEN_ADDRESS', 'VOTING_TOKEN_START_BLOCK', 'TOKEN_RPC_1', 'TOKEN_RPC_1_2', 'SMTP_HOST', 'SMTP_PASSWORD', 'SMTP_FROM']) {
        assert.match(text, new RegExp(`\\n {6}${v}: \\$\\{${v}:-\\}`), `${name} ${v}`);
      }
    }
  });
});

describe('token polls step', () => {
  test('a start block after the deployment is refused, and a narrow log range is a warning', async () => {
    const check = (startBlock, source = fakeSource()) =>
      checkTokenSetup(deps('c-start'), { tokenAddress: TOKEN, rpc1: RPC, startBlock }, hooksFor(source));
    await assert.rejects(check('1300'), (err) => err.extra.code === 'SETUP_BAD_START_BLOCK' && /already existed/.test(err.message));
    await assert.rejects(check('1200'), (err) => err.extra.code === 'SETUP_BAD_START_BLOCK' && /did not exist yet/.test(err.message));
    const wide = await check('1234', { ...fakeSource(), logRange: async () => 10_000n });
    assert.equal(wide.warnings.some((w) => /event logs/.test(w)), false);
    const narrow = await check('1234', { ...fakeSource(), logRange: async () => 10n });
    assert.ok(narrow.warnings.some((w) => /only 10 blocks at a time/.test(w)), narrow.warnings.join(' | '));
  });

  test('checks chain, token, vote checkpoints and archive state', async () => {
    const r = await checkTokenSetup(deps('c1'), { tokenAddress: TOKEN, rpc1: RPC, startBlock: '1234' }, hooksFor(fakeSource()));
    assert.equal(r.chainId, 1);
    assert.equal(r.token.symbol, 'GOV');
    assert.equal(r.token.totalSupply, (10n ** 24n).toString());
    assert.equal(r.votes.supported, true);
    assert.equal(r.archive.ok, true);
    assert.equal(r.archive.block, '1234');
    assert.deepEqual(r.warnings, []);
  });

  test('warns clearly about a non-archive RPC and a token without checkpoints', async () => {
    const r = await checkTokenSetup(deps('c2'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource({ archive: false, votes: false })));
    assert.equal(r.archive.ok, false);
    assert.equal(r.archive.block, String(2_000_000n - 100_000n));
    assert.match(r.archive.message, /not an archive node/);
    assert.equal(r.votes.supported, false);
    assert.ok(r.warnings.some((w) => /balance held/.test(w)));
    assert.ok(r.warnings.some((w) => /start block/i.test(w)));
  });

  test('refuses another chain, the test chain in production, and a non-ERC-20', async () => {
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource(), 11155111)), (e) => e.extra.code === 'SETUP_TOKEN_RPC_WRONG_CHAIN');
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource(), 31337)), (e) => e.extra.code === 'SETUP_TOKEN_RPC_WRONG_CHAIN');
    const dev = { installDir: path.join(dir, 'c3'), config: { production: false } };
    const ok = await checkTokenSetup(dev, { tokenAddress: TOKEN, rpc1: 'http://127.0.0.1:8545' }, hooksFor(fakeSource(), 31337));
    assert.equal(ok.chainId, 31337);
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: TOKEN, rpc1: 'http://insecure.example' }, hooksFor(fakeSource())), (e) => e.extra.code === 'SETUP_BAD_TOKEN_RPC');
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource({ erc20: false }))), (e) => e.extra.code === 'SETUP_TOKEN_NOT_ERC20');
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: 'nope', rpc1: RPC }, hooksFor(fakeSource())), (e) => e.extra.code === 'SETUP_BAD_TOKEN');
    await assert.rejects(checkTokenSetup(deps('c3'), { tokenAddress: TOKEN, rpc1: RPC, startBlock: '10' }, hooksFor(fakeSource())), (e) => e.extra.code === 'SETUP_BAD_START_BLOCK');
  });

  test('finds the deployment block by binary search over eth_getCode', async () => {
    const r = await findTokenStartBlock(deps('f1'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource({ deployedAt: 15_537_394n, latest: 21_000_000n })));
    assert.equal(r.startBlock, '15537394');
    assert.ok(r.reads <= 25, `${r.reads} reads`);
    await assert.rejects(findTokenStartBlock(deps('f1'), { tokenAddress: TOKEN, rpc1: RPC }, hooksFor(fakeSource({ archive: false }))), (e) => e.extra.code === 'SETUP_TOKEN_RPC_NOT_ARCHIVE');
  });

  test('saves after checks, keeps the RPC when the field is left empty, and never shows it whole', async () => {
    const d = deps('s1');
    await assert.rejects(savePollsSetup(d, { enabled: true, tokenAddress: TOKEN, rpc1: RPC }, { env: {}, hooks: hooksFor(fakeSource()) }), (e) => e.extra.code === 'SETUP_BAD_START_BLOCK');
    const saved = await savePollsSetup(d, { enabled: true, tokenAddress: TOKEN.toLowerCase(), rpc1: RPC, rpc2: RPC2, startBlock: '1234' }, { env: {}, hooks: hooksFor(fakeSource()) });
    assert.equal(saved.enabled, true);
    const file = JSON.parse(await readFile(path.join(d.installDir, 'polls.json'), 'utf8'));
    assert.equal(file.rpc1, RPC);
    assert.equal(file.startBlock, '1234');
    assert.equal((await stat(path.join(d.installDir, 'polls.json'))).mode & 0o077, 0);
    const status = pollsSetupStatus(d, {});
    assert.equal(status.saved.enabled, true);
    assert.ok(!JSON.stringify(status).includes('PROVIDERKEY0123456789'));
    assert.ok(!JSON.stringify(status).includes('SECONDKEY987654321'));
    // Saving again with the RPC fields empty keeps both.
    await savePollsSetup(d, { enabled: true, tokenAddress: TOKEN, startBlock: '1234' }, { env: {}, hooks: hooksFor(fakeSource()) });
    const again = JSON.parse(await readFile(path.join(d.installDir, 'polls.json'), 'utf8'));
    assert.equal(again.rpc1, RPC);
    assert.equal(again.rpc2, RPC2);
    await savePollsSetup(d, { enabled: false }, { env: {} });
    assert.equal(JSON.parse(await readFile(path.join(d.installDir, 'polls.json'), 'utf8')).enabled, false);
  });

  test('settings fixed in the environment are left alone', async () => {
    await assert.rejects(savePollsSetup(deps('s2'), { enabled: false }, { env: { TOKEN_RPC_1: RPC } }), (e) => e.extra.code === 'SETUP_POLLS_FIXED_BY_ENV' && e.extra.locked.includes('TOKEN_RPC_1'));
    await assert.rejects(savePollsSetup({ installDir: '', config: {} }, { enabled: false }, { env: {} }), (e) => e.extra.code === 'SETUP_NO_INSTALL_DIR');
  });
});

/** A tiny SMTP server: enough of RFC 5321 for nodemailer, recording what it receives. */
function fakeSmtp() {
  const got = { auth: [], data: '', mailFrom: '', rcpt: [] };
  const server = net.createServer((sock) => {
    let inData = false;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            sock.write('250 queued\r\n');
          } else got.data += `${line}\n`;
          continue;
        }
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO')) sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd.startsWith('AUTH PLAIN')) {
          got.auth.push(Buffer.from(line.split(' ')[2] || '', 'base64').toString('utf8'));
          sock.write('235 ok\r\n');
        } else if (cmd.startsWith('MAIL FROM')) {
          got.mailFrom = line;
          sock.write('250 ok\r\n');
        } else if (cmd.startsWith('RCPT TO')) {
          got.rcpt.push(line);
          sock.write('250 ok\r\n');
        } else if (cmd === 'DATA') {
          inData = true;
          sock.write('354 go\r\n');
        } else if (cmd === 'QUIT') {
          sock.end('221 bye\r\n');
        } else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, got })));
}

describe('email step', () => {
  test('SMTP delivery through nodemailer, password used for AUTH only', async () => {
    const smtp = await fakeSmtp();
    try {
      const mailer = createMailer({
        smtpHost: '127.0.0.1',
        smtpPort: smtp.port,
        smtpSecure: false,
        smtpAllowPlain: true,
        smtpUser: 'mailer',
        smtpPassword: 'pw-123',
        smtpFrom: 'no-reply@vote.example.org',
      });
      assert.equal(mailer.vendor, 'smtp');
      await mailer.send({ to: 'voter@example.org', subject: 'Hello', text: 'Body text', html: '<p>Body text</p>' });
      assert.match(smtp.got.mailFrom, /no-reply@vote\.example\.org/);
      assert.match(smtp.got.rcpt[0], /voter@example\.org/);
      assert.match(smtp.got.data, /Subject: Hello/);
      assert.equal(smtp.got.auth[0], '\u0000mailer\u0000pw-123');
    } finally {
      smtp.server.close();
    }
  });

  test('STARTTLS is required unless the port is TLS from the start; SES wins over SMTP', () => {
    assert.equal(smtpTransportOptions({ smtpHost: 'h', smtpPort: 587 }).requireTLS, true);
    assert.equal(smtpTransportOptions({ smtpHost: 'h', smtpPort: 465 }).secure, true);
    assert.equal(mailTransport({ smtpHost: 'h', smtpFrom: 'a@b.cd' }), 'smtp');
    assert.equal(mailTransport({ smtpHost: 'h', smtpFrom: 'a@b.cd', sesFromAddress: 'x@y.zz', awsRegion: 'eu-west-1' }), 'ses');
    assert.equal(mailTransport({}), null);
  });

  test('saves secrets on the volume, never returns them, and keeps them when the field is empty', async () => {
    const d = { installDir: path.join(dir, 'mail'), config: {} };
    const form = { transport: 'smtp', from: 'no-reply@vote.example.org', smtp: { host: 'smtp.example.org', port: 587, user: 'u', password: 'pw-very-secret' } };
    saveMailSetup(d, form, { env: {} });
    const file = path.join(d.installDir, 'mail.json');
    assert.equal((await stat(file)).mode & 0o077, 0);
    let status = mailSetupStatus(d, {});
    assert.equal(status.saved.smtp.passwordSet, true);
    assert.ok(!JSON.stringify(status).includes('pw-very-secret'));
    saveMailSetup(d, { ...form, smtp: { ...form.smtp, password: '' } }, { env: {} });
    assert.equal(JSON.parse(await readFile(file, 'utf8')).smtp.password, 'pw-very-secret');
    // A different user does not inherit the old password.
    const other = parseMailSettings({ ...form, smtp: { ...form.smtp, user: 'v', password: '' } }, JSON.parse(await readFile(file, 'utf8')));
    assert.equal(other.smtp.password, '');
    saveMailSetup(d, { transport: 'ses', from: 'no-reply@vote.example.org', ses: { region: 'eu-west-1', accessKeyId: 'AKIAABCDEFGHIJKLMNOP', secretAccessKey: 'aws-secret-value' } }, { env: {} });
    status = mailSetupStatus(d, {});
    assert.equal(status.saved.transport, 'ses');
    assert.equal(status.saved.ses.secretSet, true);
    assert.ok(!JSON.stringify(status).includes('aws-secret-value'));
    const env = install.installEnv({ INSTALL_DIR: d.installDir }, { role: 'node' }).env;
    assert.equal(env.SES_FROM_ADDRESS, 'no-reply@vote.example.org');
    assert.equal(env.AWS_SECRET_ACCESS_KEY, 'aws-secret-value');
    assert.throws(() => saveMailSetup(d, { transport: 'smtp', from: 'not an address', smtp: { host: 'h' } }, { env: {} }), (e) => e.extra.code === 'SETUP_BAD_MAIL');
    assert.throws(() => saveMailSetup(d, { transport: 'none' }, { env: { SMTP_HOST: 'x' } }), (e) => e.extra.code === 'SETUP_MAIL_FIXED_BY_ENV');
  });

  test('a failed test email explains why without echoing the password', async () => {
    const failing = () => ({
      send: async () => {
        throw new Error('Invalid login: 535 auth failed for pw-leaky');
      },
    });
    await assert.rejects(
      sendSetupTestMail({ installDir: '' }, { to: 'me@example.org', transport: 'smtp', from: 'a@example.org', smtp: { host: 'smtp.example.org', user: 'u', password: 'pw-leaky' } }, { createMailerImpl: failing }),
      (e) => e.extra.code === 'SETUP_MAIL_TEST_FAILED' && /Invalid login/.test(e.message) && !e.message.includes('pw-leaky'),
    );
  });
});

describe('shared network: waiting for the governor', () => {
  const abi = parseAbi([
    'function isOperator(address) view returns (bool)',
    'function isClerk(bytes32, address) view returns (bool)',
  ]);
  const JID = `0x${'ab'.repeat(32)}`;

  function fakeL1({ operator = false, clerk = false, capRange = true } = {}) {
    const calls = [];
    const fetchImpl = async (_url, init) => {
      const { method, params } = JSON.parse(init.body);
      calls.push(method);
      let result;
      if (method === 'eth_blockNumber') result = '0x7a120'; // 500,000
      else if (method === 'eth_getLogs') {
        const { fromBlock, toBlock, topics } = params[0];
        if (capRange && BigInt(toBlock) - BigInt(fromBlock) > 10_000n) {
          return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'block range too large' } }) };
        }
        const inRange = BigInt(fromBlock) <= 495_000n && 495_000n <= BigInt(toBlock);
        result = clerk && topics[0] === CLERK_SET_TOPIC && inRange ? [{ topics: [CLERK_SET_TOPIC, JID, topics[2]] }] : [];
      } else if (method === 'eth_call') {
        const sel = params[0].data.slice(0, 10);
        const isOp = sel === toFunctionSelector('isOperator(address)');
        result = encodeFunctionResult({ abi, functionName: isOp ? 'isOperator' : 'isClerk', result: isOp ? operator : clerk });
      }
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
    };
    return { fetchImpl, calls };
  }

  function sharedInstall(sub) {
    const d = path.join(dir, sub);
    install.writeVotingConfig(d, {
      mode: 'shared',
      network: 'sepolia',
      chainId: 11155111,
      l1Rpc: 'https://sepolia.example/rpc',
      rollupAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      watchFromBlock: 450_000,
    });
    return d;
  }

  test('waits, then saves the jurisdiction id by itself once the node account is a clerk', async () => {
    const d = sharedInstall('gov');
    let s = await approvalStatus({ installDir: d }, { env: {}, fetchImpl: fakeL1().fetchImpl });
    assert.equal(s.applies, true);
    assert.equal(s.ready, false);
    assert.equal(s.operatorApproved, false);
    assert.equal(s.nodeIsClerk, false);
    assert.equal(s.saved, false);
    assert.equal(install.readVotingConfig(d).jurisdictionId, undefined);

    const l1 = fakeL1({ operator: true, clerk: true });
    s = await approvalStatus({ installDir: d }, { env: {}, fetchImpl: l1.fetchImpl });
    assert.equal(s.ready, true, JSON.stringify(s));
    assert.equal(s.jurisdictionId, JID);
    assert.equal(s.saved, true);
    // The provider capped the range, so the search walked back in chunks.
    assert.ok(l1.calls.filter((m) => m === 'eth_getLogs').length > 1);
    const node = privateKeyToAccount((await readFile(path.join(d, 'node.key'), 'utf8')).trim()).address;
    assert.equal(s.nodeAddress, node);
    assert.equal(install.readVotingConfig(d).jurisdictionId, JID);
    assert.equal(install.installEnv({ INSTALL_DIR: d }, { role: 'node' }).env.ROLLUP_JURISDICTION_ID, JID);
    // Next check reads isClerk for the saved id and does not save again.
    s = await approvalStatus({ installDir: d }, { env: {}, fetchImpl: fakeL1({ operator: true, clerk: true }).fetchImpl });
    assert.equal(s.ready, true);
    assert.equal(s.saved, false);
  });

  test('does not apply outside a shared network', async () => {
    const d = path.join(dir, 'gov-polls');
    install.writeVotingConfig(d, { mode: 'polls' });
    assert.deepEqual(await approvalStatus({ installDir: d }, { env: {} }), { applies: false });
  });
});

describe('setup API and page', () => {
  test('the new steps are super-admin only and wired into the page', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-setup-api-'));
    try {
      const created = await createApp({ dataDir: tmp, quiet: true, port: 0, disclosureIntervalSeconds: 0, requireEmailMfa: false, installDir: path.join(tmp, 'install') });
      const server = await new Promise((resolve) => {
        const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const base = `http://127.0.0.1:${server.address().port}`;
        for (const [method, url] of [['GET', '/api/setup/polls'], ['GET', '/api/setup/mail'], ['PUT', '/api/setup/mail'], ['POST', '/api/setup/polls/check'], ['GET', '/api/setup/voting/approval']]) {
          const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
          assert.equal(res.status, 401, `${method} ${url}`);
        }
      } finally {
        await new Promise((r) => server.close(() => r()));
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    const page = await readFile(path.join(here, '../public/setup-site.js'), 'utf8');
    assert.match(page, /export const siteSetupSteps = \[siteStep, rollupStep, pollsStep, mailStep\]/);
    assert.match(page, /\/api\/setup\/polls\/start-block/);
    assert.match(page, /\/api\/setup\/mail\/test/);
    assert.match(page, /\/api\/setup\/voting\/approval/);
    // Token polls do need Ethereum: the page must not say otherwise.
    assert.doesNotMatch(page, /Good for organisations, surveys and token polls/);
    assert.doesNotMatch(page, /Polls only: no Ethereum connection is needed/);
  });
});
