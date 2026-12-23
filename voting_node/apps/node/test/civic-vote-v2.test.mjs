// NOT FOR PROFIT — civic public good, not a commercial product.
// A civic vote on ZkVotingRollupV2 through the site's API. The guardians' and voters' devices are
// played by the same program that runs in browsers (packages/ballot). Real chain, contract,
// operator, prover and voters' proofs.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { generatePrivateKey } from 'viem/accounts';

import { openBooth } from '../../../packages/ballot/booth.js';
import * as ceremony from '../../../packages/ballot/ceremony.js';
import { newAccount } from '../../../packages/ballot/ethereum.js';
import { nodeBallotMaker, nodeClient } from '../../../packages/ballot/node.js';
import { desk } from '../../../l2/rollup/v2/desk.mjs';
import { auditVote, checkVote, report } from '../../../tools/auditor/vote.mjs';
import { skipCivic as skip, startCivicWorld, until } from './civic-world.mjs';

let world;
let client;
let maker;
let admin;
before(async () => {
  if (skip) return;
  world = await startCivicWorld();
  client = await nodeClient();
  maker = nodeBallotMaker();
  admin = await world.person('admin');
});
after(async () => {
  maker?.close();
  await world?.close();
});

/** A guardian with their browser: accepts the invitation and makes a key. */
async function guardian(election, label) {
  const { invitePath } = await admin.api('POST', `${election}/rollup/guardians`, { label, email: `${label.toLowerCase()}@example.org` });
  const person = await world.person(label.toLowerCase());
  await person.api('POST', `${election}/rollup/guardians/accept`, { token: invitePath.split('invite=')[1] });
  const { slots } = await person.api('GET', `${election}/rollup/guardians/me`);
  const { room } = await person.api('GET', `${election}/rollup`);
  const account = newAccount();
  const { secret, file } = await ceremony.join(client, room, account);
  const g = { ...person, index: slots[0].index, account, secret, file };
  await g.api('POST', `${election}/rollup/guardians/${g.index}/key`, { key: { address: account.address, ...file } });
  g.papers = () => person.api('GET', `${election}/rollup/papers`);
  g.deal = async () => {
    const papers = await g.papers();
    const { secret: kept, file: dealt } = await ceremony.deal(client, papers, g.secret, account);
    g.secret = kept;
    return person.api('POST', `${election}/rollup/guardians/${g.index}/dealing`, { ceremony: papers.ceremony, ...dealt });
  };
  g.sign = async () => {
    const papers = await g.papers();
    const { signature } = await ceremony.sign(client, papers, g.secret, account);
    return person.api('POST', `${election}/rollup/guardians/${g.index}/signature`, { ceremony: papers.ceremony, signature });
  };
  g.open = async () => {
    const papers = await g.papers();
    const said = await until(async () => {
      const now = await (await fetch(`${world.base}/l2/v2/elections/${papers.election}`)).json();
      return now.evidence?.status === 2 && now;
    }, 'the end at the operator');
    const part = await ceremony.open(client, papers, g.secret, account, { rpc: `${world.base}/l1`, election: papers.election, said });
    const res = await fetch(`${world.base}/l2/v2/elections/${papers.election}/shares`, { method: 'POST', body: JSON.stringify(part.share) });
    assert.equal(res.status, 202, await res.text());
  };
  return g;
}

async function newVote({ title, startsIn, lasts = 3600, options = ['Ada', 'Bo', 'Cam'] }) {
  const now = await world.chain.anvil.now();
  const { id } = await admin.api('POST', '/api/elections', {
    title,
    electionType: 'vote',
    startTime: now + startsIn,
    cutoffTime: now + startsIn + lasts,
    treeDepth: 16,
    questions: [
      { type: 'SINGLE_CHOICE', prompt: 'Who shall be mayor?', options: options.map((label, i) => ({ id: `o${i}`, label })) },
      { type: 'YES_NO', prompt: 'A new school?' },
    ],
  });
  return `/api/elections/${id}`;
}

/** A voter's device: an entry for this vote alone, as the passkey would give it. */
async function voter(election, handle, { approve = true } = {}) {
  const person = await world.person(handle);
  const { secret, entry } = client.call('voterFromSeed', { seed: `0x${Buffer.from(handle.padEnd(32, '.')).toString('hex')}`, context: election });
  const asked = await person.api('POST', `${election}/register`, { identityCommitment: entry });
  assert.equal(asked.status, 'pending');
  if (approve) await admin.api('POST', `${election}/registration-requests/${asked.request.id}/approve`, {});
  return { ...person, secret, entry, request: asked.request.id };
}

test('from the invitation of guardians to a counted result', { skip, timeout: 240_000 }, async () => {
  const election = await newVote({ title: 'Mayor of Elmwood', startsIn: 7200 });
  const view = () => admin.api('GET', `${election}/rollup`);
  assert.equal((await admin.api('GET', election)).rollupVersion, 2);
  await admin.api('POST', `${election}/rollup/prepare`, { threshold: 2, minBallots: 5 });
  assert.equal((await admin.call('POST', `${election}/rollup/publish`, {})).json.code, 'NO_GUARDIANS');

  const guardians = [];
  for (const label of ['League', 'Court', 'Union']) guardians.push(await guardian(election, label));
  assert.equal((await view()).stage, 'draft');
  // A key that somebody else made for another vote, or that is taken already.
  const [league, court, union] = guardians;
  const stolen = await court.call('POST', `${election}/rollup/guardians/${court.index}/key`, { key: { address: league.account.address, ...court.file } });
  assert.equal(stolen.json.code, 'BAD_KEY');
  assert.equal((await court.call('POST', `${election}/rollup/guardians/${court.index}/key`, { key: { address: league.account.address, ...league.file } })).json.code, 'DUPLICATE_GUARDIAN');
  // Nobody acts for another guardian.
  assert.equal((await court.call('POST', `${election}/rollup/guardians/${league.index}/key`, { key: {} })).status, 403);

  // The office fixes the vote; from now on nothing can change without stopping the ceremony.
  const fixed = await admin.api('POST', `${election}/rollup/publish`, {});
  assert.equal(fixed.stage, 'dealing');
  assert.match(fixed.checkCode, /^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
  assert.equal((await admin.call('PATCH', election, { title: 'Other' })).json.code, 'BALLOT_LOCKED');
  assert.equal((await admin.call('POST', `${election}/rollup/guardians`, { label: 'Late', email: 'late@example.org' })).json.code, 'ROSTER_CLOSED');
  assert.ok(world.created.store.data.notifications.some((n) => n.key === 'guardianDeal' && n.link.startsWith('/guardian/')), 'guardians hear that it is their turn');

  // Stopped once, to change the title: the guardians keep their keys.
  assert.equal((await admin.api('POST', `${election}/rollup/reopen`, { reason: 'a wrong title' })).stage, 'draft');
  await admin.api('PATCH', election, { title: 'Mayor of Elmwood 2027' });
  await admin.api('POST', `${election}/rollup/publish`, {});
  const papers = await league.papers();
  assert.equal(JSON.parse(papers.manifest).title, 'Mayor of Elmwood 2027');
  assert.deepEqual(JSON.parse(papers.manifest).questions, [
    { text: 'Who shall be mayor?', options: ['Ada', 'Bo', 'Cam'] },
    { text: 'A new school?', options: ['Yes', 'No'] },
  ]);

  await league.deal();
  assert.equal((await court.call('POST', `${election}/rollup/guardians/${court.index}/signature`, { ceremony: papers.ceremony, signature: '0x' })).json.code, 'NOT_DEALT');
  await court.deal();
  // A page from before the change.
  assert.equal((await union.call('POST', `${election}/rollup/guardians/${union.index}/dealing`, { ceremony: `0x${'0'.repeat(64)}`, dealing: {} })).json.code, 'PLAN_CHANGED');
  // Somebody deals for another vote: it is found out when all are in, with the name.
  const wrong = client.call('guardianDeal', { ceremony: `0x${'12'.repeat(32)}`, from: 1, threshold: 2, receivers: papers.joins.map((j) => j.receiver) });
  const bad = await union.call('POST', `${election}/rollup/guardians/${union.index}/dealing`, { ceremony: papers.ceremony, dealing: wrong });
  assert.equal(bad.json.code, 'BAD_DEALING');
  assert.equal((await view()).stage, 'dealing');
  // Whoever the arithmetic names deals again; here that is everybody whose part is missing now.
  for (const g of guardians) if (!(await view()).guardians[g.index - 1].dealt) await g.deal();
  assert.equal((await view()).stage, 'signing');

  await league.sign();
  await court.sign();
  assert.equal((await union.call('POST', `${election}/rollup/guardians/${union.index}/signature`, { ceremony: papers.ceremony, signature: `0x${'11'.repeat(65)}` })).json.code, 'BAD_SIGNATURE');
  assert.equal((await view()).published, false);
  const created = await union.sign();
  assert.equal(created.published, true, 'the site puts the vote on L1 as soon as all have signed');
  assert.equal(created.stage, 'scheduled');
  assert.equal(created.l1.status, 'scheduled');
  assert.equal((await admin.call('POST', `${election}/rollup/reopen`, {})).json.code, 'ALREADY_PUBLISHED');

  // ------------------------------------------------------------------ the roll
  const voters = [];
  for (let i = 0; i < 6; i += 1) voters.push(await voter(election, `voter-${i}`));
  const { request } = await voter(election, 'not-approved', { approve: false });
  assert.ok(request);
  assert.equal((await (await world.person('x')).call('POST', `${election}/register`, { identityCommitment: `0x${'ff'.repeat(32)}` })).json.code, 'BAD_ENTRY');
  // The public record of the site says that somebody registered, but not with which entry.
  assert.ok(!JSON.stringify(world.created.explorer.chain).includes(voters[0].entry.slice(2)), 'no entry in the public record');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await view()).rollSynced, 0, 'nothing of the roll is on L1 before registration closes');
  // One is taken off the roll before it closes.
  await admin.api('POST', `${election}/disqualify`, { identityCommitment: voters[5].entry, reasonCode: 1 });
  // One has lost their phone, and registers with another one before it closes (FAQ: "lost-device").
  const old = voters[4];
  assert.equal((await old.call('POST', `${election}/roll/recovery/start`, {})).json.code, 'EMAIL_REQUIRED');
  world.created.store.getUserByHandle(old.handle).email = 'voter-4@example.org';
  assert.equal((await old.call('POST', `${election}/roll/recovery`, { identityCommitment: old.entry, code: '000000' })).json.code, 'RECOVERY_CODE_EXPIRED');
  await old.api('POST', `${election}/roll/recovery/start`, {});
  const { code } = world.created.mailer.sent.at(-1).meta;
  const phone = client.call('newVoter');
  const swap = await old.api('POST', `${election}/roll/recovery`, { identityCommitment: phone.entry, code });
  await admin.api('POST', `${election}/registration-requests/${swap.request.id}/approve`, {});
  voters[4] = { ...old, ...phone };
  assert.ok(!JSON.stringify(world.created.explorer.chain).includes(phone.entry.slice(2)), 'nor with which new entry');

  await world.later(7200 - 500);
  assert.equal((await (await world.person('late')).call('POST', `${election}/register`, { identityCommitment: voters[0].entry })).json.code, 'ROLL_CLOSED');
  await until(async () => (await view()).rollSynced === 5, 'the roll on L1');
  await until(() => world.operator.op.elections.get(created.l1.electionId)?.keys, 'the papers at the operator');
  assert.equal((await voters[0].api('GET', election)).me.rollStage, 'on_l1');
  // A change in the last minutes would not be in a batch by the start. The site says so, instead of
  // saying yes while that person can vote.
  await world.later(350);
  assert.equal((await admin.call('POST', `${election}/disqualify`, { identityCommitment: voters[0].entry, reasonCode: 1 })).json.code, 'ROLL_FINAL');

  // -------------------------------------------------------------------- voting
  await world.later(350);
  const booth = await (await fetch(`${world.base}${election}/rollup/booth`)).json();
  assert.deepEqual(booth.place, world.chain.place);
  const open = () =>
    openBooth({ place: booth.place, rpc: `${world.base}${booth.rpc[0]}`, operator: `${world.base}${booth.operator}`, election: booth.election, maker });
  const at = await until(() => open().catch(() => null), 'the roll in a batch', { ms: 300 });
  assert.equal(at.manifest.title, 'Mayor of Elmwood 2027');
  // The old way to vote, with a session and a pass, is closed for such a vote.
  assert.equal((await voters[0].call('POST', `${election}/vote`, { nullifier: '1' })).json.code, 'VOTE_ON_YOUR_DEVICE');
  assert.equal((await voters[0].call('POST', `${election}/vote-pass`, { blinded: '0x1' })).json.code, 'VOTE_ON_YOUR_DEVICE');
  const receipts = [];
  for (const [i, choices] of [[0, 0], [0, 1], [1, 0], [0, 0], [2, 0]].entries()) receipts.push(await at.vote({ secret: voters[i].secret, choices }));
  await assert.rejects((await open()).vote({ secret: voters[0].secret, choices: [1, 1] }), /has voted/);
  await assert.rejects((await open()).vote({ secret: voters[5].secret, choices: [1, 1] }), /not on the roll/);
  await assert.rejects((await open()).vote({ secret: old.secret, choices: [1, 1] }), /not on the roll/, 'the lost phone cannot vote');
  await until(() => at.counted(receipts[4].nullifier), 'the ballots on L1');
  assert.equal((await view()).l1.ballotCount, 0, 'no count while people vote');
  // Nobody stops a vote that has started.
  assert.equal((await admin.call('POST', `${election}/cancel`, { reason: 'It goes the wrong way.' })).json.code, 'STARTED_ON_L1');
  assert.equal((await view()).stage, 'voting');
  // An operator that has lost its files gets the questions and the guardians' papers once more.
  const kept = world.operator.op.elections.get(created.l1.electionId);
  Object.assign(kept, { manifest: null, keys: null });
  await until(() => kept.manifest && kept.keys, 'the papers at the operator once more');
  assert.equal((await open()).manifest.title, 'Mayor of Elmwood 2027');

  // -------------------------------------------------------------------- result
  await world.later(3600);
  await until(async () => (await view()).stage === 'opening', 'the end of the vote');
  await union.open();
  await until(async () => (await view()).guardians.find((g) => g.index === union.index).sharesPosted, 'the first part of the result');
  assert.equal((await view()).stage, 'opening', 'one guardian alone opens nothing');
  await league.open();
  const done = await until(async () => {
    const v = await view();
    return v.stage === 'counted' && v.result.tx && v;
  }, 'the result');
  assert.deepEqual(done.result.counts, [3, 1, 1, 4, 1]);
  assert.equal(done.l1.status, 'finalized');
  assert.equal(done.l1.ballotCount, 5);
  assert.deepEqual(done.l1.questionSizes, [3, 2]);
  assert.match(done.result.tx, /^0x[0-9a-f]{64}$/);

  // Who was admitted when is nobody's business: neither an entry of the roll nor a fingerprint of it in that order is public.
  const { store } = world.created;
  const mine = store.requireElection(done.id ?? election.split('/').pop());
  const secrets = [mine.eligibleRoot, mine.frozenEligibleRoot, ...store.data.registrations.filter((r) => r.electionId === mine.id).map((r) => r.identityCommitment)].filter(Boolean).map((x) => String(x).toLowerCase());
  assert.ok(secrets.length >= 6);
  for (const url of [election, `${election}/results`, `${election}/rollup`, election.replace('/elections/', '/outcomes/'), '/api/elections', '/api/explorer/blocks?limit=200', `/api/explorer/elections/${mine.id}`]) {
    const res = await fetch(world.base + url);
    assert.equal(res.status, 200, url);
    const text = (await res.text()).toLowerCase();
    for (const secret of secrets) assert.ok(!text.includes(secret), `${url} shows ${secret}`);
  }

  // Anybody can check it, with the address of a page and an Ethereum server.
  const page = `${world.base}${election.replace('/api', '')}/results`;
  const audit = await auditVote({ page, rpc: world.chain.anvil.rpcUrl, contract: world.chain.place.rollup });
  assert.deepEqual([audit.ok, audit.practice, audit.status, audit.ballots], [true, true, 'counted', 5], JSON.stringify(audit.checks));
  assert.deepEqual(audit.questions.map((q) => q.options.map((o) => o.votes)), [[3, 1, 1], [4, 1]]);
  assert.match(report(audit), /3 {2}Ada[\s\S]*Guardians: .*League[\s\S]*In order, but only practice/);
  // Other questions than the guardians have signed are found, and so is another contract.
  const signed = await league.papers();
  const l1 = await world.created.rollup.second.client.election(signed.election);
  const forged = { ...signed, manifest: signed.manifest.replace('Ada', 'Eve') };
  const { checks } = await checkVote({ papers: forged, l1, mock: true, client });
  assert.deepEqual(checks.filter((c) => !c.ok).map((c) => c.name), ['questionsOnL1', 'guardiansSigned', 'proofsChecked']);
  assert.equal((await auditVote({ page, rpc: world.chain.anvil.rpcUrl, contract: `0x${'11'.repeat(20)}` })).ok, false);
  // An address that is none of an Ethereum server, such as the site's own narrow door to it, is named in plain words.
  await assert.rejects(auditVote({ page, rpc: `${world.base}/l1?key=secret` }), (err) => /^The Ethereum server [\w.]+:\d+ does not answer as it should/.test(err.message) && !/secret/.test(err.message));
  await assert.rejects(auditVote({ page, rpc: 'nonsense' }), /needs the address of an Ethereum server/);
  assert.deepEqual(world.lines.filter((l) => /tick|error/i.test(l)), []);
});

test('called off before the start: on Ethereum first, then everybody hears of it', { skip, timeout: 120_000 }, async () => {
  const election = await newVote({ title: 'A new town hall', startsIn: 7200 });
  await admin.api('POST', `${election}/rollup/prepare`, { threshold: 2, minBallots: 5 });
  const guardians = [await guardian(election, 'East'), await guardian(election, 'West')];
  await admin.api('POST', `${election}/rollup/publish`, {});
  for (const g of guardians) await g.deal();
  for (const g of guardians) await g.sign();
  const view = () => admin.api('GET', `${election}/rollup`);
  const { l1 } = await view();
  const there = async () => (await world.created.rollup.second.client.election(l1.electionId)).status;
  assert.equal((await admin.call('POST', `${election}/cancel`, { reason: 'no' })).json.code, 'CANCEL_REASON_REQUIRED');
  assert.equal(await there(), 'open');
  // Ethereum cannot be asked: the vote goes on, and nobody has been told otherwise.
  const { client: l1Client } = world.created.rollup.second;
  const cancel = l1Client.cancelElection;
  l1Client.cancelElection = async () => {
    throw new Error('no answer');
  };
  assert.ok((await admin.call('POST', `${election}/cancel`, { reason: 'The town hall is not for sale any more.' })).status >= 500);
  assert.equal((await admin.api('GET', election)).cancelled ?? null, null);
  l1Client.cancelElection = cancel;
  await admin.api('POST', `${election}/cancel`, { reason: 'The town hall is not for sale any more.' });
  assert.equal(await there(), 'cancelled');
  assert.equal((await view()).stage, 'cancelled');
  // Everybody reads it, with the reason, and not that the vote is "in preparation".
  assert.match((await admin.api('GET', election.replace('/elections/', '/outcomes/'))).cancelled.reason, /not for sale/);
});

test('a guardian who trusts a terminal more than a page hands everything in through the office', { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-terminal-'));
  try {
    const election = await newVote({ title: 'A bridge', startsIn: 7200 });
    const view = () => admin.api('GET', `${election}/rollup`);
    await admin.api('POST', `${election}/rollup/prepare`, { threshold: 2, minBallots: 5 });
    const north = await guardian(election, 'North');
    const env = { GUARDIAN_PRIVATE_KEY: generatePrivateKey(), GUARDIAN_HOME: path.join(dir, 'home') };
    const folder = path.join(dir, 'bridge');
    const run = async (...argv) => {
      const said = [];
      await desk(argv, env, (line) => said.push(line));
      return said.join('\n');
    };
    // What the office's page shows, and what it sends for them.
    const key = JSON.parse(await run('join', (await view()).room));
    const { guardian: seat } = await admin.api('POST', `${election}/rollup/guardians`, { label: 'South', key });
    await admin.api('POST', `${election}/rollup/publish`, {});
    const handIn = async (command, step) => {
      await run('fetch', folder, world.base + election);
      const [name] = /\w+-\d+\.json/.exec(await run(command, folder));
      const file = JSON.parse(await readFile(path.join(folder, name), 'utf8'));
      return admin.api('POST', `${election}/rollup/guardians/${seat.index}/${step}`, { ceremony: (await view()).ceremony, [step]: file[step] });
    };
    await handIn('deal', 'dealing');
    await north.deal();
    await handIn('sign', 'signature');
    await north.sign();
    assert.equal((await view()).stage, 'scheduled');
    assert.deepEqual((await admin.api('GET', election)).guardians, { total: 2, needed: 2, names: ['North', 'South'] });

    // Should the operator ever say that ballots came too late for L1, the office, the administrators and the public hear of it.
    const { second } = world.created.rollup;
    const ask = second.client.l2Election;
    second.client.l2Election = async (id) => ({ ...(await ask(id)), tooLate: 3 });
    await second.tick();
    second.client.l2Election = ask;
    assert.equal((await view()).tooLate, 3);
    const alert = world.created.store.data.opsAlerts.find((a) => a.messageKey === 'ballotsTooLate');
    assert.deepEqual([alert.severity, alert.vars.count, alert.vars.title], ['critical', 3, 'A bridge']);
    // It stays, also when the operator forgets it.
    await second.tick();
    assert.equal((await view()).tooLate, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
