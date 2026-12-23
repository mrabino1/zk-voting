// NOT FOR PROFIT — an Ethereum JSON-RPC endpoint in memory, for the token reader's tests.
//
// It answers over HTTP like a node does: eth_getLogs follows the topic rules of the
// specification (no topics means every event), old state is served per block, a function the
// contract does not have reverts, and a provider's limits can be switched on.

import http from 'node:http';

import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  keccak256,
  numberToHex,
  parseAbi,
  stringToHex,
} from 'viem';

export const ZERO = '0x0000000000000000000000000000000000000000';

const ABI = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function CLOCK_MODE() view returns (string)',
  'function delegates(address) view returns (address)',
  'function getPastVotes(address,uint256) view returns (uint256)',
  'function getPriorVotes(address,uint256) view returns (uint256)',
  'function nonces(address) view returns (uint256)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
  'function DOMAIN_TYPEHASH() view returns (bytes32)',
  'function isValidSignature(bytes32,bytes) view returns (bytes4)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
  'event Deposit(address indexed dst, uint256 wad)',
  'event Withdrawal(address indexed src, uint256 wad)',
  'event DelegateChanged(address indexed delegator, address indexed fromDelegate, address indexed toDelegate)',
  'event DelegateVotesChanged(address indexed delegate, uint256 previousBalance, uint256 newBalance)',
]);

const low = (a) => String(a).toLowerCase();

/**
 * One token on one chain. `features` picks what the contract has, so real tokens can be
 * imitated: MKR (32-byte symbol), UNI and COMP (getPriorVotes, no CLOCK_MODE), WETH.
 */
export function createChainModel({
  token = '0x1111111111111111111111111111111111111111',
  deployBlock = 100,
  symbol = 'TEST',
  name = 'Test Token',
  decimals = 18,
  bytes32Text = false,
  votes = 'getPastVotes',
  clockMode = 'mode=blocknumber&from=default',
  domainSeparator = null,
  domainTypehash = null,
} = {}) {
  const state = { balances: new Map(), votes: new Map(), delegates: new Map(), supply: 0n };
  const history = new Map();
  const blocks = [];
  const logs = [];
  let open = [];
  const wallets = new Map();

  const bal = (a) => state.balances.get(low(a)) || 0n;
  const votesOf = (a) => state.votes.get(low(a)) || 0n;
  function emit(eventName, args, types, values) {
    open.push({
      address: token,
      topics: encodeEventTopics({ abi: ABI, eventName, args }),
      data: types.length ? encodeAbiParameters(types.map((type) => ({ type })), values) : '0x',
    });
  }
  function moveVotes(from, to, amount) {
    if (low(from) === low(to) || amount === 0n) return;
    for (const [who, sign] of [[from, -1n], [to, 1n]]) {
      if (low(who) === ZERO) continue;
      const before = votesOf(who);
      const next = before + sign * amount;
      state.votes.set(low(who), next);
      emit('DelegateVotesChanged', { delegate: getAddress(who) }, ['uint256', 'uint256'], [before, next]);
    }
  }
  const delegateOf = (a) => state.delegates.get(low(a)) || ZERO;

  const model = {
    token,
    deployBlock,
    blocks,
    logs,
    ABI,
    mint(to, amount) {
      state.balances.set(low(to), bal(to) + amount);
      state.supply += amount;
      emit('Transfer', { from: ZERO, to: getAddress(to) }, ['uint256'], [amount]);
      if (votes) moveVotes(ZERO, delegateOf(to), amount);
    },
    transfer(from, to, amount) {
      if (bal(from) < amount) throw new Error('insufficient balance');
      state.balances.set(low(from), bal(from) - amount);
      state.balances.set(low(to), bal(to) + amount);
      emit('Transfer', { from: getAddress(from), to: getAddress(to) }, ['uint256'], [amount]);
      if (votes) moveVotes(delegateOf(from), delegateOf(to), amount);
    },
    /** Wrapped ether: the balance changes with a Deposit or Withdrawal event and no Transfer. */
    deposit(who, amount) {
      state.balances.set(low(who), bal(who) + amount);
      state.supply += amount;
      emit('Deposit', { dst: getAddress(who) }, ['uint256'], [amount]);
    },
    withdraw(who, amount) {
      state.balances.set(low(who), bal(who) - amount);
      state.supply -= amount;
      emit('Withdrawal', { src: getAddress(who) }, ['uint256'], [amount]);
    },
    delegate(who, to) {
      const from = delegateOf(who);
      state.delegates.set(low(who), low(to));
      emit(
        'DelegateChanged',
        { delegator: getAddress(who), fromDelegate: getAddress(from), toDelegate: getAddress(to) },
        [],
        [],
      );
      moveVotes(from, to, bal(who));
    },
    wallet(address, answer) {
      wallets.set(low(address), answer);
    },
    mine(count = 1, { timestamp } = {}) {
      let block;
      for (let i = 0; i < count; i += 1) {
        const number = blocks.length ? blocks.at(-1).number + 1n : 0n;
        const ts = timestamp != null && i === 0 ? BigInt(timestamp) : blocks.length ? blocks.at(-1).timestamp + 12n : 1_700_000_000n;
        block = { number, timestamp: ts, hash: keccak256(stringToHex(`model:${token}:${number}:${ts}`)) };
        blocks.push(block);
        open.forEach((log, logIndex) => logs.push({ ...log, blockNumber: number, blockHash: block.hash, logIndex }));
        open = [];
        history.set(number, {
          balances: new Map(state.balances),
          votes: new Map(state.votes),
          delegates: new Map(state.delegates),
          supply: state.supply,
        });
      }
      return block;
    },
    head: () => blocks.at(-1),
    codeAt(address, number) {
      if (low(address) === low(token)) return number >= BigInt(deployBlock) ? '0x60016002' : '0x';
      return wallets.has(low(address)) ? '0x6003' : '0x';
    },
    call(to, data, number) {
      // Precompile 0x04 echoes what it is sent, and has no code.
      if (BigInt(to) === 4n) return data;
      const wallet = wallets.get(low(to));
      if (wallet) return wallet(data);
      if (low(to) !== low(token) || number < BigInt(deployBlock)) return '0x';
      let call;
      try {
        call = decodeFunctionData({ abi: ABI, data });
      } catch {
        return null;
      }
      const at = history.get(number);
      const fn = call.functionName;
      const [a, b] = call.args || [];
      const text = (value) =>
        bytes32Text ? stringToHex(value, { size: 32 }) : encodeFunctionResult({ abi: ABI, functionName: fn, result: value });
      if (fn === 'symbol') return symbol == null ? null : text(symbol);
      if (fn === 'name') return text(name);
      const values = {
        decimals: () => decimals,
        totalSupply: () => at.supply,
        balanceOf: () => at.balances.get(low(a)) || 0n,
        CLOCK_MODE: () => clockMode,
        delegates: () => (votes ? getAddress(at.delegates.get(low(a)) || ZERO) : null),
        nonces: () => 0n,
        DOMAIN_SEPARATOR: () => domainSeparator,
        DOMAIN_TYPEHASH: () => domainTypehash,
      };
      let result = null;
      if (fn === 'getPastVotes' || fn === 'getPriorVotes') {
        if (fn === votes && b < number) result = history.get(b)?.votes.get(low(a)) || 0n;
      } else result = values[fn]?.() ?? null;
      return result == null ? null : encodeFunctionResult({ abi: ABI, functionName: fn, result });
    },
  };
  model.mine(deployBlock);
  return model;
}

/**
 * Serve a model over HTTP. `limits` can be changed while it runs:
 *   maxRange    refuse eth_getLogs over more blocks than this
 *   refusal     the words of that refusal
 *   lag         answer as if the newest `lag` blocks had not arrived yet
 *   finalityLag how far behind the head "finalized" is
 *   dropLog     (log) => true hides an event, like a provider with a gap
 *   chainId     what eth_chainId answers
 *   fail        (method) => { status, body } answers with an HTTP error
 */
export async function serveModel(model, limits = {}) {
  const calls = [];
  const opt = { finalityLag: 0, lag: 0, chainId: 1, ...limits };
  const headNumber = () => model.head().number - BigInt(opt.lag);
  const numberOf = (tag) => {
    if (tag == null || tag === 'latest' || tag === 'pending') return headNumber();
    if (tag === 'finalized' || tag === 'safe') return headNumber() - BigInt(opt.finalityLag);
    if (tag === 'earliest') return 0n;
    return BigInt(tag);
  };
  const error = (code, message) => ({ error: { code, message } });
  const revert = () => error(3, 'execution reverted');
  const matches = (log, topics) =>
    (topics || []).every((want, i) => want == null || (Array.isArray(want) ? want : [want]).some((t) => low(t) === low(log.topics[i] ?? '')));

  function answer(method, params) {
    if (method === 'eth_chainId') return { result: numberToHex(opt.chainId) };
    if (method === 'eth_blockNumber') return { result: numberToHex(headNumber()) };
    if (method === 'eth_getBlockByNumber') {
      const block = model.blocks.find((b) => b.number === numberOf(params[0]) && b.number <= headNumber());
      if (!block) return { result: null };
      return {
        result: {
          number: numberToHex(block.number),
          hash: opt.fork?.(block) || block.hash,
          parentHash: block.hash,
          timestamp: numberToHex(block.timestamp),
          transactions: [],
        },
      };
    }
    if (method === 'eth_getCode') return { result: model.codeAt(params[0], numberOf(params[1])) };
    if (method === 'eth_call') {
      const out = model.call(params[0].to, params[0].data, numberOf(params[1]));
      return out == null ? revert() : { result: out };
    }
    if (method === 'eth_getLogs') {
      const filter = params[0];
      const from = numberOf(filter.fromBlock);
      const to = numberOf(filter.toBlock);
      if (opt.maxRange && to - from + 1n > BigInt(opt.maxRange)) {
        return error(-32600, opt.refusal || `eth_getLogs is limited to a ${opt.maxRange} block range`);
      }
      const rows = model.logs
        .filter((log) => log.blockNumber >= from && log.blockNumber <= to)
        .filter((log) => !filter.address || low(log.address) === low(filter.address))
        .filter((log) => matches(log, filter.topics))
        .filter((log) => !opt.dropLog?.(log));
      return {
        result: rows.map((log) => ({
          address: log.address,
          topics: log.topics,
          data: log.data,
          blockNumber: numberToHex(log.blockNumber),
          blockHash: log.blockHash,
          logIndex: numberToHex(log.logIndex),
          transactionHash: log.blockHash,
          transactionIndex: '0x0',
          removed: false,
        })),
      };
    }
    return error(-32601, `the method ${method} does not exist`);
  }

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw);
      calls.push({ method: body.method, params: body.params });
      const failure = opt.fail?.(body.method, body.params);
      if (failure) {
        res.writeHead(failure.status, { 'content-type': 'text/plain' });
        res.end(failure.body || 'error');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...answer(body.method, body.params) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    /** The path stands for a provider key: it must never show up in an error. */
    url: `http://127.0.0.1:${server.address().port}/v2/SECRET-PROVIDER-KEY-123456`,
    calls,
    limits: opt,
    count: (method) => calls.filter((c) => c.method === method).length,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
