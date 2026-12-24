// NOT FOR PROFIT — civic public good, not a commercial product.
// /l2 and /l1: what a device or a monitor hears from a site with, and without, civic votes.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import express from 'express';

import { l2Router } from '../src/routes/l2.mjs';

const open = [];
after(() => open.forEach((s) => s.close()));

/** A site with these settings for civic votes. Whatever /l2 and /l1 do not answer is a page. */
async function site(rollup) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    return new Response('{"batches":3}', { headers: { 'content-type': 'application/json' } });
  };
  const app = express().use(l2Router({ config: { rollup, assetVersion: 'v1' }, fetchImpl })).use((_req, res) => res.type('html').send('<html>a page</html>'));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  open.push(server);
  const ask = async (path, init) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, init);
    return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
  };
  return { ask, asked };
}

describe('/l2 and /l1', () => {
  test('a site without civic votes says so, and does not show a page in their place', async () => {
    for (const rollup of [null, undefined, { version: 1, chainId: 11155111, l2Url: 'http://l2:9000' }, { version: 2, chainId: 11155111 }]) {
      const { ask, asked } = await site(rollup);
      for (const path of ['/l2', '/l2/v2/status', '/l2/v2/elections/1', '/l2/anything']) {
        const got = await ask(path);
        assert.equal(got.status, 503, path);
        assert.match(got.type, /application\/json/, path);
        assert.deepEqual(JSON.parse(got.body), { error: 'civic votes are not set up on this site: see /setup', nfp: true });
      }
      const sent = await ask('/l2/v2/ballots', { method: 'POST', body: 'ballot' });
      assert.equal(sent.status, 503, 'a ballot is not taken for handed in');
      const chain = await ask('/l1', { method: 'POST', body: '{}' });
      assert.equal(chain.status, 404);
      assert.equal(JSON.parse(chain.body).error, 'this site has no chain of its own');
      assert.deepEqual(asked, [], 'nothing was sent on');
      assert.equal((await ask('/packages/ballot/ballot.js')).status, 200, 'people can still check a receipt');
      assert.match((await ask('/elections')).body, /a page/);
    }
  });

  test('a site with civic votes passes the question on; /l1 is only for its own practice chain', async () => {
    const real = await site({ version: 2, chainId: 11155111, l2Url: 'http://l2:9000' });
    assert.deepEqual(await real.ask('/l2/v2/status'), { status: 200, type: 'application/json; charset=utf-8', body: '{"batches":3}' });
    assert.deepEqual(real.asked, ['http://l2:9000/v2/status']);
    assert.equal((await real.ask('/l2/v2/private')).status, 404);
    assert.equal((await real.ask('/l1', { method: 'POST', body: '{}' })).status, 404);

    const practice = await site({ version: 2, chainId: 31337, l2Url: 'http://l2:9000', address: `0x${'11'.repeat(20)}`, l1Rpc: 'http://l1:8545' });
    const other = await practice.ask('/l1', { method: 'POST', body: '{"id":1,"method":"eth_sendRawTransaction","params":[]}' });
    assert.equal(other.status, 403);
    assert.match(other.body, /only reads of the voting contract/);
  });
});
