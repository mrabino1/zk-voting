/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Wallet plumbing for the token-poll voter page. No third-party SDK, no relay,
 * no project id: browser wallets announce themselves (EIP-6963), and anything
 * else signs the same EIP-712 message on another device and pastes the result.
 * Pure helpers only (no DOM building, no copy) so Node tests can import it.
 */

export const SELECTORS = Object.freeze({
  delegate: "0x5c19a95c",
  delegateBySig: "0xc3cda520",
  approve: "0x095ea7b3",
  allowance: "0xdd62ed3e",
  balanceOf: "0x70a08231",
  decimals: "0x313ce567",
  symbol: "0x95d89b41",
  underlying: "0x6f307dc3",
  depositFor: "0x2f4f21e2",
  withdrawTo: "0x205c2878",
});

const CHAIN_NAMES = {
  1: "Ethereum",
  10: "OP Mainnet",
  56: "BNB Smart Chain",
  100: "Gnosis",
  137: "Polygon",
  8453: "Base",
  42161: "Arbitrum One",
  59144: "Linea",
  11155111: "Sepolia",
  17000: "Holesky",
  84532: "Base Sepolia",
  31337: "Local test chain",
};

export function chainName(id) {
  const n = Number(id);
  return CHAIN_NAMES[n] ? `${CHAIN_NAMES[n]} (${n})` : `chain ${n}`;
}

export function chainHex(id) {
  return `0x${BigInt(id).toString(16)}`;
}

export function parseChainId(value) {
  if (value == null || value === "") return null;
  try {
    return Number(BigInt(value));
  } catch {
    return null;
  }
}

function isProvider(p) {
  return Boolean(p && typeof p.request === "function");
}

/**
 * EIP-6963: ask every installed wallet to announce itself, then add the
 * legacy injected `window.ethereum` if no announced wallet is that object.
 * Resolves to [{ id, name, icon, rdns, provider }].
 */
export function discoverWallets({ win = globalThis, waitMs = 350 } = {}) {
  return new Promise((resolve) => {
    const found = [];
    const seen = new Set();
    const add = (info, provider, legacy = false) => {
      if (!isProvider(provider) || seen.has(provider)) return;
      seen.add(provider);
      found.push({
        id: String(info?.uuid || info?.rdns || (legacy ? "injected" : `wallet-${found.length}`)),
        name: String(info?.name || (legacy ? "Browser wallet" : "Wallet")),
        icon: typeof info?.icon === "string" && info.icon.startsWith("data:image/") ? info.icon : "",
        rdns: String(info?.rdns || ""),
        provider,
        legacy,
      });
    };
    const onAnnounce = (ev) => add(ev?.detail?.info, ev?.detail?.provider);
    const canListen = typeof win.addEventListener === "function" && typeof win.dispatchEvent === "function";
    if (canListen) {
      win.addEventListener("eip6963:announceProvider", onAnnounce);
      try {
        win.dispatchEvent(new Event("eip6963:requestProvider"));
      } catch {
        /* very old browser: legacy only */
      }
    }
    const finish = () => {
      if (canListen) win.removeEventListener("eip6963:announceProvider", onAnnounce);
      const legacy = win.ethereum;
      if (isProvider(legacy) && !seen.has(legacy)) {
        const providers = Array.isArray(legacy.providers) ? legacy.providers : [legacy];
        for (const p of providers) {
          const name = p.isRabby ? "Rabby" : p.isCoinbaseWallet ? "Coinbase Wallet" : p.isMetaMask ? "MetaMask" : "Browser wallet";
          add({ name }, p, true);
        }
      }
      resolve(found);
    };
    if (canListen && waitMs > 0) setTimeout(finish, waitMs);
    else finish();
  });
}

function walletError(code, message, cause) {
  const err = new Error(message || code);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

function rpcCode(err) {
  return Number(err?.code ?? err?.data?.originalError?.code ?? err?.cause?.code);
}

/**
 * Make the wallet use `want` before it signs or sends. Throws an Error whose
 * `code` is CHAIN_UNKNOWN (wallet does not know the chain, EIP-3085 4902),
 * CHAIN_REJECTED (the person said no, 4001), CHAIN_SWITCH_UNSUPPORTED, or
 * CHAIN_MISMATCH (the wallet stayed on another chain).
 */
export async function ensureChain(provider, want) {
  const target = Number(want);
  const before = parseChainId(await provider.request({ method: "eth_chainId" }));
  if (before === target) return { chainId: target, switched: false };
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex(target) }] });
  } catch (err) {
    const code = rpcCode(err);
    if (code === 4902 || /unrecognized chain|unknown chain|not added/i.test(String(err?.message || ""))) {
      throw walletError("CHAIN_UNKNOWN", null, err);
    }
    if (code === 4001) throw walletError("CHAIN_REJECTED", null, err);
    if (code === 4200 || code === -32601) throw walletError("CHAIN_SWITCH_UNSUPPORTED", null, err);
    throw walletError("CHAIN_SWITCH_UNSUPPORTED", null, err);
  }
  const after = parseChainId(await provider.request({ method: "eth_chainId" }));
  if (after !== target) throw walletError("CHAIN_MISMATCH");
  return { chainId: target, switched: true, from: before };
}

const DOMAIN_FIELDS = [
  ["name", "string"],
  ["version", "string"],
  ["chainId", "uint256"],
  ["verifyingContract", "address"],
  ["salt", "bytes32"],
];

/**
 * The exact JSON a wallet signs with eth_signTypedData_v4. Wallets hash the
 * domain with `types.EIP712Domain`, so it must be present and must list the
 * domain fields this poll uses, in the standard order.
 */
export function walletTypedData(typed) {
  const domain = typed?.domain || {};
  const EIP712Domain = DOMAIN_FIELDS.filter(([key]) => domain[key] != null).map(([name, type]) => ({ name, type }));
  const { EIP712Domain: _drop, ...rest } = typed?.types || {};
  return {
    types: { EIP712Domain, ...rest },
    domain,
    primaryType: typed?.primaryType,
    message: typed?.message,
  };
}

export function typedDataJson(typed) {
  return JSON.stringify(walletTypedData(typed), null, 2);
}

export function isHexSignature(text) {
  return /^0x(?:[0-9a-fA-F]{2})*$/.test(String(text || "").trim());
}

export function isAddressLike(text) {
  return /^0x[0-9a-fA-F]{40}$/.test(String(text || "").trim());
}

/**
 * Safe (v1.3 / v1.4, standard fallback handler) checks an ERC-1271 signature
 * over `SafeMessage(bytes message)` where `message` is the 32-byte ballot
 * digest. Each owner signs this typed data with their own wallet.
 */
export function safeMessageTypedData({ chainId, safe, digest }) {
  return {
    types: {
      EIP712Domain: [
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      SafeMessage: [{ name: "message", type: "bytes" }],
    },
    domain: { chainId: Number(chainId), verifyingContract: String(safe) },
    primaryType: "SafeMessage",
    message: { message: String(digest) },
  };
}

/** Safe wants owner signatures concatenated in ascending owner-address order. */
export function combineSafeSignatures(rows) {
  const clean = [];
  const owners = new Set();
  for (const row of rows || []) {
    const owner = String(row?.owner || "").trim();
    const sig = String(row?.sig || "").trim();
    if (!isAddressLike(owner)) throw walletError("BAD_OWNER");
    if (!isHexSignature(sig) || sig.length !== 132) throw walletError("BAD_OWNER_SIGNATURE");
    const key = owner.toLowerCase();
    if (owners.has(key)) continue;
    owners.add(key);
    clean.push({ key, sig: sig.slice(2) });
  }
  if (!clean.length) throw walletError("BAD_OWNER_SIGNATURE");
  clean.sort((a, b) => (BigInt(`0x${a.key.slice(2)}`) < BigInt(`0x${b.key.slice(2)}`) ? -1 : 1));
  return `0x${clean.map((row) => row.sig).join("")}`.toLowerCase();
}

function word(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

function addrWord(addr) {
  const text = String(addr || "");
  if (!isAddressLike(text)) throw walletError("BAD_ADDRESS");
  return text.slice(2).toLowerCase().padStart(64, "0");
}

export function encodeCall(name, ...args) {
  const sel = SELECTORS[name];
  if (!sel) throw walletError("UNKNOWN_CALL");
  const body = args.map((arg) => (typeof arg === "string" && arg.startsWith("0x") && arg.length === 42 ? addrWord(arg) : word(arg)));
  return `${sel}${body.join("")}`;
}

/** delegateBySig(delegatee, nonce, expiry, v, r, s) calldata from a queued, signed delegation. */
export function delegateBySigCall({ delegatee, nonce, expiry, v, r, s }) {
  const bytes32 = (x) => /^0x[0-9a-fA-F]{64}$/.test(String(x || ""));
  if (!bytes32(r) || !bytes32(s)) throw walletError("BAD_SIGNATURE");
  const vv = Number(v);
  if (vv !== 27 && vv !== 28) throw walletError("BAD_SIGNATURE");
  return encodeCall("delegateBySig", delegatee, String(nonce), String(expiry), vv, r, s);
}

export function decodeUint(hex) {
  const text = String(hex || "0x");
  if (text === "0x") return 0n;
  return BigInt(text.length > 66 ? `0x${text.slice(2, 66)}` : text);
}

export function decodeAddress(hex) {
  const text = String(hex || "");
  if (!/^0x[0-9a-fA-F]{64}/.test(text)) return null;
  const addr = `0x${text.slice(26, 66)}`;
  return /^0x0{40}$/.test(addr) ? null : addr;
}

export function decodeString(hex) {
  const text = String(hex || "").replace(/^0x/, "");
  if (text.length < 128) return "";
  try {
    const len = Number(BigInt(`0x${text.slice(64, 128)}`));
    const bytes = text.slice(128, 128 + len * 2);
    const arr = new Uint8Array(bytes.match(/../g)?.map((b) => parseInt(b, 16)) || []);
    return new TextDecoder().decode(arr);
  } catch {
    return "";
  }
}

export function callView(provider, to, data) {
  return provider.request({ method: "eth_call", params: [{ to, data }, "latest"] });
}

/** A SignalVotesWrapper exposes `underlying()`. Anything else returns null. */
export async function readWrapper(provider, token, holder) {
  let underlying = null;
  try {
    underlying = decodeAddress(await callView(provider, token, SELECTORS.underlying));
  } catch {
    return null;
  }
  if (!underlying) return null;
  const read = async (to, data, decode) => {
    try {
      return decode(await callView(provider, to, data));
    } catch {
      return null;
    }
  };
  const [symbol, decimals, underlyingBalance, wrappedBalance, allowance] = await Promise.all([
    read(underlying, SELECTORS.symbol, decodeString),
    read(underlying, SELECTORS.decimals, (x) => Number(decodeUint(x))),
    holder ? read(underlying, encodeCall("balanceOf", holder), decodeUint) : null,
    holder ? read(token, encodeCall("balanceOf", holder), decodeUint) : null,
    holder ? read(underlying, encodeCall("allowance", holder, token), decodeUint) : null,
  ]);
  return { underlying, symbol: symbol || "", decimals: decimals ?? 18, underlyingBalance, wrappedBalance, allowance };
}

/** "1.5" with 18 decimals -> 1500000000000000000n. Rejects more decimals than the token has. */
export function parseUnits(text, decimals) {
  const raw = String(text ?? "").trim();
  const d = Number(decimals || 0);
  if (!/^\d+(\.\d+)?$/.test(raw)) throw walletError("BAD_AMOUNT");
  const [whole, frac = ""] = raw.split(".");
  if (frac.length > d) throw walletError("BAD_AMOUNT");
  return BigInt(whole) * 10n ** BigInt(d) + BigInt((frac || "0").padEnd(d, "0") || "0");
}

export function formatUnitsPlain(raw, decimals) {
  const n = BigInt(raw ?? 0);
  const d = Number(decimals || 0);
  if (d <= 0) return n.toString();
  const base = 10n ** BigInt(d);
  const frac = (n % base).toString().padStart(d, "0").replace(/0+$/, "");
  return frac ? `${n / base}.${frac}` : (n / base).toString();
}

export async function sendTx(provider, { from, to, data }) {
  return provider.request({ method: "eth_sendTransaction", params: [{ from, to, data }] });
}

export async function waitForTx(provider, hash, { intervalMs = 3000, timeoutMs = 300000, sleep } = {}) {
  const pause = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const receipt = await provider.request({ method: "eth_getTransactionReceipt", params: [hash] });
    if (receipt) {
      if (receipt.status === "0x0" || receipt.status === 0) throw walletError("TX_REVERTED");
      return receipt;
    }
    await pause(intervalMs);
  }
  throw walletError("TX_TIMEOUT");
}

/**
 * Links that open `url` inside a phone wallet's own browser. Built from the
 * page's own address, so a fork links to itself.
 */
export function walletDeepLinks(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:") return [];
  const full = parsed.toString();
  const bare = full.replace(/^https:\/\//, "");
  return [
    { id: "metamask", name: "MetaMask", href: `https://metamask.app.link/dapp/${bare}` },
    { id: "coinbase", name: "Coinbase Wallet", href: `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(full)}` },
    { id: "trust", name: "Trust Wallet", href: `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(full)}` },
  ];
}

/** The JSON a voter downloads after the Node accepts the ballot. */
export function pollReceiptFile({ poll, voter, choices, choiceLabels, sig, typed, digest, cast, origin }) {
  return {
    schema: "zk-voting.voter-receipt.poll.v1",
    nfp: true,
    binding: false,
    savedAt: new Date().toISOString(),
    node: origin || null,
    poll: {
      id: poll?.id || null,
      title: poll?.title || null,
      pollParamsHash: poll?.pollParamsHash || null,
      token: poll?.token || null,
      tokenChainId: poll?.tokenChainId ?? null,
    },
    voter,
    choices,
    choiceLabels: choiceLabels || null,
    signature: sig,
    ballotDigest: cast?.receipt?.ballotDigest || digest || null,
    typedData: typed ? walletTypedData(typed) : null,
    serverAck: cast || null,
  };
}
