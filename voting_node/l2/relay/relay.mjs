#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
//
// A relay for sealed ballots. Who runs it should have nothing to do with who runs the L2 or
// the site: the relay sees voters' network addresses and closed boxes, the operator sees
// ballots and one address, the relay's. Neither can say who cast which ballot, and it takes
// both of them together to find out.
//
//   RELAY_TARGET         the operator, e.g. https://l2.example.org
//   RELAY_HOLD_SECONDS   boxes that come in this long go on together, shuffled (default 60)
//   RELAY_HOST, RELAY_PORT   where to listen (default 127.0.0.1:8547)
//   RELAY_TRUST_PROXY=1  behind a reverse proxy: take the sender's address from its header
//
//   POST /        a box (application/octet-stream) → 202 {id, wait}
//   GET  /<id>    {state: waiting | accepted | refused, error?}
//   GET  /v2/elections/<n>[/roll | /ballots]    asked of the operator, for anybody: a device that
//                 asked the operator itself a minute before its ballot would give itself away
//
// It writes nothing down: no boxes, no addresses, no times. A restart sends what it holds
// first. It needs no file but this one. Behind a reverse proxy, turn the proxy's log off too.

import { createHash, randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const MAX_BOX = 128 * 1024;
/** How long a sender can ask what became of a box. */
const REMEMBER_MS = 60 * 60_000;
/** An operator that is away this long will not count these ballots any more. */
const GIVE_UP_MS = 24 * 60 * 60_000;
const PER_REQUEST = 50;
/** What the operator says about elections is kept this long, so many bytes of it at most. */
const KEEP_MS = 15_000;
const KEEP_BYTES = 64 * 1024 * 1024;
const PUBLIC = /^\/v2\/elections\/\d{1,10}(\/(roll|ballots))?$/;

/**
 * @param {{ target: string, holdSeconds?: number, maxWaiting?: number, perMinute?: number,
 *   trustProxy?: boolean, fetchImpl?: typeof fetch, now?: () => number, log?: (...a: unknown[]) => void }} options
 */
export function createRelay({
  target,
  holdSeconds = 60,
  maxWaiting = 2_000,
  perMinute = 20,
  trustProxy = false,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  log = () => {},
}) {
  const at = (path) => new URL(path, `${String(target).replace(/\/$/, '')}/`).href;
  const url = at('v2/boxes');
  /** path → { until, answer }: one question to the operator for everybody who asks now. */
  const kept = new Map();
  /** id → { state, box?, error?, until } */
  const boxes = new Map();
  /** Boxes from each address in this minute. Forgotten with it. */
  let senders = new Map();
  let minute = 0;
  let sending = null;

  const waiting = () => [...boxes.entries()].filter(([, b]) => b.state === 'waiting');

  function take(box, sender) {
    const id = createHash('sha256').update(box).digest('hex');
    if (boxes.has(id)) return id;
    const m = Math.floor(now() / 60_000);
    if (m !== minute) [senders, minute] = [new Map(), m];
    const n = (senders.get(sender) || 0) + 1;
    if (n > perMinute) throw Object.assign(new Error('too many ballots from this address; try again in a minute'), { status: 429 });
    if (waiting().length >= maxWaiting) throw Object.assign(new Error('this relay is full; try again in a minute'), { status: 503 });
    senders.set(sender, n);
    boxes.set(id, { state: 'waiting', box, until: now() + GIVE_UP_MS });
    return id;
  }

  /** Asks the operator, saying nothing about who wants to know. */
  function ask(path) {
    for (const [p, k] of kept) if (k.until < now()) kept.delete(p);
    const known = kept.get(path);
    if (known) return known.answer;
    const answer = (async () => {
      const res = await fetchImpl(at(path.slice(1)));
      const body = Buffer.from(await res.arrayBuffer());
      return { status: res.status, type: res.headers.get('content-type') || 'application/octet-stream', body };
    })();
    kept.set(path, { until: now() + KEEP_MS, answer });
    answer.then(
      ({ status, body }) => {
        const all = [...kept.values()].reduce((n, k) => n + (k.bytes || 0), 0);
        if (status !== 200 || all + body.length > KEEP_BYTES) kept.delete(path);
        else if (kept.has(path)) kept.get(path).bytes = body.length;
      },
      () => kept.delete(path),
    );
    return answer;
  }

  /** Sends all that waits, in random order. */
  function flush() {
    sending ??= (async () => {
      for (const [id, b] of boxes) if (b.until < now()) boxes.delete(id);
      const list = waiting();
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = randomInt(i + 1);
        [list[i], list[j]] = [list[j], list[i]];
      }
      for (let at = 0; at < list.length; at += PER_REQUEST) {
        const part = list.slice(at, at + PER_REQUEST);
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ boxes: part.map(([, b]) => Buffer.from(b.box).toString('base64')) }),
        });
        if (!res.ok) throw new Error(`the operator answered ${res.status}`);
        const { results } = await res.json();
        if (results?.length !== part.length) throw new Error('the operator did not answer for every box');
        part.forEach(([id], i) => {
          const r = results[i];
          // "Later" is the operator's trouble, not the ballot's.
          if (r.later) return;
          boxes.set(id, { ...(r.ok ? { state: 'accepted' } : { state: 'refused', error: String(r.error) }), until: now() + REMEMBER_MS });
        });
      }
    })()
      .catch((err) => log(`boxes wait: ${err.message}`))
      .finally(() => {
        sending = null;
      });
    return sending;
  }

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400',
        });
        return res.end();
      }
      if (req.method === 'POST' && req.url === '/') {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > MAX_BOX) return send(413, { error: 'too large for a ballot' });
          chunks.push(c);
        }
        if (!size) return send(400, { error: 'an empty box' });
        const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : '';
        return send(202, { id: take(Buffer.concat(chunks), forwarded || req.socket.remoteAddress), wait: holdSeconds });
      }
      if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
      if (req.method === 'GET' && PUBLIC.test(req.url)) {
        const { status, type, body } = await ask(req.url).catch(() => {
          throw Object.assign(new Error('the operator does not answer'), { status: 502 });
        });
        res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' });
        return res.end(body);
      }
      const known = req.method === 'GET' && boxes.get(req.url.slice(1));
      if (known) return send(200, { state: known.state, ...(known.error ? { error: known.error } : {}) });
      return send(404, { error: 'unknown here' });
    } catch (err) {
      return send(err.status || 500, { error: err.status ? err.message : 'internal error' });
    }
  });
  const timer = setInterval(flush, Math.max(1, holdSeconds) * 1000);
  timer.unref();
  return {
    server,
    flush,
    async close() {
      clearInterval(timer);
      await flush();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const env = process.env;
  const local = (u) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  let target;
  try {
    target = new URL(env.RELAY_TARGET);
  } catch {
    console.error('RELAY_TARGET is not set to the address of an L2 operator');
    process.exit(2);
  }
  if (target.protocol !== 'https:' && !local(target)) {
    console.error('RELAY_TARGET must be https://');
    process.exit(2);
  }
  const relay = createRelay({
    target: target.href,
    holdSeconds: Number(env.RELAY_HOLD_SECONDS || 60),
    trustProxy: env.RELAY_TRUST_PROXY === '1',
    log: (...a) => console.error(...a),
  });
  const [host, port] = [env.RELAY_HOST || '127.0.0.1', Number(env.RELAY_PORT || 8547)];
  relay.server.listen(port, host, () => console.log(`relay for ${target.origin} on http://${host}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => relay.close().then(() => process.exit(0)));
}
