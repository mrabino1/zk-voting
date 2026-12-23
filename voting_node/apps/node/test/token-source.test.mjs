// NOT FOR PROFIT — the token reader against an Ethereum RPC endpoint: log filters, provider
// limits, two providers that are a block apart, unusual tokens, and errors without the RPC key.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { getAddress, hashDomain, keccak256, stringToHex } from 'viem';

import { tokenDelegationDomain } from '../src/delegates.mjs';
import { finalWeight } from '../src/holdWeight.mjs';
import {
  TRANSFER_TOPIC,
  assertRpcAgreement,
  createMemoryTokenChain,
  createTokenRegistry,
  createViemTokenSource,
  pagedLogs,
} from '../src/tokenSource.mjs';
import { createChainModel, serveModel } from './token-rpc-fixture.mjs';

const A = getAddress('0x00000000000000000000000000000000000000a1');
const B = getAddress('0x00000000000000000000000000000000000000b2');
const C = getAddress('0x00000000000000000000000000000000000000c3');
const D = getAddress('0x00000000000000000000000000000000000000d4');

const codeOf = (code) => (err) => {
  assert.equal(err?.extra?.code, code, `${err?.extra?.code}: ${err?.message}`);
  return true;
};

describe('token source', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  /** A model, its RPC endpoint, and the reader the server uses. */
  async function setup(tokenOptions = {}, { primary = {}, secondary = null } = {}) {
    const chain = createChainModel(tokenOptions);
    const one = await serveModel(chain, primary);
    stops.push(() => one.close());
    const two = secondary ? await serveModel(chain, secondary) : null;
    if (two) stops.push(() => two.close());
    const source = createViemTokenSource({ chainId: 1, primaryUrl: one.url, secondaryUrl: two?.url, headTtlMs: 0 });
    return { chain, one, two, source, token: chain.token };
  }

  test('paged logs bisect a range the provider rejects', async () => {
    const logs = await pagedLogs(
      async (from, to) => {
        if (to - from > 2n) throw new Error('range too wide');
        const out = [];
        for (let n = from; n <= to; n += 1n) out.push({ blockNumber: n });
        return out;
      },
      1n,
      7n,
    );
    assert.deepEqual(
      logs.map((log) => log.blockNumber),
      [1n, 2n, 3n, 4n, 5n, 6n, 7n],
    );
  });

  test('paged logs remember the width that worked, and split a page that may be cut short', async () => {
    let asked = 0;
    const memo = {};
    const fetchRange = async (from, to) => {
      asked += 1;
      if (to - from + 1n > 10_000n) throw new Error('query exceeds max block range 10000');
      return [];
    };
    await pagedLogs(fetchRange, 0n, 999_999n, { memo });
    assert.ok(memo.width <= 10_000n && memo.width > 5_000n, String(memo.width));
    asked = 0;
    await pagedLogs(fetchRange, 0n, 999_999n, { memo });
    assert.ok(asked <= 200, `no failed requests the second time: ${asked}`);

    // 1,000 rows is where some providers stop without saying so.
    const all = Array.from({ length: 2500 }, (_, i) => ({ blockNumber: BigInt(i) }));
    const cut = async (from, to) => all.filter((l) => l.blockNumber >= from && l.blockNumber <= to).slice(0, 1000);
    assert.equal((await pagedLogs(cut, 0n, 2499n)).length, 2500);

    // Too many requests: wait and ask again, never give up a page.
    let refused = 0;
    const busy = async (from, to) => {
      if (refused < 3) {
        refused += 1;
        throw Object.assign(new Error('busy'), { rateLimited: true });
      }
      return [{ blockNumber: from }, { blockNumber: to }];
    };
    assert.equal((await pagedLogs(busy, 5n, 9n, { waitMs: 1 })).length, 2);

    // Ten blocks a request would take a million requests: say so instead of trying.
    const tiny = async (from, to) => {
      if (to - from + 1n > 10n) throw new Error('limited to a 10 block range');
      return [];
    };
    await assert.rejects(pagedLogs(tiny, 0n, 10_000_000n), codeOf('RPC_LOG_RANGE'));
  });

  test('blockBeforeTimestamp returns the last block strictly before cutoff', async () => {
    const chain = createMemoryTokenChain();
    chain.mint('0x00000000000000000000000000000000000000aa', 1n);
    chain.mine({ timestamp: 1000n });
    const mid = chain.mine({ timestamp: 1100n });
    chain.mine({ timestamp: 1200n });
    const found = await chain.blockBeforeTimestamp(1200n);
    assert.equal(found.number, mid.number);
    assert.equal(found.timestamp < 1200n, true);

    const { chain: model, source } = await setup();
    const block = model.mine(3);
    assert.equal((await source.blockBeforeTimestamp(block.timestamp)).number, block.number - 1n);
    assert.equal((await source.blockBeforeTimestamp(block.timestamp + 1n)).number, block.number);
  });

  test('a second archive RPC must agree', () => {
    assert.doesNotThrow(() => assertRpcAgreement('balance', 5n, 5n));
    assert.throws(() => assertRpcAgreement('balance', 5n, 4n), /disagree/);
  });

  test('only blocks that touch the voter are read, and wrapped ether is one of them', async () => {
    const { chain, one, source, token } = await setup();
    chain.mint(A, 1000n);
    const vote = chain.mine();
    for (let i = 0; i < 30; i += 1) {
      chain.mint(B, 5n);
      chain.transfer(B, C, 1n);
      chain.mine();
    }
    chain.withdraw(A, 900n);
    const dip = chain.mine();
    chain.deposit(A, 900n);
    const back = chain.mine();
    const close = chain.mine(3);

    assert.deepEqual(await source.touchedBlocks(token, A, vote.number, close.number), [dip.number, back.number]);
    one.calls.length = 0;
    const got = await finalWeight({ source, token, voter: A, voteBlock: vote.number, closeBlock: close.number });
    assert.equal(got.finalWeight, 100n, 'unwrapping and wrapping again does not hide the dip');
    assert.equal(got.consistent, true);
    const reads = one.calls.filter((c) => c.method === 'eth_call').length;
    assert.ok(reads <= 4, `balance reads: ${reads}, not one per event of the whole token`);
    for (const call of one.calls.filter((c) => c.method === 'eth_getLogs')) {
      assert.ok(call.params[0].topics.some((t) => String(t).toLowerCase().endsWith(A.slice(2).toLowerCase())));
    }
  });

  test('delegated power is replayed from the logs, then only new blocks are read', async () => {
    const { chain, one, source, token } = await setup({}, { primary: { maxRange: 40 } });
    chain.mint(A, 100n);
    chain.mint(B, 50n);
    chain.mint(C, 7n);
    chain.delegate(A, D);
    chain.delegate(B, D);
    chain.delegate(C, C);
    chain.mine(200);
    const first = chain.head().number;
    chain.mine();
    assert.deepEqual(await source.votingPowerAt(token, first, chain.deployBlock), [
      { address: C, weight: '7', delegators: 1 },
      { address: D, weight: '150', delegators: 2 },
    ]);
    assert.deepEqual(
      (await source.votingPowerAt(token, first, chain.deployBlock, { minWeight: 10n })).map((r) => r.address),
      [D],
      'who is below the minimum ballot weight is left out',
    );

    chain.transfer(A, C, 40n);
    const second = chain.mine().number;
    chain.mine();
    one.calls.length = 0;
    const rows = await source.votingPowerAt(token, second, chain.deployBlock);
    assert.deepEqual(rows.map((r) => [r.address, r.weight]), [[C, '47'], [D, '110']]);
    assert.ok(one.count('eth_getLogs') <= 2, `read again: ${one.count('eth_getLogs')} log requests`);
    // An older block is still answered from what was read.
    one.calls.length = 0;
    assert.equal((await source.votingPowerAt(token, first, chain.deployBlock)).length, 2);
    assert.equal(one.count('eth_getLogs'), 0);
  });

  test('a start block after the deployment, or a gap in the logs, is refused and never shrinks a poll', async () => {
    const { chain, one, source, token } = await setup();
    chain.mint(A, 100n);
    chain.delegate(A, A);
    const early = chain.mine();
    chain.mint(B, 60n);
    chain.delegate(B, B);
    chain.mint(A, 1n);
    const later = chain.mine(5);
    chain.mine();

    await assert.rejects(source.votingPowerAt(token, later.number, early.number + 1n), codeOf('START_BLOCK_TOO_LATE'));

    // The provider loses the first event of A.
    one.limits.dropLog = (log) => log.blockNumber === early.number;
    await assert.rejects(source.votingPowerAt(token, later.number, chain.deployBlock), codeOf('VOTE_LOGS_INCOMPLETE'));
    one.limits.dropLog = null;
    const rows = await source.votingPowerAt(token, later.number, chain.deployBlock);
    assert.deepEqual(rows.map((r) => r.weight), ['101', '60'], 'and the next attempt reads everything again');
  });

  test('two providers a block apart agree on the lower one; a different block does not pass', async () => {
    const { chain, two, source, token } = await setup({}, { secondary: { lag: 1 } });
    chain.mint(A, 10n);
    chain.mine(3);
    const head = await source.latestBlock();
    assert.equal(head.number, chain.head().number - 1n);
    assert.equal(await source.balanceAt(token, A, head.number), 10n);
    assert.equal((await source.finalizedBlock()).number, chain.head().number - 1n);

    two.limits.fork = () => keccak256(stringToHex('another chain'));
    await assert.rejects(source.latestBlock(), codeOf('RPC_DISAGREEMENT'));
  });

  test('an endpoint of another chain is refused before anything is read from it', async () => {
    const { source, one, token } = await setup({}, { primary: { chainId: 137 } });
    await assert.rejects(source.balanceAt(token, A, 1n), codeOf('RPC_WRONG_CHAIN'));
    await assert.rejects(source.touchedBlocks(token, A, 1n, 5n), codeOf('RPC_WRONG_CHAIN'));
    assert.equal(one.count('eth_call') + one.count('eth_getLogs'), 0);
  });

  test('tokens that are not by the book: 32-byte symbol, no decimals, no CLOCK_MODE, getPriorVotes', async () => {
    const mkr = await setup({ symbol: 'MKR', name: 'Maker', bytes32Text: true, votes: null, clockMode: null });
    mkr.chain.mine();
    assert.equal((await mkr.source.probeToken(mkr.token)).symbol, 'MKR');
    assert.equal(await mkr.source.tokenName(mkr.token), 'Maker');
    await assert.rejects(mkr.source.clockMode(mkr.token), codeOf('TOKEN_UNSUPPORTED'));

    const bare = await setup({ symbol: null, decimals: null });
    bare.chain.mine();
    const info = await bare.source.probeToken(bare.token);
    assert.equal(info.symbol, '0x1111…1111');
    assert.equal(info.decimals, 0);
    assert.match(info.warnings.at(-1), /decimals/);

    const sneaky = await setup({ symbol: 'US\u202eDC\u0007 ' });
    sneaky.chain.mine();
    assert.equal((await sneaky.source.probeToken(sneaky.token)).symbol, 'USDC');

    const uni = await setup({ symbol: 'UNI', votes: 'getPriorVotes', clockMode: null });
    uni.chain.mint(A, 9n);
    uni.chain.delegate(A, B);
    const at = uni.chain.mine().number;
    uni.chain.mine();
    assert.equal(await uni.source.clockMode(uni.token), 'mode=blocknumber&from=default');
    assert.equal(await uni.source.getPastVotes(uni.token, B, at), 9n);
    assert.deepEqual(
      (await uni.source.votingPowerAt(uni.token, at, uni.chain.deployBlock)).map((r) => [r.address, r.weight]),
      [[B, '9']],
    );

    const none = await setup();
    none.chain.mine();
    await assert.rejects(none.source.probeToken(A), codeOf('TOKEN_UNSUPPORTED'));
  });

  test('the delegation domain is the one the token checks, with or without a version', async () => {
    const token = '0x1111111111111111111111111111111111111111';
    const base = { name: 'Test Token', chainId: 1, verifyingContract: token };
    const domainOf = async (options) => {
      const { source, chain } = await setup(options);
      chain.mine();
      return tokenDelegationDomain({ store: {}, config: { nowFn: () => 1_700_000_000 } }, source, token, 1);
    };
    const typehash = keccak256(stringToHex('EIP712Domain(string name,uint256 chainId,address verifyingContract)'));
    assert.deepEqual(await domainOf({ domainTypehash: typehash }), base, 'COMP and UNI sign without a version');
    const types = (names) => ({ EIP712Domain: names.map((name) => ({ name, type: { chainId: 'uint256', verifyingContract: 'address' }[name] || 'string' })) });
    const v1 = { ...base, version: '1' };
    const separator = hashDomain({ domain: v1, types: types(['name', 'version', 'chainId', 'verifyingContract']) });
    assert.deepEqual(await domainOf({ domainSeparator: separator }), v1);
    assert.deepEqual(await domainOf({}), v1, 'nothing to go by: the OpenZeppelin default');
    await assert.rejects(domainOf({ domainSeparator: keccak256('0x01') }), codeOf('TOKEN_UNSUPPORTED'));
  });

  test('ERC-1271 needs a contract: a precompile that echoes its input vouches for nobody', async () => {
    const { source, chain } = await setup();
    const magic = '0x1626ba7e'.padEnd(66, '0');
    chain.wallet(C, () => magic);
    chain.wallet(D, () => `0x${'ff'.repeat(32)}`);
    chain.mine();
    const hash = keccak256('0x1234');
    const sig = `0x${'11'.repeat(65)}`;
    assert.equal(await source.isValidSignature('0x0000000000000000000000000000000000000004', hash, sig), false);
    assert.equal(await source.isValidSignature(A, hash, sig), false);
    assert.equal(await source.isValidSignature(C, hash, sig, chain.head().number), true);
    assert.equal(await source.isValidSignature(D, hash, sig), false);
  });

  test('an RPC failure never shows the RPC address or its key', async () => {
    const { source, one, token } = await setup();
    one.limits.fail = (method) => (method === 'eth_call' ? { status: 401, body: 'bad key SECRET-PROVIDER-KEY-123456' } : null);
    let caught = null;
    await source.balanceAt(token, A, 1n).catch((err) => {
      caught = err;
    });
    assert.equal(caught?.extra?.code, 'RPC_UNAVAILABLE');
    const everything = JSON.stringify([caught.message, caught.extra, caught.detail, caught.stack, String(caught.cause ?? '')]);
    assert.doesNotMatch(everything, /SECRET-PROVIDER-KEY/);
    assert.doesNotMatch(everything, new RegExp(one.url.split('/')[2]));
    assert.match(caught.detail, /\[key\]|\[rpc\]|401/, 'the operator still sees what the provider said');
  });

  test('the registry keeps one reader per endpoint, so what it learned is not learned again', async () => {
    const { one, token, chain } = await setup();
    chain.mint(A, 3n);
    chain.mine(2);
    const registry = createTokenRegistry({ tokenRpcs: { 1: { primary: one.url } } });
    one.calls.length = 0;
    await registry.get(1).balanceAt(token, A, chain.head().number);
    await registry.get(1).balanceAt(token, A, chain.head().number);
    assert.equal(registry.get(1), registry.get(1));
    assert.equal(one.count('eth_chainId'), 1);
    assert.equal(TRANSFER_TOPIC.length, 66);
  });
});
