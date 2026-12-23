// NOT FOR PROFIT — civic public good, not a commercial product.
// A whole civic vote through the pages: two guardians and five voters in Chrome, with the real
// site, L2 operator and contract. The guardians make the key and open the sum in their browsers.
// Requires Chrome and Foundry.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { createApp } from '../src/server.mjs';
import { launchChrome, personIn } from './browser-person.mjs';

let anvilHelpers = null;
try {
  anvilHelpers = await import('../../../l2/rollup/test/helpers/anvil.mjs');
} catch {
  /* the L2 workspace is not here */
}
const skip = anvilHelpers?.foundryAvailable() ? false : 'Foundry not installed';

let tmp;
let anvil;
let operator;
let operatorApi;
let created;
let server;
let base;
let browser;
const clock = { ahead: 0 };
const officer = {};

async function api(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...officer },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${url}: ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** Moves the time for the chain, the site and the browsers alike. */
async function later(seconds) {
  clock.ahead += seconds;
  await anvil.warp(seconds);
}

before(async () => {
  if (skip) return;
  const { createL1 } = await import('../../../l2/rollup/l1.mjs');
  const { Operator } = await import('../../../l2/rollup/operator.mjs');
  const { createApi } = await import('../../../l2/rollup/server.mjs');
  tmp = await mkdtemp(path.join(os.tmpdir(), 'zkv-civic-browser-'));
  anvil = await anvilHelpers.startAnvil();
  const deployment = anvilHelpers.deployLocal(anvil.rpcUrl, { operator: anvilHelpers.OPERATOR_ADDRESS, clerk: anvilHelpers.CLERK_ADDRESS });
  const l1 = createL1({ rpcUrl: anvil.rpcUrl, chainId: 31337, rollup: deployment.rollup, privateKey: anvilHelpers.OPERATOR_KEY });
  operator = await new Operator({ l1, chainId: 31337, allowMockProofs: true }).init();
  operatorApi = createApi(operator, { ballotToken: 'node-token' });
  await new Promise((r) => operatorApi.listen(0, '127.0.0.1', r));
  created = await createApp({
    dataDir: tmp,
    allowDevLogin: true,
    adminHandle: 'admin',
    quiet: true,
    port: 0,
    allowMockProofs: false,
    useMockVerifier: false,
    nowFn: () => Math.floor(Date.now() / 1000) + clock.ahead,
    rollup: {
      l1Rpc: anvil.rpcUrl,
      chainId: 31337,
      address: deployment.rollup,
      privateKey: anvilHelpers.CLERK_KEY,
      jurisdictionId: deployment.jurisdictionId,
      l2Url: `http://127.0.0.1:${operatorApi.address().port}`,
      l2Token: 'node-token',
      authToken: '',
    },
  });
  server = await new Promise((resolve, reject) => {
    const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  base = `http://localhost:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: 'admin' }) });
  officer.cookie = res.headers.getSetCookie()[0].split(';')[0];
  browser = await launchChrome();
});

after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  operatorApi?.close();
  anvil?.stop();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('guardians and voters hold a civic vote with nothing but a browser', { skip, timeout: 300_000 }, async () => {
  const now = await anvil.now();
  const { id } = await api('POST', '/api/elections', {
    title: 'Mayor of Elmwood',
    electionType: 'vote',
    startTime: now + 2 * 3600,
    cutoffTime: now + 3 * 3600,
    treeDepth: 16,
    questions: [{ type: 'SINGLE_CHOICE', prompt: 'Who shall be mayor?', options: [{ id: 'a', label: 'Ada Lind' }, { id: 'b', label: 'Bo Reyes' }, { id: 'c', label: 'Cam Ito' }] }],
  });
  const rollup = `/api/elections/${id}/rollup`;
  await api('POST', `${rollup}/prepare`, { threshold: 2, minBallots: 5 });

  const passphrase = 'correct horse battery';
  const guardians = [];
  for (const label of ['League', 'Court']) {
    const { invitePath } = await api('POST', `${rollup}/guardians`, { label, email: `${label.toLowerCase()}@example.org` });
    const guardian = await personIn(browser, base, clock);
    guardians.push(guardian);
    await guardian.register(label.toLowerCase());
    await guardian.go(invitePath);
    await guardian.reads('Invite accepted.');
    await guardian.page.type('input[name=pass]', passphrase);
    await guardian.page.type('input[name=pass2]', passphrase);
    await guardian.click('#main button', 'Make my key');
    await guardian.reads('Your key is registered for your seat.');
  }
  await api('POST', `${rollup}/publish`, {});

  const unlock = async (guardian) => {
    await guardian.go(`/guardian/${id}`);
    await guardian.page.type('input[name=pass]', passphrase);
    await guardian.click('#main button', 'Unlock');
  };
  for (const guardian of guardians) {
    await unlock(guardian);
    await guardian.click('#main button', 'Take part in the key ceremony');
    await guardian.page.waitForFunction(() => /1 of 2 have taken part|Your turn: check the shares/.test(document.querySelector('#main').innerText), { timeout: 20_000 });
  }
  for (const guardian of guardians) {
    await unlock(guardian);
    await guardian.click('#main button', 'Check my shares');
    await guardian.reads('You are done for now.');
  }

  const ballots = [['ana', 'Ada Lind'], ['ben', 'Bo Reyes'], ['chi', 'Ada Lind'], ['dev', 'Cam Ito'], ['eva', 'Ada Lind']];
  const voters = [];
  for (const [name] of ballots) {
    const voter = await personIn(browser, base, clock);
    await voter.join(name, id);
    voters.push(voter);
  }
  const { requests } = await api('GET', `/api/elections/${id}/registration-requests`);
  for (const request of requests) await api('POST', `/api/elections/${id}/registration-requests/${request.id}/approve`, {});

  // The quiet hour in which guardians could complain; then the key is fixed and the roll goes to L1.
  await later(3601);
  const { l1 } = await api('POST', `${rollup}/finalize-key`, {});
  assert.equal(l1.status, 'scheduled');
  await created.rollup.tick();
  await operator.tick();
  assert.equal(operator.state.publicView(l1.electionId).rollSize, 5);

  await later(3601);
  await created.rollup.tick();
  await operator.tick();
  for (const [i, [, option]] of ballots.entries()) {
    const receipt = await voters[i].vote(id, [option]);
    assert.doesNotMatch(receipt, /Ada Lind|Bo Reyes|Cam Ito/, 'the receipt does not say how they voted');
  }
  await operator.tick();
  assert.equal(operator.state.election(l1.electionId).ballotCount, 5);
  assert.equal(operator.state.publicView(l1.electionId).ballotCount, null, 'nobody is told how many voted while they still can');

  await later(3601);
  await created.rollup.tick();
  await operator.tick();
  for (const guardian of guardians) {
    await unlock(guardian);
    await guardian.click('#main button', 'Open my part of the count');
    await guardian.reads('Your part is posted.');
  }
  await created.rollup.tick();

  const visitor = voters[0];
  await visitor.go(`/elections/${id}/results`);
  // Headlines are shown in capitals.
  await visitor.reads('ADA LIND WINS');
  await visitor.reads('Checked by Ethereum');
  const { result } = await api('GET', rollup);
  assert.deepEqual(result.counts, ['3', '1', '1']);
  for (const person of [...guardians, ...voters]) assert.deepEqual(person.problems, []);
});
