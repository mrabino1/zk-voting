// NOT FOR PROFIT — token polls under pressure: many requests at once, slow RPC answers,
// refused edits, ambiguous options, and errors that must not show the RPC key.

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { castBallot, proposePoll, updatePoll } from '../src/polls.mjs';
import { ballotTypedData, canonicalPollParams, hashCanonical } from '../src/pollTypedData.mjs';
import { limitPerMinute } from '../src/rateLimit.mjs';
import { createViemTokenSource } from '../src/tokenSource.mjs';
import { computeWeightedIrv, tallyWeightedByType } from '../src/weightedTally.mjs';
import { verifyPollBundle } from '../../../tools/auditor/verifyPoll.mjs';
import { freshAccount, login, startPollNode } from './poll-fixture.mjs';
import { createChainModel, serveModel } from './token-rpc-fixture.mjs';

const HOUR = 3600;
const AB = [
  { id: 'a', label: 'Fund the library' },
  { id: 'b', label: 'Fund the park' },
];

const refused = (code) => (err) => {
  assert.equal(err?.extra?.code, code, `${err?.extra?.code}: ${err?.message}`);
  return true;
};

describe('token poll integrity', () => {
  const stops = [];
  after(async () => {
    for (const stop of stops) await stop();
  });

  async function node(options) {
    const fx = await startPollNode(options);
    stops.push(() => fx.stop());
    fx.deps = {
      store: fx.store,
      config: fx.config ?? fx.app.locals.config,
      tokenRegistry: fx.registry,
      explorer: fx.explorer,
    };
    return fx;
  }

  /** The token source, except that `method` waits until the test opens the gate. */
  function gate(fx, method) {
    let open;
    let reached;
    const opened = new Promise((resolve) => (open = resolve));
    const waiting = new Promise((resolve) => (reached = resolve));
    const slow = new Proxy(fx.chain, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop !== method) return value;
        return async (...args) => {
          reached();
          await opened;
          return value.apply(target, args);
        };
      },
    });
    fx.registry.inject(fx.chain.chainId, slow);
    return { waiting, open: () => (open(), fx.registry.inject(fx.chain.chainId, fx.chain)) };
  }

  async function openPoll(fx, extra = {}) {
    const admin = await login(fx.api, 'admin');
    const created = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: { title: 'Where should the money go?', pollType: 'plurality', options: AB, startTime: fx.clock.t - 10, cutoffTime: fx.clock.t + 400, ...extra },
    });
    assert.equal(created.status, 201, created.text);
    const scheduled = await fx.api('POST', `/api/polls/${created.json.poll.id}/schedule`, { jar: admin.jar, body: { startNow: true } });
    assert.equal(scheduled.status, 200, scheduled.text);
    return { admin, poll: scheduled.json };
  }

  async function signed(poll, account, choices, issuedAt) {
    const choiceIndexes = choices.map((id) => poll.options.findIndex((o) => o.id === id));
    const typed = ballotTypedData(poll, { voter: account.address, choiceIndexes, issuedAt });
    return { voter: account.address, pollId: poll.id, choices, issuedAt, sig: await account.signTypedData(typed) };
  }

  test('option ids are plain words, labels differ, and "Abstain" is not offered twice', async () => {
    const fx = await node();
    const admin = await login(fx.api, 'admin');
    const create = (options) =>
      fx.api('POST', '/api/polls', {
        jar: admin.jar,
        body: { title: 'T', pollType: 'plurality', options, startTime: fx.clock.t + 10, cutoffTime: fx.clock.t + 400 },
      });
    for (const id of ['1', '0', '__proto__', 'constructor', 'toString', 'a,b', 'a b', '-a', 'x'.repeat(41)]) {
      const res = await create([{ id, label: 'One' }, { id: 'b', label: 'Two' }]);
      assert.equal(res.status, 400, `${id}: ${res.text}`);
      assert.match(res.json.error, /id must start with a letter/);
    }
    assert.match((await create([{ id: 'a', label: 'Yes' }, { id: 'A', label: 'No' }])).json.error, /duplicate option id/);
    assert.match((await create([{ id: 'a', label: 'Yes' }, { id: 'b', label: ' yes ' }])).json.error, /both called/);
    assert.match((await create([{ id: 'a', label: 'Yes' }, { id: 'b', label: 'ABSTAIN' }])).json.error, /Abstain is added/);
    assert.equal((await create(['Yes', 'No'])).status, 201);
  });

  test('an older poll with number ids counts the option the voter named', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx);
    const live = fx.store.getPoll(poll.id);
    live.options = [{ id: '1', label: 'First' }, { id: '0', label: 'Second' }, live.options.at(-1)];
    const typed = await fx.api('POST', `/api/polls/${poll.id}/typed-data`, { body: { address: voter.address, choices: ['1'] } });
    assert.deepEqual(typed.json.choiceIndexes, [0], 'the id "1", not the second option');
    assert.deepEqual(typed.json.typedData.message.labels, ['First']);
    const byIndex = await fx.api('POST', `/api/polls/${poll.id}/typed-data`, { body: { address: voter.address, choices: [1] } });
    assert.deepEqual(byIndex.json.typedData.message.labels, ['Second']);
  });

  test('counting never trips over an option id, and ties are broken the same in every language', () => {
    const odd = tallyWeightedByType('plurality', ['__proto__', 'b'], [{ choices: ['__proto__'], weight: 7n }]);
    assert.equal(odd.winner, '__proto__');
    assert.equal(odd.counts.__proto__, 7n);
    // "aa" sorts after "z" in Danish and before it everywhere else.
    const tie = tallyWeightedByType('plurality', ['z', 'aa'], [{ choices: ['z'], weight: 1n }, { choices: ['aa'], weight: 1n }]);
    assert.equal(tie.tie, true);
    assert.equal(tie.winner, 'aa');
    const irv = computeWeightedIrv(['z', 'aa'], [{ choices: ['z'], weight: 1n }, { choices: ['aa'], weight: 1n }]);
    assert.equal(irv.winner, 'aa');
  });

  test('Abstain stands alone, also in a ranking', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx, { pollType: 'ranked_irv', options: ['One', 'Two', 'Three'] });
    const cast = async (choices) => fx.api('POST', `/api/polls/${poll.id}/ballots`, { body: await signed(poll, voter, choices, fx.clock.t) });
    for (const choices of [['abstain', 'o1'], ['o1', 'o2', 'o3', 'abstain']]) {
      const res = await cast(choices);
      assert.equal(res.status, 400, res.text);
      assert.match(res.json.error, /Abstain must be the only choice/);
    }
    const partial = await cast(['o2']);
    assert.equal(partial.status, 201, `a voter need not rank every option: ${partial.text}`);
  });

  test('the wallet shows the title and the chosen labels, and the signature covers the rules', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx);
    const typed = await fx.api('GET', `/api/polls/${poll.id}/typed-data?address=${voter.address}&choices=b`);
    const { message, domain } = typed.json.typedData;
    assert.equal(domain.version, '3');
    assert.equal(message.title, 'Where should the money go?');
    assert.deepEqual(message.labels, ['Fund the park']);
    assert.equal(message.pollParamsHash, poll.pollParamsHash);

    const multi = await openPoll(fx, {
      questions: [
        { id: 'q1', prompt: 'Rank them', pollType: 'ranked_irv', options: ['One', 'Two'] },
        { id: 'q2', prompt: 'Split it', pollType: 'weighted', options: ['Red', 'Blue'] },
      ],
    });
    const answers = [
      { questionId: 'q2', choices: ['o2', 'o1'], shares: [3, 1] },
      { questionId: 'q1', choices: ['o2', 'o1'] },
    ];
    const both = await fx.api('POST', `/api/polls/${multi.poll.id}/typed-data`, { body: { address: voter.address, answers } });
    assert.equal(both.status, 200, both.text);
    assert.deepEqual(
      both.json.typedData.message.answers.map((a) => [a.questionText, a.labels, a.shares]),
      [['Rank them', ['Two', 'One'], []], ['Split it', ['Blue', 'Red'], [3, 1]]],
    );
    const twice = await fx.api('POST', `/api/polls/${multi.poll.id}/typed-data`, {
      body: { address: voter.address, answers: [answers[0], { ...answers[1], questionId: 'q2' }] },
    });
    assert.equal(twice.status, 400);
  });

  test('a poll from before this message keeps the old one, and its pack still checks', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { poll } = await openPoll(fx);
    const live = fx.store.getPoll(poll.id);
    delete live.signatureFormat;
    live.pollParamsHash = hashCanonical(canonicalPollParams(live));
    const typed = await fx.api('GET', `/api/polls/${poll.id}/typed-data?address=${voter.address}&choices=b`);
    assert.equal(typed.json.typedData.domain.version, '1');
    assert.equal('title' in typed.json.typedData.message, false);
    const cast = await fx.api('POST', `/api/polls/${poll.id}/ballots`, { body: await signed(live, voter, ['b'], fx.clock.t) });
    assert.equal(cast.status, 201, cast.text);
    const pack = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
    const report = await verifyPollBundle(pack, { offline: true });
    assert.equal(report.ok, true, report.errors.join('; '));
    assert.match(report.notChecked.join(' '), /older than signature format 3/);
  });

  test('a refused edit changes nothing, and an edit cannot bring back a cancelled poll', async () => {
    const fx = await node();
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const admin = await login(fx.api, 'admin');
    const created = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: { title: 'Before', pollType: 'plurality', options: AB, startTime: fx.clock.t + 100, cutoffTime: fx.clock.t + 400 },
    });
    const { id } = created.json.poll;
    await fx.api('POST', `/api/polls/${id}/schedule`, { jar: admin.jar });
    const before = JSON.stringify(fx.store.getPoll(id));
    const bad = await fx.api('PATCH', `/api/polls/${id}`, { jar: admin.jar, body: { title: 'After', jurisdictionId: 'nowhere' } });
    assert.equal(bad.status, 400);
    assert.equal(JSON.stringify(fx.store.getPoll(id)), before);

    const user = fx.store.data.users.find((u) => u.handle === 'admin');
    const slow = gate(fx, 'probeToken');
    const edit = updatePoll(fx.deps, user, id, { title: 'After' });
    await slow.waiting;
    const cancelled = await fx.api('POST', `/api/polls/${id}/cancel`, { jar: admin.jar, body: { reason: 'Wrong treasury address' } });
    assert.equal(cancelled.status, 200, cancelled.text);
    slow.open();
    await assert.rejects(edit, refused('POLL_CHANGED'));
    assert.equal((await fx.api('GET', `/api/polls/${id}`)).json.state, 'CANCELLED');
  });

  test('an announced snapshot time does not move', async () => {
    const fx = await node();
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const admin = await login(fx.api, 'admin');
    const snapshotTime = fx.clock.t + HOUR;
    const created = await fx.api('POST', '/api/polls', {
      jar: admin.jar,
      body: {
        title: 'T', pollType: 'plurality', weightSource: 'erc20_votes', options: AB, snapshotTime,
        startTime: snapshotTime + 60, cutoffTime: snapshotTime + 600,
      },
    });
    const { id } = created.json.poll;
    assert.equal((await fx.api('POST', `/api/polls/${id}/schedule`, { jar: admin.jar })).json.state, 'ANNOUNCED');
    const moved = await fx.api('PATCH', `/api/polls/${id}`, { jar: admin.jar, body: { snapshotTime: fx.clock.t + 60 } });
    assert.equal(moved.status, 409, moved.text);
    assert.equal(moved.json.code, 'SNAPSHOT_ANNOUNCED');
    assert.equal(fx.store.getPoll(id).snapshotTime, snapshotTime);
    const title = await fx.api('PATCH', `/api/polls/${id}`, { jar: admin.jar, body: { title: 'Better words' } });
    assert.equal(title.status, 200, title.text);
  });

  test('ten proposals at once: only as many as one address may have', async () => {
    const fx = await node({ pollProposals: { mode: 'holders', threshold: '10%', minDelaySeconds: HOUR, maxActivePerProposer: 2, maxActive: 3 } });
    const whales = [freshAccount(), freshAccount()];
    for (const w of whales) fx.chain.mint(w.address, 500n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const draft = (title, extra = {}) => ({
      title, pollType: 'plurality', options: ['Yes', 'No'],
      startTime: fx.clock.t + 2 * HOUR, cutoffTime: fx.clock.t + 2 * HOUR + 2 * 86400, ...extra,
    });
    const body = async (account, params) => {
      const typed = await fx.api('POST', '/api/polls/proposals/typed-data', { body: { proposer: account.address, params, issuedAt: fx.clock.t } });
      if (typed.status !== 200) return typed;
      const { message } = typed.json.typedData;
      const sig = await account.signTypedData({ ...typed.json.typedData, message: { ...message, issuedAt: BigInt(message.issuedAt) } });
      return { proposer: account.address, params, issuedAt: fx.clock.t, sig };
    };
    const ten = await Promise.all(Array.from({ length: 10 }, (_, i) => body(whales[0], draft(`Poll ${i}`))));
    const done = await Promise.allSettled(ten.map((b) => proposePoll(fx.deps, b)));
    assert.equal(done.filter((r) => r.status === 'fulfilled').length, 2);
    for (const r of done) if (r.status === 'rejected') refused('PROPOSAL_LIMIT')(r.reason);
    assert.equal(fx.store.listPolls().length, 2);

    // The tokens can move to the next wallet, so the site has a limit too.
    const more = await Promise.allSettled([1, 2].map(async (n) => proposePoll(fx.deps, await body(whales[1], draft(`Other ${n}`)))));
    assert.equal(more.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(fx.store.listPolls().length, 3);

    const quadratic = await body(whales[1], draft('Q', { weighting: 'quadratic' }));
    assert.equal(quadratic.status, 400, 'the proposer could split their own tokens');
    const secret = await body(whales[1], draft('S', { weightSource: 'erc20_votes' }));
    assert.equal(secret.status, 400);
    assert.match(secret.json.error, /snapshot time in the future/);
  });

  test('a proposal that cannot be scheduled leaves nothing behind', async () => {
    const fx = await node({ pollProposals: { mode: 'holders', threshold: '10%', minDelaySeconds: HOUR } });
    const whale = freshAccount();
    fx.chain.mint(whale.address, 500n);
    fx.chain.mine({ timestamp: 1_700_000_050n, finalized: true });
    const params = {
      title: 'P', pollType: 'plurality', options: ['Yes', 'No'],
      startTime: fx.clock.t + 2 * HOUR, cutoffTime: fx.clock.t + 2 * HOUR + 2 * 86400,
    };
    const typed = await fx.api('POST', '/api/polls/proposals/typed-data', { body: { proposer: whale.address, params, issuedAt: fx.clock.t } });
    const { message } = typed.json.typedData;
    const sig = await whale.signTypedData({ ...typed.json.typedData, message: { ...message, issuedAt: BigInt(message.issuedAt) } });
    const body = { proposer: whale.address, params, issuedAt: fx.clock.t, sig };
    let probes = 0;
    fx.registry.inject(fx.chain.chainId, new Proxy(fx.chain, {
      get(target, prop) {
        if (prop !== 'probeToken') return target[prop];
        return async (...args) => {
          probes += 1;
          if (probes === 2) throw new Error('the provider went away');
          return target.probeToken(...args);
        };
      },
    }));
    const failed = await fx.api('POST', '/api/polls/proposals', { body });
    assert.ok(failed.status >= 500, failed.text);
    assert.equal(fx.store.listPolls().length, 0);
    const again = await fx.api('POST', '/api/polls/proposals', { body });
    assert.equal(again.status, 201, 'the same signature can be sent again');
  });

  test('a ballot that waited for the RPC is stored only if the poll is still open', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    const slow = gate(fx, 'balanceAt');
    const late = castBallot(fx.deps, await signed(poll, voter, ['a'], fx.clock.t));
    await slow.waiting;
    await fx.api('POST', `/api/polls/${poll.id}/cancel`, { jar: admin.jar, body: { reason: 'Wrong question' } });
    slow.open();
    await assert.rejects(late, refused('POLL_NOT_OPEN'));
    assert.equal(fx.store.listPollBallots(poll.id).length, 0);
  });

  test('two ballots of one address at the same moment: one is kept, and a replacement is never undone', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const once = await openPoll(fx);
    const both = await Promise.allSettled(
      ['a', 'b'].map(async (id) => castBallot(fx.deps, await signed(once.poll, voter, [id], fx.clock.t))),
    );
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    refused('ALREADY_VOTED')(both.find((r) => r.status === 'rejected').reason);

    const again = await openPoll(fx, { allowRevote: true });
    // The first ballot is stored, and its explorer entry is still being written when the second arrives.
    let release;
    let reached;
    const held = new Promise((resolve) => (release = resolve));
    const atExplorer = new Promise((resolve) => (reached = resolve));
    const slowExplorer = {
      append: (...args) => fx.explorer.append(...args),
      recordPollVote: async (...args) => {
        reached();
        await held;
        return fx.explorer.recordPollVote(...args);
      },
    };
    const first = castBallot({ ...fx.deps, explorer: slowExplorer }, await signed(again.poll, voter, ['a'], fx.clock.t));
    await atExplorer;
    fx.clock.t += 5;
    await castBallot(fx.deps, await signed(again.poll, voter, ['b'], fx.clock.t));
    release();
    await first;
    const kept = fx.store.listPollBallots(again.poll.id);
    assert.equal(kept.length, 1);
    assert.deepEqual(kept[0].choices, ['b'], 'the newer choice stays');
    const ahead = await signed(again.poll, voter, ['a'], fx.clock.t + 390);
    await assert.rejects(castBallot(fx.deps, ahead), refused('STALE_BALLOT'));
  });

  test('a ballot behind the close block is refused, and one already stored does not block the tally', async () => {
    const fx = await node();
    const [early, late] = [freshAccount(), freshAccount()];
    fx.chain.mint(early.address, 10n);
    fx.chain.mint(late.address, 4n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    for (const [who, id] of [[early, 'a'], [late, 'b']]) await castBallot(fx.deps, await signed(poll, who, [id], fx.clock.t));
    // The chain has passed the cutoff; this server's clock is a little behind.
    const next = fx.chain.mine({ timestamp: BigInt(poll.cutoffTime) });
    const third = freshAccount();
    await assert.rejects(async () => castBallot(fx.deps, await signed(poll, third, ['a'], fx.clock.t)), refused('POLL_NOT_OPEN'));
    // A ballot stored by an older version with such a block.
    fx.store.getPollBallot(poll.id, late.address).voteBlock = Number(next.number);
    fx.chain.finalizeThrough(next.number);
    fx.clock.t = Number(poll.cutoffTime);
    const tallied = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
    assert.equal(tallied.status, 200, tallied.text);
    assert.equal(tallied.json.participation, '14');
  });

  test('holdFrom start: tokens borrowed for the last minute count nothing, and the rule is signed and audited', async () => {
    const fx = await node();
    const [saver, borrower, lender] = [freshAccount(), freshAccount(), freshAccount()];
    fx.chain.mint(saver.address, 100n);
    fx.chain.mint(borrower.address, 5n);
    fx.chain.mint(lender.address, 1_000_000n);
    const opened = fx.chain.mine({ timestamp: 1_700_000_050n });
    const loose = await openPoll(fx);
    const strict = await openPoll(fx, { holdFrom: 'start' });
    assert.equal(strict.poll.holdFrom, 'start');
    assert.equal(loose.poll.holdFrom, 'vote');
    assert.equal(canonicalPollParams(strict.poll).holdFrom, 'start');
    assert.equal('holdFrom' in canonicalPollParams(loose.poll), false, 'older polls keep their hash');

    // Just before the close: borrow a million, vote in both, give it back after the close.
    fx.clock.t += 380;
    fx.chain.transfer(lender.address, borrower.address, 1_000_000n);
    fx.chain.mine({ timestamp: BigInt(fx.clock.t) });
    for (const { poll } of [loose, strict]) {
      await castBallot(fx.deps, await signed(poll, saver, ['a'], fx.clock.t));
      await castBallot(fx.deps, await signed(poll, borrower, ['b'], fx.clock.t));
    }
    const newcomer = freshAccount();
    fx.chain.transfer(lender.address, newcomer.address, 0n);
    const weight = await fx.api('GET', `/api/polls/${strict.poll.id}/weight?address=${borrower.address}`);
    assert.equal(weight.json.currentBalance, '1000005');
    assert.equal(weight.json.heldSinceStart, '5');
    assert.equal(weight.json.countedWeight, '5');
    fx.chain.mint(newcomer.address, 50n);
    fx.chain.mine({ timestamp: BigInt(fx.clock.t + 5) });
    await assert.rejects(async () => castBallot(fx.deps, await signed(strict.poll, newcomer, ['b'], fx.clock.t)), (err) => {
      refused('NO_BALANCE')(err);
      return /held since voting opened/.test(err.message);
    });

    const after = fx.chain.mine({ timestamp: BigInt(loose.poll.cutoffTime) + 100n });
    fx.chain.finalizeThrough(after.number);
    fx.clock.t = Number(after.timestamp);
    const outcome = {};
    for (const [name, { poll, admin }] of Object.entries({ loose, strict })) {
      const tallied = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
      assert.equal(tallied.status, 200, tallied.text);
      outcome[name] = tallied.json.winner;
      const pack = (await fx.api('GET', `/api/polls/${poll.id}/artifacts`)).json;
      const report = await verifyPollBundle(pack, { offline: false, source: fx.chain });
      assert.equal(report.status, 'verified', report.errors.join('; '));
      if (name === 'strict') {
        assert.equal(pack.poll.holdStartBlock, Number(opened.number));
        const forged = structuredClone(pack);
        forged.poll.holdStartBlock += 1;
        assert.equal((await verifyPollBundle(forged, { offline: false, source: fx.chain })).ok, false);
      }
    }
    assert.deepEqual(outcome, { loose: 'b', strict: 'a' });
    const votes = await fx.api('POST', '/api/polls', {
      jar: strict.admin.jar,
      body: { title: 'T', pollType: 'plurality', weightSource: 'erc20_votes', holdFrom: 'start', options: AB, startTime: fx.clock.t + 10, cutoffTime: fx.clock.t + 99 },
    });
    assert.equal(votes.status, 400);
  });

  test('a failing RPC never shows its address: not in the tally status, not to a voter', async () => {
    const fx = await node();
    const voter = freshAccount();
    fx.chain.mint(voter.address, 10n);
    fx.chain.mine({ timestamp: 1_700_000_050n });
    const { admin, poll } = await openPoll(fx);
    await castBallot(fx.deps, await signed(poll, voter, ['a'], fx.clock.t));
    const model = createChainModel();
    const rpc = await serveModel(model, { chainId: 31337, fail: () => ({ status: 403, body: 'key SECRET-PROVIDER-KEY-123456 is over its quota' }) });
    stops.push(() => rpc.close());
    fx.registry.inject(31337, createViemTokenSource({ chainId: 31337, primaryUrl: rpc.url }));
    const weight = await fx.api('GET', `/api/polls/${poll.id}/weight?address=${voter.address}`);
    assert.equal(weight.status, 503, weight.text);
    fx.clock.t = Number(poll.cutoffTime) + 5;
    const tally = await fx.api('POST', `/api/polls/${poll.id}/tally?wait=1`, { jar: admin.jar });
    const shown = await fx.api('GET', `/api/polls/${poll.id}/tally`);
    const operator = await fx.api('GET', `/api/polls/${poll.id}/tally`, { jar: admin.jar });
    assert.equal(shown.json.job.lastError.code, 'RPC_UNAVAILABLE');
    for (const res of [weight, tally, shown, operator]) {
      assert.doesNotMatch(res.text, /SECRET-PROVIDER-KEY/);
      assert.doesNotMatch(res.text, new RegExp(rpc.url.split('/')[2]));
    }
    assert.equal(shown.json.job.lastError.detail, undefined);
    assert.match(operator.json.job.lastError.detail, /403|quota/, 'the operator sees what the provider said');
  });

  test('requests that spend RPC calls are limited per visitor, and never for everyone behind a proxy together', () => {
    const run = (limit, ip, times) => {
      const middleware = limitPerMinute(limit);
      let blocked = 0;
      for (let i = 0; i < times; i += 1) middleware({ ip }, { setHeader() {} }, (err) => (blocked += err ? 1 : 0));
      return blocked;
    };
    assert.equal(run(10, '203.0.113.9', 15), 5);
    assert.equal(run(10, '172.18.0.2', 150), 0, 'a reverse proxy without TRUST_PROXY');
    assert.equal(run(10, '::ffff:10.0.0.4', 250), 50);
  });
});
