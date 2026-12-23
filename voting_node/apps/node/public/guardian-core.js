// NOT FOR PROFIT — civic public good, not a commercial product.
// Guardian steps for a civic vote on the rollup (smart-contracts/docs/ROLLUP.md), shared by
// the browser page (/guardian/:electionId, guardian.js) and the CLI (scripts/rollup-guardian.mjs).
//
// Everything here runs on the guardian's own device. The identity secret, the polynomial and
// the decryption share never go to the node: the node only relays signed commitments, sealed
// share boxes, disputes and decryption shares, and L1 checks them.
//
// Curves are pluggable. A "suite" is the set of guardian primitives with the shape of
// ballot-crypto.js. Today the only suite is Baby Jubjub ("babyjub-v1"), which matches the
// deployed contracts. The planned ecGFp5 (Goldilocks) suite registers with registerSuite() and
// every step below works unchanged; a guardian file records the suite it was made with.

import * as babyJub from "./ballot-crypto.js";

export const DEFAULT_SUITE = "babyjub-v1";
export const BACKUP_FORMAT = "zk-voting.guardian-backup.v1";
export const BACKUP_ITERATIONS = 600000;

const SUITE_FUNCTIONS = [
  "ORDER",
  "contextOf",
  "identityKeypair",
  "dealPolynomial",
  "evalPolynomial",
  "commitGuardian",
  "signShare",
  "signAuth",
  "disputeMessage",
  "shareOpens",
  "decryptionShares",
  "sealBox",
  "openBox",
  "toJSONSafe",
  "fromJSONSafe",
];

const SUITES = new Map([[DEFAULT_SUITE, babyJub]]);

/** Add a curve suite (for example ecGFp5 once L1 verifies it). */
export function registerSuite(id, impl) {
  const name = String(id || "");
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error("bad suite id");
  for (const fn of SUITE_FUNCTIONS) {
    if (impl?.[fn] == null) throw new Error(`suite ${name} lacks ${fn}`);
  }
  SUITES.set(name, impl);
}

export function suiteIds() {
  return [...SUITES.keys()];
}

/** The suite a guardian file was made with. Files from before suites existed are Baby Jubjub. */
export function suiteOf(me) {
  const id = me?.suite || DEFAULT_SUITE;
  const s = SUITES.get(id);
  if (!s) throw new Error(`unknown guardian curve suite ${id}`);
  return s;
}

// ------------------------------------------------------------------ identity file

/** A new guardian identity. The returned object is secret: save it, back it up, never send it. */
export function newIdentity({ suite = DEFAULT_SUITE } = {}) {
  const s = suiteOf({ suite });
  const id = s.identityKeypair();
  return { v: 1, suite, identitySecret: id.secret, identityKey: id.key };
}

/** The public identity key as the node and the back office take it: ["x", "y"]. */
export function publicKeyOf(me) {
  return me.identityKey.map((v) => String(v));
}

/** JSON text of a guardian file (bigints as decimal strings). */
export function serialize(me) {
  return `${JSON.stringify(suiteOf(me).toJSONSafe(me), null, 2)}\n`;
}

export function parse(text) {
  const raw = typeof text === "string" ? JSON.parse(text) : text;
  const me = suiteOf(raw).fromJSONSafe(raw);
  if (raw.suite) me.suite = raw.suite;
  if (me.identitySecret == null || !Array.isArray(me.identityKey)) throw new Error("not a guardian file");
  return me;
}

// --------------------------------------------------------------- reading the view

const sameKey = (a, b) => Array.isArray(a) && Array.isArray(b) && String(a[0]) === String(b[0]) && String(a[1]) === String(b[1]);

/**
 * The key that counts for a guardian: once the vote is published that is the one on Ethereum
 * (`l1Key`), whatever the site's own roster says.
 */
export function keyInForce(view, g) {
  return view?.published && Array.isArray(g?.l1Key) ? g.l1Key.map((v) => BigInt(v)) : g?.identityKey;
}

/** Public key as one hex number (its x coordinate), to read out and compare in full. */
export function keyFingerprint(key) {
  return Array.isArray(key) ? `0x${BigInt(key[0]).toString(16).padStart(64, "0")}` : "";
}

/** Guardians whose key on Ethereum is not the one on the site's roster. Must be empty. */
export function replacedKeys(view) {
  if (!view?.published) return [];
  return (view.guardians || []).filter((g) => Array.isArray(g.l1Key) && Array.isArray(g.identityKey) && !sameKey(g.l1Key, g.identityKey)).map((g) => Number(g.index));
}

/** The roster entry that holds this identity key, if any. `index` narrows it when given. */
export function findSlot(view, me, index) {
  const list = view?.guardians || [];
  return list.find((g) => (index == null || Number(g.index) === Number(index)) && sameKey(keyInForce(view, g), me?.identityKey)) || null;
}

export const boxContext = (view, from, to) =>
  `zk-voting.share-box.v1:${view.l1.chainId}:${view.l1.rollup}:${view.l1.electionId}:${from}:${to}`;

const live = (view) => (view.guardians || []).filter((g) => g.identityKey && !g.excluded);

/**
 * What this guardian should do next, from the node's public view and the local file.
 * Steps: create_key, register_key, wait_publish, commit, wait_commits, receive,
 * wait_key, wait_close, decrypt, wait_result, done, halted, and key_replaced: Ethereum has
 * another key than the site shows, for this seat or another one. Nobody should go on then.
 */
export function nextStep(view, me, index) {
  if (!me) return { step: "create_key" };
  const replaced = replacedKeys(view);
  if (replaced.length) return { step: "key_replaced", replaced };
  const slot = findSlot(view, me, index);
  if (!slot) return { step: view?.published ? "not_on_roster" : "register_key" };
  if (!view.published || !view.l1) return { step: "wait_publish", index: slot.index };
  const status = String(view.l1.status || "");
  const everyoneCommitted = live(view).every((g) => g.committed);
  const base = { index: slot.index, status };
  if (status === "halted") return { ...base, step: "halted" };
  if (status === "finalized" || status === "withheld") return { ...base, step: "done" };
  if (status === "keygen") {
    if (!slot.committed) return { ...base, step: "commit" };
    if (!everyoneCommitted) return { ...base, step: "wait_commits" };
    if (me.secretShare == null) return { ...base, step: "receive" };
    return { ...base, step: "wait_key" };
  }
  if (me.secretShare == null && slot.committed) return { ...base, step: "receive" };
  if (status === "scheduled" || status === "closing") return { ...base, step: "wait_close" };
  if (status === "closed") return slot.sharesPosted ? { ...base, step: "wait_result" } : { ...base, step: "decrypt" };
  return { ...base, step: "wait_publish" };
}

function chainCtx(s, view) {
  return s.contextOf({ chainId: view.l1.chainId, rollup: view.l1.rollup });
}

function requireSlot(view, me, index) {
  const replaced = replacedKeys(view);
  if (replaced.length) {
    throw new Error(
      `Ethereum has another key for guardian ${replaced.join(", ")} than this site shows. Do not continue: whoever holds that key takes that guardian's part. Tell the other guardians.`,
    );
  }
  const slot = findSlot(view, me, index);
  if (!slot) throw new Error("this identity key is not guardian " + index + " of this vote");
  return slot;
}

// ------------------------------------------------------------------ the three steps

/**
 * Key ceremony, part 1: a fresh polynomial (kept in `me`), the signed commitment for L1, and
 * one sealed share for every guardian (yourself included). Re-running reuses the polynomial.
 */
export async function buildCommit({ view, me, index }) {
  const s = suiteOf(me);
  requireSlot(view, me, index);
  const ctx = chainCtx(s, view);
  const electionId = view.l1.electionId;
  const polynomial = me.polynomial || s.dealPolynomial(view.l1.threshold);
  const next = { ...me, polynomial };
  const commit = s.commitGuardian({ ctx, electionId, index, polynomial, identitySecret: me.identitySecret });
  const messages = [];
  for (const g of view.guardians) {
    const share = s.evalPolynomial(polynomial.coefficients, g.index);
    const signature = s.signShare({ ctx, electionId, dealer: index, recipient: g.index, share, polynomial });
    const box = await s.sealBox({
      senderSecret: me.identitySecret,
      recipientKey: keyInForce(view, g),
      payload: { share, signature },
      context: boxContext(view, index, g.index),
    });
    messages.push({ from: index, to: g.index, box });
  }
  return { me: next, commit, messages };
}

/**
 * Key ceremony, part 2: open every share addressed to you and check it against its dealer's
 * public commitments. A missing share opens a dispute; a bad one is a complaint with the
 * share as evidence. The sum of the good shares is your decryption share (kept in `me`).
 */
export async function readInbox({ view, me, index, messages }) {
  const s = suiteOf(me);
  requireSlot(view, me, index);
  const ctx = chainCtx(s, view);
  const electionId = view.l1.electionId;
  const byDealer = new Map((messages || []).map((m) => [Number(m.from), m]));
  const sign = (message) => s.signAuth({ ctx, electionId, index, message, identitySecret: me.identitySecret });
  const disputes = [];
  let secret = 0n;
  let received = 0;
  for (const dealer of view.guardians.filter((g) => g.committed && !g.excluded)) {
    const msg = byDealer.get(Number(dealer.index));
    if (!msg) {
      disputes.push({
        action: "open",
        dealer: dealer.index,
        body: { dealer: dealer.index, recipient: index, signature: sign(s.disputeMessage(dealer.index)) },
      });
      continue;
    }
    let opened = null;
    try {
      opened = await s.openBox({
        recipientSecret: me.identitySecret,
        senderKey: keyInForce(view, dealer),
        box: msg.box,
        context: boxContext(view, dealer.index, index),
      });
    } catch {
      opened = null;
    }
    if (!opened) {
      // A box that does not open is the same as no share: the dealer must reveal it on L1.
      disputes.push({
        action: "open",
        dealer: dealer.index,
        body: { dealer: dealer.index, recipient: index, signature: sign(s.disputeMessage(dealer.index)) },
      });
      continue;
    }
    const { share, signature } = opened;
    if (!s.shareOpens(dealer.commitments, index, share)) {
      disputes.push({ action: "complain", dealer: dealer.index, body: { dealer: dealer.index, recipient: index, share, signature } });
      continue;
    }
    secret = (secret + share) % s.ORDER;
    received += 1;
  }
  return { me: { ...me, secretShare: secret }, disputes, received };
}

/** After the cutoff: decryption shares with Chaum-Pedersen proofs for the final sum. */
export function buildDecryption({ view, me, index }) {
  const s = suiteOf(me);
  requireSlot(view, me, index);
  if (!view.accumulator) throw new Error(`the vote is ${view.l1?.status}; decryption opens once L1 holds the final sum`);
  if (me.secretShare == null) throw new Error("receive your shares first");
  const ctx = chainCtx(s, view);
  const accumulator = view.accumulator.map((w) => [[w[0][0], w[0][1]], [w[1][0], w[1][1]]]);
  return { shares: s.decryptionShares({ ctx, electionId: view.l1.electionId, index, secretShare: me.secretShare, accumulator }) };
}

/**
 * Run one step against a node. `api(path, body?)` is the caller's transport to
 * /api/elections/:id/rollup (GET without body, POST with), returning parsed JSON with
 * bigints. `save(me)` stores the updated guardian file. Used by the CLI and the browser.
 */
export async function runStep(cmd, { api, me, index, save, log = () => {}, report = null }) {
  const view = await api("");
  if (!view.published) throw new Error("this vote is not on L1 yet");
  requireSlot(view, me, index);
  if (cmd === "commit") {
    const out = await buildCommit({ view, me, index });
    await save(out.me);
    await api(`/guardians/${index}/commit`, out.commit);
    for (const m of out.messages) await api("/mailbox", m);
    if (report) await report({ step: "commit", dealt: out.messages.length });
    log(`committed and dealt shares to ${out.messages.length} guardians`);
    return out.me;
  }
  if (cmd === "receive") {
    const { messages } = await api(`/mailbox/${index}`);
    const out = await readInbox({ view, me, index, messages });
    for (const d of out.disputes) {
      log(d.action === "open" ? `no share from guardian ${d.dealer}: opening a dispute` : `guardian ${d.dealer} sent a bad share: complaining`);
      await api(`/disputes/${d.action}`, d.body);
    }
    await save(out.me);
    if (report) await report({ step: "receive", received: out.received, disputes: out.disputes.length });
    log("your decryption share is saved");
    return out.me;
  }
  if (cmd === "decrypt") {
    const { shares } = buildDecryption({ view, me, index });
    await api(`/guardians/${index}/shares`, { shares });
    if (report) await report({ step: "decrypt", options: shares.length });
    log("decryption shares posted for the final sum");
    return me;
  }
  throw new Error("commands: commit | receive | decrypt");
}

// ------------------------------------------------------------------- local backup

const enc = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));

async function backupKey(passphrase, salt, iterations) {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey("raw", enc.encode(String(passphrase)), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Passphrase-encrypted guardian file (PBKDF2-SHA-256 → AES-256-GCM). Same format in the CLI and the browser. */
export async function encryptBackup(me, passphrase, { iterations = BACKUP_ITERATIONS } = {}) {
  if (String(passphrase || "").length < 10) throw new Error("use a passphrase of at least 10 characters");
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await backupKey(passphrase, salt, iterations);
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(BACKUP_FORMAT) }, key, enc.encode(serialize(me))),
  );
  return { format: BACKUP_FORMAT, kdf: "PBKDF2-SHA-256", iterations, salt: hex(salt), iv: hex(iv), ciphertext: hex(ct) };
}

export async function decryptBackup(file, passphrase) {
  const b = typeof file === "string" ? JSON.parse(file) : file;
  if (b?.format !== BACKUP_FORMAT) throw new Error("not a guardian backup file");
  const iterations = Number(b.iterations);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 10000000) throw new Error("bad backup iterations");
  const key = await backupKey(passphrase, unhex(b.salt), iterations);
  let plain;
  try {
    plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unhex(b.iv), additionalData: enc.encode(BACKUP_FORMAT) },
      key,
      unhex(b.ciphertext),
    );
  } catch {
    throw new Error("wrong passphrase, or the backup file is damaged");
  }
  return parse(new TextDecoder().decode(plain));
}
