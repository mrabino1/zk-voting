/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Just enough of Ethereum for a guardian without a wallet: an account made in the browser, a
 * signed text, and the signature under an election that `ZkVotingRollupV2.createElection` checks.
 * Bytes are hex strings with 0x everywhere.
 */

import { keccak256 } from './keccak.js';
import * as secp from './secp256k1.js';
import { fromHex, toHex } from './seal.js';

const utf8 = (text) => new TextEncoder().encode(text);
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** An address in the usual mix of upper and lower case, which catches typing errors (EIP-55). */
export function checksumAddress(address) {
  const plain = String(address).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(plain)) throw new Error('not an Ethereum address');
  const hash = toHex(keccak256(plain.slice(2)));
  return `0x${[...plain.slice(2)].map((c, i) => (parseInt(hash[i + 2], 16) >= 8 ? c.toUpperCase() : c)).join('')}`;
}

const addressOfPublicKey = (key) => checksumAddress(toHex(keccak256(key.slice(1)).slice(-20)));

/** A new account: whoever has the key can sign for it, and nobody can make it again. */
export function newAccount() {
  const key = toHex(secp.utils.randomSecretKey());
  return { key, address: addressOf(key) };
}

/** The address that belongs to a private key. */
export const addressOf = (key) => addressOfPublicKey(secp.getPublicKey(fromHex(key), false));

/** Signs 32 bytes: r, s and v, as the contract and every wallet have it. */
export async function signDigest(digest, key) {
  const made = await secp.signAsync(fromHex(digest), fromHex(key), { prehash: false, format: 'recovered' });
  return toHex(join(made.slice(1), new Uint8Array([27 + made[0]])));
}

/** Whose signature it is, or null for something that is no signature. */
export function signerOf(digest, signature) {
  try {
    const s = fromHex(signature);
    const v = s.length === 65 ? s[64] : -1;
    if (v !== 27 && v !== 28) return null;
    const key = secp.recoverPublicKey(join(new Uint8Array([v - 27]), s.slice(0, 64)), fromHex(digest), { prehash: false });
    return addressOfPublicKey(secp.Point.fromBytes(key).toBytes(false));
  } catch {
    return null;
  }
}

/** What a wallet signs when it is given a text (EIP-191). */
export function textDigest(text) {
  const bytes = utf8(text);
  return toHex(keccak256(join(utf8(`\x19Ethereum Signed Message:\n${bytes.length}`), bytes)));
}

// ---------------------------------------------------------------- the election (EIP-712)

const word = (n) => fromHex(`0x${BigInt(n).toString(16).padStart(64, '0')}`);
const words = (list) => keccak256(join(...list.map(word)));
const typed = (type, ...values) => keccak256(join(keccak256(type), ...values));

/** What the guardians sign (`ZkVotingRollupV2.electionDigest`). */
export function electionDigest({ chainId, rollup, l2Id }, e) {
  const domain = typed(
    'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',
    keccak256('ZkVotingRollup'),
    keccak256('2'),
    word(chainId),
    word(rollup),
  );
  const election = typed(
    'Election(uint32 l2Id,bytes32 configHash,uint32 start,uint32 end,uint32 leastBallots,uint8[] questionSizes,' +
      'uint64[10] jointKey,uint8 threshold,address[] guardians,bytes32 ceremony)',
    word(l2Id),
    word(e.configHash),
    word(e.start),
    word(e.end),
    word(e.leastBallots),
    words(e.questionSizes),
    words(e.jointKey),
    word(e.threshold),
    words(e.guardians),
    word(e.ceremony),
  );
  return toHex(keccak256(join(new Uint8Array([0x19, 0x01]), domain, election)));
}
