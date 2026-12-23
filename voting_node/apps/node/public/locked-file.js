/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * A small secret under a passphrase, for this browser's storage and for a file that a person
 * keeps: PBKDF2-SHA-256 (600,000 rounds), then AES-256-GCM. `format` names what is in it, and a
 * file of another kind does not open.
 */

const ROUNDS = 600_000;
const enc = new TextEncoder();
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (text) => Uint8Array.from(String(text).match(/../g) || [], (x) => parseInt(x, 16));

async function keyFrom(passphrase, salt, rounds) {
  const typed = await crypto.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, typed, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function lock(format, secret, passphrase) {
  if (String(passphrase || "").length < 10) throw new Error("use a passphrase of at least 10 characters");
  const [salt, iv] = [16, 12].map((n) => crypto.getRandomValues(new Uint8Array(n)));
  const key = await keyFrom(passphrase, salt, ROUNDS);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(format) }, key, enc.encode(JSON.stringify(secret)));
  return { format, kdf: "PBKDF2-SHA-256", iterations: ROUNDS, salt: hex(salt), iv: hex(iv), ciphertext: hex(new Uint8Array(data)) };
}

/** Throws when it is something else, the passphrase is wrong, or the file is damaged. */
export async function unlock(format, file, passphrase) {
  const f = typeof file === "string" ? JSON.parse(file) : file;
  const rounds = Number(f?.iterations);
  if (f?.format !== format || !(rounds >= 100_000 && rounds <= 10_000_000)) throw new Error("not such a file");
  const key = await keyFrom(passphrase, unhex(f.salt), rounds);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(f.iv), additionalData: enc.encode(format) }, key, unhex(f.ciphertext));
  return JSON.parse(new TextDecoder().decode(data));
}
