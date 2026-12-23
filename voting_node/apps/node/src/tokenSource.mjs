// NOT FOR PROFIT — civic public good, not a commercial product.
// Read-only ERC-20 access. ZK-Voting never writes to the token chain.
// A second archive RPC is optional; when both are set they must agree.

import {
  createPublicClient,
  decodeAbiParameters,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  http,
  isAddress,
  keccak256,
  numberToHex,
  parseAbi,
  parseAbiParameters,
  recoverTypedDataAddress,
  serializeSignature,
  stringToHex,
  toHex,
} from 'viem';

import { HttpError } from './http.mjs';
import { mapLimit } from './mapLimit.mjs';
import { applyVoteEvents, createVoteLedger, emptyVoteState, voteEventsFrom, voteRows } from './voteLedger.mjs';

export const TRANSFER_TOPIC = keccak256(stringToHex('Transfer(address,address,uint256)'));

const ERC20_ABI = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
]);

/** getPastVotes is ERC20Votes (OpenZeppelin); getPriorVotes is the older name (COMP, UNI). */
const VOTES_ABI = parseAbi([
  'function CLOCK_MODE() view returns (string)',
  'function delegates(address) view returns (address)',
  'function getPastVotes(address,uint256) view returns (uint256)',
  'function getPriorVotes(address,uint256) view returns (uint256)',
]);
const PAST_VOTES_FUNCTIONS = ['getPastVotes', 'getPriorVotes'];

/** Reads for gasless delegation (ERC20Votes delegateBySig, EIP-2612 nonces, ERC-5267). */
const DELEGATION_ABI = parseAbi([
  'function nonces(address) view returns (uint256)',
  'function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)',
  'function DOMAIN_SEPARATOR() view returns (bytes32)',
  'function DOMAIN_TYPEHASH() view returns (bytes32)',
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
/** Multicall3, at the same address on Ethereum mainnet and most other chains. */
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

function rpcError(code, message) {
  return new HttpError(code === 'RPC_DISAGREEMENT' ? 409 : 503, message, { code });
}

function codeOf(err) {
  return err?.extra?.code || null;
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

/* ---------- errors: what went wrong, without the RPC address ---------- */

/** RPC addresses carry the provider key, and viem repeats them in its messages. */
function redactor(urls) {
  const secrets = [];
  for (const raw of urls) {
    if (!raw) continue;
    try {
      const url = new URL(raw);
      secrets.push(...url.pathname.split('/'), ...url.searchParams.values(), url.username, url.password);
    } catch {
      secrets.push(raw);
    }
  }
  const hidden = secrets.map((s) => String(s || '')).filter((s) => s.length >= 8);
  return (text) => {
    let out = String(text ?? '').replace(/\b(?:https?|wss?):\/\/[^\s"'<>)\]]+/gi, '[rpc]');
    for (const secret of hidden) out = out.split(secret).join('[key]');
    return out.replace(/\s+/g, ' ').trim().slice(0, 300);
  };
}

function causes(err) {
  const list = [];
  for (let e = err; e && list.length < 8 && !list.includes(e); e = e.cause) list.push(e);
  return list;
}

/** viem errors that mean "the contract does not answer this", not "the RPC is down". */
const REVERT_NAMES = new Set([
  'ExecutionRevertedError',
  'ContractFunctionRevertedError',
  'ContractFunctionZeroDataError',
  'AbiDecodingZeroDataError',
  'AbiDecodingDataSizeTooSmallError',
  'AbiDecodingDataSizeInvalidError',
  'PositionOutOfBoundsError',
  'SliceOffsetOutOfBoundsError',
  'InvalidBytesBooleanError',
  'InvalidHexBooleanError',
  'NegativeOffsetError',
  'SizeOverflowError',
]);

/**
 * Every failed read becomes one of ours: CALL_REVERTED (the contract refused or does not
 * have the function) or RPC_UNAVAILABLE. The provider's own words stay on `detail`, for
 * the operator, without the RPC address.
 */
function readError(err, redact) {
  if (err instanceof HttpError) return err;
  const chain = causes(err);
  const text = chain.map((e) => [e.shortMessage, e.details].filter(Boolean).join(' ') || e.message || '').join(' ');
  const transport = chain.find((e) => e.name === 'HttpRequestError' || e.name === 'TimeoutError');
  const reverted =
    !transport &&
    (chain.some((e) => REVERT_NAMES.has(e.name)) || /execution reverted|vm execution error|invalid opcode/i.test(text));
  const out = reverted
    ? new HttpError(400, 'the token contract does not answer this call', { code: 'CALL_REVERTED' })
    : rpcError('RPC_UNAVAILABLE', 'token RPC unavailable');
  out.detail = redact(text) || out.message;
  out.rateLimited = transport?.status === 429 || /too many requests|rate limit|\b429\b/i.test(text);
  return out;
}

/* ---------- event logs ---------- */

/** Some providers cut an answer off at a round number without saying so; a page this full is split. */
const FULL_PAGE = 1000;
/** More requests than this for one scan means the provider's block range is far too small. */
const MAX_PAGES = 20_000n;
/** Give up when no page was answered for this long. */
const SCAN_STALL_MS = 120_000;

function isRangeRefusal(err) {
  const text = `${err?.detail || ''} ${err?.message || ''}`;
  return /range|limit|too (many|large|wide)|exceed|maximum|more than|response size|query returned/i.test(text);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read event logs over any block range, in the widest pages the provider accepts. A page
 * it refuses is halved, and the width that worked is kept in `memo` for the next scan.
 * Several pages run at once after the first one succeeded.
 * @param {(from: bigint, to: bigint) => Promise<object[]>} fetchRange
 */
export async function pagedLogs(fetchRange, fromBlock, toBlock, { memo = {}, concurrency = 4, waitMs = 500 } = {}) {
  const to = BigInt(toBlock);
  let cursor = BigInt(fromBlock);
  if (to < cursor) return [];
  // cap: the widest page the provider takes, as far as we know. width: the next page.
  let cap = memo.width && memo.width > 0n ? memo.width : to - cursor + 1n;
  let width = cap;
  let lanes = 1;
  let waits = 0;
  let strikes = 0;
  let lastAnswer = Date.now();
  const out = [];
  while (cursor <= to) {
    if ((to - cursor) / cap > MAX_PAGES) {
      throw rpcError(
        'RPC_LOG_RANGE',
        `the token RPC returns event logs for at most ${cap} blocks at a time, too few to read the token's history; use a provider with a wider eth_getLogs range`,
      );
    }
    const pages = [];
    for (let from = cursor; pages.length < lanes && from <= to; from += width) {
      pages.push([from, from + width - 1n < to ? from + width - 1n : to]);
    }
    const answers = await Promise.allSettled(pages.map(([from, end]) => fetchRange(from, end)));
    for (let i = 0; i < pages.length; i += 1) {
      const [from, end] = pages[i];
      const answer = answers[i];
      if (answer.status === 'rejected') {
        const err = answer.reason;
        lanes = 1;
        if (codeOf(err) === 'RPC_WRONG_CHAIN' || Date.now() - lastAnswer > SCAN_STALL_MS) throw err;
        if (err?.rateLimited) {
          waits += 1;
          if (waits > 6) throw err;
          await pause(waitMs * 2 ** waits);
          break;
        }
        if (end <= from) throw err;
        width = (end - from + 1n) / 2n;
        strikes += 1;
        if (isRangeRefusal(err)) {
          cap = width;
          memo.width = width;
        } else if (strikes >= 3) {
          // Not a message we know, but it keeps happening at this width.
          cap = width;
        }
        break;
      }
      lastAnswer = Date.now();
      if (answer.value.length >= FULL_PAGE && end > from) {
        width = (end - from + 1n) / 2n;
        lanes = 1;
        break;
      }
      for (const log of answer.value) out.push(log);
      cursor = end + 1n;
      waits = 0;
      if (i === pages.length - 1) {
        lanes = concurrency;
        // A dense stretch is behind us: widen again, up to what the provider takes.
        if (width < cap) width = width * 2n < cap ? width * 2n : cap;
      }
    }
  }
  return out;
}

function topicAddress(addr) {
  return `0x${getAddress(addr).slice(2).toLowerCase().padStart(64, '0')}`;
}

/**
 * eth_getLogs with the topics as given. viem's getLogs() drops a `topics` field without a
 * word and would answer with every event of the token.
 */
async function fetchLogs(client, address, topics, from, to) {
  const rows = await client.request({
    method: 'eth_getLogs',
    params: [{ address, topics, fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
  });
  if (!Array.isArray(rows)) throw new Error('eth_getLogs did not answer with a list');
  const want = topics.map((t) => (t == null ? null : (Array.isArray(t) ? t : [t]).map((x) => x.toLowerCase())));
  return rows
    .filter((log) => log && log.removed !== true && String(log.address || '').toLowerCase() === address.toLowerCase())
    .map((log) => ({
      topics: (log.topics || []).map((t) => String(t).toLowerCase()),
      data: log.data,
      blockNumber: BigInt(log.blockNumber),
      logIndex: Number(log.logIndex),
    }))
    .filter((log) => want.every((options, i) => options == null || options.includes(log.topics[i])));
}

/** Replay power and delegation logs from the token's deployment to rows of { address, weight, delegators }. */
export function rowsFromVoteLogs(powerLogs, changedLogs) {
  return voteRows(applyVoteEvents(emptyVoteState(), voteEventsFrom(powerLogs, changedLogs)));
}

/* ---------- token text ---------- */

/** symbol() and name() answer a string, or 32 bytes on older tokens (MKR). '' when unreadable. */
export function decodeTokenText(data) {
  if (!data || data === '0x') return '';
  try {
    return String(decodeAbiParameters([{ type: 'string' }], data)[0]);
  } catch {
    if (data.length !== 66) return '';
    const bytes = hexToBytes(data);
    const end = bytes.indexOf(0);
    return new TextDecoder().decode(end === -1 ? bytes : bytes.slice(0, end));
  }
}

/** For display only: no control or direction-changing characters, and short. */
function displayText(text, max) {
  return String(text || '').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/* ---------- the chain ---------- */

/**
 * @param {{ chainId: number, primaryUrl: string, secondaryUrl?: string, headTtlMs?: number }} options
 *   headTtlMs: how long a chain head may be reused, so page views do not each cost a request.
 */
export function createViemTokenSource({ chainId, primaryUrl, secondaryUrl, headTtlMs = 2000 }) {
  if (!primaryUrl) {
    throw rpcError('RPC_UNAVAILABLE', `TOKEN_RPC_${chainId} is not set`);
  }
  const redact = redactor([primaryUrl, secondaryUrl]);
  const endpoint = (url) => ({
    client: createPublicClient({ transport: http(url) }),
    // Log scans halve the range on a refusal, so they do not also retry the same request.
    logs: createPublicClient({ transport: http(url, { retryCount: 0, timeout: 20_000 }) }),
    chainOk: null,
    memo: {},
    ledgers: new Map(),
  });
  const primary = endpoint(primaryUrl);
  const secondary = secondaryUrl ? endpoint(secondaryUrl) : null;
  const heads = new Map();
  const votesFunctions = new Map();

  /** Once per endpoint: it must really be the token's chain. */
  async function assertChain(rpc) {
    if (!rpc.chainOk) {
      rpc.chainOk = rpc.client.getChainId().then((id) => {
        if (Number(id) === Number(chainId)) return;
        const name = rpc === secondary ? `TOKEN_RPC_${chainId}_2` : `TOKEN_RPC_${chainId}`;
        throw rpcError('RPC_WRONG_CHAIN', `${name} answers for chain ${id}, not chain ${chainId}`);
      });
      rpc.chainOk.catch(() => {
        rpc.chainOk = null;
      });
    }
    return rpc.chainOk;
  }

  async function ask(rpc, run) {
    try {
      await assertChain(rpc);
      return await run(rpc.client, rpc);
    } catch (err) {
      throw readError(err, redact);
    }
  }

  async function both(label, run) {
    if (!secondary) return ask(primary, run);
    const [a, b] = await Promise.all([ask(primary, run), ask(secondary, run)]);
    assertRpcAgreement(label, a, b);
    return a;
  }

  const blockOf = async (client, query) => {
    const block = await client.getBlock(query);
    return { number: block.number, hash: block.hash, timestamp: block.timestamp };
  };

  /**
   * The newest (or newest finalized) block both RPCs have. Two providers are often a block
   * apart, so the lower head is used and the other one must have the same block there.
   */
  async function readHead(blockTag) {
    if (!secondary) return ask(primary, (c) => blockOf(c, { blockTag }));
    const [a, b] = await Promise.all([
      ask(primary, (c) => blockOf(c, { blockTag })),
      ask(secondary, (c) => blockOf(c, { blockTag })),
    ]);
    const low = a.number <= b.number ? a : b;
    const other = a.number <= b.number ? secondary : primary;
    const same = a.number === b.number ? b : await ask(other, (c) => blockOf(c, { blockNumber: low.number }));
    assertRpcAgreement('block', low, same);
    return low;
  }

  function head(blockTag) {
    const hit = heads.get(blockTag);
    if (hit && Date.now() - hit.at < headTtlMs) return hit.value;
    const value = readHead(blockTag);
    heads.set(blockTag, { at: Date.now(), value });
    value.catch(() => {
      if (heads.get(blockTag)?.value === value) heads.delete(blockTag);
    });
    return value;
  }

  const getBlock = (number) => both('block', (c) => blockOf(c, { blockNumber: BigInt(number) }));

  const read = (address, abi, functionName, args = [], at = {}) =>
    both(functionName, (c) => c.readContract({ address, abi, functionName, args, ...at }));

  /** A function the token may not have: null when the contract does not answer it. */
  async function optional(promise) {
    try {
      return await promise;
    } catch (err) {
      if (codeOf(err) === 'CALL_REVERTED') return null;
      throw err;
    }
  }

  const textAt = (address, functionName, at = {}) =>
    optional(
      both(functionName, async (c) =>
        decodeTokenText((await c.call({ to: address, data: encodeFunctionData({ abi: ERC20_ABI, functionName }), ...at })).data),
      ),
    );

  const codeAt = async (address, blockNumber) => {
    const at = blockNumber == null ? {} : { blockNumber: BigInt(blockNumber) };
    const code = await both('code', (c) => c.getCode({ address, ...at }));
    return code && code !== '0x' ? code : null;
  };

  const logsOf = (rpc, address, topics, from, to) =>
    pagedLogs(
      async (a, b) => {
        try {
          await assertChain(rpc);
          return await fetchLogs(rpc.logs, address, topics, a, b);
        } catch (err) {
          throw readError(err, redact);
        }
      },
      from,
      to,
      { memo: rpc.memo },
    );

  const unsupported = (message) => new HttpError(400, message, { code: 'TOKEN_UNSUPPORTED' });
  const NO_CHECKPOINTS = 'token has no block-number vote checkpoints';

  /** getPastVotes or getPriorVotes, whichever this token has. */
  async function votesFunction(address) {
    const known = votesFunctions.get(address);
    if (known) return known;
    const latest = await head('latest');
    const at = latest.number > 0n ? latest.number - 1n : 0n;
    for (const name of PAST_VOTES_FUNCTIONS) {
      if ((await optional(read(address, VOTES_ABI, name, [ZERO, at]))) == null) continue;
      votesFunctions.set(address, name);
      return name;
    }
    throw unsupported(NO_CHECKPOINTS);
  }

  /** Many accounts at one past block: Multicall3 when the chain has it, else a few at a time. */
  async function pastVotesMany(rpc, address, functionName, accounts, blockNumber) {
    const call = (account) => ({ address, abi: VOTES_ABI, functionName, args: [account, blockNumber] });
    return ask(rpc, async (c) => {
      if (accounts.length > 8 && (await c.getCode({ address: MULTICALL3 }))) {
        const out = [];
        for (let i = 0; i < accounts.length; i += 400) {
          const contracts = accounts.slice(i, i + 400).map(call);
          out.push(...(await c.multicall({ multicallAddress: MULTICALL3, allowFailure: false, batchSize: 0, contracts })));
        }
        return out;
      }
      return mapLimit(accounts, 8, (account) => c.readContract(call(account)));
    });
  }

  function ledgerOf(rpc, address, startBlock) {
    const key = `${address}:${startBlock}`;
    if (!rpc.ledgers.has(key)) {
      rpc.ledgers.set(
        key,
        createVoteLedger({
          startBlock,
          fetchLogs: async (from, to) => {
            const logs = await logsOf(rpc, address, [[DELEGATE_VOTES_CHANGED_TOPIC, DELEGATE_CHANGED_TOPIC]], from, to);
            return {
              power: logs.filter((log) => log.topics[0] === DELEGATE_VOTES_CHANGED_TOPIC),
              changed: logs.filter((log) => log.topics[0] === DELEGATE_CHANGED_TOPIC),
            };
          },
        }),
      );
    }
    return rpc.ledgers.get(key);
  }

  return {
    kind: 'viem',
    chainId: Number(chainId),
    async probeToken(token) {
      const address = getAddress(token);
      const latest = await head('latest');
      const at = { blockNumber: latest.number };
      if (!(await codeAt(address, latest.number))) throw unsupported('address has no contract code');
      const [decimals, symbol, totalSupply, zeroBalance] = await Promise.all([
        optional(read(address, ERC20_ABI, 'decimals', [], at)),
        textAt(address, 'symbol', at),
        optional(read(address, ERC20_ABI, 'totalSupply', [], at)),
        optional(read(address, ERC20_ABI, 'balanceOf', [ZERO], at)),
      ]);
      if (totalSupply == null || zeroBalance == null) throw unsupported('token is not a readable ERC-20');
      // The RPC must also serve event logs: weights cannot be counted without them.
      await logsOf(primary, address, [TRANSFER_TOPIC], latest.number > 0n ? latest.number - 1n : 0n, latest.number);
      const warnings = [
        'Rebasing and fee-on-transfer tokens are unsupported. Weights use end-of-block balanceOf.',
        'Tokens in staking or liquidity-pool contracts cannot vote unless that contract signs.',
      ];
      if (decimals == null) warnings.push('This token does not say how many decimals it has. Amounts are shown in base units.');
      return {
        address,
        symbol: displayText(symbol, 32) || `${address.slice(0, 6)}…${address.slice(-4)}`,
        decimals: Number(decimals ?? 0),
        totalSupply,
        warnings,
      };
    },
    latestBlock: () => head('latest'),
    finalizedBlock: () => head('finalized'),
    getBlock,
    async balanceAt(token, addr, blockNumber) {
      return read(getAddress(token), ERC20_ABI, 'balanceOf', [getAddress(addr)], { blockNumber: BigInt(blockNumber) });
    },
    async totalSupplyAt(token, blockNumber) {
      return read(getAddress(token), ERC20_ABI, 'totalSupply', [], { blockNumber: BigInt(blockNumber) });
    },
    /**
     * Blocks in (fromExcl, toIncl] where the token logged something about this address. Any
     * event counts, not only Transfer: wrapped ether logs Deposit and Withdrawal instead. A
     * block too many costs one more balance read and cannot change the lowest balance.
     */
    async touchedBlocks(token, addr, fromExcl, toIncl) {
      const address = getAddress(token);
      const who = topicAddress(addr);
      const from = BigInt(fromExcl) + 1n;
      const to = BigInt(toIncl);
      if (to < from) return [];
      return both('logs', async (_client, rpc) => {
        const [first, second] = [
          await logsOf(rpc, address, [null, who], from, to),
          await logsOf(rpc, address, [null, null, who], from, to),
        ];
        const set = new Set([...first, ...second].map((log) => log.blockNumber.toString()));
        return [...set].map((n) => BigInt(n)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      });
    },
    async blockBeforeTimestamp(ts) {
      const target = BigInt(ts);
      const latest = await head('latest');
      let lo = 0n;
      let hi = latest.number;
      let ans = null;
      while (lo <= hi) {
        const mid = (lo + hi) / 2n;
        const block = mid === latest.number ? latest : await getBlock(mid);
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
      return Boolean(await codeAt(getAddress(addr), blockNumber));
    },
    /** ERC-1271. blockNumber is optional; omitted reads the latest state. */
    async isValidSignature(addr, hash, signature, blockNumber) {
      const to = getAddress(addr);
      const at = blockNumber == null ? {} : { blockNumber: BigInt(blockNumber) };
      // Only a contract can vouch for a signature. Precompiles answer calls too (0x04 echoes
      // its input, which starts with the expected value) but have no code.
      if (!(await codeAt(to, blockNumber))) return false;
      const data = encodeFunctionData({ abi: ERC1271_ABI, functionName: 'isValidSignature', args: [hash, signature] });
      const raw = await optional(both('erc1271', async (c) => (await c.call({ to, data, ...at })).data || '0x'));
      if (!raw || raw === '0x') return false;
      try {
        const value = decodeFunctionResult({ abi: ERC1271_ABI, functionName: 'isValidSignature', data: raw });
        return String(value).toLowerCase() === ERC1271_MAGIC;
      } catch {
        return false;
      }
    },
    /** ERC-6372. A token with checkpoints and no CLOCK_MODE (COMP, UNI, ENS) counts block numbers. */
    async clockMode(token) {
      const address = getAddress(token);
      const mode = await optional(read(address, VOTES_ABI, 'CLOCK_MODE'));
      if (mode) return String(mode);
      await votesFunction(address);
      return 'mode=blocknumber&from=default';
    },
    async getPastVotes(token, addr, blockNumber) {
      const address = getAddress(token);
      const name = await votesFunction(address);
      const votes = await optional(read(address, VOTES_ABI, name, [getAddress(addr), BigInt(blockNumber)]));
      if (votes == null) throw unsupported(NO_CHECKPOINTS);
      return votes;
    },
    async delegatesAt(token, addr, blockNumber) {
      return read(getAddress(token), VOTES_ABI, 'delegates', [getAddress(addr)], { blockNumber: BigInt(blockNumber) });
    },
    /**
     * Power and delegators per delegate from the token's logs, without the getPastVotes check
     * that votingPowerAt does. For the delegate directory.
     */
    async delegatorCountsAt(token, snapshotBlock, startBlock) {
      return ledgerOf(primary, getAddress(token), startBlock).rowsAt(snapshotBlock);
    },
    /** ERC-5267 eip712Domain(), or null when the token does not have it. */
    async eip712Domain(token) {
      const got = await optional(read(getAddress(token), DELEGATION_ABI, 'eip712Domain'));
      if (!got) return null;
      const [fields, name, version, chain, verifyingContract, salt, extensions] = got;
      return { fields: Number(fields), name, version, chainId: chain, verifyingContract, salt, extensions };
    },
    /** What a token without ERC-5267 may still say about its domain: { separator, typehash }, each or null. */
    async domainHints(token) {
      const address = getAddress(token);
      const [separator, typehash] = await Promise.all([
        optional(read(address, DELEGATION_ABI, 'DOMAIN_SEPARATOR')),
        optional(read(address, DELEGATION_ABI, 'DOMAIN_TYPEHASH')),
      ]);
      return { separator, typehash };
    },
    async tokenName(token) {
      const name = await textAt(getAddress(token), 'name');
      if (!name) throw unsupported('token has no name()');
      return name;
    },
    /** EIP-2612 / ERC20Votes nonces(holder). blockNumber is optional (latest). */
    async nonces(token, addr, blockNumber) {
      const at = blockNumber == null ? {} : { blockNumber: BigInt(blockNumber) };
      const nonce = await optional(read(getAddress(token), DELEGATION_ABI, 'nonces', [getAddress(addr)], at));
      if (nonce == null) throw unsupported('token has no delegateBySig nonces');
      return nonce;
    },
    /**
     * Everyone with voting power at `snapshotBlock`, from the token's logs, each row checked
     * against the token's own checkpoint. `minWeight` leaves out who could not vote anyway.
     */
    async votingPowerAt(token, snapshotBlock, startBlock, { minWeight = 1n } = {}) {
      const address = getAddress(token);
      const start = BigInt(startBlock);
      const block = BigInt(snapshotBlock);
      if (block < start) return [];
      if (start > 0n && (await codeAt(address, start - 1n))) {
        throw rpcError(
          'START_BLOCK_TOO_LATE',
          `VOTING_TOKEN_START_BLOCK (${start}) is after the token's deployment, so earlier delegations would be missed; set the deployment block`,
        );
      }
      const rows = await ledgerOf(primary, address, startBlock).rowsAt(block);
      if (secondary) assertRpcAgreement('vote-power', rows, await ledgerOf(secondary, address, startBlock).rowsAt(block));
      const counted = rows.filter((row) => BigInt(row.weight) >= BigInt(minWeight));
      const name = await votesFunction(address);
      const accounts = counted.map((row) => getAddress(row.address));
      for (const rpc of secondary ? [primary, secondary] : [primary]) {
        const onchain = await pastVotesMany(rpc, address, name, accounts, block);
        if (onchain.some((votes, i) => BigInt(votes) !== BigInt(counted[i].weight))) {
          throw rpcError('RPC_DISAGREEMENT', 'vote logs do not match the token checkpoints');
        }
      }
      return counted;
    },
    /** The widest eth_getLogs range (up to 10,000 blocks) this RPC answers, for the setup check. */
    async logRange(token) {
      const address = getAddress(token);
      const latest = await head('latest');
      let width = latest.number < 9_999n ? latest.number + 1n : 10_000n;
      for (;;) {
        try {
          await assertChain(primary);
          await fetchLogs(primary.logs, address, [DELEGATE_CHANGED_TOPIC], latest.number - width + 1n, latest.number);
          return width;
        } catch (err) {
          if (width <= 1n) throw readError(err, redact);
          width /= 2n;
        }
      }
    },
  };
}

function lower(addr) {
  return getAddress(addr).toLowerCase();
}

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

/**
 * In-memory ERC-20 used by tests. Balances are end-of-block.
 * A flash loan borrows and repays inside the open block, so the mined
 * end balance does not include it.
 */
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
    async votingPowerAt(addrToken, snapshotBlock, startBlock, { minWeight = 1n } = {}) {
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
      const rows = rowsFromVoteLogs(power, changed).filter((row) => BigInt(row.weight) >= BigInt(minWeight));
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
  // One source per endpoint, kept: it remembers the chain id check, the log range the
  // provider accepts and the delegation history it already read.
  const live = new Map();
  function sourceOnce(key, options) {
    if (!live.has(key)) live.set(key, createViemTokenSource({ headTtlMs: config.headTtlMs, ...options }));
    return live.get(key);
  }
  function single(id, which) {
    const key = `${id}:${which}`;
    if (injectedAlone.has(key)) return injectedAlone.get(key);
    const urls = rpcs[String(id)] || {};
    const url = which === 'secondary' ? urls.secondary : urls.primary;
    if (!url) {
      const name = which === 'secondary' ? `TOKEN_RPC_${id}_2` : `TOKEN_RPC_${id}`;
      throw new HttpError(409, `${name} is not set`, { code: 'RPC_UNAVAILABLE' });
    }
    return sourceOnce(key, { chainId: id, primaryUrl: url, secondaryUrl: '' });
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
      return sourceOnce(`${id}:both`, { chainId: id, primaryUrl: urls.primary, secondaryUrl: urls.secondary || '' });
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
