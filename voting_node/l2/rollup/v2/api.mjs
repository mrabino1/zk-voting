// NOT FOR PROFIT — civic public good, not a commercial product.
// HTTP API of a v2 operator. Everything it says can be checked against L1, and no voter or
// guardian needs a password: ballots and guardians' parts carry their own proofs.
//
//   GET  /v2/status
//   GET  /v2/batches?limit=50
//   GET  /v2/elections                       ids and states
//   GET  /v2/elections/:id                   the election, with its path to the state on L1
//   GET  /v2/elections/:id/roll              the whole roll, 32 bytes an entry
//   GET  /v2/elections/:id/ballots           nullifiers of the ballots that are final on L1, 8 bytes each
//   PUT  /v2/elections/:id/manifest          the questions (their hash is on L1)
//   PUT  /v2/elections/:id/ceremony          the guardians' dealings (their hash is on L1)
//   POST /v2/elections/:id/shares            a guardian's part of the result
//   POST /v2/ballots                         a ballot: 640 bytes and its proof (application/octet-stream)
//   POST /v2/boxes                           {boxes: [base64]}: sealed ballots, from a relay
//   POST /v2/work/...                        for machines that make proofs (machines.mjs): with a token
//   GET  /v2/work                            the site asks how they are doing
//
// Pages on other sites may use it: it knows no cookies. It keeps no record of who asked what.

import { redactL1RpcAuth } from '../../l1RpcAuth.js';

/** 50 boxes of a relay. */
const MAX_BOXES = 8 * 1024 * 1024;
const MAX_BALLOT = 128 * 1024;
const MAX_JSON = 1024 * 1024;
/** Ballots that are being checked at the same time. */
const MAX_BUSY = 200;

async function read(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, limit = MAX_JSON) {
  try {
    return JSON.parse((await read(req, limit)).toString('utf8'));
  } catch (err) {
    throw err.status ? err : Object.assign(new Error('not JSON'), { status: 400 });
  }
}

const headers = (type) => ({
  'content-type': type,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'access-control-allow-origin': '*',
});

let busy = 0;

/** @param {import('./operator.mjs').OperatorV2} op */
export async function handleV2(op, req, res) {
  const send = (status, body) => {
    res.writeHead(status, headers('application/json; charset=utf-8'));
    res.end(JSON.stringify(body));
  };
  const raw = (body) => {
    res.writeHead(200, headers('application/octet-stream'));
    res.end(body);
  };
  try {
    const url = new URL(req.url, 'http://l2');
    const [version, what, id, part] = url.pathname.split('/').filter(Boolean);
    const route = `${req.method} ${what}${id ? '/:id' : ''}${part ? `/${part}` : ''}`;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      });
      return res.end();
    }
    if (version !== 'v2') return send(404, { error: 'not found' });
    switch (route) {
      case 'GET status':
        return send(200, op.status());
      case 'GET batches': {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 500);
        return send(200, { batches: [...op.batches.values()].slice(-limit).reverse() });
      }
      case 'GET elections':
        return send(200, { elections: [...op.elections.values()].map(({ election, status, start, end }) => ({ election, status, start, end })) });
      case 'GET elections/:id':
        return send(200, await op.view(id));
      case 'GET elections/:id/roll':
        return raw(await op.roll(id));
      case 'GET elections/:id/ballots':
        return raw(await op.voted(id));
      case 'PUT elections/:id/manifest':
        op.setManifest(id, (await read(req, MAX_JSON)).toString('utf8'));
        return send(200, {});
      case 'PUT elections/:id/ceremony':
        await op.setCeremony(id, await readJson(req));
        return send(200, {});
      case 'POST elections/:id/shares':
        await op.addShare(id, await readJson(req));
        return send(202, {});
      case 'POST ballots':
      case 'POST boxes': {
        if (busy >= MAX_BUSY) return send(503, { error: 'busy; try again in a moment' });
        busy += 1;
        try {
          if (what === 'ballots') {
            await op.submitBallot(await read(req, MAX_BALLOT));
            return send(202, { accepted: true });
          }
          const { boxes } = await readJson(req, MAX_BOXES);
          if (!Array.isArray(boxes) || boxes.some((b) => typeof b !== 'string')) return send(400, { error: 'boxes are missing' });
          return send(200, { results: await op.submitBoxes(boxes) });
        } finally {
          busy -= 1;
        }
      }
      case 'GET work':
        return send(200, { machines: op.machines?.list() ?? null, proofs: op.proofs, waiting: op.l2 ? op.l2.committed - op.l2.finalized : null });
      case 'POST work/:id': {
        if (!op.machines) return send(404, { error: 'this L2 is not set up for other machines (INSTALL_DIR)' });
        const answer = await op.machines.answer(req, id, url.searchParams.get('line'), async () => (await read(req, op.machines.maxAnswer)).toString('utf8'));
        if (answer === null) {
          res.writeHead(204, headers('application/json; charset=utf-8'));
          return res.end();
        }
        if (typeof answer !== 'string') return send(200, answer);
        res.writeHead(200, headers('application/json; charset=utf-8'));
        return res.end(answer);
      }
      default:
        return send(404, { error: 'not found' });
    }
  } catch (err) {
    const status = err.status || 500;
    return send(status, { error: status === 500 ? 'internal error' : redactL1RpcAuth(err.message), ...(err.code && status !== 500 ? { code: err.code } : {}) });
  }
}
