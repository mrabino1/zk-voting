// NOT FOR PROFIT — civic public good, not a commercial product.
// The voter's booth, apart from an election: l2/rollup/test/v2-election.test.mjs has whole ones.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { patiently } from '../booth.js';

/** Answers with one status after the other; the last one stays. */
async function site(statuses) {
  const got = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    got.push(Buffer.concat(parts).toString());
    res.writeHead(statuses.length > 1 ? statuses.shift() : statuses[0]).end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { got, port, url: `http://127.0.0.1:${port}/`, stop: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

test('a ballot is sent again while the site is being updated', async () => {
  const s = await site([502, 503, 200]);
  const res = await patiently(() => fetch(s.url, { method: 'POST', body: 'ballot' }), [5, 5, 5]);
  assert.equal(res.status, 200);
  assert.deepEqual(s.got, ['ballot', 'ballot', 'ballot']);
  await s.stop();
});

test('a refusal is an answer: it is not sent again', async () => {
  const s = await site([400]);
  assert.equal((await patiently(() => fetch(s.url, { method: 'POST', body: 'ballot' }), [5, 5])).status, 400);
  assert.equal(s.got.length, 1);
  await s.stop();
});

test('nobody there: after some tries it says so', async () => {
  const s = await site([200]);
  await s.stop();
  let tries = 0;
  await assert.rejects(patiently(() => ((tries += 1), fetch(s.url)), [5, 5]), TypeError);
  assert.equal(tries, 3);
});
