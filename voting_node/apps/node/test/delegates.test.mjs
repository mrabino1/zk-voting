// NOT FOR PROFIT — delegate directory and gasless delegation (delegateBySig queue).
// In-memory ERC-20 only. The Node only reads the token; the test plays the submitter.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { encodeFunctionData, hashTypedData, parseAbi, parseSignature } from 'viem';

import { delegateBySigCall, SELECTORS } from '../public/poll-wallet.js';
import { createMemoryTokenChain } from '../src/tokenSource.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const WRITE_METHODS = new Set(['delegate', 'delegateBySig', 'mint', 'transfer', 'flashLoan', 'mine', 'finalizeThrough']);

/** Wrap the token source so every method the Node calls is recorded. */
function spyOn(fx, chain = fx.chain) {
  const calls = [];
  const proxy = new Proxy(chain, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args) => {
        calls.push(String(prop));
        return value.apply(receiver, args);
      };
    },
  });
  fx.registry.inject(chain.chainId, proxy);
  return calls;
}

function settle(fx) {
  const block = fx.chain.mine();
  fx.chain.finalizeThrough(block.number);
  return block;
}

async function signProfile(fx, account, fields, { signer = account, issuedAt = fx.clock.t } = {}) {
  const typed = await fx.api('POST', '/api/delegates/typed-data', {
    body: { delegate: account.address ?? account, issuedAt, ...fields },
  });
  assert.equal(typed.status, 200, typed.text);
  const signature = await signer.signTypedData(typed.json.typedData);
  return { typed: typed.json, signature, issuedAt };
}

async function publish(fx, account, fields, opts) {
  const { signature, issuedAt } = await signProfile(fx, account, fields, opts);
  return fx.api('POST', '/api/delegates', {
    body: { delegate: account.address ?? account, issuedAt, signature, ...fields },
  });
}

async function signDelegation(fx, holder, delegatee, { expiry, signer = holder, nonce } = {}) {
  const q = new URLSearchParams({ holder: holder.address, delegatee });
  if (expiry != null) q.set('expiry', String(expiry));
  const res = await fx.api('GET', `/api/delegates/delegation-typed-data?${q}`);
  assert.equal(res.status, 200, res.text);
  const typed = res.json.typedData;
  const message = {
    delegatee: typed.message.delegatee,
    nonce: BigInt(nonce ?? typed.message.nonce),
    expiry: BigInt(typed.message.expiry),
  };
  const signature = await signer.signTypedData({ ...typed, message });
  return {
    body: { holder: holder.address, delegatee, nonce: message.nonce.toString(), expiry: Number(message.expiry), signature },
    typed: res.json,
  };
}

describe('delegate directory', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('profile sign, verify, replace, withdraw; the Node never writes to the token', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const calls = spyOn(fx);
    const alice = freshAccount();
    const holder = freshAccount();
    fx.chain.mint(alice.address, 50n);
    fx.chain.mint(holder.address, 30n);
    fx.chain.delegate(alice.address, alice.address);
    fx.chain.delegate(holder.address, alice.address);
    settle(fx);

    const fields = {
      name: '  Alice   Example ',
      statement: '# Why me\r\n\r\nI read **every** proposal.',
      links: ['https://example.org/alice', 'http://forum.example.org/u/alice'],
    };
    const typed = await fx.api('POST', '/api/delegates/typed-data', { body: { delegate: alice.address, ...fields } });
    assert.equal(typed.json.typedData.primaryType, 'DelegateProfile');
    assert.equal(typed.json.typedData.domain.name, 'ZK-Voting Delegate Profile');
    assert.equal(typed.json.typedData.domain.chainId, fx.chain.chainId);
    assert.equal(typed.json.normalized.name, 'Alice Example');
    assert.equal(typed.json.typedData.message.token, fx.chain.token);
    assert.equal(typed.json.digest, hashTypedData(typed.json.typedData));

    const first = await publish(fx, alice, fields);
    assert.equal(first.status, 201, first.text);
    assert.equal(first.json.profile.revision, 1);
    assert.equal(first.json.profile.sigKind, 'eoa');
    assert.equal(first.json.profile.name, 'Alice Example');
    assert.equal(first.json.profile.statement, '# Why me\n\nI read **every** proposal.');

    const list = await fx.api('GET', '/api/delegates');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.delegates.length, 1);
    assert.equal(list.json.delegates[0].votingPower, '80');
    assert.equal(list.json.delegates[0].delegators, 2);
    assert.equal(list.json.delegatorCounts, 'ready');

    // Same issuedAt again is refused; a newer one replaces the profile.
    const replay = await publish(fx, alice, fields);
    assert.equal(replay.status, 409);
    assert.equal(replay.json.code, 'STALE_PROFILE');
    fx.clock.t += 10;
    const second = await publish(fx, alice, { ...fields, name: 'Alice v2' });
    assert.equal(second.status, 201, second.text);
    assert.equal(second.json.profile.revision, 2);
    assert.equal(second.json.profile.name, 'Alice v2');
    const older = await publish(fx, alice, fields, { issuedAt: fx.clock.t - 5 });
    assert.equal(older.json.code, 'STALE_PROFILE');

    // Wrong signer, unsafe link, stale signature, empty address.
    fx.clock.t += 10;
    const mallory = freshAccount();
    const forged = await publish(fx, alice, { ...fields, name: 'Forged' }, { signer: mallory });
    assert.equal(forged.status, 400);
    assert.equal(forged.json.code, 'BAD_SIGNATURE');
    const js = await fx.api('POST', '/api/delegates/typed-data', {
      body: { delegate: alice.address, name: 'x', links: ['javascript:alert(1)'] },
    });
    assert.equal(js.status, 400);
    assert.equal(js.json.code, 'BAD_PROFILE');
    const old = await publish(fx, alice, fields, { issuedAt: fx.clock.t - 90_000 });
    assert.equal(old.json.code, 'BAD_ISSUED_AT');
    const empty = await publish(fx, mallory, { name: 'Spam' });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, 'NO_BALANCE');

    // Withdraw: signed by the delegate, after the profile.
    fx.clock.t += 10;
    const wTyped = await fx.api('POST', '/api/delegates/typed-data', {
      body: { delegate: alice.address, withdraw: true, issuedAt: fx.clock.t },
    });
    assert.equal(wTyped.json.typedData.primaryType, 'DelegateProfileWithdrawal');
    const badWithdraw = await fx.api('POST', `/api/delegates/${alice.address}/withdraw`, {
      body: { issuedAt: fx.clock.t, signature: await mallory.signTypedData(wTyped.json.typedData) },
    });
    assert.equal(badWithdraw.json.code, 'BAD_SIGNATURE');
    const withdrawn = await fx.api('POST', `/api/delegates/${alice.address}/withdraw`, {
      body: { issuedAt: fx.clock.t, signature: await alice.signTypedData(wTyped.json.typedData) },
    });
    assert.equal(withdrawn.status, 200, withdrawn.text);
    assert.ok(withdrawn.json.profile.withdrawn);
    assert.equal(withdrawn.json.profile.name, null);
    assert.equal(fx.store.getDelegateProfile(alice.address).statement, '');
    assert.equal((await fx.api('GET', '/api/delegates')).json.delegates.length, 0);
    const one = await fx.api('GET', `/api/delegates/${alice.address}`);
    assert.equal(one.status, 200);
    assert.ok(one.json.profile.withdrawn);
    assert.equal(one.json.votingPower, '80');

    // A profile signed before the withdrawal cannot come back; a newer one can.
    const back = await publish(fx, alice, fields, { issuedAt: fx.clock.t - 1 });
    assert.equal(back.json.code, 'STALE_PROFILE');
    fx.clock.t += 1;
    const again = await publish(fx, alice, fields);
    assert.equal(again.status, 201, again.text);
    assert.equal(again.json.profile.revision, 3);
    assert.equal(again.json.profile.withdrawn, null);

    for (const name of calls) assert.equal(WRITE_METHODS.has(name), false, `the Node called ${name}`);
    assert.ok(calls.includes('getPastVotes'));
  });

  test('site owner hides a profile with a public reason, logged in the site audit log', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const bob = freshAccount();
    fx.chain.mint(bob.address, 5n);
    settle(fx);
    const made = await publish(fx, bob, { name: 'Bob', statement: 'Hello' });
    assert.equal(made.status, 201, made.text);

    const anon = await fx.api('POST', `/api/delegates/${bob.address}/moderation`, { body: { reason: 'spam spam' } });
    assert.equal(anon.status, 401);
    const clerk = await login(fx.api, 'clerk1', 'clerk');
    const notOwner = await fx.api('POST', `/api/delegates/${bob.address}/moderation`, {
      jar: clerk.jar,
      body: { reason: 'spam spam' },
    });
    assert.equal(notOwner.status, 403);
    const admin = await login(fx.api, 'admin');
    const noReason = await fx.api('POST', `/api/delegates/${bob.address}/moderation`, { jar: admin.jar, body: {} });
    assert.equal(noReason.json.code, 'REASON_REQUIRED');
    const hidden = await fx.api('POST', `/api/delegates/${bob.address}/moderation`, {
      jar: admin.jar,
      body: { reason: 'Impersonates another delegate' },
    });
    assert.equal(hidden.status, 200, hidden.text);

    assert.equal((await fx.api('GET', '/api/delegates')).json.delegates.length, 0);
    const pub = await fx.api('GET', `/api/delegates/${bob.address}`);
    assert.equal(pub.json.profile.hidden.reason, 'Impersonates another delegate');
    assert.equal(pub.json.profile.name, null);
    assert.equal(pub.json.profile.statement, null);
    const ownerView = await fx.api('GET', '/api/delegates?hidden=include', { jar: admin.jar });
    assert.equal(ownerView.json.delegates[0].name, 'Bob');

    // Re-signing does not undo moderation.
    fx.clock.t += 5;
    const resigned = await publish(fx, bob, { name: 'Bob again' });
    assert.equal(resigned.status, 201);
    assert.ok(resigned.json.profile.hidden);

    const shown = await fx.api('POST', `/api/delegates/${bob.address}/moderation`, {
      jar: admin.jar,
      body: { hidden: false },
    });
    assert.equal(shown.json.profile.hidden, null);
    assert.equal((await fx.api('GET', '/api/delegates')).json.delegates[0].name, 'Bob again');
    const audit = fx.store.data.siteAudit.filter((row) => row.scope === 'delegates').map((row) => row.reason);
    assert.deepEqual(audit, ['delegate.hide', 'delegate.unhide']);
  });

  test('a contract wallet publishes a profile through ERC-1271', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const owner = freshAccount();
    const wallet = '0x00000000000000000000000000000000000c0de1';
    let seenDigest = null;
    fx.chain.setContractWallet(wallet, async (hash, sig) => {
      seenDigest = hash;
      return sig === '0x1234';
    });
    fx.chain.mint(wallet, 9n);
    settle(fx);
    const typed = await fx.api('POST', '/api/delegates/typed-data', { body: { delegate: wallet, name: 'DAO multisig' } });
    const bad = await fx.api('POST', '/api/delegates', {
      body: { delegate: wallet, name: 'DAO multisig', issuedAt: typed.json.issuedAt, signature: await owner.signTypedData(typed.json.typedData) },
    });
    assert.equal(bad.json.code, 'BAD_SIGNATURE');
    const ok = await fx.api('POST', '/api/delegates', {
      body: { delegate: wallet, name: 'DAO multisig', issuedAt: typed.json.issuedAt, signature: '0x1234' },
    });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.json.profile.sigKind, 'erc1271');
    assert.equal(seenDigest, typed.json.digest);
  });
});

describe('gasless delegation queue (delegateBySig)', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('verify a signed delegation: good, wrong signer, stale nonce, expired, contract-wallet signature', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const holder = freshAccount();
    const delegate = freshAccount();
    fx.chain.mint(holder.address, 40n);
    settle(fx);

    const signed = await signDelegation(fx, holder, delegate.address);
    assert.equal(signed.typed.typedData.domain.name, 'Test Token');
    assert.equal(signed.typed.typedData.domain.verifyingContract, fx.chain.token);
    assert.equal(signed.typed.nonce, '0');

    const wrong = await signDelegation(fx, holder, delegate.address, { signer: freshAccount() });
    const refused = await fx.api('POST', '/api/delegates/delegations', { body: wrong.body });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.code, 'BAD_SIGNATURE');

    const staleNonce = await signDelegation(fx, holder, delegate.address, { nonce: 3n });
    const stale = await fx.api('POST', '/api/delegates/delegations', { body: staleNonce.body });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'STALE_NONCE');

    const past = await fx.api('POST', '/api/delegates/delegations', { body: { ...signed.body, expiry: fx.clock.t - 1 } });
    assert.equal(past.json.code, 'EXPIRED');
    const tooSoon = await fx.api('GET', `/api/delegates/delegation-typed-data?holder=${holder.address}&delegatee=${delegate.address}&expiry=${fx.clock.t + 30}`);
    assert.equal(tooSoon.json.code, 'EXPIRED');

    const contractSig = await fx.api('POST', '/api/delegates/delegations', { body: { ...signed.body, signature: '0x1234' } });
    assert.equal(contractSig.json.code, 'BAD_SIGNATURE');
    const zero = await fx.api('GET', `/api/delegates/delegation-typed-data?holder=${holder.address}&delegatee=0x0000000000000000000000000000000000000000`);
    assert.equal(zero.json.code, 'BAD_ADDRESS');

    const ok = await fx.api('POST', '/api/delegates/delegations', { body: signed.body });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.json.delegation.status, 'pending');
    assert.equal(ok.json.delegation.digest, signed.typed.digest);
    const same = await fx.api('POST', '/api/delegates/delegations', { body: signed.body });
    assert.equal(same.status, 200);
    assert.equal(same.json.created, false);

    const broke = freshAccount();
    const noTokens = await signDelegation(fx, broke, delegate.address);
    const empty = await fx.api('POST', '/api/delegates/delegations', { body: noTokens.body });
    assert.equal(empty.json.code, 'NO_BALANCE');
  });

  test('queue status: done after delegateBySig, stale when the nonce is used elsewhere, expired, superseded', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const calls = spyOn(fx);
    const h1 = freshAccount();
    const h2 = freshAccount();
    const h3 = freshAccount();
    const del = freshAccount();
    const other = freshAccount();
    for (const h of [h1, h2, h3]) fx.chain.mint(h.address, 10n);
    settle(fx);

    // h1 → del, submitted on chain by "the delegate".
    const s1 = await signDelegation(fx, h1, del.address);
    assert.equal((await fx.api('POST', '/api/delegates/delegations', { body: s1.body })).status, 201);
    // h2 → del, then h2 signs again to `other` with the same nonce: the first is superseded.
    const s2a = await signDelegation(fx, h2, del.address);
    assert.equal((await fx.api('POST', '/api/delegates/delegations', { body: s2a.body })).status, 201);
    const s2b = await signDelegation(fx, h2, other.address);
    assert.equal((await fx.api('POST', '/api/delegates/delegations', { body: s2b.body })).status, 201);
    // h3 → del, short expiry.
    const s3 = await signDelegation(fx, h3, del.address, { expiry: fx.clock.t + 700 });
    assert.equal((await fx.api('POST', '/api/delegates/delegations', { body: s3.body })).status, 201);

    const page = await fx.api('GET', `/api/delegates/${del.address}`);
    assert.equal(page.status, 200, page.text);
    assert.equal(page.json.profile, null);
    const byHolder = Object.fromEntries(page.json.delegations.map((row) => [row.holder, row.status]));
    assert.equal(byHolder[h1.address], 'pending');
    assert.equal(byHolder[h2.address], 'superseded');
    assert.equal(byHolder[h3.address], 'pending');
    const listed = await fx.api('GET', '/api/delegates');
    assert.equal(listed.json.pendingTotal, 3);

    // The browser builds delegateBySig calldata itself from the queue entry.
    const entry = page.json.delegations.find((row) => row.holder === h1.address);
    const data = delegateBySigCall(entry);
    assert.ok(data.startsWith(SELECTORS.delegateBySig));
    const viemData = encodeFunctionData({
      abi: parseAbi(['function delegateBySig(address,uint256,uint256,uint8,bytes32,bytes32)']),
      functionName: 'delegateBySig',
      args: [entry.delegatee, BigInt(entry.nonce), BigInt(entry.expiry), entry.v, entry.r, entry.s],
    });
    assert.equal(data, viemData.toLowerCase());

    // Someone submits h1's signature; h2 spends its nonce on `other` directly.
    await fx.chain.delegateBySig(entry.delegatee, entry.nonce, entry.expiry, entry.v, entry.r, entry.s);
    const p2 = parseSignature(s2b.body.signature);
    await fx.chain.delegateBySig(other.address, s2b.body.nonce, s2b.body.expiry, p2.v, p2.r, p2.s);
    settle(fx);
    // h3 spends its nonce on another signature (to `other`): its queued one for del is stale.
    const s3other = await signDelegation(fx, h3, other.address);
    const p3 = parseSignature(s3other.body.signature);
    await fx.chain.delegateBySig(other.address, s3other.body.nonce, s3other.body.expiry, p3.v, p3.r, p3.s);
    settle(fx);

    // Checked lazily, at most every 15 seconds.
    fx.clock.t += 20;
    const after1 = await fx.api('GET', `/api/delegates/delegations?delegatee=${del.address}&status=all`);
    const status1 = Object.fromEntries(after1.json.delegations.map((row) => [row.holder, row.status]));
    assert.equal(status1[h1.address], 'done');
    assert.equal(status1[h3.address], 'stale');
    assert.equal(fx.store.listDelegations().find((row) => row.holder === h1.address).status, 'done');
    const otherQueue = await fx.api('GET', `/api/delegates/delegations?delegatee=${other.address}&status=all`);
    assert.equal(otherQueue.json.delegations[0].status, 'done');
    assert.equal((await fx.api('GET', '/api/delegates/delegations')).json.delegations.length, 0);

    // A replay of the used signature is refused: the nonce moved on.
    const replay = await fx.api('POST', '/api/delegates/delegations', { body: s1.body });
    assert.equal(replay.json.code, 'STALE_NONCE');

    // Expiry.
    const h4 = freshAccount();
    fx.chain.mint(h4.address, 1n);
    settle(fx);
    const s4 = await signDelegation(fx, h4, del.address, { expiry: fx.clock.t + 700 });
    assert.equal((await fx.api('POST', '/api/delegates/delegations', { body: s4.body })).status, 201);
    fx.clock.t += 800;
    const after2 = await fx.api('GET', `/api/delegates/delegations?holder=${h4.address}&status=all`);
    assert.equal(after2.json.delegations[0].status, 'expired');

    for (const name of calls) assert.equal(WRITE_METHODS.has(name), false, `the Node called ${name}`);
    assert.ok(calls.includes('nonces'));
  });

  test('without ERC-5267 the domain falls back to name(), version 1, chain id and the token', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const chain = createMemoryTokenChain({ chainId: 31337, eip5267: false, name: 'Legacy Votes' });
    fx.registry.inject(chain.chainId, chain);
    const holder = freshAccount();
    const del = freshAccount();
    chain.mint(holder.address, 3n);
    chain.mine();
    const res = await fx.api('GET', `/api/delegates/delegation-typed-data?holder=${holder.address}&delegatee=${del.address}`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.typedData.domain, {
      name: 'Legacy Votes',
      version: '1',
      chainId: 31337,
      verifyingContract: chain.token,
    });
    const message = { ...res.json.typedData.message, nonce: 0n, expiry: BigInt(res.json.typedData.message.expiry) };
    const signature = await holder.signTypedData({ ...res.json.typedData, message });
    const posted = await fx.api('POST', '/api/delegates/delegations', {
      body: { holder: holder.address, delegatee: del.address, nonce: '0', expiry: res.json.expiry, signature },
    });
    assert.equal(posted.status, 201, posted.text);
    const p = parseSignature(signature);
    assert.equal(await chain.delegateBySig(del.address, 0n, res.json.expiry, p.v, p.r, p.s), holder.address);
  });

  test('routes are absent when polls are off', async () => {
    const off = await startPollNode({ pollsEnabled: false });
    stops.push(() => off.stop());
    assert.equal((await off.api('GET', '/api/delegates')).status, 404);
  });
});
