// NOT FOR PROFIT — civic public good, not a commercial product.
// An election on ZkVotingRollupV2 from the guardians' keys to the result, with the tools that
// people use: the desk, the voters' booth, a relay. The verifiers on L1 are mocks here;
// v2-real-prover.test.mjs has the real ones. Everything else is real, voters' proofs too.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { openBooth } from '../../../packages/ballot/booth.js';
import { nodeBallotMaker } from '../../../packages/ballot/node.js';
import { createRelay } from '../../relay/relay.mjs';
import { skipV2 as skip, startWorld, until } from './helpers/v2.mjs';

let world;
let maker;
before(async () => {
  if (skip) return;
  world = await startWorld();
  maker = nodeBallotMaker();
});
after(async () => {
  maker?.close();
  await world?.close();
});

test('an election from the keys to the result', { skip, timeout: 300_000 }, async () => {
  const a = await world.operator();
  const e = await (await world.election(a, { voters: 6 })).create();
  const booth = (more = {}) =>
    openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: a.url, election: e.id, maker, ...more });
  await a.op.tick();
  const at = await booth();
  assert.equal(at.manifest.title, 'Test');

  // Before the start nobody can vote.
  await assert.rejects(at.vote({ secret: e.people[0].secret, choices: [1, 0] }), /has not started/);
  await world.anvil.warp(3700);
  await a.op.follow();

  // Straight to the operator, and through a relay.
  const first = await at.vote({ secret: e.people[0].secret, choices: [1, 0] });
  const relay = createRelay({ target: a.url, holdSeconds: 1 });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  // Such a voter's device talks to the relay and to L1, never to the operator.
  const sealed = await booth({ operator: undefined, relay: `http://127.0.0.1:${relay.server.address().port}/` });
  for (const [i, choices] of [[1, 0], [2, 0], [1, 1], [0, 1]].entries()) await sealed.vote({ secret: e.people[i + 1].secret, choices });
  // One person, one vote; and nobody votes who is not on the roll.
  await assert.rejects((await booth()).vote({ secret: e.people[0].secret, choices: [2, 1] }), /has voted/);
  await assert.rejects((await booth()).vote({ secret: world.client.call('newVoter').secret, choices: [0, 0] }), /not on the roll/);
  await relay.close();

  assert.equal(await at.counted(first.nullifier), false);
  await a.op.tick();
  await a.op.tick();
  assert.equal(await at.counted(first.nullifier), true);
  assert.equal((await a.op.voted(e.id)).length, 8 * 5);

  // Guardians cannot open anything before the end is on L1.
  await assert.rejects(e.guardian(0, 'open', e.dir), /not over/);
  await world.anvil.warp(3600);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'closing' && a.op.l2.finalized >= 3), { what: 'the end' });
  await e.guardian(2, 'open', e.dir);
  await a.op.tick();
  assert.equal(a.op.elections.get(e.id).status, 'closing', 'one guardian alone opens nothing');
  await e.guardian(0, 'open', e.dir);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'counted'), { what: 'the result' });
  assert.deepEqual(a.op.elections.get(e.id).result.totals, [1, 3, 1, 3, 2]);
  assert.equal(a.op.elections.get(e.id).result.ballots, 5);
  await e.clerk('result', e.dir);
  assert.match(e.said.join('\n'), /counted, 5 ballots[\s\S]*1 {2}Option 1\n {4}3 {2}Option 2\n {4}1 {2}Option 3/);
  // No ballot is left on the operator's disk.
  await a.op.follow();
  const { readdirSync } = await import('node:fs');
  const kept = readdirSync(path.join(world.home, 'operator'), { recursive: true }).map((f) => path.join(world.home, 'operator', f));
  const folders = kept.filter((f) => f.endsWith(path.join('prover', 'ballots')));
  assert.equal(folders.length, 1, 'the prover of this L2 has one folder for ballots');
  assert.deepEqual(readdirSync(folders[0]), []);
  assert.deepEqual(a.op.status().troubles, {});
});

function chrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim();
    } catch {
      /* the next one */
    }
  }
  return null;
}
const noChrome = skip || (chrome() ? false : 'Chrome not installed (or set CHROME_PATH)');

test('a voter in a browser, on a page with a strict policy', { skip: noChrome, timeout: 300_000 }, async () => {
  const { default: puppeteer } = await import('puppeteer-core');
  const a = await world.operator({ name: 'second' });
  const e = await (await world.election(a, { voters: 3 })).create();
  await a.op.tick();
  await world.anvil.warp(3700);
  await a.op.follow();

  // Any site can have such a page. This one allows itself nothing that it does not need.
  const here = fileURLToPath(new URL('../../../packages/ballot/', import.meta.url));
  const type = { js: 'text/javascript', wasm: 'application/wasm', html: 'text/html' };
  const asked = [];
  const site = createServer((req, res) => {
    asked.push(req.url);
    const file = path.join(here, path.basename(req.url));
    const body = req.url === '/' ? '<!doctype html><meta charset="utf-8"><title>Vote</title>' : existsSync(file) ? readFileSync(file) : null;
    if (body == null) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': type[req.url.split('.').pop()] || type.html,
      'content-security-policy': `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' ${a.url} ${world.anvil.rpcUrl}`,
    });
    return res.end(body);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const browser = await puppeteer.launch({ executablePath: chrome(), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    const complaints = [];
    page.on('pageerror', (err) => complaints.push(String(err)));
    page.on('console', (m) => m.type() === 'error' && complaints.push(m.text()));
    const own = `http://127.0.0.1:${site.address().port}/`;
    await page.goto(own);
    const out = await page.evaluate(
      async (own, what, secret) => {
        const { openBooth } = await import(`${own}booth.js`);
        const { createBallotMaker } = await import(`${own}ballot.js`);
        const progress = [];
        const started = performance.now();
        const booth = await openBooth({ ...what, maker: createBallotMaker({ onProgress: (p) => progress.push(p) }) });
        await booth.ready;
        const ready = performance.now();
        const vote = await booth.vote({ secret, choices: [2, 1] });
        return { title: booth.manifest.title, vote, progress, build: ready - started, make: performance.now() - ready, isolated: globalThis.crossOriginIsolated };
      },
      own,
      { place: world.place, rpc: world.anvil.rpcUrl, operator: a.url, election: e.id },
      e.people[1].secret,
    );
    console.log(`in the browser: ready after ${(out.build / 1000).toFixed(1)} s, a ballot in ${(out.make / 1000).toFixed(1)} s`);
    assert.equal(out.title, 'Test');
    assert.equal(out.isolated, false, 'no special headers are needed');
    assert.equal(out.progress.at(-1), 1);
    assert.deepEqual(complaints, []);
    assert.ok(asked.every((u) => !u.includes(e.people[1].secret.slice(2, 20))));
    await a.op.tick();
    await a.op.tick();
    assert.equal(Buffer.from(await a.op.voted(e.id)).toString('hex'), out.vote.nullifier.slice(2));
  } finally {
    await browser.close();
    site.close();
  }
});
