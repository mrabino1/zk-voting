// NOT FOR PROFIT — civic public good, not a commercial product.
// Machines that make proofs for a site: both ends of the link (v2/machines.mjs and
// prover/box/box.mjs), with a prover service that only hands out numbers. The queue behind it is
// tested in prover/tests/pool.rs, and one real batch in v2-real-prover.test.mjs.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';

import { workFor } from '../../../prover/box/box.mjs';
import { handleV2 } from '../v2/api.mjs';
import { createMachines, hashOf } from '../v2/machines.mjs';

const TOKEN = 'a-code-that-somebody-has-pasted';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, what) {
  for (let i = 0; i < 400; i += 1) {
    if (await f()) return;
    await sleep(10);
  }
  throw new Error(`waited too long for ${what}`);
}

describe('machines that make proofs', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'zkv-machines-'));
  const open = [];
  let site;
  let known;
  let service;
  let machines;

  after(() => {
    for (const close of open) close();
    rmSync(home, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const close of open.splice(0)) close();
    // Jobs go to whoever is free, like in the prover's queue; one of a broken line goes back.
    const s = { jobs: [], answers: [], free: [], lines: 0 };
    s.give = () => {
      while (s.jobs.length && s.free.length) {
        const conn = s.free.shift();
        conn.job = s.jobs.shift();
        conn.write(`${JSON.stringify({ Step: conn.job })}\n`);
      }
    };
    service = s;
    const socket = path.join(home, `${Math.random().toString(36).slice(2, 8)}.sock`);
    const inner = net.createServer((conn) => {
      s.lines += 1;
      s.free.push(conn);
      let text = '';
      conn.on('data', (d) => {
        text += d;
        if (!text.includes('\n')) return;
        s.answers.push([conn.job, JSON.parse(text)]);
        text = '';
        conn.job = undefined;
        s.free.push(conn);
        s.give();
      });
      conn.on('error', () => {});
      conn.on('close', () => {
        s.lines -= 1;
        s.free = s.free.filter((c) => c !== conn);
        if (conn.job !== undefined) s.jobs.unshift(conn.job);
        s.give();
      });
      s.give();
    });
    await new Promise((r) => inner.listen(socket, r));
    known = [{ id: 'one', name: 'the box in the cellar', hash: hashOf(TOKEN) }];
    machines = createMachines({ socket, known: () => known, version: 'v7', waitMs: 80, goneMs: 300 });
    const outer = createServer((req, res) => {
      req.url = req.url.replace(/^\/l2/, '');
      return handleV2({ machines, proofs: true }, req, res);
    });
    await new Promise((r) => outer.listen(0, '127.0.0.1', r));
    site = `http://127.0.0.1:${outer.address().port}`;
    open.push(() => machines.stop(), () => inner.close(), () => outer.closeAllConnections(), () => outer.close());
  });

  const worker = (run) => ({ run });
  const box = (run, more = {}) => {
    const stop = new AbortController();
    open.push(() => stop.abort());
    const work = workFor({ site, token: TOKEN, version: 'v7', worker: worker(run), signal: stop.signal, pause: 20, ...more });
    work.catch(() => {});
    return { work, stop: () => stop.abort() };
  };
  const post = (what, body = '', token = TOKEN) =>
    fetch(`${site}/l2/v2/work/${what}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });

  test('a machine works through what there is, and takes a second job while it is at the first', async () => {
    let both = 0;
    let now = 0;
    box(async (job) => {
      now += 1;
      both = Math.max(both, now);
      await sleep(15);
      now -= 1;
      return JSON.stringify({ Ok: { L1: [JSON.parse(job).Step] } });
    });
    service.jobs.push(1, 2, 3, 4, 5);
    service.give();
    await until(() => service.answers.length === 5, 'five answers');
    assert.deepEqual(service.answers.map(([job, a]) => [job, a.Ok.L1[0]]).sort((a, b) => a[0] - b[0]), [1, 2, 3, 4, 5].map((n) => [n, n]));
    assert.equal(both, 2);
    const [row] = (await (await fetch(`${site}/l2/v2/work`)).json()).machines;
    assert.equal(row.state, 'waiting');
    assert.equal(row.jobs, 5);
    assert.ok(row.processors >= 1);
    assert.doesNotMatch(JSON.stringify(row), new RegExp(hashOf(TOKEN)));
  });

  test('without the code nothing is handed out, and nothing is read', async () => {
    service.jobs.push(1);
    for (const token of ['', 'another-code', hashOf(TOKEN)]) {
      assert.equal((await post('hello', '{}', token)).status, 401);
      assert.equal((await post('next?line=a', '', token)).status, 401);
      assert.equal((await post('done?line=a', '{"Ok":1}', token)).status, 401);
    }
    assert.equal(service.lines, 0);
    await assert.rejects(box(async () => '{}', { token: 'another-code' }).work, /does not know this machine/);
  });

  test('another version has other circuits: it hears what to do', async () => {
    const { work } = box(async () => '{}', { version: 'v6' });
    await assert.rejects(work, (err) => err.code === 'VERSION' && /run \.\/prover\.sh there again/.test(err.message));
    assert.equal((await post('next?line=a')).status, 409);
    assert.equal(machines.list()[0].state, 'other_version');
    assert.equal(service.lines, 0);
  });

  test('a machine that is switched off loses its job to the next one', async () => {
    assert.equal((await post('hello', JSON.stringify({ version: 'v7' }))).status, 200);
    service.jobs.push('left behind');
    service.give();
    const got = await post('next?line=a');
    assert.deepEqual(await got.json(), { Step: 'left behind' });
    assert.equal(machines.list()[0].state, 'working');
    // As long as it says that it is there, it keeps the job.
    for (let i = 0; i < 8; i += 1) {
      await sleep(60);
      assert.equal((await post('alive')).status, 200);
    }
    assert.equal(service.jobs.length, 0);
    await until(() => service.jobs.length === 1, 'the job to come back');
    assert.equal(machines.list()[0].state, 'away');
    assert.equal((await post('done?line=a', '{"Ok":1}')).status, 409, 'its answer comes too late');
    box(async () => '{"Ok":2}');
    await until(() => service.answers.length === 1, 'somebody else');
  });

  test('a machine that starts anew does not wait for its own lost job', async () => {
    await post('hello', JSON.stringify({ version: 'v7' }));
    service.jobs.push('first');
    service.give();
    assert.equal((await post('next?line=a')).status, 200);
    let again;
    await until(async () => (again = await post('next?line=a')).status === 200, 'the same job');
    assert.deepEqual(await again.json(), { Step: 'first' });
    assert.equal((await post('done?line=a', '{"Err":"no proof: it adds up wrongly"}')).status, 200);
    assert.equal(machines.list()[0].failed, 1);
    for (const nonsense of ['hello', '{"Ok":1}\n{"Ok":2}']) assert.notEqual((await post('done?line=a', nonsense)).status, 200);
    assert.equal((await post('next?line=c')).status, 400);
  });

  test('on a practice contract there is nothing to prove, and a machine may come all the same', async () => {
    const idle = createMachines({ socket: '', known: () => known, version: 'v7', waitMs: 20 });
    const req = { headers: { authorization: `Bearer ${TOKEN}` } };
    assert.equal((await idle.answer(req, 'hello', null, async () => '{"version":"v7"}')).ok, true);
    assert.equal(await idle.answer(req, 'next', 'a'), null);
    assert.equal(idle.list()[0].state, 'waiting');
    idle.stop();
  });

  test('a machine that is removed in Site admin is out at once', async () => {
    const { work } = box(async () => '{"Ok":1}');
    await until(() => service.lines === 2, 'its two lines');
    known = [];
    await assert.rejects(work, (err) => err.status === 401);
    await until(() => service.lines === 0, 'its lines to be closed');
    assert.deepEqual(machines.list(), []);
  });
});
