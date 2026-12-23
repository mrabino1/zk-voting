// NOT FOR PROFIT — civic public good, not a commercial product.
// A civic vote on ZkVotingRollupV2 with nothing but browsers: guardians without a wallet, voters
// whose own devices make their ballots and the proofs. One voter's passkey gives pages no secret
// bytes, as on many computers. Real chain, contract, operator and prover. Requires Chrome.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { launchChrome, personIn } from './browser-person.mjs';
import { skipCivic as skip, startCivicWorld, until } from './civic-world.mjs';
import { nodeBallotMaker, nodeClient } from '../../../packages/ballot/node.js';
import { openBooth } from '../../../packages/ballot/booth.js';

let world;
let browser;
let admin;
before(async () => {
  if (skip) return;
  world = await startCivicWorld();
  browser = await launchChrome();
  admin = await world.person('admin');
});
after(async () => {
  await browser?.close();
  await world?.close();
});

test('guardians and voters hold a vote with nothing but their browsers', { skip, timeout: 280_000 }, async () => {
  const now = await world.chain.anvil.now();
  const { id } = await admin.api('POST', '/api/elections', {
    title: 'Mayor of Elmwood',
    electionType: 'vote',
    startTime: now + 7200,
    cutoffTime: now + 10_800,
    treeDepth: 16,
    questions: [{ type: 'SINGLE_CHOICE', prompt: 'Who shall be mayor?', options: [{ id: 'a', label: 'Ada Lind' }, { id: 'b', label: 'Bo Reyes' }, { id: 'c', label: 'Cam Ito' }] }],
  });
  const election = `/api/elections/${id}`;
  const view = () => admin.api('GET', `${election}/rollup`);
  await admin.api('POST', `${election}/rollup/prepare`, { threshold: 2, minBallots: 5 });

  // ------------------------------------------------------------------ guardians
  const passphrase = 'correct horse battery';
  const guardians = [];
  for (const label of ['League', 'Court']) {
    const { invitePath } = await admin.api('POST', `${election}/rollup/guardians`, { label, email: `${label.toLowerCase()}@example.org` });
    const g = await personIn(browser, world.base, world.clock);
    guardians.push(g);
    await g.register(label.toLowerCase());
    await g.go(invitePath);
    await g.reads('Choose a passphrase.');
    await g.page.type('input[name=pass]', passphrase);
    await g.page.type('input[name=pass2]', passphrase);
    await g.click('#main button', 'Make my key');
    await g.reads('Your key is open in this browser.');
    await g.reads('Nothing to do now.');
  }
  await admin.api('POST', `${election}/rollup/publish`, {});
  const unlock = async (g) => {
    await g.go(`/guardian/${id}`);
    await g.reads('Your key is in this browser.');
    await g.page.type('input[name=pass]', passphrase);
    await g.click('#main button', 'Unlock');
  };
  for (const g of guardians) {
    await unlock(g);
    await g.click('#main button', 'Make my part');
    await g.reads(g === guardians.at(-1) ? 'It is your turn. Read this' : 'Your part is made. 1 of 2');
  }
  const { checkCode } = await view();
  for (const g of guardians) {
    // The first one's page has noticed by itself that everybody has dealt.
    await g.reads('Who shall be mayor?');
    await g.reads(checkCode);
    await g.click('#main button', 'Check everything and sign');
    await g.reads(g === guardians.at(-1) ? 'Nothing to do until the vote has ended' : 'You have signed. 1 of 2');
  }
  assert.equal((await view()).stage, 'scheduled');

  // --------------------------------------------------------------------- voters
  const ana = await personIn(browser, world.base, world.clock);
  await ana.join('ana', id, { pin: false });
  const ben = await personIn(browser, world.base, world.clock, { prf: false });
  await ben.join('ben', id, { pin: false });
  await ben.reads('so the key stays in this browser');
  const client = await nodeClient();
  const others = [];
  for (const handle of ['chi', 'dev', 'eva']) {
    const person = await world.person(handle);
    const { secret, entry } = client.call('newVoter');
    await person.api('POST', `${election}/register`, { identityCommitment: entry });
    others.push(secret);
  }
  const { requests } = await admin.api('GET', `${election}/registration-requests`);
  assert.equal(requests.length, 5);
  // The office admits them on its own page, which then says the same everywhere.
  const office = await personIn(browser, world.base, world.clock);
  const [name, value] = admin.cookie.split('=');
  await office.page.setCookie({ name, value, url: world.base });
  await office.go(`/office/votes/${id}`);
  await office.reads('Waiting for your approval: 5');
  await office.click('#main button', 'Admit all 5');
  assert.doesNotMatch(await office.reads('Admitted: 5.'), /Waiting for your approval/);
  assert.deepEqual(office.problems, []);

  await world.later(7200 - 500);
  await until(async () => (await view()).rollSynced === 5, 'the roll on L1');
  await world.later(600);
  await until(async () => (await view()).stage === 'voting', 'the start');

  const maker = nodeBallotMaker();
  const booth = await until(
    () => openBooth({ place: world.chain.place, rpc: `${world.base}/l1`, operator: `${world.base}/l2`, election: 1, maker }).catch(() => null),
    'the roll in a batch',
    { ms: 300 },
  );
  for (const [i, choice] of [0, 2, 0].entries()) await booth.vote({ secret: others[i], choices: [choice] });
  maker.close();

  for (const [person, option] of [[ana, 'Ada Lind'], [ben, 'Bo Reyes']]) {
    const receipt = await person.voteOnDevice(id, [option]);
    assert.doesNotMatch(receipt, /Ada Lind|Bo Reyes|Cam Ito/, 'the receipt does not say how they voted');
    // The page finds the ballot on Ethereum by itself, and keeps the receipt for the next visit.
    await person.reads('Nobody can take it away or change it');
  }
  await ana.go(`/vote/${id}`);
  await ana.reads('Nobody can take it away or change it');
  // The page of somebody whose ballot does not arrive offers to make it once more. Ana's first
  // ballot is there, so she only gets its receipt again.
  await ana.page.evaluate((vote) => {
    for (const key of Object.keys(localStorage)) {
      const store = /"votes"/.test(localStorage[key]) && JSON.parse(localStorage[key]);
      if (!store?.votes?.[vote]) continue;
      Object.assign(store.votes[vote], { status: 'sent', nullifier: '0x00000000000000aa', at: new Date(Date.now() - 3600_000).toISOString() });
      localStorage[key] = JSON.stringify(store);
    }
  }, id);
  await ana.go(`/vote/${id}`);
  await ana.reads('Your ballot is still not on Ethereum.');
  await ana.click('#main button', 'Make my ballot once more');
  await ana.reads('Who shall be mayor?');
  assert.match(await ana.voteOnDevice(id, ['Cam Ito']), /You had voted before/);
  assert.deepEqual(ana.problems.splice(0), [`400 POST ${world.base}/l2/v2/ballots`], 'the second ballot was refused');
  await ana.reads('Nobody can take it away or change it');
  // The receipt says so on the public page as well, for whoever has it.
  const receipt = await ana.page.$eval('#receipt-proof-copy', (e) => e.value);
  await ben.go('/receipt');
  await ben.page.$eval('#receipt-proof', (e) => (e.value = ''));
  await ben.page.type('#receipt-proof', receipt);
  await ben.click('#main button', 'Check it');
  await ben.reads('This ballot is on Ethereum and counts.');
  // Nothing of it went through an account: the site's record of ballots is empty.
  assert.equal(world.created.store.data.votes.length, 0);
  assert.equal(world.created.store.data.votePassLedger?.length ?? 0, 0);

  // --------------------------------------------------------------------- result
  await world.later(3600);
  await until(async () => (await view()).stage === 'opening', 'the end of the vote');
  for (const g of guardians) {
    await unlock(g);
    await g.click('#main button', 'Open my part of the result');
    await g.reads(g === guardians.at(-1) ? 'The result is on Ethereum.' : 'Your part of the result is there. 1 of the 2');
  }
  await ana.go(`/elections/${id}/results`);
  await ana.reads('ADA LIND WINS');
  // The contract of this test believes everybody, and the page says so.
  await ana.reads('believed it without a proof');
  assert.deepEqual((await view()).result.counts, [3, 1, 1]);
  const outcome = await admin.api('GET', `/api/outcomes/${id}`);
  assert.equal(outcome.verification.l1.ok, true, JSON.stringify(outcome.verification.l1));
  for (const person of [...guardians, ana, ben]) assert.deepEqual(person.problems, []);
});
