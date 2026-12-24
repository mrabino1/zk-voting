// NOT FOR PROFIT — civic public good, not a commercial product.
// What a voter's or guardian's device talks to besides the pages (docs/L2.md):
//
//   /l2/v2/...            the operator of this site's L2, for browsers and for a relay, and under
//                         /l2/v2/work for machines that make proofs (Site admin > Civic votes: proofs)
//   POST /l1              Ethereum, where this site has its own practice chain; a public network
//                         has public servers, and browsers ask those
//   /packages/ballot/...  the program that makes ballots and guardians' keys, on their device
//
// A ballot must not come with a person's name. So nothing here looks at cookies, and nothing is
// logged: this is mounted before the accounts and the log.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip, gzipSync } from 'node:zlib';

import { Router } from 'express';

import { l1RpcHeaders } from '../../../../l2/l1RpcAuth.js';
import { rewriteModuleSpecifiers } from '../publicAssets.mjs';
import { l1AuthEnv } from '../rollup/client.mjs';

const packed = promisify(gzip);
const JSON_TYPE = 'application/json; charset=utf-8';
const MB = 1024 * 1024;

/** What may be asked of the operator from outside, and how much may come with it. */
const ASK = /^\/v2\/(status|elections\/\d{1,10}(\/(roll|ballots))?)$/;
const SEND = [
  [/^\/v2\/ballots$/, 128 * 1024],
  [/^\/v2\/boxes$/, 8 * MB],
  [/^\/v2\/elections\/\d{1,10}\/shares$/, 64 * 1024],
];
/** Machines that make proofs. The operator looks at their code before it reads anything. */
const WORK = /^\/v2\/work\/(hello|next|done|alive)$/;
const WORK_BYTES = 8 * MB;
/** Answers are kept this long: many devices ask the same when a vote opens. */
const keepMs = (where) => (/\/(roll|ballots)$/.test(where) ? 5_000 : 1_000);
const KEEP_BYTES = 64 * MB;

async function read(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** So many requests a minute from one address. Forgotten with the minute, and never written down. */
function perMinute(limit) {
  let minute = 0;
  let seen = new Map();
  return (req) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) [minute, seen] = [now, new Map()];
    const n = (seen.get(req.ip) || 0) + 1;
    seen.set(req.ip, n);
    return n <= limit;
  };
}

/** The operator, from outside. Exported for tests. */
export function operatorDoor({ l2Url, fetchImpl = globalThis.fetch, asks = 600, sends = 120 } = {}) {
  const mayAsk = perMinute(asks);
  const maySend = perMinute(sends);
  const mayWork = perMinute(1_200);
  const kept = new Map();
  const forward = async (where, init) => {
    const res = await fetchImpl(new URL(where, l2Url), { ...init, signal: AbortSignal.timeout(60_000) });
    return { status: res.status, type: res.headers.get('content-type') || JSON_TYPE, body: Buffer.from(await res.arrayBuffer()) };
  };
  const ask = (where) => {
    const now = Date.now();
    for (const [k, v] of kept) if (v.until < now) kept.delete(k);
    const known = kept.get(where);
    if (known) return known.answer;
    const answer = forward(where, { method: 'GET' });
    kept.set(where, { until: now + keepMs(where), answer, bytes: 0 });
    answer.then(
      ({ status, body }) => {
        const all = [...kept.values()].reduce((n, k) => n + k.bytes, 0);
        if (status !== 200 || all + body.length > KEEP_BYTES) kept.delete(where);
        else if (kept.has(where)) kept.get(where).bytes = body.length;
      },
      () => kept.delete(where),
    );
    return answer;
  };
  return async (req, res) => {
    const say = (status, error) => res.status(status).type(JSON_TYPE).send(JSON.stringify({ error, nfp: true }));
    // Pages elsewhere may use it, such as a second site that shows this vote: it knows no cookies.
    res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    if (req.method === 'OPTIONS') {
      res.set({ 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' });
      return res.status(204).end();
    }
    if (!l2Url) return say(503, 'civic votes are not set up on this site: see /setup');
    if (req.method === 'POST' && WORK.test(req.path)) {
      if (!mayWork(req)) return say(429, 'too much from this address at once; try again in a minute');
      if (!/^Bearer [A-Za-z0-9_-]{20,}$/.test(String(req.headers.authorization || ''))) return say(401, 'a code from Site admin > Civic votes: proofs is needed');
      try {
        const body = await read(req, WORK_BYTES);
        if (!body) return say(413, 'too large');
        const line = /^[a-z]$/.test(String(req.query?.line || '')) ? `?line=${req.query.line}` : '';
        const answer = await forward(`${req.path}${line}`, { method: 'POST', body, headers: { authorization: req.headers.authorization, 'content-type': 'application/json' } });
        if (answer.status === 204) return res.status(204).end();
        // The ballots of a job are some 11 MB of numbers, and half of that when they are packed.
        const pack = answer.body.length > 10_000 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
        if (pack) res.set('Content-Encoding', 'gzip');
        return res.status(answer.status).type(JSON_TYPE).send(pack ? await packed(answer.body, { level: 1 }) : answer.body);
      } catch {
        return say(502, 'the L2 operator does not answer; try again in a minute');
      }
    }
    const sending = req.method === 'POST' ? SEND.find(([p]) => p.test(req.path)) : null;
    if (!sending && !(req.method === 'GET' && ASK.test(req.path))) return say(404, 'not found');
    if (!(sending ? maySend(req) : mayAsk(req))) return say(429, 'too much from this address at once; try again in a minute');
    try {
      let answer;
      if (sending) {
        const body = await read(req, sending[1]);
        if (!body) return say(413, 'too large');
        answer = await forward(req.path, { method: 'POST', body, headers: { 'content-type': req.path === '/v2/ballots' ? 'application/octet-stream' : 'application/json' } });
      } else {
        answer = await ask(req.path);
      }
      return res.status(answer.status).type(answer.type).send(answer.body);
    } catch {
      return say(502, 'the L2 operator does not answer; try again in a minute');
    }
  };
}

/** Reads of the rollup contract, for a chain that only this site can reach. */
function ethereumDoor({ rollup, fetchImpl = globalThis.fetch }) {
  const may = perMinute(600);
  const headers = l1RpcHeaders(l1AuthEnv(rollup));
  return async (req, res) => {
    const say = (status, message, id = null) => res.status(status).json({ jsonrpc: '2.0', id, error: { code: -32600, message } });
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'POST') return say(405, 'POST only');
    if (!may(req)) return say(429, 'too much from this address at once; try again in a minute');
    const body = await read(req, 8 * 1024);
    let q;
    try {
      q = JSON.parse(body?.toString('utf8') ?? '');
    } catch {
      return say(400, 'not JSON');
    }
    const [call, block] = Array.isArray(q?.params) ? q.params : [];
    const ok = q?.method === 'eth_call' && String(call?.to).toLowerCase() === String(rollup.address).toLowerCase() && /^0x[0-9a-fA-F]{8,2048}$/.test(call?.data);
    if (!ok) return say(403, 'only reads of the voting contract', q?.id ?? null);
    try {
      const params = [{ to: rollup.address, data: call.data }, ['latest', 'finalized'].includes(block) ? block : 'latest'];
      const answer = await fetchImpl(rollup.l1Rpc, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params }),
        signal: AbortSignal.timeout(15_000),
      });
      const { result, error } = await answer.json();
      return res.json({ jsonrpc: '2.0', id: q.id ?? 1, ...(error ? { error: { code: -32000, message: String(error.message || 'refused').slice(0, 200) } } : { result }) });
    } catch {
      return say(502, 'the chain does not answer; try again in a minute', q?.id ?? null);
    }
  };
}

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../packages/ballot');
export const BALLOT_FILES = Object.freeze([
  'ballot.js', 'booth.js', 'ceremony.js', 'client.wasm', 'ethereum.js', 'integrity.js', 'keccak.js', 'seal.js', 'secp256k1.js', 'wasm.js', 'worker.js',
]);
/** One of these files as it is on the disk. The signature library is an npm package. */
export const ballotFile = (name) =>
  name === 'secp256k1.js' ? createRequire(path.join(PACKAGE, 'package.json')).resolve('@noble/secp256k1') : path.join(PACKAGE, name);

/** The program for voters and guardians, under the same path as in the repository. */
export function ballotFiles(version) {
  let wasm = null;
  return (req, res, next) => {
    const name = req.path.slice(1);
    if (req.method !== 'GET' || !BALLOT_FILES.includes(name)) return next();
    const file = ballotFile(name);
    if (!fs.existsSync(file)) return next();
    if (name === 'client.wasm') {
      wasm ??= { plain: fs.readFileSync(file), zipped: null };
      res.type('application/wasm').set({ 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
      if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return res.send(wasm.plain);
      // A third of the size, once for all: people vote on telephones.
      wasm.zipped ??= gzipSync(wasm.plain, { level: 9 });
      return res.set('Content-Encoding', 'gzip').send(wasm.zipped);
    }
    res.type('application/javascript; charset=utf-8');
    res.set('Cache-Control', req.query?.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    return res.send(rewriteModuleSpecifiers(fs.readFileSync(file, 'utf8'), version));
  };
}

export function l2Router({ config, fetchImpl }) {
  const router = Router();
  const rollup = config.rollup;
  router.use('/packages/ballot', ballotFiles(config.assetVersion));
  const v2 = Number(rollup?.version) === 2;
  // Without civic votes both say so. A page of the site in their place would look like an answer.
  router.use('/l2', operatorDoor({ l2Url: v2 ? rollup.l2Url : null, fetchImpl }));
  if (v2 && Number(rollup.chainId) === 31337) router.use('/l1', ethereumDoor({ rollup, fetchImpl }));
  else router.use('/l1', (_req, res) => res.status(404).json({ error: 'this site has no chain of its own', nfp: true }));
  return router;
}
