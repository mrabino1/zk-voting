// NOT FOR PROFIT — token-poll voter wallet helpers (public/poll-wallet.js).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { encodeFunctionData, hashTypedData, parseAbi, recoverTypedDataAddress, toFunctionSelector } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import {
  SELECTORS,
  chainHex,
  combineSafeSignatures,
  decodeAddress,
  discoverWallets,
  encodeCall,
  ensureChain,
  formatUnitsPlain,
  isHexSignature,
  parseUnits,
  pollReceiptFile,
  readWrapper,
  safeMessageTypedData,
  typedDataJson,
  waitForTx,
  walletDeepLinks,
  walletTypedData,
} from '../public/poll-wallet.js';
import { tokenPollTypedData } from '../src/pollTypedData.mjs';

const ABI = parseAbi([
  'function delegate(address)',
  'function delegateBySig(address,uint256,uint256,uint8,bytes32,bytes32)',
  'function approve(address,uint256)',
  'function allowance(address,address)',
  'function balanceOf(address)',
  'function decimals()',
  'function symbol()',
  'function underlying()',
  'function depositFor(address,uint256)',
  'function withdrawTo(address,uint256)',
]);

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';

function sampleTyped() {
  const typed = tokenPollTypedData({
    tokenChainId: 11155111,
    pollDomain: `0x${'ab'.repeat(32)}`,
    token: A,
    voter: B,
    choiceIndexes: [1, 0],
    ballotSpecHash: `0x${'cd'.repeat(32)}`,
    issuedAt: 1_700_000_000,
    weightSource: 'balance_hold',
  });
  // Shape the API sends: bigints as strings.
  return {
    ...typed,
    message: { ...typed.message, zkVotingChainId: typed.message.zkVotingChainId.toString(), issuedAt: '1700000000' },
  };
}

describe('poll wallet helpers', () => {
  test('selectors and calldata match the Solidity ABI', () => {
    for (const [name, sel] of Object.entries(SELECTORS)) {
      const item = ABI.find((x) => x.name === name);
      assert.equal(toFunctionSelector(item), sel, name);
    }
    assert.equal(encodeCall('delegate', A), encodeFunctionData({ abi: ABI, functionName: 'delegate', args: [A] }));
    assert.equal(
      encodeCall('approve', B, 1234567890123456789n),
      encodeFunctionData({ abi: ABI, functionName: 'approve', args: [B, 1234567890123456789n] }),
    );
    assert.equal(
      encodeCall('depositFor', A, 5n),
      encodeFunctionData({ abi: ABI, functionName: 'depositFor', args: [A, 5n] }),
    );
    assert.equal(
      encodeCall('withdrawTo', A, 7n),
      encodeFunctionData({ abi: ABI, functionName: 'withdrawTo', args: [A, 7n] }),
    );
  });

  test('wallet typed data carries EIP712Domain and hashes like the Node', async () => {
    const typed = sampleTyped();
    const wallet = walletTypedData(typed);
    assert.deepEqual(wallet.types.EIP712Domain.map((f) => f.name), ['name', 'version', 'chainId']);
    const json = JSON.parse(typedDataJson(typed));
    assert.equal(json.primaryType, 'TokenPollBallot');
    const server = hashTypedData({
      ...typed,
      message: { ...typed.message, zkVotingChainId: BigInt(typed.message.zkVotingChainId), issuedAt: BigInt(typed.message.issuedAt) },
    });
    assert.equal(hashTypedData(json), server);
    const account = privateKeyToAccount(generatePrivateKey());
    const sig = await account.signTypedData(json);
    assert.equal(await recoverTypedDataAddress({ ...json, signature: sig }), account.address);
  });

  test('ensureChain: same chain, switch, unknown, rejected, unsupported, mismatch', async () => {
    const mk = (start, onSwitch) => {
      let chain = start;
      const calls = [];
      return {
        calls,
        async request({ method, params }) {
          calls.push(method);
          if (method === 'eth_chainId') return chainHex(chain);
          if (method === 'wallet_switchEthereumChain') {
            const next = onSwitch(params[0].chainId);
            if (next != null) chain = next;
            return null;
          }
          throw new Error(method);
        },
      };
    };
    const same = mk(1, () => assert.fail('no switch'));
    assert.deepEqual(await ensureChain(same, 1), { chainId: 1, switched: false });
    const ok = mk(1, (hex) => {
      assert.equal(hex, '0x2105');
      return 8453;
    });
    assert.equal((await ensureChain(ok, 8453)).switched, true);
    const fail = (code) =>
      mk(1, () => {
        throw Object.assign(new Error('x'), { code });
      });
    await assert.rejects(ensureChain(fail(4902), 10), { code: 'CHAIN_UNKNOWN' });
    await assert.rejects(ensureChain(fail(4001), 10), { code: 'CHAIN_REJECTED' });
    await assert.rejects(ensureChain(fail(4200), 10), { code: 'CHAIN_SWITCH_UNSUPPORTED' });
    await assert.rejects(ensureChain(mk(1, () => null), 10), { code: 'CHAIN_MISMATCH' });
  });

  test('EIP-6963 discovery lists announced wallets and the legacy provider once', async () => {
    const target = new EventTarget();
    const metamask = { request: async () => null, isMetaMask: true };
    const rabby = { request: async () => null };
    target.addEventListener('eip6963:requestProvider', () => {
      for (const [info, provider] of [
        [{ uuid: 'u1', name: 'MetaMask', icon: 'data:image/svg+xml,<svg/>', rdns: 'io.metamask' }, metamask],
        [{ uuid: 'u2', name: 'Rabby', icon: 'javascript:alert(1)', rdns: 'io.rabby' }, rabby],
      ]) {
        const ev = new Event('eip6963:announceProvider');
        ev.detail = Object.freeze({ info, provider });
        target.dispatchEvent(ev);
      }
    });
    target.ethereum = metamask;
    const found = await discoverWallets({ win: target, waitMs: 5 });
    assert.deepEqual(found.map((w) => w.name), ['MetaMask', 'Rabby']);
    assert.equal(found[1].icon, '', 'only data:image icons are shown');
    const legacyOnly = await discoverWallets({ win: { ethereum: rabby }, waitMs: 0 });
    assert.equal(legacyOnly.length, 1);
    assert.equal(legacyOnly[0].legacy, true);
    assert.deepEqual(await discoverWallets({ win: {}, waitMs: 0 }), []);
  });

  test('amounts, signatures, deep links', () => {
    assert.equal(parseUnits('1.5', 18), 1_500_000_000_000_000_000n);
    assert.equal(parseUnits('10', 0), 10n);
    assert.throws(() => parseUnits('1.234', 2), { code: 'BAD_AMOUNT' });
    assert.throws(() => parseUnits('-1', 18), { code: 'BAD_AMOUNT' });
    assert.equal(formatUnitsPlain(1_500_000n, 6), '1.5');
    assert.equal(isHexSignature('0x'), true);
    assert.equal(isHexSignature('0xabc'), false);
    const links = walletDeepLinks('https://vote.example.org/polls/abc/vote');
    assert.equal(links[0].href, 'https://metamask.app.link/dapp/vote.example.org/polls/abc/vote');
    assert.ok(links.every((l) => l.href.startsWith('https://')));
    assert.deepEqual(walletDeepLinks('http://localhost:8080/polls/x'), []);
  });

  test('Safe owner signatures are sorted by owner address', async () => {
    const owners = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
    const digest = `0x${'42'.repeat(32)}`;
    const typed = safeMessageTypedData({ chainId: 1, safe: A, digest });
    const rows = [];
    for (const o of owners) rows.push({ owner: o.address, sig: await o.signTypedData(typed) });
    const combined = combineSafeSignatures(rows);
    assert.equal(combined, combineSafeSignatures([...rows].reverse()));
    assert.equal(combined.length, 2 + 130 * 2);
    const sorted = [...owners].sort((x, y) => (BigInt(x.address) < BigInt(y.address) ? -1 : 1));
    const first = `0x${combined.slice(2, 132)}`;
    assert.equal(await recoverTypedDataAddress({ ...typed, signature: first }), sorted[0].address);
    assert.throws(() => combineSafeSignatures([{ owner: 'nope', sig: rows[0].sig }]), { code: 'BAD_OWNER' });
  });

  test('wrapper detection reads underlying() and balances through the wallet', async () => {
    const underlying = '0x3333333333333333333333333333333333333333';
    const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
    const provider = {
      async request({ method, params }) {
        assert.equal(method, 'eth_call');
        const { to, data } = params[0];
        if (to === A && data === SELECTORS.underlying) return `0x${underlying.slice(2).padStart(64, '0')}`;
        if (to === underlying && data === SELECTORS.decimals) return word(6);
        if (to === underlying && data === SELECTORS.symbol) {
          return `0x${word(32).slice(2)}${word(4).slice(2)}${Buffer.from('USDX').toString('hex').padEnd(64, '0')}`;
        }
        if (data.startsWith(SELECTORS.balanceOf)) return word(to === A ? 2_000_000 : 5_000_000);
        if (data.startsWith(SELECTORS.allowance)) return word(1_000_000);
        throw new Error('revert');
      },
    };
    const info = await readWrapper(provider, A, B);
    assert.equal(info.underlying, underlying);
    assert.equal(info.symbol, 'USDX');
    assert.equal(info.decimals, 6);
    assert.equal(info.wrappedBalance, 2_000_000n);
    assert.equal(info.underlyingBalance, 5_000_000n);
    assert.equal(info.allowance, 1_000_000n);
    const plain = { request: async () => { throw new Error('revert'); } };
    assert.equal(await readWrapper(plain, A, B), null);
    assert.equal(decodeAddress(`0x${'0'.repeat(64)}`), null);
  });

  test('waitForTx resolves on success and reports a revert', async () => {
    let n = 0;
    const provider = { request: async () => (++n < 2 ? null : { status: '0x1' }) };
    assert.equal((await waitForTx(provider, '0xaa', { sleep: async () => {} })).status, '0x1');
    const bad = { request: async () => ({ status: '0x0' }) };
    await assert.rejects(waitForTx(bad, '0xaa', { sleep: async () => {} }), { code: 'TX_REVERTED' });
  });

  test('downloadable receipt has the poll, its hash, the choice, the signature and the ack', () => {
    const typed = sampleTyped();
    const cast = { ok: true, receipt: { voter: B, ballotDigest: '0xdd', voteBlock: 9 } };
    const file = pollReceiptFile({
      poll: { id: 'p1', title: 'T', pollParamsHash: '0xpp', token: A, tokenChainId: 1 },
      voter: B,
      choices: ['a'],
      choiceLabels: ['Yes'],
      sig: '0xsig',
      typed,
      cast,
      origin: 'https://vote.example.org',
    });
    assert.equal(file.poll.id, 'p1');
    assert.equal(file.poll.pollParamsHash, '0xpp');
    assert.equal(file.voter, B);
    assert.deepEqual(file.choices, ['a']);
    assert.equal(file.signature, '0xsig');
    assert.equal(file.ballotDigest, '0xdd');
    assert.deepEqual(file.serverAck, cast);
    assert.ok(file.typedData.types.EIP712Domain);
  });
});
