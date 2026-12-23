// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Civic votes: proofs: machines are added and removed in the browser, and reach the L2 operator through
// the site. The operator's end is tested in l2/rollup/test/v2-machines.test.mjs.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import express from 'express';

import { lineFor, machineState } from '../public/site-proofs.js';
import { operatorDoor } from '../src/routes/l2.mjs';
import { createApp } from '../src/server.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');

describe('Site admin > Civic votes: proofs', () => {
  let dir;
  let server;
  let l2;
  let base;
  let live = null;
  const seen = [];
  const job = JSON.stringify({ Step: Array.from({ length: 5_000 }, (_, i) => i * 7919) });

  const api = async (as, method, url, body) => {
    const headers = { cookie: as.cookie, 'content-type': 'application/json', 'x-csrf-token': as.csrf };
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  async function login(handle, role) {
    const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle, role }) });
    const cookie = res.headers.getSetCookie()[0].split(';')[0];
    const me = await (await fetch(`${base}/api/site-admin/me`, { headers: { cookie } })).json();
    return { cookie, csrf: me.csrfToken };
  }

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-proofs-'));
    l2 = createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization || null, cookie: req.headers.cookie || null });
      req.resume();
      if (req.url === '/v2/work/next?line=b') return res.writeHead(200).end(job);
      if (req.url.startsWith('/v2/work/next')) return res.writeHead(204).end();
      res.writeHead(live ? 200 : 503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(live || { error: 'standby' }));
    });
    await new Promise((r) => l2.listen(0, '127.0.0.1', r));
    const created = await createApp({
      dataPath: path.join(dir, 'db.json'),
      installDir: path.join(dir, 'install'),
      allowDevLogin: true,
      seed: false,
      quiet: true,
      commit: 'abcdef1234567',
      rollup: { version: 2, l2Url: `http://127.0.0.1:${l2.address().port}`, chainId: 31337, address: `0x${'11'.repeat(20)}`, l1Rpc: 'http://127.0.0.1:1' },
    });
    server = await new Promise((r) => {
      const s = created.app.listen(0, '127.0.0.1', () => r(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    server?.closeAllConnections();
    server?.close();
    l2?.close();
    await rm(dir, { recursive: true, force: true });
  });

  test('the owner adds a machine, sees it, and removes it', async () => {
    const owner = await login('owner', 'platform_super_admin');
    const first = await api(owner, 'GET', '/api/site-admin/proofs');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.deepEqual([first.json.here, first.json.machines, first.json.answers], [true, [], false]);
    assert.ok(first.json.server.processors >= 1);

    const made = await api(owner, 'POST', '/api/site-admin/proofs/machines', { name: '  Box in\n the cellar ' });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.equal(made.json.machine.name, 'Box in the cellar');
    const { code } = made.json;
    assert.match(code, /^[A-Za-z0-9_-]{32}$/);
    // The operator finds the hash. The code itself is nowhere.
    const saved = install.readProvers(path.join(dir, 'install'));
    assert.equal(saved.machines[0].hash, createHash('sha256').update(code).digest('hex'));
    const list = await api(owner, 'GET', '/api/site-admin/proofs');
    for (const secret of [code, saved.machines[0].hash]) assert.equal(JSON.stringify(list.json).includes(secret), false);
    assert.equal(
      lineFor({ site: 'https://vote.example.org', code, sourceUrl: 'https://git.example.org/votes' }),
      `git clone https://git.example.org/votes zk-voting-prover && cd zk-voting-prover/voting_node && ./prover.sh https://vote.example.org ${code}`,
    );
    // prover.sh takes the state of the source that the site says it has.
    const version = await (await fetch(`${base}/api/version`)).text();
    assert.match(version, /"commit":"abcdef1234567"/);

    live = { proofs: true, waiting: 2, machines: [{ id: made.json.machine.id, state: 'working', processors: 8, memoryGb: 32, jobs: 3, failed: 0, seconds: 9.1 }] };
    const now = (await api(owner, 'GET', '/api/site-admin/proofs')).json;
    assert.equal(now.waiting, 2);
    assert.equal(machineState(now.machines[0]), 'Making a proof');
    assert.equal(now.machines[0].name, 'Box in the cellar');

    assert.equal((await api(owner, 'POST', '/api/site-admin/proofs/machines', { name: 'box in the cellar' })).status, 409);
    assert.equal((await api(owner, 'POST', '/api/site-admin/proofs/machines', { name: ' ' })).status, 400);
    const gone = await api(owner, 'DELETE', `/api/site-admin/proofs/machines/${made.json.machine.id}`);
    assert.deepEqual(gone.json.machines, []);
    assert.equal((await api(owner, 'DELETE', '/api/site-admin/proofs/machines/zzz')).status, 404);
  });

  test('this server can leave the proofs to others; the operator notices', async () => {
    const owner = await login('owner', 'platform_super_admin');
    const stamp = install.votingConfigStamp(path.join(dir, 'install'));
    assert.equal((await api(owner, 'PUT', '/api/site-admin/proofs', { here: false })).json.here, false);
    assert.notEqual(install.votingConfigStamp(path.join(dir, 'install')), stamp);
    // Adding a machine is no reason to start anew.
    const without = install.votingConfigStamp(path.join(dir, 'install'));
    await api(owner, 'POST', '/api/site-admin/proofs/machines', { name: 'second' });
    assert.equal(install.votingConfigStamp(path.join(dir, 'install')), without);
    assert.equal((await api(owner, 'PUT', '/api/site-admin/proofs', { here: true })).json.here, true);
    assert.equal(install.votingConfigStamp(path.join(dir, 'install')), stamp);
  });

  test('nobody else changes it, and without the token of the page nothing happens', async () => {
    const admin = await login('helper', 'platform_admin');
    assert.equal((await api(admin, 'POST', '/api/site-admin/proofs/machines', { name: 'mine' })).status, 403);
    const owner = await login('owner', 'platform_super_admin');
    assert.equal((await api({ ...owner, csrf: 'x' }, 'POST', '/api/site-admin/proofs/machines', { name: 'mine' })).status, 403);
    assert.equal((await fetch(`${base}/api/site-admin/proofs`)).status, 401);
    const voter = await login('somebody');
    assert.equal((await api(voter, 'GET', '/api/site-admin/proofs')).status, 403);
  });

  test('from outside, only what a machine asks gets through, with its code and without cookies', async () => {
    const app = express().use('/l2', operatorDoor({ l2Url: `http://127.0.0.1:${l2.address().port}` }));
    const door = await new Promise((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    const at = `http://127.0.0.1:${door.address().port}/l2/v2/work`;
    seen.length = 0;
    const code = 'x'.repeat(32);
    assert.equal((await fetch(`${at}/next?line=a&more=1`, { method: 'POST', headers: { authorization: `Bearer ${code}`, cookie: 'zkv=1' } })).status, 204);
    assert.deepEqual(seen, [{ method: 'POST', url: '/v2/work/next?line=a', authorization: `Bearer ${code}`, cookie: null }]);
    const big = await fetch(`${at}/next?line=b`, { method: 'POST', headers: { authorization: `Bearer ${code}` } });
    assert.equal(big.headers.get('content-encoding'), 'gzip');
    assert.equal(await big.text(), job);
    seen.pop();
    assert.equal((await fetch(`${at}/next?line=a`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(at)).status, 404, 'who works for this site is not for everybody');
    assert.equal((await fetch(`${at}/other`, { method: 'POST', headers: { authorization: `Bearer ${code}` } })).status, 404);
    assert.equal(seen.length, 1);
    door.close();
  });
});
