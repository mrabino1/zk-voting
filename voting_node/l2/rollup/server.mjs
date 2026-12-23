// NOT FOR PROFIT — civic public good, not a commercial product.
// HTTP API of the L2 operator. Ballots come in here; nothing that could reveal a choice
// goes out: no ciphertext, no live turnout, no per-batch sum.
//
//   GET  /health
//   GET  /v1/status
//   GET  /v1/batches?limit=50
//   GET  /v1/elections/:id
//   GET  /v1/elections/:id/roll/:commitment     membership path for the voter's ballot proof
//   GET  /v1/elections/:id/desert-proof         only once L1 is in desert mode
//   GET  /v1/receipts/:electionId/:nullifier
//   POST /v1/ballots                            { electionId, nullifier, ciphertexts, proof, eligibility }
//   /v2/...                                     a v2 rollup, see v2/api.mjs
//
// createStandbyApi() is the opt-in standby mode (L2_STANDBY_WHEN_UNCONFIGURED): the rollup is
// not usable yet, so /health answers 200 with status "standby" (the process is alive) and
// every other route answers 503. Nothing is accepted, batched, settled or sent to L1.

import { createServer } from 'node:http';

import { redactL1RpcAuth } from '../l1RpcAuth.js';
import { timingSafeEqual } from 'node:crypto';

import { fromJSONSafe, toJSONSafe } from '../../apps/node/public/ballot-crypto.js';
import { handleV2 } from './v2/api.mjs';

const MAX_BODY = 256 * 1024;

function send(res, status, body) {
  const text = JSON.stringify(toJSONSafe(body));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

/**
 * Without a token, ballots are taken only on this machine's own address and for the local
 * test chain. Anywhere else an open endpoint lets anyone who can reach it fill the batches.
 */
export function openBallotsAllowed({ host, chainId }) {
  return Number(chainId) === 31337 && ['127.0.0.1', '::1', 'localhost'].includes(String(host || '127.0.0.1'));
}

function bearerOk(req, token) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function safeReason(reason) {
  const text = String(reason || '');
  return /^[a-z][a-z0-9_]{0,63}$/.test(text) ? text : 'degraded';
}

/**
 * @param {import('./operator.mjs').Operator | null} operator
 * @param {{ ballotToken?: string, openBallots?: () => boolean, gate?: { health: () => object, operator: () => object | null } }} [opts]
 *        POST /v1/ballots needs `Authorization: Bearer <ballotToken>` (the node submits on
 *        behalf of voters it has authenticated). Without a token it is refused, unless
 *        `openBallots()` says this is a local test setup.
 *        `gate` serves /health before rollup init and answers other routes with 503 while degraded.
 *        `older`: the operator of the first rollup next to one of the second, for the votes that
 *        are still on it. It answers /v1. `waitsFor`: why it is alone; then /health says standby,
 *        because new votes have to wait.
 */
export function createApi(operator, { ballotToken, openBallots = () => false, gate, older = null, waitsFor = null } = {}) {
  const live = () => {
    if (!gate) return operator;
    const current = gate.operator();
    if (!current) {
      const snap = gate.health();
      throw Object.assign(new Error('the L2 operator is degraded'), {
        status: 503,
        degraded: true,
        reason: snap.reason || (snap.status === 'starting' ? 'starting' : 'degraded'),
      });
    }
    return current;
  };

  /** Whoever answers /v1. */
  const first = () => older ?? live();

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://l2');
      const parts = url.pathname.split('/').filter(Boolean);

      if (req.method === 'GET' && url.pathname === '/health') {
        const current = gate ? gate.operator() : operator;
        const status = current?.status() || {};
        if (status.prover === 'stopped') return send(res, 503, { ok: false, status: 'degraded', reason: 'prover_unavailable' });
        if (gate) return send(res, 200, gate.health());
        if (waitsFor) return send(res, 200, { status: 'standby', ready: false, reason: waitsFor });
        return send(res, 200, { ok: true, status: 'ok', ...status });
      }
      // A v2 rollup has its own API (v2/api.mjs).
      const v2 = (gate ? gate.operator() : operator)?.version === 2;
      if (parts[0] === 'v2' && waitsFor) return send(res, 503, { error: `the L2 operator is in standby: ${waitsFor}`, status: 'standby', reason: waitsFor });
      if (parts[0] === 'v2' && (v2 || (gate && !gate.operator()))) return await handleV2(live(), req, res);
      if (v2 && !older) return send(res, 404, { error: 'this L2 is on a v2 rollup: its API is /v2' });
      if (req.method === 'GET' && url.pathname === '/v1/status') {
        return send(res, 200, first().status());
      }
      if (req.method === 'GET' && url.pathname === '/v1/batches') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 500);
        const batches = first().batches.slice(-limit).reverse().map(({ included, ...b }) => b);
        return send(res, 200, { batches });
      }
      if (req.method === 'GET' && parts[0] === 'v1' && parts[1] === 'elections' && parts[2]) {
        const current = first();
        const id = Number(parts[2]);
        if (parts.length === 3) {
          const view = current.state.publicView(id);
          return view ? send(res, 200, view) : send(res, 404, { error: 'unknown election' });
        }
        if (parts[3] === 'roll' && parts[4]) {
          const path = current.state.rollPath(id, BigInt(parts[4]));
          return path ? send(res, 200, path) : send(res, 404, { error: 'not on the roll' });
        }
        if (parts[3] === 'desert-proof') {
          if (!current.desert) return send(res, 409, { error: 'only available in desert mode' });
          return send(res, 200, current.state.desertProof(id));
        }
      }
      if (req.method === 'GET' && parts[0] === 'v1' && parts[1] === 'receipts' && parts[3]) {
        const r = first().receipt(Number(parts[2]), BigInt(parts[3]));
        return r ? send(res, 200, r) : send(res, 404, { error: 'no ballot under this nullifier' });
      }
      if (req.method === 'POST' && url.pathname === '/v1/ballots') {
        if (!ballotToken && !openBallots()) {
          return send(res, 503, { error: 'this operator has no L2_BALLOT_TOKEN, so it takes no ballots; set the same value for the node and the operator' });
        }
        if (ballotToken && !bearerOk(req, ballotToken)) return send(res, 401, { error: 'unauthorized' });
        const current = first();
        const body = fromJSONSafe(await readJson(req));
        const receipt = await current.submitBallot({
          electionId: Number(body.electionId),
          nullifier: BigInt(body.nullifier),
          ciphertexts: body.ciphertexts,
          proof: body.proof,
          eligibility: body.eligibility,
        });
        return send(res, 202, receipt);
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      if (err.degraded) {
        return send(res, 503, {
          error: 'the L2 operator is degraded',
          status: 'degraded',
          reason: safeReason(err.reason),
        });
      }
      const status = err.status || 500;
      return send(res, status, { error: status === 500 ? 'internal error' : redactL1RpcAuth(err.message) });
    }
  });
}

/**
 * Standby API: the operator could not start against L1 (rollup unset, genesis missing, or no
 * batch prover on this chain). Liveness only: /health is 200 with `ready: false`; /v1/status and
 * every other route are 503, so the node treats the operator as not available.
 * @param {{ reason: string, chainId?: number|null, rollup?: string|null, since?: string }} info
 */
export function createStandbyApi({ reason, chainId = null, rollup = null, since = new Date().toISOString() }) {
  const body = { status: 'standby', ready: false, reason: redactL1RpcAuth(String(reason)), chainId, rollup, since };
  return createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://l2');
    if (req.method === 'GET' && pathname === '/health') return send(res, 200, { ok: true, ...body });
    return send(res, 503, { error: `the L2 operator is in standby: ${body.reason}`, ...body });
  });
}
