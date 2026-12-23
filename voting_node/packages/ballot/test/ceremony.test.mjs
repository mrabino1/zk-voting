// NOT FOR PROFIT — civic public good, not a commercial product.
// The guardians' steps, and the part of Ethereum that their browser does itself.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getAddress, hashMessage, hashTypedData, recoverTypedDataAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import * as ceremony from '../ceremony.js';
import { addressOf, checksumAddress, electionDigest, newAccount, signDigest, signerOf, textDigest } from '../ethereum.js';
import { clientBuilt, nodeClient } from '../node.js';

const skip = clientBuilt() ? false : 'needs client.wasm: npm run ballot:build';
const place = { chainId: 31337, rollup: getAddress(`0x${'12'.repeat(20)}`), l2Id: 3 };
const types = {
  Election: [
    { name: 'l2Id', type: 'uint32' },
    { name: 'configHash', type: 'bytes32' },
    { name: 'start', type: 'uint32' },
    { name: 'end', type: 'uint32' },
    { name: 'leastBallots', type: 'uint32' },
    { name: 'questionSizes', type: 'uint8[]' },
    { name: 'jointKey', type: 'uint64[10]' },
    { name: 'threshold', type: 'uint8' },
    { name: 'guardians', type: 'address[]' },
    { name: 'ceremony', type: 'bytes32' },
  ],
};
const typed = (election) => ({
  domain: { name: 'ZkVotingRollup', version: '2', chainId: place.chainId, verifyingContract: place.rollup },
  types,
  primaryType: 'Election',
  message: { l2Id: place.l2Id, ...election, jointKey: election.jointKey.map(BigInt) },
});

test('accounts and signatures are the ones that wallets make', async () => {
  for (let i = 0; i < 20; i += 1) {
    const { key, address } = newAccount();
    const wallet = privateKeyToAccount(key);
    assert.equal(address, wallet.address);
    assert.equal(addressOf(key), address);
    const text = `zk-voting é ${i}`;
    assert.equal(textDigest(text), hashMessage(text));
    const signature = await signDigest(textDigest(text), key);
    assert.equal(signature, await wallet.signMessage({ message: text }));
    assert.equal(signerOf(textDigest(text), signature), address);
    assert.notEqual(signerOf(textDigest(`${text}!`), signature), address);
  }
  for (const bad of ['0x', `0x${'00'.repeat(65)}`, `0x${'ff'.repeat(64)}1b`, 'nonsense', null]) assert.equal(signerOf(textDigest('a'), bad), null);
  assert.equal(checksumAddress('0x70997970c51812dc3a010c7d01b50e0d17dc79c8'), '0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  assert.throws(() => checksumAddress('0x1234'), /not an Ethereum address/);
});

const manifest = JSON.stringify({
  title: 'Test',
  questions: [
    { text: 'One?', options: ['Yes', 'No'] },
    { text: 'Two?', options: ['A', 'B', 'C'] },
  ],
  sealKey: `0x04${'11'.repeat(64)}`,
});

async function meet(client, n = 3, threshold = 2) {
  const room = ceremony.newRoom();
  const people = Array.from({ length: n }, newAccount).sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
  const papers = {
    manifest,
    plan: JSON.stringify({ ...place, room, start: 2_000_000_000, end: 2_000_003_600, leastBallots: 5, threshold, guardians: people.map((p) => p.address) }),
    joins: [],
    deals: [],
    signs: [],
  };
  for (const [i, p] of people.entries()) {
    const { secret, file } = await ceremony.join(client, room, p);
    p.secret = secret;
    papers.joins[i] = file;
  }
  return { room, people, papers };
}

test('guardians make the key of an election and sign it', { skip }, async () => {
  const client = await nodeClient();
  const { people, papers } = await meet(client);
  await assert.rejects(ceremony.sign(client, papers, people[0].secret, people[0]), /still missing: deal/);
  for (const [i, p] of people.entries()) {
    const { secret, file } = await ceremony.deal(client, papers, p.secret, p);
    p.secret = secret;
    papers.deals[i] = file;
  }
  // Asked again, a guardian deals the same: another one would not fit what the others have.
  assert.deepEqual((await ceremony.deal(client, papers, people[1].secret, people[1])).file, papers.deals[1]);

  // A database may change the order of fields.
  const shuffled = JSON.parse(JSON.stringify(papers), (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v,
  );
  for (const [i, p] of people.entries()) papers.signs[i] = await ceremony.sign(client, { ...papers, deals: shuffled.deals }, p.secret, p);

  // A copy from before the dealing cannot tell whether one's own part was changed on its way.
  await assert.rejects(ceremony.sign(client, papers, { ...people[0].secret, dealing: undefined }, people[0]), { code: 'NOT_DEALT_HERE' });

  const { plan, election } = await ceremony.electionOf(client, papers);
  assert.equal(electionDigest(plan, election), hashTypedData(typed(election)));
  assert.equal(await recoverTypedDataAddress({ ...typed(election), signature: papers.signs[2].signature }), people[2].address);
  assert.equal(ceremony.unsigned(plan, election, papers.signs), null);
  assert.equal(ceremony.unsigned(plan, election, [papers.signs[1], papers.signs[1], papers.signs[2]]), people[0].address);
  assert.equal(ceremony.unsigned(plan, { ...election, end: election.end + 1 }, papers.signs), people[0].address);
  assert.match(ceremony.checkCode(await ceremony.ceremonyOf(papers)), /^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
});

test('what does not fit is refused, and says whose it is', { skip }, async () => {
  const client = await nodeClient();
  const { room, people, papers } = await meet(client);
  // Somebody else's key for receiving values in place of a guardian's.
  const thief = newAccount();
  const { file: false_ } = await ceremony.join(client, room, thief);
  const swapped = { ...papers, joins: [papers.joins[0], false_, papers.joins[2]] };
  await assert.rejects(ceremony.deal(client, swapped, people[0].secret, people[0]), new RegExp(`not signed by ${people[1].address}`));
  // A key that was signed for another election.
  const { file: elsewhere } = await ceremony.join(client, ceremony.newRoom(), people[1]);
  assert.notEqual(ceremony.joinedBy(room, elsewhere), people[1].address);
  await assert.rejects(ceremony.deal(client, { ...papers, joins: [papers.joins[0], elsewhere, papers.joins[2]] }, people[0].secret, people[0]), /not signed by/);
  await assert.rejects(ceremony.deal(client, papers, { ...people[0].secret, room: ceremony.newRoom() }, people[0]), /another election/);
  await assert.rejects(ceremony.deal(client, papers, thief.secret ?? { room }, thief), /is not a guardian/);

  for (const [i, p] of people.entries()) {
    const { secret, file } = await ceremony.deal(client, papers, p.secret, p);
    p.secret = secret;
    papers.deals[i] = file;
  }
  // A dealing made for other questions, and one that was changed on its way.
  const other = { ...papers, manifest: manifest.replace('Yes', 'Oui') };
  const { file: foreign } = await ceremony.deal(client, other, people[2].secret, people[2]);
  await assert.rejects(ceremony.sign(client, { ...papers, deals: [papers.deals[0], papers.deals[1], foreign] }, people[0].secret, people[0]));
  await assert.rejects(ceremony.sign(client, { ...papers, deals: [papers.deals[1], papers.deals[1], papers.deals[2]] }, people[0].secret, people[0]), /altered on its way/);
  assert.notEqual(await ceremony.ceremonyOf(papers), await ceremony.ceremonyOf(other));
});

test('a plan that the contract would refuse is refused before', () => {
  const guardians = ceremony.inOrder([newAccount().address, newAccount().address, newAccount().address]);
  const good = { ...place, room: ceremony.newRoom(), start: 10, end: 20, leastBallots: 5, threshold: 2, guardians };
  assert.deepEqual(ceremony.checkPlan(JSON.stringify(good)), good);
  for (const [change, why] of [
    [{ threshold: 1 }, /2 to 8/],
    [{ threshold: 4 }, /2 to 8/],
    [{ guardians: [...guardians].reverse() }, /ascending/],
    [{ guardians: [guardians[0], guardians[0]] }, /ascending/],
    [{ guardians: ['0x12'] }, /addresses/],
    [{ leastBallots: 4 }, /5 ballots/],
    [{ end: 10 }, /ends before/],
    [{ room: undefined }, /no room/],
    [{ rollup: '' }, /where/],
  ]) {
    assert.throws(() => ceremony.checkPlan(JSON.stringify({ ...good, ...change })), why);
  }
});
