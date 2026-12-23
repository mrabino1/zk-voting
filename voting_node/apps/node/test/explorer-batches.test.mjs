// NOT FOR PROFIT — civic public good, not a commercial product.
// The explorer's page of batches says what is on Ethereum, contract by contract: it promises nothing
// that ZkVotingRollupV2 does not have, and it says so when nobody checks a proof.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import vm from 'node:vm';

import express from 'express';

import { errorHandler } from '../src/http.mjs';
import { explorerRouter } from '../src/routes/explorer.mjs';

const tx = (n) => `0x${String(n).repeat(64)}`;
const V2 = {
  rollupVersion: 2, chainId: 11155111, rollup: `0x${'ab'.repeat(20)}`, l2Id: 7, operator: `0x${'cd'.repeat(20)}`, sealKey: '0x04',
  committed: 3, finalized: 2, overdue: false, l1Time: 1_798_000_000, prover: 'running', trustedSettlement: false,
  troubles: { prove: 'the prover has no memory left' }, funds: 'whatever comes next',
};
const V2_BATCHES = [
  { number: 3, time: 1_797_999_000, requests: 0, ballots: 12, commit: tx(3) },
  { number: 2, time: 1_797_998_000, requests: 4, ballots: 40, commit: tx(2), proof: [tx(5), tx(6)], final: tx(7) },
  { number: 1, time: 1_797_997_000, requests: 1, commit: tx(1), final: tx(7) },
];
const V1 = { chainId: 31337, rollup: `0x${'12'.repeat(20)}`, lastBatch: 1, stateRoot: tx(9), desertMode: true, pendingBallots: 17 };
const V1_BATCHES = [{ batchNumber: 1, stateRoot: tx(9), ops: { submitBallot: 5 }, txs: { commit: tx(1), execute: tx(2) }, executed: true }];

const l2 = {};
const votes = [];
const operator = (said) => ({
  async l2Status() {
    if (said().silent) throw new Error('the L2 operator is unreachable');
    return said().status;
  },
  l2Batches: async () => ({ batches: said().batches }),
});
let server;
let api;

before(async () => {
  const app = express();
  app.use('/api/explorer', explorerRouter({
    explorer: { chain: {} }, config: {}, store: { listElections: () => votes },
    rollup: {
      enabled: true,
      get version() {
        return l2.version;
      },
      client: operator(() => l2),
      first: { enabled: true, client: operator(() => ({ status: V1, batches: V1_BATCHES })) },
    },
  }));
  app.use(errorHandler);
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const answer = async () => (await fetch(`${api}/api/explorer/rollup`)).json();

/** The page's own script on `#/rollup`, against this API. Returns what it puts on the page, without tags. */
async function page() {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, innerHTML: '', textContent: '', value: '', className: '', addEventListener() {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} } });
    return nodes.get(id);
  };
  const window = { addEventListener() {} };
  vm.runInNewContext(await readFile(new URL('../public/explorer.js', import.meta.url), 'utf8'), {
    window, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, console, URLSearchParams,
    document: { getElementById: node, addEventListener() {} },
    location: { hash: '#/rollup', search: '' }, history: { replaceState() {} }, navigator: {},
    fetch: async (url) => (String(url).startsWith('/api/explorer/rollup') ? fetch(api + url) : new Response('{}')),
  }, { filename: path.basename('explorer.js') });
  for (let i = 0; i < 100 && !node('view').innerHTML; i += 1) await new Promise((r) => setTimeout(r, 20));
  const html = node('view').innerHTML;
  assert.ok(html, 'the page was drawn');
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

describe('batches on ZkVotingRollupV2', () => {
  before(() => Object.assign(l2, { silent: false, version: 2, status: V2, batches: V2_BATCHES }));
  after(() => votes.splice(0));

  test('the API tells what is public, and nothing that only the back office should know', async () => {
    const { status, batches, rollupVersion } = await answer();
    assert.equal(rollupVersion, 2);
    assert.equal(status.lastBatch, 3);
    assert.equal(status.trustedSettlement, false);
    assert.deepEqual(Object.keys(status).filter((k) => ['troubles', 'funds', 'pendingBallots'].includes(k)), []);
    assert.deepEqual(batches[1], {
      batchNumber: 2, time: 1_797_998_000, ops: { requests: 4, ballots: 40 }, txs: { commit: tx(2), proof: [tx(5), tx(6)], execute: tx(7) }, executed: true,
    });
    assert.equal(batches[2].ops.ballots, null, 'not known is not zero');
  });

  test('the page describes what a batch has, and promises nothing else', async () => {
    const { html, text } = await page();
    assert.match(text, /ZkVotingRollupV2 .* L2 number 7 · last batch 3 · final up to 2/);
    assert.match(text, /No ballot is in it, not even an encrypted one, and no name/);
    assert.match(text, /final only when the contract has checked a proof/);
    assert.doesNotMatch(text, /state root|commitments|desert|No proof is checked/i, 'words of the first contract');
    assert.match(text, /40 4 .*waits for its proof|waits for its proof.*40 4/);
    for (const hash of [tx(2), tx(5), tx(6), tx(7)]) assert.ok(html.includes(hash), hash);
    assert.doesNotMatch(html, /<td[^>]*>\s*<\/td>/, 'no empty column');
  });

  test('it says so when the contract believes the site without a proof', async () => {
    l2.status = { ...V2, trustedSettlement: true, overdue: true };
    const { text } = await page();
    assert.match(text, /No proof is checked here\. The contract on this network believes this site's operator\./);
    assert.match(text, /Ethereum does not check that the count is right/);
    assert.doesNotMatch(text, /has checked a proof|waits for its proof/);
    assert.match(text, /waited on Ethereum for longer than allowed/);
    l2.status = V2;
  });

  test('while the operator is silent the page says that, and claims nothing about proofs', async () => {
    l2.silent = true;
    const { text } = await page();
    assert.match(text, /ZkVotingRollupV2/);
    assert.match(text, /the L2 operator is unreachable/);
    assert.doesNotMatch(text, /No batches yet|proof is checked|checked a proof/);
    l2.silent = false;
  });

  test('a site that still has votes on the first contract shows both, each in its own words', async () => {
    votes.push({ id: 'draft' }, { id: 'new', rollup: { version: 2, electionId: 8 } });
    assert.equal((await answer()).first, null, 'only new votes here');
    votes.push({ id: 'old', rollup: { electionId: 4 } });
    const { first } = await answer();
    assert.equal(first.status.lastBatch, 1);
    assert.equal('pendingBallots' in first.status, false);
    const { text } = await page();
    const [second, old] = text.split('On the first contract: votes from before December 2026');
    assert.match(second, /ZkVotingRollupV2/);
    assert.doesNotMatch(second, /State root/);
    assert.match(old, /ZkVotingRollup 0x12.*State root/);
  });
});

test('the first contract keeps its own words', async () => {
  Object.assign(l2, { version: 1, status: V1, batches: V1_BATCHES });
  const { rollupVersion, status } = await answer();
  assert.equal(rollupVersion, 1);
  assert.equal('pendingBallots' in status, false);
  const { html, text } = await page();
  assert.match(text, /ZkVotingRollup 0x12.* DESERT MODE/);
  assert.match(text, /^\s*Rollup batches .*State root/);
  assert.match(text, /submitBallot 5/);
  assert.ok(html.includes(tx(9)));
  assert.doesNotMatch(text, /ZkVotingRollupV2|No proof is checked/);
});
