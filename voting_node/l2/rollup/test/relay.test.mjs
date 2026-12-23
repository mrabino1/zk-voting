// NOT FOR PROFIT — civic public good, not a commercial product.
// The relay for sealed ballots: what it passes on, when, and what it does not keep.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { createRelay } from '../../relay/relay.mjs';

async function setup(answer, options = {}) {
  const got = [];
  const seen = [];
  const asked = [];
  const operator = createServer(async (req, res) => {
    if (req.method === 'GET') {
      asked.push([req.url, req.headers]);
      res.writeHead(req.url.includes('/9') ? 404 : 200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ url: req.url }));
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const { boxes } = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(req.headers);
    got.push(boxes.map((b) => Buffer.from(b, 'base64').toString()));
    const said = answer(got.at(-1));
    if (!said) return res.writeHead(503).end();
    return res.end(JSON.stringify({ results: said }));
  });
  await new Promise((r) => operator.listen(0, '127.0.0.1', r));
  const relay = createRelay({ target: `http://127.0.0.1:${operator.address().port}`, holdSeconds: 3600, ...options });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${relay.server.address().port}`;
  const post = async (box, headers = {}) => {
    const res = await fetch(url, { method: 'POST', body: box, headers });
    return { status: res.status, ...(await res.json()) };
  };
  const state = async (id) => (await fetch(`${url}/${id}`)).json();
  return { relay, got, seen, asked, post, state, url, close: async () => (await relay.close(), operator.close()) };
}

test('boxes go on together, shuffled, and only the sender hears what became of one', async () => {
  const w = await setup((boxes) => boxes.map((b) => (b === 'box 3' ? { error: 'this nullifier has voted' } : { ok: true })));
  const sent = [];
  for (let i = 0; i < 40; i += 1) sent.push(await w.post(`box ${i}`, { 'x-forwarded-for': `10.0.0.${i}` }).then((r) => (r.status === 429 ? null : r.id)));
  // From one address no more than twenty a minute; the header is not believed unless told so.
  assert.equal(sent.filter(Boolean).length, 20);
  assert.equal(w.got.length, 0, 'they wait');
  assert.deepEqual(await w.state(sent[0]), { state: 'waiting' });
  assert.equal((await w.post('box 0')).id, sent[0], 'the same box again is the same box');
  await w.relay.flush();
  assert.equal(w.got.length, 1);
  const order = w.got[0].map((b) => Number(b.slice(4)));
  assert.deepEqual([...order].sort((x, y) => x - y), [...Array(20).keys()]);
  assert.notDeepEqual(order, [...Array(20).keys()], 'not in the order they came');
  assert.equal(JSON.stringify(w.seen).includes('10.0.0.'), false, 'nothing about the senders goes on');
  assert.deepEqual(await w.state(sent[0]), { state: 'accepted' });
  assert.deepEqual(await w.state(sent[3]), { state: 'refused', error: 'this nullifier has voted' });
  assert.deepEqual(await w.state('00'), { error: 'unknown here' });
  await w.close();
});

test('when the operator is away or busy, boxes wait', async () => {
  let away = true;
  const w = await setup((boxes) => (away ? null : boxes.map((b) => (b === 'b' && w.got.length < 3 ? { later: true } : { ok: true }))));
  const [a, b] = [(await w.post('a')).id, (await w.post('b')).id];
  await w.relay.flush();
  assert.deepEqual([(await w.state(a)).state, (await w.state(b)).state], ['waiting', 'waiting']);
  away = false;
  await w.relay.flush();
  assert.deepEqual([(await w.state(a)).state, (await w.state(b)).state], ['accepted', 'waiting']);
  await w.relay.flush();
  assert.deepEqual((await w.state(b)).state, 'accepted');
  await w.close();
});

test('it does not take what cannot be a ballot, nor more than it can hold', async () => {
  let time = 0;
  const w = await setup((boxes) => boxes.map(() => ({ ok: true })), { maxWaiting: 2, trustProxy: true, now: () => time });
  assert.equal((await w.post('')).status, 400);
  assert.equal((await w.post(new Uint8Array(200_000))).status, 413);
  const from = (n) => ({ 'x-forwarded-for': `1.1.1.1, 10.0.0.${n}` });
  const first = await w.post('1', from(1));
  await w.post('2', from(2));
  assert.equal((await w.post('3', from(3))).status, 503);
  await w.relay.flush();
  assert.equal((await w.post('3', from(3))).status, 202);
  // An hour later it knows nothing any more.
  time = 2 * 60 * 60_000;
  await w.relay.flush();
  assert.deepEqual(await w.state(first.id), { error: 'unknown here' });
  const cors = await fetch(w.url, { method: 'OPTIONS' });
  assert.equal(cors.headers.get('access-control-allow-origin'), '*');
  await w.close();
});

test('it asks the operator for everybody, and only what everybody may know', async () => {
  let time = 0;
  const w = await setup(() => [], { now: () => time });
  const get = async (path) => {
    const res = await fetch(`${w.url}${path}`, { headers: { cookie: 'me=1', 'x-forwarded-for': '10.0.0.7', 'user-agent': 'somebody' } });
    return [res.status, await res.json()];
  };
  const all = await Promise.all([1, 2, 3].map(() => get('/v2/elections/7/roll')));
  assert.deepEqual(all[2], [200, { url: '/v2/elections/7/roll' }]);
  assert.equal(w.asked.length, 1, 'one question for three people');
  assert.ok(!/me=1|10\.0\.0\.7|somebody/.test(JSON.stringify(w.asked)), 'and nothing about them');
  time = 60_000;
  await get('/v2/elections/7/roll');
  assert.equal(w.asked.length, 2, 'asked again a minute later');
  assert.equal((await get('/v2/elections/9'))[0], 404);
  for (const path of ['/v2/status', '/v2/elections', '/v2/elections/7/../../secret', '/v2/elections/7?x=1', '/v1/status']) {
    assert.equal((await get(path))[0], 404, path);
  }
  assert.equal(w.asked.length, 3);
  await w.close();
});
