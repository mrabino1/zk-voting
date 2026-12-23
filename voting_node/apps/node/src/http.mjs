// NOT FOR PROFIT — civic public good, not a commercial product.

import { isUnsafeObjectKey } from './safeKeys.mjs';

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {Record<string, unknown>} [extra]
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.extra = extra;
  }
}

export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k || isUnsafeObjectKey(k)) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

/** `Secure` on an https site, so the cookie never travels in the clear. Off for http://localhost. */
function secureFlag(res, config) {
  return /^https:/i.test(String(config?.publicBaseUrl || '')) || res.req?.secure === true ? ['Secure'] : [];
}

export function setSessionCookie(res, config, sessionId) {
  const maxAge = Math.floor(config.sessionTtlMs / 1000);
  const parts = [
    `${config.sessionCookie}=${encodeURIComponent(sessionId)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    ...secureFlag(res, config),
    `Max-Age=${maxAge}`,
  ];
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res, config) {
  const parts = [`${config.sessionCookie}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', ...secureFlag(res, config), 'Max-Age=0'];
  res.append('Set-Cookie', parts.join('; '));
}

export function setMfaCookie(res, config, nonce) {
  const maxAge = Math.floor((config.mfaTtlMs || 10 * 60 * 1000) / 1000);
  const name = config.mfaCookie || 'zk-voting.mfa';
  const parts = [
    `${name}=${encodeURIComponent(nonce)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    ...secureFlag(res, config),
    `Max-Age=${maxAge}`,
  ];
  res.append('Set-Cookie', parts.join('; '));
}

export function clearMfaCookie(res, config) {
  const name = config.mfaCookie || 'zk-voting.mfa';
  const parts = [`${name}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', ...secureFlag(res, config), 'Max-Age=0'];
  res.append('Set-Cookie', parts.join('; '));
}

export function errorHandler(err, req, res, _next) {
  const status = Number(err.status || err.statusCode || 500);
  if (status === 503) {
    res.set('Retry-After', String(err.extra?.retryAfter || 2));
    // Browsers repeat a request by themselves when the answer says "standby" (standby-retry.js).
    // That helps during a handover, which says so; a missing mail service does not pass by itself.
    if (err.extra?.mode) res.set('x-zk-voting-mode', err.extra.mode);
  }
  const hideInternals = status >= 500 && !(err instanceof HttpError);
  if (status >= 500 && !req.app?.locals?.quiet) {
    console.error(err);
  }
  res.status(status).json({
    error: hideInternals ? 'internal error' : err.message || 'request failed',
    nfp: true,
    ...(err.extra || {}),
  });
}

const BANNED_PRIVACY_KEYS = new Set([
  'userId',
  'user_id',
  'passkeyUserId',
  'passkey_user_id',
  'choice',
  'optionId',
  'option_id',
  'selected',
  'plaintext',
  'voteFor',
  'answers',
  'optionIds',
  'ranking',
  'ranks',
  'rankingPayload',
  'identityCommitment',
  'identity_commitment',
  'commitment',
  'address',
  'addressScheme',
  'address_scheme',
  'credentialId',
  'credential_id',
  'sender',
  'from',
  'wallet',
  'walletAddress',
  'wallet_address',
]);

/**
 * Drop identity, wallet, and plaintext-choice keys from a vote body or proof.
 * `encryptedBallot` is left intact (ciphertext). Other objects are walked.
 * Banned keys are ignored, not stored and not used to join a person to a choice.
 */
export function stripBallotPii(value) {
  if (Array.isArray(value)) return value.map(stripBallotPii);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (BANNED_PRIVACY_KEYS.has(k) || isUnsafeObjectKey(k)) continue;
    out[k] = k === 'encryptedBallot' || k === 'encryptedRanking' ? v : stripBallotPii(v);
  }
  return out;
}

/**
 * Keys a ballot request must never carry into the relay: anything that names
 * the voter (identity commitment, wallet / smart-account address, a userOp
 * hash bound to that address, a passkey credential), the PIN token and the
 * vote pass (checked by the route, then dropped), and any email.
 */
export const VOTE_IDENTITY_KEYS = Object.freeze([
  'identityCommitment',
  'identity_commitment',
  'commitment',
  'address',
  'sender',
  'smartAccount',
  'userOpHash',
  'userOp',
  'credentialId',
  'pinToken',
  'votePass',
  'email',
]);
const VOTE_IDENTITY_KEY_SET = new Set(VOTE_IDENTITY_KEYS);

/** Vote POST projection: same strip plus voter-identity keys, used before relay reads the body. */
export function sanitizeVoteBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const out = stripBallotPii(body);
  for (const k of Object.keys(out)) if (VOTE_IDENTITY_KEY_SET.has(k)) delete out[k];
  return out;
}
