// NOT FOR PROFIT — civic public good, not a commercial product.
// The v2 operator when things do not go as planned: it is stopped, its prover dies, another
// operator is faster, a voter goes past it, a ballot comes in the last second, nobody opens a
// result, the operator is gone for days. And an operator that lies to voters. The verifiers
// on L1 are mocks; the prover service, the voters' devices and their proofs are real.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { openBooth } from '../../../packages/ballot/booth.js';
import { nodeBallotMaker } from '../../../packages/ballot/node.js';
import { seal, toHex, fromHex } from '../../../packages/ballot/seal.js';
import { DEV_KEY } from './helpers/anvil.mjs';
import { skipV2 as skip, startWorld, until } from './helpers/v2.mjs';

let world;
let maker;
let a;
let e;
let quiet;
before(async () => {
  if (skip) return;
  world = await startWorld();
  maker = nodeBallotMaker();
  a = await world.operator({ name: 'a' });
  e = await (await world.election(a, { voters: 5 })).create();
  // An election in which nobody votes.
  quiet = await (await world.election(a, { voters: 1 })).create();
  await world.anvil.warp(3700);
  await a.op.tick();
});
after(async () => {
  maker?.close();
  await world?.close();
});

const booth = (operator, more = {}) =>
  openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: operator.url ?? operator, election: e.id, maker, ...more });
const vote = async (operator, i, choices) => (await booth(operator)).vote({ secret: e.people[i].secret, choices });
const waiting = async (o) => (await o.op.prover.request('status')).waiting;
const final = async (o) => until(async () => (await o.op.tick(), o.op.l2.finalized === o.op.l2.committed), { what: 'final batches' });

test('a restart keeps the ballots that wait', { skip, timeout: 120_000 }, async () => {
  await vote(a, 0, [0, 0]);
  await a.stop();
  a = await world.operator({ name: 'a' });
  assert.equal(await waiting(a), 1);
  await final(a);
  assert.equal(await waiting(a), 0);
  assert.equal((await a.op.voted(e.id)).length, 8);
});

test('a prover that dies is reported, and boxes wait for it', { skip, timeout: 60_000 }, async () => {
  assert.equal((await fetch(`${a.url}/health`)).status, 200);
  process.kill(a.op.prover.pid, 'SIGKILL');
  await until(() => !a.op.prover.alive());
  const health = await fetch(`${a.url}/health`);
  assert.deepEqual([health.status, (await health.json()).reason], [503, 'prover_unavailable']);
  assert.ok(world.lines.includes('a: exit 4'), 'the container starts it again');
  const direct = await fetch(`${a.url}/v2/ballots`, { method: 'POST', body: new Uint8Array(1000) });
  assert.equal(direct.status, 503);
  const box = Buffer.from(await seal(a.op.sealKeys.publicKey, new Uint8Array(1000))).toString('base64');
  const res = await fetch(`${a.url}/v2/boxes`, { method: 'POST', body: JSON.stringify({ boxes: [box, 'AAAA'] }) });
  const { results } = await res.json();
  assert.deepEqual(results[0], { later: true });
  assert.match(results[1].error, /cannot be opened/);
  await a.stop().catch(() => {});
  a = await world.operator({ name: 'a' });
});

test('two operators of one L2 get out of each other’s way', { skip, timeout: 120_000 }, async () => {
  const b = await world.operator({ key: DEV_KEY, name: 'b' });
  assert.deepEqual((await b.op.prover.request('status')).state, (await a.op.prover.request('status')).state, 'b has it all from L1');
  // L1 has the hash of the questions only; whoever runs b brings them.
  await assert.rejects(booth(b), /does not have the questions/);
  assert.equal((await fetch(`${b.url}/v2/elections/${e.id}/manifest`, { method: 'PUT', body: e.manifest })).status, 200);
  await vote(a, 1, [1, 1]);
  await vote(b, 2, [2, 0]);
  // a has made a batch, but b's gets to L1 first.
  await a.op.seal();
  const mine = await a.op.prover.request('batch', { number: a.op.l2.committed + 1 });
  await final(b);
  assert.notEqual(BigInt(mine.commitment), (await a.l1.batch(mine.number)).claim);
  await final(a);
  assert.ok(world.lines.some((l) => l.includes('ours is undone')));
  await b.op.tick();
  for (const o of [a, b]) assert.equal((await o.op.voted(e.id)).length, 8 * 3, 'both ballots count, for both');
  await b.stop();
});

test('a voter can go past the operator', { skip, timeout: 60_000 }, async () => {
  const what = { ...world.place, election: e.id, secret: e.people[3].secret, choices: [1, 0], questionSizes: [3, 2] };
  const view = await a.op.view(e.id);
  const state = toHex(fromHex((await a.l1.batch(view.number)).state));
  const ballot = await maker.make({ ...what, jointKey: view.jointKey, state, evidence: view.evidence }, new Uint8Array(await a.op.roll(e.id)));
  // Anybody with a prover makes the proof for L1; anybody sends it.
  const f = await a.op.prover.request('force', ballot);
  const args = [world.place.l2Id, e.id, f.nullifier, f.roll, f.key, f.commitment, ballot.ballot];
  await assert.rejects(a.l1.send('forceBallot', args), /NotProven/);
  await a.l1.bring('forcedBallots', BigInt(f.claim), null);
  await a.l1.send('forceBallot', args);
  await assert.rejects(a.l1.send('forceBallot', args), /AlreadyUsed/);
  await final(a);
  assert.equal(await (await booth(a)).counted(f.nullifier), true);
  assert.equal((await a.op.voted(e.id)).length, 8 * 4);
});

test('an operator that lies to a voter gets no ballot', { skip, timeout: 60_000 }, async () => {
  let lie = {};
  const liar = createServer(async (req, res) => {
    const real = await fetch(`${a.url}${req.url}`, { method: req.method });
    const body = Buffer.from(await real.arrayBuffer());
    if (req.url.endsWith('/roll')) return res.end(lie.roll ? lie.roll(body) : body);
    if (req.url.endsWith(`/elections/${e.id}`)) return res.end(JSON.stringify({ ...JSON.parse(body), ...lie.view?.(JSON.parse(body)) }));
    return res.end(body);
  });
  const other = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const asked = Buffer.concat(chunks).toString();
    const headers = { 'content-type': 'application/json' };
    const answer = await (await fetch(world.anvil.rpcUrl, { method: 'POST', headers, body: asked })).text();
    const swap = (_, claim, first) => `0x${claim}${first === '0' ? '1' : '0'}`;
    res.end(asked.includes('0x47991fad') ? answer.replace(/0x([0-9a-f]{64})([0-9a-f])/, swap) : answer);
  });
  for (const server of [liar, other]) await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${liar.address().port}`;
  const attempt = async (what) => {
    lie = what;
    await (await booth(url)).vote({ secret: e.people[4].secret, choices: [0, 0] });
  };
  try {
    // A roll that nobody else has would say who votes with it.
    const short = (roll) => Buffer.concat(e.people.slice(3).map((p) => Buffer.from(p.entry.slice(2), 'hex'))).subarray(0, roll.length);
    await assert.rejects(attempt({ roll: short }), /roll is not the one on L1/);
    // A key of the operator's own would let it read the vote.
    const own = world.client.call('guardianNew').receiver;
    await assert.rejects(attempt({ view: () => ({ jointKey: own }) }), /key or the questions are not those on L1/);
    await assert.rejects(attempt({ view: (v) => ({ evidence: { ...v.evidence, roll: v.evidence.key } }) }), /not what L1 has/);
    // Questions with their options swapped would count votes for the wrong one.
    const swapped = (v) => ({ manifest: v.manifest.replace('Option 1', 'Option 0') });
    await assert.rejects(attempt({ view: swapped }), /not the questions that the guardians have signed/);
    // The state before the roll was there is on L1 as well.
    await assert.rejects(attempt({ view: () => ({ number: 0 }) }), /reverted|not final|the roll was changed|not what L1 has|no answer/i);
    // Two servers for L1 have to agree about the state (the second word of getBatch).
    lie = {};
    const second = `http://127.0.0.1:${other.address().port}`;
    await assert.rejects(booth(url, { rpc: [world.anvil.rpcUrl, second] }), /different things/);
    assert.ok(await booth(url, { rpc: [world.anvil.rpcUrl, 'http://127.0.0.1:1'] }), 'one that does not answer is left out');
  } finally {
    for (const server of [liar, other]) {
      server.closeAllConnections();
      server.close();
    }
  }
});

test('what comes in from outside is checked', { skip, timeout: 60_000 }, async () => {
  const send = async (method, path, body) => {
    const res = await fetch(`${a.url}${path}`, { method, body });
    return [res.status, (await res.json()).error];
  };
  assert.deepEqual(await send('GET', '/v1/status'), [404, 'this L2 is on a v2 rollup: its API is /v2']);
  assert.equal((await send('GET', '/v2/elections/99'))[0], 404);
  assert.equal((await send('POST', '/v2/ballots', new Uint8Array(200_000)))[0], 413);
  assert.match((await send('POST', '/v2/ballots', new Uint8Array(90_000)))[1], /not a ballot proof|one form/);
  assert.match((await send('POST', '/v2/ballots', new Uint8Array(5_000).fill(255)))[1], /./);
  assert.equal((await send('POST', '/v2/boxes', 'x'))[0], 400);
  assert.match((await send('PUT', `/v2/elections/${e.id}/manifest`, '{}'))[1], /other questions/);
  const altered = await a.op.view(e.id);
  const ceremony = { ceremony: `0x${'11'.repeat(32)}`, dealings: [] };
  assert.equal((await send('PUT', `/v2/elections/${e.id}/ceremony`, JSON.stringify(ceremony)))[0], 400);
  assert.deepEqual((await a.op.view(e.id)).keys, altered.keys);
  assert.match((await send('POST', `/v2/elections/${e.id}/shares`, '{"guardian":1}'))[1], /not closed/);
  const cors = await fetch(`${a.url}/v2/ballots`, { method: 'OPTIONS' });
  assert.equal(cors.headers.get('access-control-allow-origin'), '*');
});

test('a ballot of the last second counts, and the result needs its guardians', { skip, timeout: 120_000 }, async () => {
  // The device makes the ballot, then time runs out.
  const now = await world.anvil.now();
  await world.anvil.warp(e.end - now - 30);
  await a.op.follow();
  await vote(a, 4, [1, 1]);
  await world.anvil.warp(90);
  await a.op.follow();
  await assert.rejects(vote(a, 4, [1, 1]), /over/);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'closing'), { what: 'the end' });
  await final(a);
  await final(a);
  assert.equal((await a.op.voted(e.id)).length, 8 * 5);

  e.use(a);
  await e.guardian(1, 'open', e.dir);
  // A part that somebody altered, or made up, does not get in the way.
  const [good] = a.op.elections.get(e.id).shares;
  const others = [1, 2, 3].filter((i) => i !== good.guardian);
  for (const guardian of others) await assert.rejects(a.op.addShare(e.id, { ...good, guardian }), /another key/);
  a.op.elections.get(e.id).shares.length = 0;
  const z = good.z.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  await assert.rejects(a.op.addShare(e.id, { ...good, z }), /not proved/);
  await a.op.addShare(e.id, good);
  await e.guardian(2, 'open', e.dir);
  await until(async () => (await a.op.tick(), a.op.elections.get(e.id).status === 'counted'), { what: 'the result' });
  assert.deepEqual(a.op.elections.get(e.id).result.totals, [1, 3, 1, 3, 2]);
});

test('with too few ballots nothing is opened', { skip, timeout: 60_000 }, async () => {
  await until(async () => (await a.op.tick(), a.op.elections.get(quiet.id).status !== 'closing'), { what: 'the other election' });
  assert.equal(a.op.elections.get(quiet.id).status, 'withheld');
  assert.equal(a.op.elections.get(quiet.id).result.ballots, 0);
});

test('a server that is gone until too late after the end says how many ballots that has cost', { skip, timeout: 120_000 }, async () => {
  const v = await (await world.election(a, { voters: 5 })).create();
  await world.anvil.warp(3700);
  await final(a);
  const cast = async (i) => (await openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: a.url, election: v.id, maker })).vote({ secret: v.people[i].secret, choices: [0, 0] });
  await cast(0);
  await final(a);
  await cast(1);
  await cast(2);
  assert.equal((await a.op.view(v.id)).tooLate, 0);
  // Nothing happens here until sixteen minutes after the end; L1 takes ballots for fifteen.
  await world.anvil.warp(v.end - (await world.anvil.now()) + 16 * 60);
  await until(async () => (await a.op.tick(), a.op.elections.get(v.id).status === 'closing'), { what: 'the end' });
  await final(a);
  await final(a);
  const view = await a.op.view(v.id);
  assert.deepEqual([view.tooLate, view.evidence.ballots, view.evidence.status], [2, 1, 2]);
  await a.stop();
  a = await world.operator({ name: 'a' });
  assert.equal((await a.op.view(v.id)).tooLate, 2, 'also after a restart');
});

test('when the operator is gone, anybody can go on', { skip, timeout: 120_000 }, async () => {
  const next = await world.election(a, { voters: 1, startsIn: 5 * 86_400 });
  for (const step of ['join', 'deal', 'sign']) for (let i = 0; i < 3; i += 1) await next.guardian(i, step, next.dir);
  const before = a.op.l2.finalized;
  // Its last act: a batch without the proof.
  const other = await world.election(a, { voters: 1, startsIn: 5 * 86_400 });
  for (const step of ['join', 'deal', 'sign']) for (let i = 0; i < 3; i += 1) await other.guardian(i, step, other.dir);
  await other.clerk('create', other.dir);
  await a.op.follow();
  await a.op.seal();
  await a.op.commit();
  assert.equal((await a.l1.now()).committed, before + 1);
  await a.stop();
  await next.clerk('create', next.dir);
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  await world.anvil.rpc('anvil_setBalance', [address, '0x56bc75e2d63100000']);
  const helper = await world.operator({ key, name: 'helper' });
  await helper.op.tick();
  assert.equal((await helper.op.prover.request('status')).batches, before + 1, 'nothing is overdue: it only watches');
  assert.equal((await helper.l1.now()).finalized, before);
  await world.anvil.warp(3 * 86_400 + 60);
  await until(async () => (await helper.op.tick(), helper.op.l2.finalized === before + 1), { what: 'help' });
  assert.equal(helper.op.l2.overdue, false);
  assert.ok(world.lines.some((l) => l.includes('nobody has proved them')));
  // The operator comes back and goes on from there.
  a = await world.operator({ name: 'a' });
  assert.equal(a.op.l2.finalized, before + 1);
  assert.equal((await a.op.prover.request('status')).state, (await helper.op.prover.request('status')).state);
});

test('ballots wait for others, but never past the end; and the end waits for nobody', { skip, timeout: 120_000 }, async () => {
  await a.stop();
  const c = await world.operator({ name: 'a', more: { L2_BATCH_MAX_WAIT_SECONDS: '3600' } });
  const v = await (await world.election(c, { voters: 5, startsIn: 3000, lasts: 3 * 3600 })).create();
  const upTo = async (t) => world.anvil.warp(t - (await world.anvil.now()));
  const tick = async (n = 4) => {
    for (let i = 0; i < n; i += 1) await c.op.tick();
    return c.op.l2.committed;
  };
  const cast = async (i) => (await openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: c.url, election: v.id, maker })).vote({ secret: v.people[i].secret, choices: [0, 1] });
  // The election and its roll wait too, until voters' devices need them.
  await upTo(v.start - 40 * 60);
  const before = await tick();
  await upTo(v.start - 20 * 60);
  assert.equal(await tick(), before + 1, 'one batch for both');
  await upTo(v.start + 60);
  await tick();
  await cast(0);
  await cast(1);
  assert.equal(await tick(), before + 1, 'they wait for others');
  const said = await c.op.view(v.id);
  assert.equal(said.wait, 3600);
  assert.equal((await openBooth({ place: world.place, rpc: world.anvil.rpcUrl, operator: c.url, election: v.id, maker: null })).wait, 3600, 'and the voter hears for how long');
  // A quarter of an hour before the end all that is here goes to L1, and once only.
  await upTo(v.end - 14 * 60);
  assert.equal(await tick(), before + 2);
  await cast(2);
  assert.equal(await tick(), before + 2);
  assert.ok((await c.op.view(v.id)).wait <= 14 * 60, 'nobody waits past the end');
  // After the end: the last ballot, then the end itself, at once.
  await upTo(v.end + 30);
  await until(async () => (await tick(1), (await c.op.view(v.id)).evidence?.status === 2), { what: 'the end', tries: 60 });
  const done = await c.op.view(v.id);
  assert.deepEqual([done.evidence.ballots, done.tooLate, c.op.l2.committed], [3, 0, before + 4]);
  await c.stop();
});
