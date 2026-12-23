// NOT FOR PROFIT — civic public good, not a commercial product.
// The client that voters and guardians run (prover/client, as WebAssembly). What it makes is
// checked by the operator's prover in l2/rollup/test/v2-*.test.mjs.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import { INTEGRITY } from '../integrity.js';
import { clientBuilt, nodeBallotMaker, nodeClient } from '../node.js';

const skip = clientBuilt() ? false : 'client.wasm not built (npm run ballot:build)';
const CEREMONY = `0x${'11'.repeat(32)}`;

let c;
let maker;
before(async () => {
  if (!skip) c = await nodeClient();
});
after(() => maker?.close());

test('it can do nothing but compute and draw random numbers', { skip }, () => {
  const file = readFileSync(new URL('../client.wasm', import.meta.url));
  assert.equal(`sha256-${createHash('sha256').update(file).digest('base64')}`, INTEGRITY, 'the client of record');
  const m = new WebAssembly.Module(file);
  assert.deepEqual(WebAssembly.Module.imports(m), [{ module: 'device', name: 'random', kind: 'function' }]);
});

test('voters: a new secret every time, or always the same from a seed', { skip }, () => {
  const [a, b] = [c.call('newVoter'), c.call('newVoter')];
  assert.match(a.secret, /^0x[0-9a-f]{64}$/);
  assert.notEqual(a.secret, b.secret);
  assert.notEqual(a.entry, b.entry);
  const seed = `0x${'07'.repeat(32)}`;
  const from = (context, s = seed) => c.call('voterFromSeed', { seed: s, context });
  assert.deepEqual(from('city'), from('city'));
  // Fixed: another result would take people's place on the rolls from them.
  assert.equal(from('city').entry, '0x6fc06c8c57e23e6735804e2b98cdb7ce5c59c171afea72aa87886babaee943fe');
  assert.notEqual(from('city').entry, from('state').entry);
  assert.notEqual(from('city').entry, from('city', `0x${'08'.repeat(32)}`).entry);
  assert.throws(() => c.call('voterFromSeed', { seed: '0x00', context: '' }), /seed has not 32 bytes/);
});

test('guardians: every one checks what they got, and no k - 1 of them have the key', { skip }, () => {
  const g = [1, 2, 3].map(() => c.call('guardianNew'));
  const receivers = g.map((x) => x.receiver);
  const dealings = g.map((_, i) => c.call('guardianDeal', { ceremony: CEREMONY, from: i + 1, threshold: 2, receivers }));
  const all = (more = {}) => c.call('guardianKeys', { ceremony: CEREMONY, threshold: 2, dealings, ...more });
  const shares = g.map((x, i) => all({ me: i + 1, receive: x.receive }));
  assert.equal(new Set(shares.map((s) => s.keys.jointKey)).size, 1);
  assert.equal(new Set(shares.map((s) => s.digest)).size, 1);
  assert.equal(new Set(shares.map((s) => s.share)).size, 3);
  assert.equal(all().share, undefined);
  assert.throws(() => all({ me: 1, receive: g[1].receive }), /value that does not fit/);
  assert.throws(() => all({ ceremony: `0x${'12'.repeat(32)}` }), /does not prove/);
  const altered = structuredClone(dealings);
  altered[2].values[0].sealed = altered[2].values[0].sealed.replace(/..$/, (x) => (x === '00' ? '01' : '00'));
  assert.throws(() => all({ dealings: altered, me: 1, receive: g[0].receive }), /guardian 3 sent guardian 1/);
  assert.notEqual(all({ dealings: altered }).digest, shares[0].digest);
  assert.throws(() => all({ dealings: dealings.slice(0, 2) }), /wrong number/);
});

test('mistakes are told, and do not end the client', { skip }, () => {
  assert.throws(() => c.call('nothing'), /no function nothing/);
  assert.throws(() => c.call('hashHere'), /nothing to hash/);
  assert.throws(() => c.call('ballot', {}), /not built yet/);
  assert.throws(() => c.call('guardianOpen', {}), /evidence is missing/);
  assert.match(c.call('newVoter').entry, /^0x/);
});

test('the circuit is built by several workers', { skip, timeout: 120_000 }, async () => {
  let progress = 0;
  maker = nodeBallotMaker({ helpers: 2, onProgress: (p) => (progress = p) });
  await maker.ready;
  assert.ok(progress > 0);
  await assert.rejects(maker.make({}, new Uint8Array(32)), /evidence is missing/);
  assert.match((await maker.call('newVoter')).entry, /^0x/);
});
