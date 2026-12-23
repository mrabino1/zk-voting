/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Passkey-held wallet for ZK-Voting.
 *
 * - WebAuthn resident key + userVerification required.
 * - Two PRF / HKDF domains (docs/PASSKEYS.md): account key ≠ trapdoor/nullifierSecret.
 *   prf.eval(saltAccount)  → HKDF("zk-voting:account:v1")  → AES-GCM wrap of secp256k1 seed
 *   prf.eval(saltIdentity) → HKDF("zk-voting:identity:v1") → (identityTrapdoor, nullifierSecret)
 * - saltAccount  = HKDF-SHA-256(ikm=credentialId, salt/info domain "zk-voting:account:v1", binding=chain id)
 * - saltIdentity = HKDF-SHA-256(ikm=credentialId, salt/info domain "zk-voting:identity:v1", binding=jurisdictionId)
 * - Authenticators that return only one PRF eval are prompted a second time with saltIdentity.
 *   ZK-Voting will not derive the trapdoor from the account seed or account PRF output.
 * - The seed stands in for a secp256k1 private key. This file does not ship a
 *   curve implementation, so it cannot emit an uncompressed public key.
 * - getAddress() therefore returns `0x` + first 20 bytes of SHA-256(seed) and
 *   labels the scheme `zk-voting-local-address`.
 * - Production (Ethereum) addresses are keccak256(uncompressed secp256k1 pubkey)[12:32].
 *   A compact keccak256 remains for ballot hashes. The identity commitment is Poseidon.
 * - NEVER render a seed phrase. The seed never leaves RAM except as AES-GCM ciphertext
 *   in IndexedDB. signUserOp() unwraps, HMAC-signs, then zeroes the seed.
 *
 * IndexedDB `zk-voting-wallet` schema version 2. Record `version` 3 stores a Poseidon
 * identity commitment (`prf-hkdf-poseidon-v3`). v1 wraps derived the ZK identity from
 * the account seed. v2 stored keccak256(trapdoor || nullifierSecret). Neither matches
 * the vote circuit. Reset the demo wallet and create a new passkey.
 */

import { brandName } from "./brand.js";
import { encryptAggregateBallot } from "./aggregate-ballot.js";
import { t } from "./i18n.js";
import { P256_G, p256Mul, pointToRaw, randomScalar } from "./p256-math.js";
import { keccak256, keccak256Hex } from "./keccak.js";
import { POSEIDON_HASH_SCHEME, poseidonCommitmentHex } from "./poseidon.js";
const DB_NAME = "zk-voting-wallet";
const DB_VERSION = 2;
const STORE = "wallet";
const RECORD_KEY = "primary";

/** @see docs/PASSKEYS.md domain-separated salts */
export const ACCOUNT_PRF_DOMAIN = "zk-voting:account:v1";
export const IDENTITY_PRF_DOMAIN = "zk-voting:identity:v1";
export const ACCOUNT_HKDF_INFO = "zk-voting-secp256k1-wrap";
export const IDENTITY_HKDF_INFO = "trapdoor+nullifier";
export const WALLET_RECORD_VERSION = 3;
export const IDENTITY_SCHEME = "prf-hkdf-poseidon-v3";
export const DEFAULT_CHAIN_ID = 27427;
export const DEFAULT_JURISDICTION_ID = "demo";

const WRAP_INFO = ACCOUNT_HKDF_INFO;
const FALLBACK_INFO = "zk-voting-prf-fallback-v1";
const FIELD =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/**
 * Circuit nullifier: Poseidon(nullifierSecret, electionId). The election id
 * is the on-chain field element, not a Node uuid. There is no credential-id
 * derivation of this value.
 */
export function electionNullifierHex(nullifierSecret, electionId) {
  const bytes = nullifierSecret instanceof Uint8Array ? nullifierSecret : new Uint8Array(nullifierSecret);
  let secret = 0n;
  for (const b of bytes) secret = (secret << 8n) + BigInt(b);
  const raw = String(electionId);
  const eid = (raw.startsWith("0x") || raw.startsWith("0X") ? BigInt(raw) : BigInt(raw)) % FIELD;
  return poseidonCommitmentHex(secret % FIELD, eid);
}

export function privateChoiceRandomness() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  n %= FIELD;
  if (n === 0n) n = 1n;
  return n;
}
const PRF_ENABLE_INFO = "zk-voting:prf-enable:v1";

export const staleWalletMessage = () =>
  t("passkey.staleRecord", "The passkey in this browser is from an old version. Make a new one, and register again for votes that have not started yet.");

export const ADDRESS_SCHEME = "zk-voting-local-address";
export const productionAddressNote = () => t("wallet.productionNote");
const noIdentityPrfNote = () =>
  t("passkey.noIdentityPrf", "This passkey cannot make a secret for your ballot. Take another one: the passkey of a phone, or of a newer computer, can.");

const textEncoder = new TextEncoder();

let webauthnQueue = Promise.resolve();

function enqueueWebAuthn(fn) {
  const run = webauthnQueue.then(fn, fn);
  webauthnQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/* -------------------------------------------------------------------------- */
/* Bytes                                                                      */
/* -------------------------------------------------------------------------- */

export function bytesToHex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < arr.length; i++) out += arr[i].toString(16).padStart(2, "0");
  return out;
}

export function hexToBytes(hex) {
  const h = String(hex).replace(/^0x/i, "");
  if (h.length % 2) throw new Error("hex length must be even");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToBase64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64urlToBytes(value) {
  const str = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function coerceBytes(value) {
  if (value == null) return new Uint8Array();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return new Uint8Array(value);
  if (typeof value === "string") {
    if (value.startsWith("0x") || value.startsWith("0X")) return hexToBytes(value);
    return base64urlToBytes(value);
  }
  return new Uint8Array();
}

function concatBytes(...parts) {
  const chunks = parts.map((p) => coerceBytes(p));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function utf8(value) {
  return textEncoder.encode(String(value ?? ""));
}

function zeroFill(arr) {
  if (arr && arr.fill) arr.fill(0);
}

/** Keccak-256 lives in keccak.js; re-exported for existing callers. */
export { keccak256, keccak256Hex } from "./keccak.js";

/** BN254 scalar field modulus r. */
export const SNARK_SCALAR_FIELD =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/**
 * Vote public input 3: `uint256(keccak256(ciphertext)) % r`, as 0x-bytes32.
 * Matches `BallotInbox.ballotHashOfCiphertext` (audit H-05).
 */
export function ballotHashHex(ciphertextBytes) {
  const h = BigInt(keccak256Hex(ciphertextBytes)) % SNARK_SCALAR_FIELD;
  return "0x" + h.toString(16).padStart(64, "0");
}

/* -------------------------------------------------------------------------- */
/* IndexedDB                                                                  */
/* -------------------------------------------------------------------------- */

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error(t("passkey.noStorage", "This browser does not let the page keep anything, and your key needs a place. Private windows often do that: open the page in a normal one.")));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    const timer = setTimeout(() => {
      try {
        req.transaction?.abort();
      } catch {
        /* ignore */
      }
      reject(new Error(t("passkey.storageSlow", "This browser did not answer in time. Load the page again.")));
    }, 4000);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      // v1 → v2 keeps the same store. v1 records (identity HKDF of the account
      // seed) are detected via record.version / identityScheme and refused until
      // the voter resets — a breaking demo upgrade, documented in PASSKEYS.md.
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error || new Error(t("passkey.storageFailed", "This browser could not open its storage. Load the page again.")));
    };
  });
}

async function idbGet() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(RECORD_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbPut(record) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbClear() {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/* -------------------------------------------------------------------------- */
/* HKDF / AES-GCM wrap — domain-separated account vs identity                 */
/* -------------------------------------------------------------------------- */

async function importHkdfIkm(raw) {
  return crypto.subtle.importKey("raw", coerceBytes(raw), "HKDF", false, ["deriveKey", "deriveBits"]);
}

/**
 * HKDF-SHA-256. `salt` and `info` may be strings (UTF-8) or bytes.
 * Exported so tests can pin domain-separation vectors without WebAuthn.
 *
 * @param {BufferSource | string} ikm
 * @param {{ salt?: BufferSource | string, info?: BufferSource | string, length?: number }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function hkdfSha256Bits(ikm, { salt = new Uint8Array(), info = new Uint8Array(), length = 32 } = {}) {
  const key = await importHkdfIkm(ikm);
  const saltBytes = typeof salt === "string" ? utf8(salt) : coerceBytes(salt);
  const infoBytes = typeof info === "string" ? utf8(info) : coerceBytes(info);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: saltBytes,
        info: infoBytes,
      },
      key,
      length * 8
    )
  );
}

/**
 * 32-byte WebAuthn PRF eval salt (docs/PASSKEYS.md).
 *
 *   saltAccount  = HKDF-SHA-256(ikm=credentialId, salt="zk-voting:account:v1",  info=chainId)
 *   saltIdentity = HKDF-SHA-256(ikm=credentialId, salt="zk-voting:identity:v1", info=jurisdictionId)
 *
 * HKDF-Extract uses the domain string as salt; HKDF-Expand uses the binding as info
 * so the two domains cannot be swapped and chain id cannot be confused with jurisdiction id.
 *
 * @param {{ domain: string, credentialId: BufferSource, binding: string | number }} params
 * @returns {Promise<Uint8Array>} 32 bytes
 */
export async function derivePrfEvalSalt({ domain, credentialId, binding }) {
  if (!domain) throw new Error("PRF domain is required");
  const id = coerceBytes(credentialId);
  if (!id.length) throw new Error("credentialId is required to derive a PRF salt");
  return hkdfSha256Bits(id, {
    salt: domain,
    info: String(binding ?? ""),
    length: 32,
  });
}

/**
 * Account + identity PRF eval salts for a credential. Login can merge
 * `buildPrfEvalExtension(salts)` onto `navigator.credentials.get` extensions.
 *
 * @param {{ credentialId: BufferSource, chainId?: number, jurisdictionId?: string }} params
 */
export async function prfEvalSaltsForCredential({
  credentialId,
  chainId = DEFAULT_CHAIN_ID,
  jurisdictionId = DEFAULT_JURISDICTION_ID,
}) {
  const saltAccount = await derivePrfEvalSalt({
    domain: ACCOUNT_PRF_DOMAIN,
    credentialId,
    binding: String(chainId),
  });
  const saltIdentity = await derivePrfEvalSalt({
    domain: IDENTITY_PRF_DOMAIN,
    credentialId,
    binding: String(jurisdictionId || DEFAULT_JURISDICTION_ID),
  });
  return { saltAccount, saltIdentity, chainId: Number(chainId), jurisdictionId: String(jurisdictionId || DEFAULT_JURISDICTION_ID) };
}

/**
 * @param {{ saltAccount: BufferSource, saltIdentity?: BufferSource | null }} params
 */
export function buildPrfEvalExtension({ saltAccount, saltIdentity }) {
  const evalInput = { first: coerceBytes(saltAccount) };
  if (saltIdentity) evalInput.second = coerceBytes(saltIdentity);
  return { prf: { eval: evalInput } };
}

export function isCurrentWalletRecord(rec) {
  if (!rec || typeof rec !== "object") return false;
  return (
    Number(rec.version) >= WALLET_RECORD_VERSION &&
    rec.identityScheme === IDENTITY_SCHEME &&
    rec.prfDomains?.account === ACCOUNT_PRF_DOMAIN &&
    rec.prfDomains?.identity === IDENTITY_PRF_DOMAIN
  );
}

/**
 * HKDF the identity-domain PRF output into (trapdoor, nullifierSecret).
 * Never pass the account seed or account PRF output here in production paths.
 *
 * @param {BufferSource} prfIdentityOutput
 */
export async function deriveIdentitySecrets(prfIdentityOutput) {
  const bits = await hkdfSha256Bits(prfIdentityOutput, {
    salt: IDENTITY_PRF_DOMAIN,
    info: IDENTITY_HKDF_INFO,
    length: 64,
  });
  const trapdoor = bits.subarray(0, 32);
  const nullifierSecret = bits.subarray(32, 64);
  // 32-byte HKDF outputs are reduced mod the bn254 scalar field inside Poseidon,
  // matching PoseidonT3.hashLeftRight and the vote circuit.
  const commitment = poseidonCommitmentHex(
    BigInt(`0x${bytesToHex(trapdoor)}`),
    BigInt(`0x${bytesToHex(nullifierSecret)}`),
  );
  return {
    trapdoor,
    nullifierSecret,
    commitment,
    hasher: POSEIDON_HASH_SCHEME,
  };
}

async function aesKeyFromHkdf(ikm, { salt, info }) {
  const key = await importHkdfIkm(ikm);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: typeof salt === "string" ? utf8(salt) : coerceBytes(salt),
      info: typeof info === "string" ? utf8(info) : coerceBytes(info),
    },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function aesKeyFromPrf(prfOutput) {
  return aesKeyFromHkdf(prfOutput, { salt: ACCOUNT_PRF_DOMAIN, info: WRAP_INFO });
}

async function aesKeyFromFallback(credentialIdBytes) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    concatBytes(utf8(FALLBACK_INFO), coerceBytes(credentialIdBytes))
  );
  return aesKeyFromHkdf(digest, { salt: ACCOUNT_PRF_DOMAIN, info: FALLBACK_INFO });
}

async function encryptSeed(aesKey, seed) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, seed)
  );
  return { iv: bytesToBase64url(iv), ciphertext: bytesToBase64url(ciphertext) };
}

async function decryptSeed(aesKey, wrapped) {
  const iv = base64urlToBytes(wrapped.iv);
  const ciphertext = base64urlToBytes(wrapped.ciphertext);
  const seed = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext)
  );
  if (seed.length !== 32) throw new Error(t("passkey.badSeed", "The key on this device is damaged. Make a new passkey."));
  return seed;
}

/**
 * Wrap a 32-byte account seed with HKDF(account-domain, PRF output). Deterministic
 * given (prfOutput, seed, iv) — callers that need a random wrap should generate iv
 * via encryptSeed; this helper is for tests and provision.
 *
 * @param {BufferSource} prfAccountOutput
 * @param {BufferSource} seed
 */
export async function wrapSeedWithAccountPrf(prfAccountOutput, seed) {
  const aesKey = await aesKeyFromPrf(prfAccountOutput);
  return encryptSeed(aesKey, coerceBytes(seed));
}

/**
 * @param {BufferSource} prfAccountOutput
 * @param {{ iv: string, ciphertext: string }} wrapped
 */
export async function unwrapSeedWithAccountPrf(prfAccountOutput, wrapped) {
  const aesKey = await aesKeyFromPrf(prfAccountOutput);
  return decryptSeed(aesKey, wrapped);
}

/**
 * HKDF-SHA256 the authenticator **account** PRF output into an AES-GCM wrapping key,
 * then unwrap (or create and wrap) a 32-byte seed used as a secp256k1 stand-in.
 * Does not derive identity material — that is a separate PRF domain.
 *
 * @param {BufferSource} prfOutput
 * @param {{ credentialId?: BufferSource, existing?: object | null }} [opts]
 * @returns {Promise<Uint8Array>} 32-byte seed — caller MUST zeroFill after use
 */
export async function deriveOrUnwrapSecp256k1(prfOutput, opts = {}) {
  const aesKey = await aesKeyFromPrf(prfOutput);
  const existing = opts.existing !== undefined ? opts.existing : await idbGet();
  if (existing?.wrappedSeed && existing.wrapScheme === "prf-hkdf-aes-gcm") {
    if (existing.version && existing.version < WALLET_RECORD_VERSION) {
      throw new Error(staleWalletMessage());
    }
    return decryptSeed(aesKey, existing.wrappedSeed);
  }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const wrappedSeed = await encryptSeed(aesKey, seed);
  const publicParts = await publicFromSeed(seed);
  const record = {
    ...(existing || {}),
    version: WALLET_RECORD_VERSION,
    wrapScheme: "prf-hkdf-aes-gcm",
    wrappedSeed,
    prfSupported: true,
    prfDomains: { account: ACCOUNT_PRF_DOMAIN, identity: IDENTITY_PRF_DOMAIN },
    ...publicParts,
    updatedAt: new Date().toISOString(),
  };
  if (opts.credentialId) record.credentialId = bytesToBase64url(opts.credentialId);
  await idbPut(record);
  return seed;
}

async function publicFromSeed(seed) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", seed));
  const address = "0x" + bytesToHex(digest.subarray(0, 20));
  return {
    address,
    addressScheme: ADDRESS_SCHEME,
    productionAddressNote: productionAddressNote(),
  };
}

function publicFromIdentity(identity) {
  return {
    identityCommitment: identity.commitment,
    hasher: identity.hasher,
    identityScheme: IDENTITY_SCHEME,
  };
}

/* -------------------------------------------------------------------------- */
/* WebAuthn                                                                   */
/* -------------------------------------------------------------------------- */

export function hasWebAuthn() {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    navigator.credentials &&
    typeof navigator.credentials.create === "function"
  );
}

export async function isPrfSupported() {
  try {
    if (typeof PublicKeyCredential !== "undefined" && PublicKeyCredential.getClientCapabilities) {
      const caps = await PublicKeyCredential.getClientCapabilities();
      if (caps && Object.prototype.hasOwnProperty.call(caps, "extension:prf")) {
        return Boolean(caps["extension:prf"]);
      }
    }
  } catch {
    /* try the extension anyway */
  }
  return true;
}

function random32() {
  return crypto.getRandomValues(new Uint8Array(32));
}

function randomChallenge() {
  return crypto.getRandomValues(new Uint8Array(32));
}

function prfEnableSalt() {
  return hkdfSha256Bits(utf8(PRF_ENABLE_INFO), {
    salt: PRF_ENABLE_INFO,
    info: PRF_ENABLE_INFO,
    length: 32,
  });
}

/** An error of ours that says by its code that it was called off: its words may be in any language. */
function cancelled(text) {
  const err = new Error(text);
  err.code = "PASSKEY_CANCELLED";
  return err;
}

/**
 * Did the person, the browser or a wallet call it off? Our own errors have a code for it. Those
 * of browsers, wallets and the Node are known by their words, which never pass through t().
 * @param {unknown} err
 */
export function wasCancelled(err) {
  if (typeof err?.code === "string") return err.code === "PASSKEY_CANCELLED";
  return err?.name === "AbortError" || /cancel|not allowed|abort/i.test(String(err?.message || ""));
}

/**
 * Map a WebAuthn or setup rejection to a sentence a visitor can act on.
 * @param {unknown} err
 */
export function webAuthnErrorMessage(err) {
  const code = err?.data?.code || err?.code || "";
  const name = err?.name || "";
  const message = String(err?.message || "");
  if (code === "PASSKEY_NOT_READY" || message === "PASSKEY_NOT_READY") {
    return t("passkey.notReady", "Not ready yet. Stay on this page and click again.");
  }
  if (code === "SETUP_TOKEN_REQUIRED") {
    return t("passkey.setupToken", "Enter the setup code. It is in the link that ./setup.sh printed, or in the log of the server.");
  }
  if (code === "SETUP_TOKEN_USED") {
    return t("passkey.setupTokenUsed", "That setup code has been used already. Start the server anew and take the new one from its log.");
  }
  if (code === "SETUP_ADMIN_EXISTS") {
    return t("passkey.setupClosed", "This site has an administrator already. Sign in instead.");
  }
  if (code === "PASSKEY_NOT_FOCUSED" || /not focused|does not have focus/i.test(message)) {
    return t("passkey.notFocused", "The browser stopped it because another window was in front. Click this page and try again.");
  }
  if (name === "NotAllowedError") {
    return t("passkey.blocked", "It was stopped or closed. Click this page and try again.");
  }
  if (name === "SecurityError") {
    return t("passkey.wrongAddress", "Your passkey belongs to another address. Open the voting site itself and try again.");
  }
  if (wasCancelled(err)) {
    return t("passkey.cancelled", "You have cancelled it.");
  }
  return message || t("passkey.failed", "That did not work.");
}

function passkeyNotReady() {
  const err = new Error("PASSKEY_NOT_READY");
  err.code = "PASSKEY_NOT_READY";
  return err;
}

function passkeyNotFocused() {
  const err = new Error("The document is not focused.");
  err.name = "NotAllowedError";
  err.code = "PASSKEY_NOT_FOCUSED";
  return err;
}

function markCeremony(active) {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  if (!root) return;
  if (active) root.dataset.webauthn = "1";
  else delete root.dataset.webauthn;
}

/**
 * Chrome and WebKit reject credentials.create/get unless the page is focused.
 * A hidden control does not count: focusing one moves focus off the button
 * the person clicked, and the browser then reports that the page is not focused.
 * Focus the clicked control only when the document is not already focused.
 * @param {HTMLElement | null | undefined} trigger
 */
function focusCeremonyTrigger(trigger) {
  if (typeof document === "undefined" || typeof document.hasFocus !== "function") return true;
  if (document.hasFocus()) return true;
  try {
    if (typeof window !== "undefined" && typeof window.focus === "function") window.focus();
  } catch {
    /* the click handler continues */
  }
  try {
    if (trigger && typeof trigger.focus === "function") trigger.focus();
  } catch {
    /* create/get still runs in this turn when the document is focused */
  }
  return document.hasFocus();
}

function finishCeremony(promise, onValue) {
  return Promise.resolve(promise).then(
    (value) => {
      markCeremony(false);
      return onValue(value);
    },
    (err) => {
      markCeremony(false);
      throw err;
    },
  );
}

function creationPublicKey(serverOptions, prfOk, evalFirst, evalSecond) {
  const pk = serverOptions.publicKey || serverOptions;
  const challenge = pk.challenge ? coerceBytes(pk.challenge) : randomChallenge();
  const userId = pk.user?.id ? coerceBytes(pk.user.id) : random32();
  const rpId = pk.rp?.id || (typeof location !== "undefined" ? location.hostname : undefined);
  const rpName = pk.rp?.name || brandName();
  const userName = pk.user?.name || serverOptions.displayName || "voter";
  const displayName = pk.user?.displayName || userName;
  const extensions = { ...(pk.extensions || {}) };
  if (prfOk) {
    extensions.prf = { eval: { first: evalFirst } };
    if (evalSecond) extensions.prf.eval.second = evalSecond;
  }
  return {
    challenge,
    rp: rpId ? { name: rpName, id: rpId } : { name: rpName },
    user: {
      id: userId,
      name: userName,
      displayName,
    },
    pubKeyCredParams: pk.pubKeyCredParams || [
      { type: "public-key", alg: -48 },
      { type: "public-key", alg: -49 },
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -8 },
      { type: "public-key", alg: -257 },
    ],
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
      ...(pk.authenticatorSelection || {}),
      residentKey: "required",
      userVerification: "required",
    },
    timeout: pk.timeout || 120000,
    attestation: pk.attestation || "none",
    excludeCredentials: (pk.excludeCredentials || []).map((c) => ({
      type: c.type || "public-key",
      id: coerceBytes(c.id),
      transports: c.transports,
    })),
    extensions,
  };
}

/**
 * Await PRF capability and salt derivation before the click.
 * This does not call navigator.credentials.create.
 * @param {object} [serverOptions]
 */
export async function prepareRegistrationCeremony(serverOptions = {}) {
  if (!hasWebAuthn()) {
    throw new Error(t("passkey.unsupported", "This browser cannot use passkeys. Take a newer one."));
  }
  const prfOk = await isPrfSupported();
  const evalFirst =
    serverOptions.prfEvalFirst != null
      ? coerceBytes(serverOptions.prfEvalFirst)
      : await prfEnableSalt();
  const evalSecond =
    serverOptions.prfEvalSecond != null ? coerceBytes(serverOptions.prfEvalSecond) : null;
  return {
    publicKey: creationPublicKey(serverOptions, prfOk, evalFirst, evalSecond),
    evalFirst,
    evalSecond,
  };
}

/**
 * Start navigator.credentials.create in this turn. Not async: the call happens
 * before this function returns, so a click handler can invoke it before any await.
 * @param {{ publicKey?: object, evalFirst?: Uint8Array, evalSecond?: Uint8Array | null }} prepared
 * @returns {Promise<PublicKeyCredential>}
 */
export function startRegistrationCeremony(prepared, trigger) {
  if (!prepared?.publicKey) throw passkeyNotReady();
  if (!focusCeremonyTrigger(trigger)) throw passkeyNotFocused();
  markCeremony(true);
  let promise;
  try {
    promise = navigator.credentials.create({ publicKey: prepared.publicKey });
  } catch (err) {
    markCeremony(false);
    throw err;
  }
  return finishCeremony(promise, (credential) => {
    if (!credential) throw cancelled(t("passkey.creationCancelled", "You have cancelled it. There is no new passkey."));
    credential._zkVotingPrfEvalFirst = prepared.evalFirst;
    if (prepared.evalSecond) credential._zkVotingPrfEvalSecond = prepared.evalSecond;
    return credential;
  });
}

/**
 * @param {PublicKeyCredentialCreationOptions | object} [serverOptions]
 * @returns {Promise<PublicKeyCredential>}
 */
export async function createCredential(serverOptions = {}) {
  const prepared = await prepareRegistrationCeremony(serverOptions);
  const credential = await enqueueWebAuthn(() => navigator.credentials.create({ publicKey: prepared.publicKey }));
  if (!credential) throw cancelled(t("passkey.creationCancelled", "You have cancelled it. There is no new passkey."));
  credential._zkVotingPrfEvalFirst = prepared.evalFirst;
  if (prepared.evalSecond) credential._zkVotingPrfEvalSecond = prepared.evalSecond;
  return credential;
}

export function prfOutputsFromCredential(credential) {
  const ext =
    typeof credential.getClientExtensionResults === "function"
      ? credential.getClientExtensionResults()
      : {};
  const first = ext?.prf?.results?.first ? coerceBytes(ext.prf.results.first) : null;
  const second = ext?.prf?.results?.second ? coerceBytes(ext.prf.results.second) : null;
  return { first, second, enabled: Boolean(ext?.prf) };
}

async function assertionWithPrf(credentialId, evalFirst, extra = {}) {
  const evalExt = {};
  if (evalFirst) evalExt.first = coerceBytes(evalFirst);
  if (extra.evalSecond) evalExt.second = coerceBytes(extra.evalSecond);
  const publicKey = {
    challenge: extra.challenge ? coerceBytes(extra.challenge) : randomChallenge(),
    timeout: 120000,
    userVerification: "required",
    rpId: extra.rpId || (typeof location !== "undefined" ? location.hostname : undefined),
    allowCredentials: credentialId
      ? [{ type: "public-key", id: coerceBytes(credentialId) }]
      : undefined,
    extensions: Object.keys(evalExt).length ? { prf: { eval: evalExt } } : {},
  };
  const assertion = await enqueueWebAuthn(() => navigator.credentials.get({ publicKey }));
  if (!assertion) throw cancelled(t("passkey.assertionCancelled", "You have cancelled it."));
  return assertion;
}

/**
 * Eval account (and optionally identity) PRF salts. If the authenticator returns
 * `first` but not `second`, a second assertion uses saltIdentity as `eval.first`.
 */
async function evalSeparatedPrf(credentialId, { chainId, jurisdictionId, needIdentity = true } = {}) {
  const salts = await prfEvalSaltsForCredential({ credentialId, chainId, jurisdictionId });
  const assertion = await assertionWithPrf(credentialId, salts.saltAccount, {
    evalSecond: needIdentity ? salts.saltIdentity : null,
  });
  const outputs = prfOutputsFromCredential(assertion);
  let prfAccount = outputs.first;
  let prfIdentity = needIdentity ? outputs.second : null;
  let prfSecondSupported = Boolean(outputs.second);

  if (needIdentity && prfAccount && !prfIdentity) {
    const secondAssertion = await assertionWithPrf(credentialId, salts.saltIdentity);
    const secondOut = prfOutputsFromCredential(secondAssertion);
    prfIdentity = secondOut.first;
    prfSecondSupported = false;
  }

  return {
    ...salts,
    prfAccount,
    prfIdentity,
    prfSecondSupported,
    assertion,
  };
}

function walletRecordFields({
  credentialId,
  displayName,
  wrapScheme,
  wrappedSeed,
  prfSupported,
  prfSecondSupported,
  salts,
  publicParts,
  identityParts,
  fallbackNote,
}) {
  return {
    version: WALLET_RECORD_VERSION,
    credentialId: bytesToBase64url(credentialId),
    prfEvalAccount: salts?.saltAccount ? bytesToBase64url(salts.saltAccount) : null,
    prfEvalIdentity: salts?.saltIdentity ? bytesToBase64url(salts.saltIdentity) : null,
    prfDomains: { account: ACCOUNT_PRF_DOMAIN, identity: IDENTITY_PRF_DOMAIN },
    chainId: salts?.chainId ?? DEFAULT_CHAIN_ID,
    jurisdictionId: salts?.jurisdictionId || DEFAULT_JURISDICTION_ID,
    wrapScheme,
    wrappedSeed,
    prfSupported: Boolean(prfSupported),
    prfSecondSupported: prfSecondSupported == null ? null : Boolean(prfSecondSupported),
    identityScheme: IDENTITY_SCHEME,
    displayName: displayName || null,
    fallbackNote: fallbackNote || null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...publicParts,
    ...identityParts,
  };
}

async function provisionFromCredential(credential, { displayName, chainId, jurisdictionId } = {}) {
  const credentialId = new Uint8Array(credential.rawId);
  const ctx = {
    chainId: Number(chainId ?? DEFAULT_CHAIN_ID),
    jurisdictionId: String(jurisdictionId || DEFAULT_JURISDICTION_ID),
  };
  let seed;
  let prfAccount;
  let prfIdentity;
  try {
    let evaluated = null;
    try {
      evaluated = await evalSeparatedPrf(credentialId, {
        chainId: ctx.chainId,
        jurisdictionId: ctx.jurisdictionId,
        needIdentity: true,
      });
    } catch (err) {
      const msg = String(err?.message || err);
      if (err?.code === "PASSKEY_CANCELLED" || /cancelled|not allowed|abort/i.test(msg)) throw err;
      evaluated = null;
    }

    prfAccount = evaluated?.prfAccount || null;
    prfIdentity = evaluated?.prfIdentity || null;

    if (prfAccount && !prfIdentity) {
      throw new Error(
        t("passkey.oneDomainOnly", "This passkey cannot make a secret for your ballot. Take another one: the passkey of a phone, or of a newer computer, can.")
      );
    }

    if (prfAccount && prfIdentity) {
      seed = crypto.getRandomValues(new Uint8Array(32));
      const wrappedSeed = await wrapSeedWithAccountPrf(prfAccount, seed);
      const publicParts = await publicFromSeed(seed);
      const identity = await deriveIdentitySecrets(prfIdentity);
      await idbPut(
        walletRecordFields({
          credentialId,
          displayName,
          wrapScheme: "prf-hkdf-aes-gcm",
          wrappedSeed,
          prfSupported: true,
          prfSecondSupported: evaluated.prfSecondSupported,
          salts: evaluated,
          publicParts,
          identityParts: publicFromIdentity(identity),
        })
      );
      zeroFill(identity.trapdoor);
      zeroFill(identity.nullifierSecret);
    } else {
      if (!evaluated) {
        await assertionWithPrf(credentialId, null);
      }
      seed = crypto.getRandomValues(new Uint8Array(32));
      const aesKey = await aesKeyFromFallback(credentialId);
      const wrappedSeed = await encryptSeed(aesKey, seed);
      const publicParts = await publicFromSeed(seed);
      await idbPut(
        walletRecordFields({
          credentialId,
          displayName,
          wrapScheme: "uv-fallback-hkdf-aes-gcm",
          wrappedSeed,
          prfSupported: false,
          prfSecondSupported: false,
          salts: await prfEvalSaltsForCredential({
            credentialId,
            chainId: ctx.chainId,
            jurisdictionId: ctx.jurisdictionId,
          }),
          publicParts,
          fallbackNote: noIdentityPrfNote(),
        })
      );
    }
  } finally {
    zeroFill(seed);
    zeroFill(prfAccount);
    zeroFill(prfIdentity);
  }
  return getPublicRecord();
}

async function unwrapWalletMaterial({ needIdentity = false } = {}) {
  const rec = await idbGet();
  if (!rec?.wrappedSeed) throw new Error(t("passkey.noWallet", "There is no passkey on this device. Register first."));
  if (!isCurrentWalletRecord(rec)) {
    throw new Error(staleWalletMessage());
  }
  const credentialId = rec.credentialId ? base64urlToBytes(rec.credentialId) : null;
  const chainId = rec.chainId ?? DEFAULT_CHAIN_ID;
  const jurisdictionId = rec.jurisdictionId || DEFAULT_JURISDICTION_ID;

  let seed;
  let identity = null;
  let prfAccount;
  let prfIdentity;
  try {
    if (rec.wrapScheme === "prf-hkdf-aes-gcm") {
      const evaluated = await evalSeparatedPrf(credentialId, {
        chainId,
        jurisdictionId,
        needIdentity,
      });
      prfAccount = evaluated.prfAccount;
      prfIdentity = evaluated.prfIdentity;
      if (!prfAccount) {
        throw new Error(t("passkey.noPrfOutput", "This passkey did not give the key for your ballot. Try again, or take the device that you registered with."));
      }
      seed = await unwrapSeedWithAccountPrf(prfAccount, rec.wrappedSeed);
      if (needIdentity) {
        if (!prfIdentity) {
          throw new Error(
            t("passkey.noIdentityOutput", "This passkey did not give the key for your ballot. Try again, or take the device that you registered with.")
          );
        }
        identity = await deriveIdentitySecrets(prfIdentity);
        if (rec.identityCommitment && identity.commitment !== rec.identityCommitment) {
          throw new Error(
            t("passkey.commitmentDiffers", "This passkey is not the one that you registered with. Take that one, or ask the election office to register you anew.")
          );
        }
      }
    } else {
      await assertionWithPrf(credentialId, null);
      const aesKey = await aesKeyFromFallback(credentialId);
      seed = await decryptSeed(aesKey, rec.wrappedSeed);
      if (needIdentity) {
        throw new Error(
          t("passkey.noIdentityDomain", "This passkey cannot make a secret for your ballot. Take another one: the passkey of a phone, or of a newer computer, can.")
        );
      }
    }
    return { rec, seed, identity };
  } catch (err) {
    zeroFill(seed);
    if (identity) {
      zeroFill(identity.trapdoor);
      zeroFill(identity.nullifierSecret);
    }
    throw err;
  } finally {
    zeroFill(prfAccount);
    zeroFill(prfIdentity);
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export async function getPublicRecord() {
  try {
    const rec = await idbGet();
    if (!rec) return null;
    const staleWrap = !isCurrentWalletRecord(rec);
    return {
      credentialId: rec.credentialId,
      address: rec.address,
      addressScheme: rec.addressScheme || ADDRESS_SCHEME,
      // The wallet keeps its notes in the words of that day; a page shows them in the reader's language.
      productionAddressNote: productionAddressNote(),
      identityCommitment: rec.identityCommitment,
      hasher: rec.hasher,
      identityScheme: rec.identityScheme || "account-seed-hkdf-v1",
      prfSupported: Boolean(rec.prfSupported),
      prfSecondSupported: rec.prfSecondSupported ?? null,
      wrapScheme: rec.wrapScheme,
      fallbackNote: rec.fallbackNote ? noIdentityPrfNote() : null,
      displayName: rec.displayName || null,
      createdAt: rec.createdAt,
      walletRecordVersion: rec.version || 1,
      prfDomains: rec.prfDomains || null,
      chainId: rec.chainId ?? null,
      jurisdictionId: rec.jurisdictionId || null,
      staleWrap,
      migrationNote: staleWrap ? staleWalletMessage() : null,
    };
  } catch {
    return null;
  }
}

export async function hasWallet() {
  const rec = await getPublicRecord();
  return Boolean(rec?.identityCommitment) && !rec.staleWrap;
}

/**
 * Address of the passkey-held account.
 * Demo: 0x + SHA-256(seed)[0:20], scheme zk-voting-local-address.
 * Production: keccak256(uncompressed secp256k1 pubkey)[12:32].
 */
export async function getAddress() {
  const rec = await getPublicRecord();
  if (!rec?.address) throw new Error(t("passkey.noWallet", "There is no passkey on this device. Register first."));
  if (rec.staleWrap) throw new Error(staleWalletMessage());
  return {
    address: rec.address,
    scheme: rec.addressScheme,
    productionNote: rec.productionAddressNote,
  };
}

export async function getIdentityCommitment() {
  const rec = await getPublicRecord();
  if (!rec?.identityCommitment) throw new Error(t("passkey.noWallet", "There is no passkey on this device. Register first."));
  if (rec.staleWrap) throw new Error(staleWalletMessage());
  return rec.identityCommitment;
}

async function resolveDerivationContext({ api, chainId, jurisdictionId } = {}) {
  let chain = chainId;
  let jur = jurisdictionId;
  if ((chain == null || jur == null) && typeof api === "function") {
    try {
      const cfg = await api("/api/config");
      if (chain == null && cfg?.chainId != null) chain = cfg.chainId;
    } catch {
      /* local defaults */
    }
  }
  return {
    chainId: Number(chain ?? DEFAULT_CHAIN_ID),
    jurisdictionId: String(jur || DEFAULT_JURISDICTION_ID),
  };
}

/**
 * Register a resident-key passkey, wrap a 32-byte account seed under the account
 * PRF domain, derive (trapdoor, nullifierSecret) under the identity PRF domain,
 * and optionally finish with the Node (`POST /api/auth/passkey/register/{begin,finish}`).
 *
 * Pass `prepared` from prepareRegistrationCeremony(). create() then runs in this
 * turn, before any await. Omit it and the begin request runs first.
 */
export function registerPasskey(opts = {}) {
  const credentialPromise = opts.prepared ? startRegistrationCeremony(opts.prepared, opts.trigger) : null;
  return registerPasskeyAfterGesture(opts, credentialPromise);
}

async function registerPasskeyAfterGesture(
  {
    api,
    displayName,
    chainId,
    jurisdictionId,
    acceptedTerms,
    beginPath = "/api/auth/passkey/register/begin",
    finishPath = "/api/auth/passkey/register/finish",
    extraBody = null,
    strict = false,
  } = {},
  credentialPromise,
) {
  let server = null;
  let finishError = null;
  let finishResult = null;
  // The authenticator prompt must finish before any other await. A fetch or a
  // redraw while it is open makes WebKit drop focus and reject the passkey
  // the person just approved.
  let credential;
  if (credentialPromise) {
    credential = await credentialPromise;
  } else if (typeof api === "function") {
    try {
      server = await api(beginPath, {
        method: "POST",
        body: {
          displayName: displayName || "voter",
          handle: displayName || "voter",
          acceptedTerms,
          ...(extraBody || {}),
        },
      });
    } catch (err) {
      // strict (first-run setup): a refused begin must not fall back to a
      // local-only passkey.
      if (strict) throw err;
      server = null;
    }
  }
  if (!credential) {
    const options = server?.publicKey
      ? server
      : server?.options
        ? server.options
        : server || {};
    if (displayName) options.displayName = displayName;
    credential = await createCredential(options);
  }
  const ctx = await resolveDerivationContext({ api, chainId, jurisdictionId });
  const publicRecord = await provisionFromCredential(credential, {
    displayName,
    chainId: ctx.chainId,
    jurisdictionId: ctx.jurisdictionId,
  });

  if (typeof api === "function") {
    try {
      finishResult = await api(finishPath, {
        method: "POST",
        body: {
          ...serializeAttestation(credential, publicRecord),
          handle: displayName || "voter",
          acceptedTerms,
          ...(extraBody || {}),
        },
      });
    } catch (err) {
      if (strict) throw err;
      finishError = err.message || t("passkey.finishFailed", "The site did not answer. Try again.");
    }
  }
  return { ...publicRecord, finishError, finishResult };
}

/**
 * Extension results without any PRF output. Those outputs are the voter's secrets: browsers
 * hand them over as ArrayBuffers, which JSON drops, but a password manager's or polyfill's
 * strings and byte arrays would be sent.
 */
export function extensionResultsForServer(credential) {
  const { prf, ...rest } = credential.getClientExtensionResults?.() || {};
  return prf ? { ...rest, prf: { enabled: Boolean(prf.enabled ?? prf.results) } } : rest;
}

function serializeAttestation(credential, publicRecord) {
  const att = credential.response;
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || null,
    clientExtensionResults: extensionResultsForServer(credential),
    response: {
      clientDataJSON: bytesToBase64url(att.clientDataJSON),
      attestationObject: bytesToBase64url(att.attestationObject),
      transports: typeof att.getTransports === "function" ? att.getTransports() : [],
    },
    publicRecord,
  };
}

export function serializeAssertion(credential) {
  const res = credential.response;
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || null,
    clientExtensionResults: extensionResultsForServer(credential),
    response: {
      clientDataJSON: bytesToBase64url(res.clientDataJSON),
      authenticatorData: bytesToBase64url(res.authenticatorData),
      signature: bytesToBase64url(res.signature),
      userHandle: res.userHandle ? bytesToBase64url(res.userHandle) : null,
    },
  };
}

function assertionPublicKey(serverOptions = {}) {
  const pk = serverOptions.publicKey || serverOptions || {};
  const allow = (pk.allowCredentials || []).map((c) => ({
    type: c.type || "public-key",
    id: coerceBytes(c.id),
    transports: c.transports,
  }));
  return {
    challenge: pk.challenge ? coerceBytes(pk.challenge) : randomChallenge(),
    timeout: pk.timeout || 120000,
    rpId: pk.rpId || (typeof location !== "undefined" ? location.hostname : undefined),
    userVerification: pk.userVerification || "required",
    allowCredentials: allow.length ? allow : undefined,
    extensions: pk.extensions || { prf: {} },
  };
}

/**
 * Await the login challenge fetch before the click. Does not call credentials.get.
 * @param {object} [serverOptions]
 */
export async function prepareAssertionCeremony(serverOptions = {}) {
  if (!hasWebAuthn()) throw new Error(webAuthnUnavailableMessage());
  if (!serverOptions?.challenge && !serverOptions?.publicKey?.challenge) throw passkeyNotReady();
  return { publicKey: assertionPublicKey(serverOptions) };
}

/**
 * Start navigator.credentials.get in this turn, before this function returns.
 * @param {{ publicKey?: PublicKeyCredentialRequestOptions }} prepared
 */
export function startAssertionCeremony(prepared, trigger) {
  if (!prepared?.publicKey?.challenge) throw passkeyNotReady();
  if (!focusCeremonyTrigger(trigger)) throw passkeyNotFocused();
  markCeremony(true);
  let promise;
  try {
    promise = navigator.credentials.get({ publicKey: prepared.publicKey });
  } catch (err) {
    markCeremony(false);
    throw err;
  }
  return finishCeremony(promise, (assertion) => {
    if (!assertion) throw cancelled(t("passkey.signInCancelled", "You have cancelled it. You are not signed in."));
    return assertion;
  });
}

/**
 * Discoverable (username-less) passkey login. Optional handle scopes
 * allowCredentials when the authenticator is not resident-key capable.
 * Pass `prepared` from prepareAssertionCeremony() so get() runs in the click turn.
 */
export function loginPasskey({ api, handle, prepared, trigger } = {}) {
  if (!hasWebAuthn()) throw new Error(webAuthnUnavailableMessage());
  if (typeof api !== "function") throw new Error("Passkey login needs the Node API helper.");
  const assertionPromise = prepared ? startAssertionCeremony(prepared, trigger) : null;
  return loginPasskeyAfterGesture({ api, handle, assertionPromise });
}

async function loginPasskeyAfterGesture({ api, handle, assertionPromise }) {
  let assertion = assertionPromise;
  if (!assertion) {
    const trimmed = String(handle || "").trim();
    const server = await api("/api/auth/passkey/login/begin", {
      method: "POST",
      body: trimmed ? { handle: trimmed } : {},
    });
    const prepared = await prepareAssertionCeremony(server);
    assertion = enqueueWebAuthn(() => navigator.credentials.get({ publicKey: prepared.publicKey })).then((value) => {
      if (!value) throw cancelled(t("passkey.signInCancelled", "You have cancelled it. You are not signed in."));
      return value;
    });
  }
  const credential = await assertion;
  return api("/api/auth/passkey/login/finish", {
    method: "POST",
    body: serializeAssertion(credential),
  });
}

/**
 * PRF-unwrap the seed, HMAC-SHA256 the UserOp hash, drop the key from memory.
 * Production signs with secp256k1 over the ERC-4337 UserOp hash (or WebAuthn P-256).
 *
 * @param {string | BufferSource} hash
 */
export async function signUserOp(hash) {
  const rec = await idbGet();
  if (!rec) throw new Error(t("passkey.noWallet", "There is no passkey on this device. Register first."));
  const { seed } = await unwrapWalletMaterial({ needIdentity: false });
  try {
    const msg =
      typeof hash === "string"
        ? hash.startsWith("0x")
          ? hexToBytes(hash)
          : textEncoder.encode(hash)
        : coerceBytes(hash);
    const key = await crypto.subtle.importKey(
      "raw",
      seed,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
    return {
      signature: "0x" + bytesToHex(sig),
      algorithm: "HMAC-SHA256-demo",
      address: rec.address,
      addressScheme: rec.addressScheme || ADDRESS_SCHEME,
      userOpHash: keccak256Hex(msg),
      note: "Demo signature. Production signs the ERC-4337 UserOp hash with secp256k1, or verifies a WebAuthn assertion on PasskeyAccount.",
    };
  } finally {
    zeroFill(seed);
  }
}

/**
 * Unlock identity secrets under the identity PRF domain and compute the
 * circuit nullifier Poseidon(nullifierSecret, localElectionId). A plurality
 * choice is sealed as an AG aggregate envelope. The return value has no
 * account address, credential id, or userOp hash.
 */
export async function authorizeBallot({
  electionId,
  localElectionId,
  nullifierScope,
  ballotBytes,
  tallyPubKey,
  choiceIndex,
  nOptions,
  choiceRandomness: presetRandomness,
  rankingHash,
} = {}) {
  const { seed, identity } = await unwrapWalletMaterial({ needIdentity: true });
  let trapdoor = identity.trapdoor;
  let nullifierSecret = identity.nullifierSecret;
  try {
    if (!identity?.nullifierSecret) {
      throw new Error(t("passkey.noVoteKey", "This passkey did not give the key for your ballot, so nothing was sent. Take the device that you registered with."));
    }
    // A proxy ballot (proxy-voting.js) passes its own scope so its nullifier differs from
    // the proxy's own ballot in the same election.
    const idForNullifier = nullifierScope ?? localElectionId ?? electionId;
    let nullifier = null;
    if (idForNullifier != null && !String(idForNullifier).includes("-")) {
      nullifier = electionNullifierHex(nullifierSecret, idForNullifier);
    }
    let encryptedBallot = null;
    let ballotHash = null;
    let choice = null;
    let choiceRandomness = null;
    if (choiceIndex != null) {
      const n = Number(nOptions ?? Number(choiceIndex) + 1);
      choice = Number(choiceIndex);
      choiceRandomness = presetRandomness != null ? BigInt(presetRandomness) : privateChoiceRandomness();
      let joint = tallyPubKey;
      if (!joint) {
        joint = "0x" + bytesToHex(pointToRaw(p256Mul(randomScalar(), P256_G)));
      }
      const sealed = encryptAggregateBallot({
        jointPublicKey: joint,
        choice,
        choiceRandomness,
        nOptions: n,
        bindHash: rankingHash || undefined,
      });
      encryptedBallot = sealed.encryptedBallot;
      ballotHash = sealed.ballotHash;
    } else if (ballotBytes) {
      const blob = coerceBytes(ballotBytes);
      encryptedBallot = "0x" + bytesToHex(blob);
      ballotHash = ballotHashHex(blob);
    }
    return {
      identityCommitment: identity.commitment,
      nullifier,
      encryptedBallot,
      ballotHash,
      choice,
      choiceRandomness: choiceRandomness == null ? null : choiceRandomness.toString(),
      hasher: POSEIDON_HASH_SCHEME,
    };
  } finally {
    zeroFill(seed);
    zeroFill(trapdoor);
    zeroFill(nullifierSecret);
  }
}

/**
 * Civic vote on the rollup: unlock the identity secrets under the identity PRF domain and
 * return only the nullifier Poseidon(nullifierSecret, l1ElectionId), as a decimal string.
 * The ballot itself is encrypted by ballot-crypto.js and needs no secret. The return value
 * has no account address, credential id, trapdoor or nullifier secret.
 */
export async function rollupNullifier(l1ElectionId) {
  if (l1ElectionId == null || !/^\d+$/.test(String(l1ElectionId))) {
    throw new Error("rollupNullifier needs the L1 election id (an integer).");
  }
  const { seed, identity } = await unwrapWalletMaterial({ needIdentity: true });
  try {
    if (!identity?.nullifierSecret) {
      throw new Error(t("passkey.noVoteKey", "This passkey did not give the key for your ballot, so nothing was sent. Take the device that you registered with."));
    }
    const nullifier = BigInt(electionNullifierHex(identity.nullifierSecret, String(l1ElectionId))).toString();
    return { nullifier, identityCommitment: identity.commitment };
  } finally {
    zeroFill(seed);
    zeroFill(identity?.trapdoor);
    zeroFill(identity?.nullifierSecret);
  }
}

/**
 * A poll ballot's nullifier, Poseidon(nullifierSecret, scope), as 0x hex. `scope` is the
 * poll's local id, or a proxy ballot's own scope. Nothing else leaves this function.
 */
export async function pollNullifier(scope) {
  if (scope == null || !/^\d+$/.test(String(scope))) throw new Error("pollNullifier needs the poll's numeric id.");
  const { seed, identity } = await unwrapWalletMaterial({ needIdentity: true });
  try {
    if (!identity?.nullifierSecret) {
      throw new Error(t("passkey.noVoteKey", "This passkey did not give the key for your ballot, so nothing was sent. Take the device that you registered with."));
    }
    return electionNullifierHex(identity.nullifierSecret, String(scope));
  } finally {
    zeroFill(seed);
    zeroFill(identity?.trapdoor);
    zeroFill(identity?.nullifierSecret);
  }
}

export async function resetWallet() {
  await idbClear();
}

export function webAuthnUnavailableMessage() {
  return t("wallet.webAuthnUnavailable");
}
