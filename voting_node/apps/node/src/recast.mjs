// NOT FOR PROFIT — civic public good, not a commercial product.
// Who may replace a ballot. Nullifiers are public and a vote pass is unlinked from its ballot
// on purpose, so neither shows that a request comes from the person who cast it. The browser
// therefore sends the SHA-256 of a random secret with each ballot and keeps the secret: showing
// it later proves "I cast that ballot" and nothing else.

import { createHash, timingSafeEqual } from 'node:crypto';

const HEX64 = /^[0-9a-fA-F]{64}$/;

export function isRecastTag(tag) {
  return typeof tag === 'string' && HEX64.test(tag);
}

/** True when sha256(hex secret) equals the stored hex tag. */
export function recastTagMatches(tag, secret) {
  if (!isRecastTag(tag) || typeof secret !== 'string' || !HEX64.test(secret)) return false;
  const got = createHash('sha256').update(Buffer.from(secret, 'hex')).digest();
  return timingSafeEqual(got, Buffer.from(tag, 'hex'));
}
