// NOT FOR PROFIT — civic public good, not a commercial product.
// Read-only ERC-20 access. ZK-Voting never writes to the token chain.
// A second archive RPC is optional; when both are set they must agree.

import {
  createPublicClient,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  decodeFunctionResult,
  getAddress,
  isAddress,
  hexToBytes,
  http,
  keccak256,
  parseAbi,
  parseAbiParameters,
  recoverTypedDataAddress,
  serializeSignature,
  stringToHex,
  toHex,
} from 'viem';

import { HttpError } from './http.mjs';

export const TRANSFER_TOPIC = keccak256(stringToHex('Transfer(address,address,uint256)'));

const ERC20_ABI = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
]);

const VOTES_ABI = parseAbi([
  'function CLOCK_MODE() view returns (string)',
  'function delegates(address) view returns (address)',
  'function getPastVotes(address,uint256) view returns (uint256)',
  'event DelegateChanged(address indexed delegator, address indexed fromDelegate, address indexed toDelegate)',
  'event DelegateVotesChanged(address indexed delegate, uint256 previousBalance, uint256 newBalance)',
]);

/** Reads for gasless delegation (ERC20Votes delegateBySig, EIP-2612 nonces, ERC-5267). */
const DELEGATION_ABI = parseAbi([
  'function nonces(address) view returns (uint256)',
  'function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)',
]);

export const DELEGATE_VOTES_CHANGED_TOPIC = keccak256(
  stringToHex('DelegateVotesChanged(address,uint256,uint256)'),
);
export const DELEGATE_CHANGED_TOPIC = keccak256(stringToHex('DelegateChanged(address,address,address)'));

const ERC1271_ABI = parseAbi([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);

const ERC1271_MAGIC = '0x1626ba7e';
const ZERO = '0x0000000000000000000000000000000000000000';

function rpcError(code, message) {
  return new HttpError(code === 'RPC_DISAGREEMENT' ? 409 : 503, message, { code });
}

export function assertRpcAgreement(label, left, right) {
  const show = (value) => {
    if (typeof value === 'bigint') return value.toString();
    if (Array.isArray(value)) return JSON.stringify(value.map((item) => show(item)));
    if (value && typeof value === 'object') {
      const keys = Object.keys(value).sort();
      return JSON.stringify(keys.map((key) => [key, show(value[key])]));
    }
    return JSON.stringify(value);
  };
  if (show(left) !== show(right)) {
    throw rpcError('RPC_DISAGREEMENT', `archive RPCs disagree on ${label}`);
  }
}

/**
 * Bisect eth_getLogs ranges when a provider rejects a wide query.
 * @param {(from: bigint, to: bigint) => Promise<object[]>} fetchRange
 */
export async function pagedLogs(fetchRange, fromBlock, toBlock) {
  const from = BigInt(fromBlock);
  const to = BigInt(toBlock);
  if (to < from) return [];
  try {
    const logs = await fetchRange(from, to);
    if (logs.length >= 1000 && to > from) {
      const mid = from + (to - from) / 2n;
      const left = await pagedLogs(fetchRange, from, mid);
      const right = await pagedLogs(fetchRange, mid + 1n, to);
      return [...left, ...right];
    }
    return logs;
  } catch (err) {
    if (to <= from) throw err;
    const mid = from + (to - from) / 2n;
    const left = await pagedLogs(fetchRange, from, mid);
    const right = await pagedLogs(fetchRange, mid + 1n, to);
    return [...left, ...right];
  }
}

function topicAddress(addr) {
  return `0x${getAddress(addr).slice(2).toLowerCase().padStart(64, '0')}`;
}

function topicToAddress(topic) {
  return getAddress(`0x${String(topic).slice(-40)}`);
}

/**
 * Replay DelegateVotesChanged and DelegateChanged up to the snapshot.
 * The last power event for a delegate is the checkpoint. A later getPastVotes
 * call must match it; a miss means the log range did not start at deployment.
 */
export function rowsFromVoteLogs(powerLogs, changedLogs) {
  const events = [];
  for (const log of powerLogs || []) {
    if (!log.topics?.[1] || !log.data) continue;
    const [previous, next] = decodeAbiParameters(parseAbiParameters('uint256, uint256'), log.data);
    events.push({
      kind: 'power',
      block: BigInt(log.blockNumber),
      index: Number(log.logIndex ?? log.index ?? 0),
      delegate: topicToAddress(log.topics[1]),
      next,
      previous,
    });
  }
  for (const log of changedLogs || []) {
    if (!log.topics?.[1] || !log.topics?.[3]) continue;
    events.push({
      kind: 'delegate',
      block: BigInt(log.blockNumber),
      index: Number(log.logIndex ?? log.index ?? 0),
      delegator: topicToAddress(log.topics[1]),
      to: topicToAddress(log.topics[3]),
    });
  }
  events.sort((a, b) => {
    if (a.block !== b.block) return a.block < b.block ? -1 : 1;
    return a.index - b.index;
  });
  const power = new Map();
  const delegators = new Map();
  const current = new Map();
  for (const event of events) {
    if (event.kind === 'power') {
      power.set(event.delegate.toLowerCase(), { address: event.delegate, weight: event.next });
      continue;
    }
    const who = event.delegator.toLowerCase();
    const prev = current.get(who);
    if (prev && delegators.get(prev)) delegators.get(prev).delete(who);
    const dest = event.to.toLowerCase();
    current.set(who, dest);
    if (dest !== ZERO.toLowerCase()) {
      if (!delegators.has(dest)) delegators.set(dest, new Set());
      delegators.get(dest).add(who);
    }
  }
  const rows = [];
  for (const [key, row] of power) {
    if (row.weight <= 0n) continue;
    rows.push({
      address: row.address,
      weight: row.weight.toString(),
      delegators: delegators.get(key)?.size || 0,
    });
  }
  rows.sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : a.address.toLowerCase() > b.address.toLowerCase() ? 1 : 0));
  return rows;
}

async function readTokenAt(client, token, fn, args, blockNumber) {
  return client.readContract({
    address: token,
    abi: ERC20_ABI,
    functionName: fn,
    args,
    blockNumber,
  });
}

async function pullVoteRows(client, address, from, to) {
  const power = await pagedLogs(
    (a, b) => client.getLogs({ address, fromBlock: a, toBlock: b, topics: [DELEGATE_VOTES_CHANGED_TOPIC] }),
    from,
    to,
  );
  const changed = await pagedLogs(
    (a, b) => client.getLogs({ address, fromBlock: a, toBlock: b, topics: [DELEGATE_CHANGED_TOPIC] }),
    from,
    to,
  );
  return rowsFromVoteLogs(power, changed);
}

export function createViemTokenSource({ chainId, primaryUrl, secondaryUrl }) {
  if (!primaryUrl) {
    throw rpcError('RPC_UNAVAILABLE', `TOKEN_RPC_${chainId} is not set`);
  }
  const primary = createPublicClient({ transport: http(primaryUrl) });
  const secondary = secondaryUrl ? createPublicClient({ transport: http(secondaryUrl) }) : null;

  async function both(label, run) {
    const a = await run(primary);
    if (!secondary) return a;
    const b = await run(secondary);
    assertRpcAgreement(label, a, b);
    return a;
  }

  async function getBlock(numberOrTag) {
    return both('block', async (client) => {
      const block =
        typeof numberOrTag === 'bigint'
          ? await client.getBlock({ blockNumber: numberOrTag })
          : await client.getBlock({ blockTag: numberOrTag });
      return {
        number: block.number,
        hash: block.hash,
        timestamp: block.timestamp,
      };
    });
  }

  return {
    kind: 'viem',
    chainId: Number(chainId),
    async probeToken(token) {
      const address = getAddress(token);
      try {
        const latest = await getBlock('latest');
        const [decimals, symbol, totalSupply, code] = await Promise.all([
          both('decimals', (c) => readTokenAt(c, address, 'decimals', [], latest.number)),
          both('symbol', (c) => readTokenAt(c, address, 'symbol', [], latest.number)),
          both('totalSupply', (c) => readTokenAt(c, address, 'totalSupply', [], latest.number)),
          both('code', async (c) => c.getBytecode({ address, blockNumber: latest.number })),
        ]);
        if (!code || code === '0x') {
          throw rpcError('TOKEN_UNSUPPORTED', 'address has no contract code');
        }
        await both('balanceOf', (c) => readTokenAt(c, address, 'balanceOf', [ZERO], latest.number));
        await pagedLogs(
          (from, to) =>
            primary.getLogs({
              address,
              fromBlock: from,
              toBlock: to,
              topics: [TRANSFER_TOPIC],
            }),
          latest.number > 0n ? latest.number - 1n : 0n,
          latest.number,
        );
        return {
          address,
          symbol: String(symbol),
          decimals: Number(decimals),
          totalSupply,
          warnings: [
            'Rebasing and fee-on-transfer tokens are unsupported. Weights use end-of-block balanceOf.',
            'Tokens in staking or liquidity-pool contracts cannot vote unless that contract signs.',
          ],
        };
      } catch (err) {
        if (err instanceof HttpError) throw err;
        const msg = String(err?.message || err);
        if (/returned no data|execution reverted|not a contract/i.test(msg)) {
          throw new HttpError(400, 'token is not a readable ERC-20', { code: 'TOKEN_UNSUPPORTED' });
        }
        throw new HttpError(503, 'token RPC unavailable', { code: 'RPC_UNAVAILABLE' });
      }
    },
    latestBlock() {
      return getBlock('latest');
    },
    getBlock(number) {
      return getBlock(BigInt(number));
    },
    async balanceAt(token, addr, blockNumber) {
      const address = getAddress(token);
      const who = getAddress(addr);
      const block = BigInt(blockNumber);
      return both('balance', (c) => readTokenAt(c, address, 'balanceOf', [who], block));
    },
    async totalSupplyAt(token, blockNumber) {
      const address = getAddress(token);
      return both('totalSupply', (c) =>
        readTokenAt(c, address, 'totalSupply', [], BigInt(blockNumber)),
      );
    },
    async touchedBlocks(token, addr, fromExcl, toIncl) {
      const address = getAddress(token);
      const who = topicAddress(addr);
      const from = BigInt(fromExcl) + 1n;
      const to = BigInt(toIncl);
      if (to < from) return [];
      const pull = async (client, topicIndex) => {
        const topics = [TRANSFER_TOPIC, null, null];
        topics[topicIndex] = who;
        const logs = await pagedLogs(
          (a, b) => client.getLogs({ address, fromBlock: a, toBlock: b, topics }),
          from,
          to,
        );
        return logs.map((log) => log.blockNumber);
      };
      const blocks = await both('logs', async (client) => {
        const fromLogs = await pull(client, 1);
        const toLogs = await pull(client, 2);
        const set = new Set([...fromLogs, ...toLogs].map((n) => n.toString()));
        return [...set].map((n) => BigInt(n)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      });
      return blocks;
    },
    async finalizedBlock() {
      try {
        return await getBlock('finalized');
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(503, 'finalized block unavailable', { code: 'RPC_UNAVAILABLE' });
      }
    },
    async blockBeforeTimestamp(ts) {
      const target = BigInt(ts);
      const latest = await getBlock('latest');
      let lo = 0n;
      let hi = latest.number;
      let ans = null;
      while (lo <= hi) {
        const mid = (lo + hi) / 2n;
        const block = await getBlock(mid);
        if (block.timestamp < target) {
          ans = block;
          lo = mid + 1n;
        } else if (mid === 0n) {
          break;
        } else {
          hi = mid - 1n;
        }
      }
      return ans;
    },
    async hasCode(addr, blockNumber) {
      const at = blockNumber === undefined || blockNumber === null ? {} : { blockNumber: BigInt(blockNumber) };
      const code = await both('code', (c) => c.getBytecode({ address: getAddress(addr), ...at }));
      return Boolean(code && code !== '0x');
    },
    /** blockNumber is optional; omitted reads the latest state. */
    async isValidSignature(addr, hash, signature, blockNumber) {
      const data = encodeFunctionData({
        abi: ERC1271_ABI,
        functionName: 'isValidSignature',
        args: [hash, signature],
      });
      const at = blockNumber == null ? {} : { blockNumber: BigInt(blockNumber) };
      try {
        const raw = await both('erc1271', (c) =>
          c.call({ to: getAddress(addr), data, ...at }).then((r) => r.data),
        );
        if (!raw || raw === '0x') return false;
        const value = decodeFunctionResult({
          abi: ERC1271_ABI,
          functionName: 'isValidSignature',
          data: raw,
        });
        return String(value).toLowerCase() === ERC1271_MAGIC;
      } catch {
        return false;
      }
    },
    async clockMode(token) {
      const address = getAddress(token);
      try {
        return await both('clock', (c) =>
          c.readContract({ address, abi: VOTES_ABI, functionName: 'CLOCK_MODE' }),
        );
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, 'token has no block-number vote checkpoints', { code: 'TOKEN_UNSUPPORTED' });
      }
    },
    async getPastVotes(token, addr, blockNumber) {
      const address = getAddress(token);
      const who = getAddress(addr);
      try {
        return await both('getPastVotes', (c) =>
          c.readContract({
            address,
            abi: VOTES_ABI,
            functionName: 'getPastVotes',
            args: [who, BigInt(blockNumber)],
          }),
        );
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, 'token has no block-number vote checkpoints', { code: 'TOKEN_UNSUPPORTED' });
      }
    },
    async delegatesAt(token, addr, blockNumber) {
      const address = getAddress(token);
      const who = getAddress(addr);
      return both('delegates', (c) =>
        c.readContract({
          address,
          abi: VOTES_ABI,
          functionName: 'delegates',
          args: [who],
          blockNumber: BigInt(blockNumber),
        }),
      );
    },
    /**
     * Delegators per delegate from the replayed DelegateChanged logs, without the
     * per-row getPastVotes check that votingPowerAt does. For the delegate directory.
     */
    async delegatorCountsAt(token, snapshotBlock, startBlock) {
      const address = getAddress(token);
      const from = BigInt(startBlock);
      const to = BigInt(snapshotBlock);
      if (to < from) return [];
      return pullVoteRows(primary, address, from, to);
    },
    /** ERC-5267 eip712Domain(), or null when the token does not have it. */
    async eip712Domain(token) {
      const address = getAddress(token);
      try {
        const [fields, name, version, chain, verifyingContract, salt, extensions] = await both('eip712Domain', (c) =>
          c.readContract({ address, abi: DELEGATION_ABI, functionName: 'eip712Domain' }),
        );
        return { fields: Number(fields), name, version, chainId: chain, verifyingContract, salt, extensions };
      } catch (err) {
        if (err?.extra?.code === 'RPC_DISAGREEMENT') throw err;
        return null;
      }
    },
    async tokenName(token) {
      const address = getAddress(token);
      return both('name', (c) => c.readContract({ address, abi: ERC20_ABI, functionName: 'name' }));
    },
    /** EIP-2612 / ERC20Votes nonces(holder). blockNumber is optional (latest). */
    async nonces(token, addr, blockNumber) {
      const address = getAddress(token);
      const at = blockNumber == null ? {} : { blockNumber: BigInt(blockNumber) };
      try {
        return await both('nonces', (c) =>
          c.readContract({ address, abi: DELEGATION_ABI, functionName: 'nonces', args: [getAddress(addr)], ...at }),
        );
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, 'token has no delegateBySig nonces', { code: 'TOKEN_UNSUPPORTED' });
      }
    },
    async votingPowerAt(token, snapshotBlock, startBlock) {
      const address = getAddress(token);
      const from = BigInt(startBlock);
      const to = BigInt(snapshotBlock);
      if (to < from) return [];
      const pull = (client) => pullVoteRows(client, address, from, to);
      const rows = await pull(primary);
      if (secondary) {
        assertRpcAgreement('vote-power', rows, await pull(secondary));
      }
      for (const row of rows) {
        const onchain = await both('getPastVotes', (c) =>
          c.readContract({
            address,
            abi: VOTES_ABI,
            functionName: 'getPastVotes',
            args: [getAddress(row.address), to],
          }),
        );
        if (onchain !== BigInt(row.weight)) {
          throw rpcError('RPC_DISAGREEMENT', 'vote logs do not match getPastVotes');
        }
      }
      return rows;
    },
  };
}

function lower(addr) {
  return getAddress(addr).toLowerCase();
}

/**
 * In-memory ERC-20 used by tests. Balances are end-of-block.
 * A flash loan borrows and repays inside the open block, so the mined
 * end balance does not include it.
 */
export const ETHEREUM_MAINNET_CHAIN_ID = 1;
/** In-memory fixture and local Anvil only. Production refuses every chain except mainnet. */
export const LOCAL_TOKEN_CHAIN_ID = 31337;

/**
 * Token polls read Ethereum mainnet. Chain id 1 is the only production id.
 * 31337 exists so the in-memory tests can run without a public network.
 */
export function tokenChainAllowed(chainId, { production = false } = {}) {
  const n = Number(chainId);
  if (n === ETHEREUM_MAINNET_CHAIN_ID) return true;
  if (!production && n === LOCAL_TOKEN_CHAIN_ID) return true;
  return false;
}

/**
 * The one ERC-20 every poll reads. Unset or invalid address fails closed.
 * A chain id other than Ethereum mainnet fails closed in production.
 * The Node never sends a transaction.
 */
export function resolveVotingToken({
  address = process.env.VOTING_TOKEN_ADDRESS,
  chainId = process.env.VOTING_TOKEN_CHAIN_ID,
  production = false,
} = {}) {
  const raw = String(address ?? '').trim();
  const chainText =
    chainId == null || String(chainId).trim() === '' ? String(ETHEREUM_MAINNET_CHAIN_ID) : String(chainId).trim();
  const parsed = Number(chainText);
  const parsedOk = Number.isInteger(parsed) && parsed > 0;
  const allowed = parsedOk && tokenChainAllowed(parsed, { production });
  const addressOk = Boolean(raw) && isAddress(raw);
  const configured = addressOk && allowed;
  let reason = null;
  if (!configured) {
    if (!raw) reason = 'unset';
    else if (!addressOk) reason = 'invalid';
    else reason = 'not_ethereum_l1';
  }
  return {
    configured,
    address: addressOk ? getAddress(raw) : '',
    chainId: allowed ? parsed : ETHEREUM_MAINNET_CHAIN_ID,
    reason,
    readOnly: true,
  };
}

/** The EIP-712 types ERC20Votes.delegateBySig checks. */
export const DELEGATION_TYPES = Object.freeze({
  Delegation: [
    { name: 'delegatee', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
  ],
});

export function createMemoryTokenChain({
  chainId = 31337,
  symbol = 'TEST',
  name = 'Test Token',
  decimals = 18,
  token = '0x1111111111111111111111111111111111111111',
  // false: no ERC-5267 eip712Domain(), so readers fall back to name() and version "1".
  eip5267 = true,
} = {}) {
  const tokenAddress = getAddress(token);
  const balances = new Map();
  const voteBalances = new Map();
  const delegateOf = new Map();
  const nonceOf = new Map();
  let supply = 0n;
  let nextNumber = 1n;
  let nextTimestamp = 1_700_000_000n;
  const openLogs = [];
  const logs = [];
  const openVoteEvents = [];
  const voteEvents = [];
  const blocks = [];
  const history = new Map();
  const contracts = new Map();

  function bal(addr) {
    return balances.get(lower(addr)) || 0n;
  }

  function setBal(addr, value) {
    balances.set(lower(addr), value);
  }

  function votesOf(addr) {
    return voteBalances.get(lower(addr)) || 0n;
  }

  function setVotes(addr, value) {
    const who = getAddress(addr);
    const previous = votesOf(who);
    if (value === 0n) voteBalances.delete(lower(who));
    else voteBalances.set(lower(who), value);
    openVoteEvents.push({
      kind: 'power',
      delegate: who,
      previous,
      next: value,
    });
  }

  function moveVotes(from, to, amount) {
    const n = BigInt(amount);
    if (n === 0n || lower(from) === lower(to)) return;
    if (from && lower(from) !== lower(ZERO)) setVotes(from, votesOf(from) - n);
    if (to && lower(to) !== lower(ZERO)) setVotes(to, votesOf(to) + n);
  }

  function mine({ timestamp, finalized = false } = {}) {
    const number = nextNumber;
    nextNumber += 1n;
    const ts = timestamp == null ? nextTimestamp : BigInt(timestamp);
    nextTimestamp = ts + 12n;
    history.set(number.toString(), {
      balances: new Map(balances),
      supply,
      votes: new Map(voteBalances),
      delegates: new Map(delegateOf),
      nonces: new Map(nonceOf),
    });
    for (const log of openLogs) {
      logs.push({ ...log, block: number });
    }
    openLogs.length = 0;
    for (const event of openVoteEvents) {
      voteEvents.push({ ...event, block: number, index: voteEvents.length });
    }
    openVoteEvents.length = 0;
    const hash = keccak256(stringToHex(`zk-voting-mock-block:${number}:${ts}`));
    const block = { number, hash, timestamp: ts, finalized: Boolean(finalized) };
    blocks.push(block);
    return block;
  }

  function balanceAt(addr, blockNumber) {
    const snap = history.get(BigInt(blockNumber).toString());
    if (!snap) {
      throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
    }
    return snap.balances.get(lower(addr)) || 0n;
  }

  const api = {
    kind: 'memory',
    chainId: Number(chainId),
    token: tokenAddress,
    symbol,
    decimals,
    mint(to, amount) {
      const n = BigInt(amount);
      setBal(to, bal(to) + n);
      supply += n;
      openLogs.push({ from: ZERO, to: getAddress(to), amount: n });
      moveVotes(ZERO, delegateOf.get(lower(to)) || ZERO, n);
    },
    transfer(from, to, amount) {
      const n = BigInt(amount);
      if (bal(from) < n) throw new Error('insufficient balance');
      setBal(from, bal(from) - n);
      setBal(to, bal(to) + n);
      openLogs.push({ from: getAddress(from), to: getAddress(to), amount: n });
      moveVotes(delegateOf.get(lower(from)) || ZERO, delegateOf.get(lower(to)) || ZERO, n);
    },
    /**
     * Borrow and repay inside the open block. End-of-block balance is unchanged.
     * The two Transfer logs are recorded so a touched-block scan sees the block,
     * and balanceOf at that block does not include the loan.
     */
    flashLoan(borrower, amount) {
      const n = BigInt(amount);
      const lender = getAddress('0x0000000000000000000000000000000000000f1a');
      openLogs.push({ from: lender, to: getAddress(borrower), amount: n, flash: true });
      openLogs.push({ from: getAddress(borrower), to: lender, amount: n, flash: true });
    },
    /**
     * ERC20Votes delegation. address(0) undelegates. Voting power stays zero
     * until this is called, including a delegation to the holder themselves.
     * The change is checkpointed when the next block is mined.
     */
    delegate(account, to) {
      const who = getAddress(account);
      const dest = !to || lower(to) === lower(ZERO) ? ZERO : getAddress(to);
      const from = delegateOf.get(lower(who)) || ZERO;
      if (lower(from) === lower(dest)) return;
      const balance = bal(who);
      delegateOf.set(lower(who), dest);
      openVoteEvents.push({
        kind: 'delegate',
        delegator: who,
        from: getAddress(from),
        to: dest,
      });
      moveVotes(from, dest, balance);
    },
    /** The EIP-712 domain this token signs delegations with (OpenZeppelin ERC20Votes). */
    delegationDomain() {
      return { name, version: '1', chainId: Number(chainId), verifyingContract: tokenAddress };
    },
    /**
     * ERC20Votes.delegateBySig: recovers the signer of Delegation(delegatee, nonce, expiry),
     * checks expiry against the open block and the signer's nonce, then delegates.
     * Tests call this as the submitter; the Node only reads.
     */
    async delegateBySig(delegatee, nonce, expiry, v, r, sig_s) {
      if (BigInt(expiry) < nextTimestamp) throw new Error('VotesExpiredSignature');
      const signer = await recoverTypedDataAddress({
        domain: api.delegationDomain(),
        types: DELEGATION_TYPES,
        primaryType: 'Delegation',
        message: { delegatee: getAddress(delegatee), nonce: BigInt(nonce), expiry: BigInt(expiry) },
        signature: serializeSignature({ r, s: sig_s, v: BigInt(v) }),
      });
      const current = nonceOf.get(lower(signer)) || 0n;
      if (current !== BigInt(nonce)) throw new Error('InvalidAccountNonce');
      nonceOf.set(lower(signer), current + 1n);
      api.delegate(signer, delegatee);
      return signer;
    },
    mine,
    finalizeThrough(number) {
      const limit = BigInt(number);
      for (const block of blocks) {
        if (block.number <= limit) block.finalized = true;
      }
    },
    setContractWallet(addr, valid) {
      contracts.set(lower(addr), valid);
    },
    async probeToken(addr) {
      if (getAddress(addr) !== tokenAddress) {
        throw new HttpError(400, 'token is not a readable ERC-20', { code: 'TOKEN_UNSUPPORTED' });
      }
      return {
        address: tokenAddress,
        symbol,
        decimals,
        totalSupply: supply,
        warnings: [
          'Rebasing and fee-on-transfer tokens are unsupported. Weights use end-of-block balanceOf.',
          'Tokens in staking or liquidity-pool contracts cannot vote unless that contract signs.',
        ],
      };
    },
    async latestBlock() {
      if (!blocks.length) throw new HttpError(503, 'token RPC unavailable', { code: 'RPC_UNAVAILABLE' });
      return blocks[blocks.length - 1];
    },
    async getBlock(number) {
      const block = blocks.find((b) => b.number === BigInt(number));
      if (!block) throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
      return block;
    },
    async balanceAt(addrToken, addr, blockNumber) {
      if (getAddress(addrToken) !== tokenAddress) return 0n;
      return balanceAt(addr, blockNumber);
    },
    async totalSupplyAt(addrToken, blockNumber) {
      if (getAddress(addrToken) !== tokenAddress) return 0n;
      const snap = history.get(BigInt(blockNumber).toString());
      if (!snap) throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
      return snap.supply;
    },
    async touchedBlocks(addrToken, addr, fromExcl, toIncl) {
      if (getAddress(addrToken) !== tokenAddress) return [];
      const who = lower(addr);
      const from = BigInt(fromExcl);
      const to = BigInt(toIncl);
      const set = new Set();
      for (const log of logs) {
        if (log.block <= from || log.block > to) continue;
        if (lower(log.from) === who || lower(log.to) === who) set.add(log.block.toString());
      }
      return [...set].map((n) => BigInt(n)).sort((a, b) => (a < b ? -1 : 1));
    },
    async finalizedBlock() {
      let ans = null;
      for (const block of blocks) if (block.finalized) ans = block;
      return ans;
    },
    async blockBeforeTimestamp(ts) {
      const target = BigInt(ts);
      let ans = null;
      for (const block of blocks) {
        if (block.timestamp < target) ans = block;
      }
      return ans;
    },
    async clockMode() {
      return 'mode=blocknumber&from=default';
    },
    async getPastVotes(addrToken, addr, blockNumber) {
      if (getAddress(addrToken) !== tokenAddress) return 0n;
      const snap = history.get(BigInt(blockNumber).toString());
      if (!snap) throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
      if (BigInt(blockNumber) >= nextNumber) {
        throw new HttpError(400, 'snapshot block is not in the past', { code: 'CLOSE_NOT_FINAL' });
      }
      return snap.votes.get(lower(addr)) || 0n;
    },
    async delegatesAt(addrToken, addr, blockNumber) {
      if (getAddress(addrToken) !== tokenAddress) return ZERO;
      const snap = history.get(BigInt(blockNumber).toString());
      if (!snap) throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
      return snap.delegates.get(lower(addr)) || ZERO;
    },
    async eip712Domain(addrToken) {
      if (!eip5267 || getAddress(addrToken) !== tokenAddress) return null;
      const d = api.delegationDomain();
      return {
        fields: 0x0f,
        name: d.name,
        version: d.version,
        chainId: BigInt(d.chainId),
        verifyingContract: d.verifyingContract,
        salt: `0x${'0'.repeat(64)}`,
        extensions: [],
      };
    },
    async tokenName(addrToken) {
      if (getAddress(addrToken) !== tokenAddress) throw new HttpError(400, 'token is not a readable ERC-20', { code: 'TOKEN_UNSUPPORTED' });
      return name;
    },
    async nonces(addrToken, addr, blockNumber) {
      if (getAddress(addrToken) !== tokenAddress) return 0n;
      if (blockNumber == null) return nonceOf.get(lower(addr)) || 0n;
      const snap = history.get(BigInt(blockNumber).toString());
      if (!snap) throw new HttpError(400, 'unknown token block', { code: 'RPC_UNAVAILABLE' });
      return snap.nonces.get(lower(addr)) || 0n;
    },
    async delegatorCountsAt(addrToken, snapshotBlock, startBlock) {
      return this.votingPowerAt(addrToken, snapshotBlock, startBlock);
    },
    async votingPowerAt(addrToken, snapshotBlock, startBlock) {
      if (getAddress(addrToken) !== tokenAddress) return [];
      const from = BigInt(startBlock);
      const to = BigInt(snapshotBlock);
      const power = [];
      const changed = [];
      for (const event of voteEvents) {
        if (event.block < from || event.block > to) continue;
        if (event.kind === 'power') {
          power.push({
            blockNumber: event.block,
            logIndex: event.index,
            topics: [DELEGATE_VOTES_CHANGED_TOPIC, topicAddress(event.delegate)],
            data: encodeAbiParameters(parseAbiParameters('uint256, uint256'), [event.previous, event.next]),
          });
        } else {
          changed.push({
            blockNumber: event.block,
            logIndex: event.index,
            topics: [
              DELEGATE_CHANGED_TOPIC,
              topicAddress(event.delegator),
              topicAddress(event.from),
              topicAddress(event.to),
            ],
            data: '0x',
          });
        }
      }
      const rows = rowsFromVoteLogs(power, changed);
      for (const row of rows) {
        const onchain = await this.getPastVotes(addrToken, row.address, to);
        if (onchain !== BigInt(row.weight)) {
          throw new HttpError(409, 'vote logs do not match getPastVotes', { code: 'RPC_DISAGREEMENT' });
        }
      }
      return rows;
    },
    async hasCode(addr) {
      return contracts.has(lower(addr));
    },
    async isValidSignature(addr, hash, signature, blockNumber) {
      const valid = contracts.get(lower(addr));
      if (!valid) return false;
      return (await valid(hash, signature, blockNumber == null ? null : BigInt(blockNumber))) === true;
    },
  };
  return api;
}

export function tokenRpcMap(env = process.env) {
  const map = {};
  for (const [key, value] of Object.entries(env)) {
    const match = /^TOKEN_RPC_(\d+)(_2)?$/.exec(key);
    if (!match || !String(value || '').trim()) continue;
    const id = match[1];
    map[id] = map[id] || {};
    if (match[2]) map[id].secondary = String(value).trim();
    else map[id].primary = String(value).trim();
  }
  return map;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new HttpError(503, `${label} timed out`, { code: 'RPC_UNAVAILABLE' })), ms);
      if (typeof timer.unref === 'function') timer.unref();
    }),
  ]);
}

/** One endpoint's view of the chain head. Never returns the URL (it can carry an API key). */
async function probeEndpoint(name, source, timeoutMs) {
  const row = { name, ok: false, latestBlock: null, finalizedBlock: null, lagBlocks: null, error: null };
  try {
    const [latest, finalized] = await withTimeout(
      Promise.all([source.latestBlock(), source.finalizedBlock()]),
      timeoutMs,
      name,
    );
    row.latestBlock = latest ? Number(latest.number) : null;
    row.finalizedBlock = finalized ? Number(finalized.number) : null;
    row.lagBlocks = row.latestBlock != null && row.finalizedBlock != null ? row.latestBlock - row.finalizedBlock : null;
    row.ok = row.latestBlock != null;
    if (!finalized) row.error = 'NO_FINALIZED_BLOCK';
  } catch (err) {
    row.error = String(err?.extra?.code || err?.code || 'RPC_UNAVAILABLE').slice(0, 64);
  }
  return row;
}

/**
 * Health of TOKEN_RPC_<id> and TOKEN_RPC_<id>_2, probed separately. `agreement`
 * compares the block hash both report at the lower of their finalized heights.
 */
export async function probeTokenRpcHealth(endpoints, { timeoutMs = 5000 } = {}) {
  if (!endpoints.length) {
    return { status: 'unconfigured', agreement: 'unconfigured', endpoints: [] };
  }
  const rows = await Promise.all(endpoints.map((e) => probeEndpoint(e.name, e.source, timeoutMs)));
  let agreement = 'single';
  if (endpoints.length > 1) {
    const [a, b] = rows;
    if (!a.ok || !b.ok || a.finalizedBlock == null || b.finalizedBlock == null) agreement = 'unknown';
    else {
      const at = Math.min(a.finalizedBlock, b.finalizedBlock);
      try {
        const [ba, bb] = await withTimeout(
          Promise.all([endpoints[0].source.getBlock(at), endpoints[1].source.getBlock(at)]),
          timeoutMs,
          'agreement',
        );
        agreement = ba.hash === bb.hash ? 'agree' : 'disagree';
      } catch {
        agreement = 'unknown';
      }
    }
  }
  const okCount = rows.filter((r) => r.ok).length;
  let status = 'ok';
  if (!okCount) status = 'unreachable';
  else if (okCount < rows.length || agreement === 'disagree' || rows.some((r) => r.ok && r.finalizedBlock == null)) {
    status = 'degraded';
  }
  return { status, agreement, endpoints: rows };
}

export function createTokenRegistry(config = {}) {
  const injected = new Map();
  const injectedAlone = new Map();
  const rpcs = config.tokenRpcs || tokenRpcMap();
  const healthCache = new Map();
  function single(id, which) {
    const key = `${id}:${which}`;
    if (injectedAlone.has(key)) return injectedAlone.get(key);
    const urls = rpcs[String(id)] || {};
    const url = which === 'secondary' ? urls.secondary : urls.primary;
    if (!url) {
      const name = which === 'secondary' ? `TOKEN_RPC_${id}_2` : `TOKEN_RPC_${id}`;
      throw new HttpError(409, `${name} is not set`, { code: 'RPC_UNAVAILABLE' });
    }
    return createViemTokenSource({ chainId: id, primaryUrl: url, secondaryUrl: '' });
  }
  return {
    /** `rpc` 'primary' or 'secondary' registers a source for that endpoint alone (tests). */
    inject(chainId, source, { rpc } = {}) {
      if (rpc === 'primary' || rpc === 'secondary') injectedAlone.set(`${Number(chainId)}:${rpc}`, source);
      else injected.set(Number(chainId), source);
    },
    /**
     * Default: both endpoints, which must agree. `rpc: 'primary'` or `'secondary'`
     * reads one endpoint alone; a tally operator uses it to retry on the other RPC.
     */
    get(chainId, { rpc } = {}) {
      const id = Number(chainId);
      if (rpc === 'primary' || rpc === 'secondary') {
        if (rpc === 'primary' && !injectedAlone.has(`${id}:primary`) && injected.has(id)) return injected.get(id);
        return single(id, rpc);
      }
      if (injected.has(id)) return injected.get(id);
      const urls = rpcs[String(id)];
      if (!urls?.primary) {
        throw new HttpError(503, `TOKEN_RPC_${id} is not set`, { code: 'RPC_UNAVAILABLE' });
      }
      return createViemTokenSource({
        chainId: id,
        primaryUrl: urls.primary,
        secondaryUrl: urls.secondary || '',
      });
    },
    /** Which endpoints are configured. Names only, never URLs. */
    endpoints(chainId) {
      const id = Number(chainId);
      if (injected.has(id) || injectedAlone.has(`${id}:primary`)) {
        return { primary: true, secondary: injectedAlone.has(`${id}:secondary`) };
      }
      const urls = rpcs[String(id)] || {};
      return { primary: Boolean(urls.primary), secondary: Boolean(urls.secondary) };
    },
    /** Cached for `maxAgeMs` so /health and the monitor panel do not hammer the RPC. */
    async health(chainId, { maxAgeMs = 15_000, timeoutMs = 5000, now = Date.now() } = {}) {
      const id = Number(chainId);
      const hit = healthCache.get(id);
      if (hit && now - hit.at < maxAgeMs) return hit.value;
      const list = [];
      const has = this.endpoints(id);
      if (has.primary) {
        const source = injectedAlone.get(`${id}:primary`) || injected.get(id) || single(id, 'primary');
        list.push({ name: `TOKEN_RPC_${id}`, source });
      }
      if (has.secondary) list.push({ name: `TOKEN_RPC_${id}_2`, source: single(id, 'secondary') });
      const value = { ...(await probeTokenRpcHealth(list, { timeoutMs })), checkedAt: new Date(now).toISOString() };
      healthCache.set(id, { at: now, value });
      return value;
    },
  };
}

export function bytesOf(signature) {
  const hex = String(signature || '');
  if (!hex.startsWith('0x')) return new Uint8Array();
  return hexToBytes(hex);
}

export { toHex, ZERO as ZERO_ADDRESS };
