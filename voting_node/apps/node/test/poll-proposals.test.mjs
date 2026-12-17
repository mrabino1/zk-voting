// NOT FOR PROFIT — token polls proposed by ERC-20 holders (POLL_PROPOSERS).

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { pollProposalConfig } from '../src/config.mjs';
import { canonicalPollParams, hashCanonical } from '../src/pollTypedData.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';

const HOUR = 3600;

function params(fx, extra = {}) {
  return {
    title: 'Holder proposal',
    summary: 'Fund the docs sprint',
    pollType: 'plurality',
    options: ['Yes', 'No'],
    startTime: fx.clock.t + 2 * HOUR,
    cutoffTime: fx.clock.t + 2 * HOUR + 2 * 86400,
    ...extra,
  };
}

async function propose(fx, account, body, { issuedAt = fx.clock.t, sign = account, tamper = null } = {}) {
  const typed = await fx.api('POST', '/api/polls/proposals/typed-data', {
    body: { proposer: account.address, params: body, issuedAt },
  });
  if (typed.status !== 200) return typed;
  const msg = typed.json.typedData.message;
  const sig = await sign.signTypedData({
    domain: typed.json.typedData.domain,
    types: typed.json.typedData.types,
    primaryType: 'TokenPollProposal',
    message: { ...msg, issuedAt: BigInt(msg.issuedAt) },
  });
  return fx.api('POST', '/api/polls/proposals', {
    body: { proposer: account.address, params: tamper ? { ...body, ...tamper } : body, issuedAt, sig },
  });
}

describe('holder-proposed token polls', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  test('config: default is super_admin; bad values fall back safely', () => {
    const d = pollProposalConfig({});
    assert.equal(d.mode, 'super_admin');
    assert.equal(d.holders, false);
    assert.deepEqual(d.threshold, { kind: 'bps_of_supply', value: '100' });
    const h = pollProposalConfig({ mode: 'HOLDERS', threshold: '2.5%', weight: 'votes' });
    assert.equal(h.mode, 'holders');
    assert.equal(h.superAdmin, false);
    assert.deepEqual(h.threshold, { kind: 'bps_of_supply', value: '250' });
    assert.equal(h.weight, 'votes');
    assert.deepEqual(pollProposalConfig({ mode: 'both', threshold: '5000' }).threshold, { kind: 'absolute', value: '5000' });
    assert.equal(pollProposalConfig({ mode: 'anyone' }).mode, 'super_admin');
  });

  test('super_admin mode: holders are refused and the owner creates as before', async () => {
    const fx = await startPollNode();
    stops.push(() => fx.stop());
    const holder = freshAccount();
    fx.chain.mint(holder.address, 1000n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const res = await propose(fx, holder, params(fx));
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'PROPOSALS_DISABLED');
    const cfg = await fx.api('GET', '/api/config');
    assert.equal(cfg.json.pollProposals.mode, 'super_admin');
  });

  test('holders mode: threshold, signature binding, timing, limits, moderation', async () => {
    const fx = await startPollNode({
      pollProposals: { mode: 'holders', threshold: '10%', minDelaySeconds: HOUR, maxActivePerProposer: 1 },
    });
    stops.push(() => fx.stop());
    const whale = freshAccount();
    const minnow = freshAccount();
    const stranger = freshAccount();
    fx.chain.mint(whale.address, 900n);
    fx.chain.mint(minnow.address, 50n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });

    const cfg = await fx.api('GET', '/api/config');
    assert.equal(cfg.json.pollProposals.holders, true);
    assert.equal(cfg.json.pollProposals.superAdmin, false);

    // The site owner no longer creates polls in holders mode.
    const admin = await login(fx.api, 'admin');
    const owner = await fx.api('POST', '/api/polls', { jar: admin.jar, body: params(fx) });
    assert.equal(owner.status, 403);
    assert.equal(owner.json.code, 'PROPOSALS_BY_HOLDERS');

    const small = await propose(fx, minnow, params(fx));
    assert.equal(small.status, 403, small.text);
    assert.equal(small.json.code, 'BELOW_PROPOSAL_THRESHOLD');

    const soon = await propose(fx, whale, params(fx, { startTime: fx.clock.t + 60 }));
    assert.equal(soon.status, 400);
    assert.equal(soon.json.code, 'PROPOSAL_TIMING');

    const forged = await propose(fx, whale, params(fx), { sign: stranger });
    assert.equal(forged.status, 400);
    assert.equal(forged.json.code, 'BAD_SIGNATURE');

    // Changing the text after signing breaks the signature.
    const edited = await propose(fx, whale, params(fx), { tamper: { title: 'Something else' } });
    assert.equal(edited.status, 400);
    assert.equal(edited.json.code, 'BAD_SIGNATURE');

    const stale = await propose(fx, whale, params(fx), { issuedAt: fx.clock.t - 3600 });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'STALE_PROPOSAL');

    const ok = await propose(fx, whale, params(fx, { pollType: 'approval', options: ['A', 'B', 'C'], allowRevote: true }));
    assert.equal(ok.status, 201, ok.text);
    const poll = ok.json.poll;
    assert.equal(poll.state, 'SCHEDULED');
    assert.equal(poll.proposer, whale.address);
    assert.equal(poll.proposal.weight, '900');
    assert.equal(poll.proposal.threshold, '95', '10% of 950, rounded up');
    assert.equal(poll.audit, undefined, 'the public view has no audit trail');
    assert.equal(canonicalPollParams(poll).proposer, whale.address);
    assert.equal(hashCanonical(canonicalPollParams(poll)), poll.pollParamsHash);

    const second = await propose(fx, whale, params(fx, { title: 'Another' }));
    assert.equal(second.status, 409);
    assert.equal(second.json.code, 'PROPOSAL_LIMIT');

    // The owner moderates: no edits, but a public cancel works.
    const edit = await fx.api('PATCH', `/api/polls/${poll.id}`, { jar: admin.jar, body: { title: 'Owner edit' } });
    assert.equal(edit.status, 409);
    assert.equal(edit.json.code, 'HOLDER_POLL');
    const cancel = await fx.api('POST', `/api/polls/${poll.id}/cancel`, {
      jar: admin.jar,
      body: { reason: 'Spam: duplicate of an earlier poll' },
    });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal(cancel.json.state, 'CANCELLED');
    const again = await propose(fx, whale, params(fx, { title: 'Another' }));
    assert.equal(again.status, 201, 'a cancelled poll no longer counts toward the limit');
  });

  test('both mode keeps the owner and adds holders; votes weight uses delegation', async () => {
    const fx = await startPollNode({ pollProposals: { mode: 'both', threshold: '100', weight: 'votes' } });
    stops.push(() => fx.stop());
    const holder = freshAccount();
    fx.chain.mint(holder.address, 500n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const admin = await login(fx.api, 'admin');
    const owner = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: { ...params(fx), startTime: fx.clock.t + 10, cutoffTime: fx.clock.t + 400 },
    });
    assert.equal(owner.status, 201, owner.text);
    const undelegated = await propose(fx, holder, params(fx));
    assert.equal(undelegated.status, 403);
    assert.equal(undelegated.json.code, 'BELOW_PROPOSAL_THRESHOLD');
  });
});
