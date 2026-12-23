// NOT FOR PROFIT — civic public good, not a commercial product.
// What the browser sends so that it, and only it, can replace its ballot (src/recast.mjs).

import { createHash } from 'node:crypto';

/** One voter's fields for every ballot under `nullifier`: the tag, and the secret behind it. */
export function recastFields(nullifier) {
  const secret = createHash('sha256').update(`test voter ${nullifier}`).digest();
  return {
    recastTag: createHash('sha256').update(secret).digest('hex'),
    recastSecret: secret.toString('hex'),
  };
}
