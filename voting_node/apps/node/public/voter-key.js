/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * A voter's secret for votes on ZkVotingRollupV2, from their passkey. For every vote the device
 * makes another entry for the roll out of it, so nobody can tell from two rolls that the same
 * person is on both. The secret stays on the device; the site gets the entry.
 *
 * The passkey gives 32 bytes that no other passkey gives (WebAuthn PRF). A passkey that is synced
 * to a second device gives the same there, so its owner can register on one and vote on the
 * other. Where the passkey cannot do that, this browser makes the bytes itself and keeps them;
 * then only this browser can vote.
 */

import { INTEGRITY } from "../../../packages/ballot/integrity.js";
import { openClient } from "../../../packages/ballot/wasm.js";
import { t } from "./i18n.js";
import { base64urlToBytes, bytesToBase64url, coerceBytes, hkdfSha256Bits, prfOutputsFromCredential, webAuthnErrorMessage } from "./passkey-wallet.js";

const NAME = "zk-voting:voter:v2";
const utf8 = (text) => new TextEncoder().encode(text);
const hex = (bytes) => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

let program = null;
/** The program for the arithmetic; the browser refuses one with another hash. */
const client = () =>
  (program ??= openClient(fetch("/packages/ballot/client.wasm", { integrity: INTEGRITY })).catch((err) => {
    program = null;
    throw err;
  }));

// --------------------------------------------------- for passkeys that give no secret bytes

function database() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("zk-voting-voter", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("secrets");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function inStore(mode, work) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("secrets", mode);
      const req = work(tx.objectStore("secrets"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The bytes that this browser keeps for a passkey; made once, if `make` says so. */
async function keptHere(credentialId, make) {
  const known = await inStore("readonly", (s) => s.get(credentialId));
  if (known) return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: known.iv }, known.key, known.data));
  if (!make) return null;
  // Under a key that this browser uses but gives to nobody, not even to a page: the bytes do not
  // lie around in a copy of the profile.
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const [seed, iv] = [32, 12].map((n) => crypto.getRandomValues(new Uint8Array(n)));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, seed);
  await inStore("readwrite", (s) => s.put({ key, iv, data }, credentialId));
  // Browsers may drop what a site keeps when space runs out. This one must not.
  await navigator.storage?.persist?.().catch(() => false);
  return seed;
}

// ------------------------------------------------------------------------ the passkey

/**
 * Asks for the passkey. Call it in the turn of the click: some browsers show no passkey later.
 * @param {string[]} [ids] the passkeys that may answer; any passkey of this site if empty
 * @returns {Promise<{ credentialId: string, bytes: Uint8Array | null }>}
 */
function askPasskey(ids = []) {
  if (!navigator.credentials?.get) return Promise.reject(new Error(t("passkey.none", "This browser has no passkeys. Use a current browser on a device with a screen lock.")));
  return navigator.credentials
    .get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        timeout: 120_000,
        rpId: location.hostname,
        userVerification: "required",
        ...(ids.length ? { allowCredentials: ids.map((id) => ({ type: "public-key", id: base64urlToBytes(id) })) } : {}),
        // Not a secret: the passkey answers it with one that only it can give.
        extensions: { prf: { eval: { first: coerceBytes(utf8(NAME.padEnd(32, "."))) } } },
      },
    })
    .then(
      (answer) => {
        if (!answer) throw new Error(t("passkey.blocked", "It was stopped or closed. Click this page and try again."));
        return { credentialId: bytesToBase64url(new Uint8Array(answer.rawId)), bytes: prfOutputsFromCredential(answer).first };
      },
      (err) => {
        throw new Error(webAuthnErrorMessage(err));
      },
    );
}

/** Which passkey this browser registered with, and whether the bytes are its own or kept here. */
const note = (electionId) => `zkv-voter:${electionId}`;
const readNote = (electionId) => {
  try {
    return JSON.parse(localStorage.getItem(note(electionId)) || "null") || {};
  } catch {
    return {};
  }
};

/** What a voter's entry is made for: one vote of one site. */
export const contextOf = (electionId) => `zk-voting vote ${electionId}`;

/**
 * The voter's secret for one vote, and the entry that belongs to it.
 * @param {string} electionId the site's id of the vote
 * @param {{ passkeys?: string[], make?: boolean }} [options] `passkeys`: the ids of this person's
 *   passkeys, if known. `make`: this is a registration, so a secret may be made if there is none
 * @returns {Promise<{ secret: string, entry: string, onlyHere: boolean }[]>} the likeliest first.
 *   There can be two: a browser that learns to get bytes from a passkey still has the ones it
 *   made before. The roll tells which one it is. `onlyHere`: only this browser can vote with it
 */
export async function voterKeys(electionId, { passkeys = [], make = false } = {}) {
  const before = readNote(electionId);
  const { credentialId, bytes } = await askPasskey(!make && before.passkey ? [before.passkey] : passkeys);
  const seeds = [];
  try {
    if (bytes) seeds.push({ seed: await hkdfSha256Bits(bytes, { salt: NAME, info: "seed", length: 32 }), onlyHere: false });
    if (!make || !bytes) {
      const kept = await keptHere(credentialId, make).catch((err) => {
        if (make) throw err;
        return null;
      });
      if (kept) seeds.push({ seed: kept, onlyHere: true });
    }
    if (!seeds.length) {
      throw Object.assign(new Error(t("vote.device.keyElsewhere", "Your key for this vote is in the browser that you registered with. Vote from there.")), { code: "KEY_ELSEWHERE" });
    }
    const { call } = await client();
    const keys = seeds.map(({ seed, onlyHere }) => ({ ...call("voterFromSeed", { seed: hex(seed), context: contextOf(electionId) }), onlyHere }));
    if (make) {
      try {
        localStorage.setItem(note(electionId), JSON.stringify({ passkey: credentialId, kept: keys[0].onlyHere }));
      } catch {
        /* the browser asks which passkey to use instead */
      }
    } else if (before.kept) {
      keys.reverse();
    }
    return keys;
  } finally {
    for (const { seed } of seeds) seed.fill(0);
    bytes?.fill(0);
  }
}
