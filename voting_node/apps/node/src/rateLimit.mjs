// NOT FOR PROFIT — civic public good, not a commercial product.
// Request limits, in memory and per process.

import { HttpError } from './http.mjs';
import { normalizeIp } from './superAdmin/net.mjs';

/** Sliding-window limiter. `take(key)` answers 0, or the seconds to wait. */
export function createSlidingLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return {
    take(key, max = limit) {
      const t = now();
      const list = (hits.get(key) || []).filter((at) => t - at < windowMs);
      if (list.length >= max) {
        hits.set(key, list);
        return Math.max(1, Math.ceil((windowMs - (t - list[0])) / 1000));
      }
      list.push(t);
      hits.set(key, list);
      if (hits.size > 5000) hits.delete(hits.keys().next().value);
      return 0;
    },
  };
}

const PRIVATE_IP = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)/;

/**
 * Middleware: at most `limit` requests a minute per client address. Behind a reverse proxy
 * without TRUST_PROXY every visitor has the proxy's own (private) address, so such an
 * address gets twenty times the room instead of locking everyone out together.
 */
export function limitPerMinute(limit) {
  const limiter = createSlidingLimiter({ limit, windowMs: 60_000 });
  return function rateLimitMiddleware(req, res, next) {
    const ip = normalizeIp(req.ip || req.socket?.remoteAddress || '');
    const retry = limiter.take(ip, !ip || PRIVATE_IP.test(ip) ? limit * 20 : limit);
    if (!retry) {
      next();
      return;
    }
    res.setHeader('Retry-After', String(retry));
    next(new HttpError(429, 'too many requests, try again shortly', { code: 'RATE_LIMITED', retryAfter: retry }));
  };
}
