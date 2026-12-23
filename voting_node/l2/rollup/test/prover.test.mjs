// NOT FOR PROFIT — civic public good, not a commercial product.
// The operator driving the Rust prover service end to end: create an election, register a
// roll, take two voters' ballots (made as their browsers would), prove both batches down to
// the Keccak last layer L1 verifies (`FriBatchVerifier`), prove a forced ballot for L1, apply
// it from the L1 queue (and reject one proved against another roll), then restart from the
// state log and get the same state root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_BINARY, startProver } from '../prover.mjs';

const skip = existsSync(DEFAULT_BINARY) ? false : 'zkv_prover not built (cd voting_node/prover && cargo build --release)';
/** `FriVerifier.PROOF_LENGTH`. */
const PROOF_BYTES = 159_528;
const opts = { chainId: 11155111, rollup: `0x${'ab'.repeat(20)}`, shape: [4, 2, 2], testHelpers: true };

test('an election runs through the prover service and the state log replays', { skip, timeout: 1_800_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'zkv-prover-'));
  const stateLog = path.join(dir, 'state.log');
  const prover = await startProver({ ...opts, stateLog });
  try {
    const { joint_key } = await prover.request('test_key', { secret: '424242' });
    const voters = [
      { trapdoor: [1, 2, 3, 4], secret: [5, 6, 7, 8] },
      { trapdoor: [11, 12, 13, 14], secret: [15, 16, 17, 18] },
    ];
    await prover.create({ election_id: 7, config: `0x${'09'.repeat(32)}`, joint_key, question_sizes: [3], start: 50, cutoff: 500 });
    for (const v of voters) {
      const { commitment } = await prover.request('identity', v);
      await prover.register(7, commitment);
    }
    // Validation happens on arrival: a second CREATE for the same id is refused.
    await assert.rejects(
      prover.create({ election_id: 7, config: `0x${'09'.repeat(32)}`, joint_key, question_sizes: [3], start: 50, cutoff: 500 }),
      /exists/,
    );

    const b1 = await prover.seal(1, 100, path.join(dir, 'batch-1'));
    assert.equal(b1.priority_records.length, 3);
    assert.match(b1.commitment, /^0x[0-9a-f]{64}$/);
    assert.equal(b1.proof.length, 2 + 2 * PROOF_BYTES);
    assert.equal(readFileSync(path.join(dir, 'batch-1', 'proof.bin')).toString('hex'), b1.proof.slice(2));

    for (const [i, v] of voters.entries()) {
      const ballot = await prover.request('voter_prove', { election_id: 7, ...v, choices: [i + 1], seed: 1000 + i });
      const { id, ok, ...b } = ballot;
      await prover.ballot(b);
    }
    // A tampered ballot is refused on arrival.
    const bad = await prover.request('voter_prove', { election_id: 7, ...voters[0], choices: [0], seed: 7 });
    const { id: _i, ok: _o, ...tampered } = bad;
    tampered.ciphertexts = [...tampered.ciphertexts].reverse();
    await assert.rejects(prover.ballot(tampered), /commitment/);

    // A forced ballot's proof for L1: the claim fields `forceBallot` takes, and the proof.
    const late = await prover.request('voter_prove', { election_id: 7, ...voters[1], choices: [0], seed: 9 });
    const { id: _j, ok: _k, ...lateBallot } = late;
    const forced = await prover.request('force_prove', lateBallot);
    assert.equal(forced.election_id, 7);
    assert.equal(forced.commitment, late.commitment);
    assert.match(forced.claim, /^0x[0-9a-f]{64}$/);
    assert.ok(parseInt(forced.claim.slice(2, 3), 16) < 2, 'claim below 2^253');
    assert.equal(forced.proof.length, 2 + 2 * PROOF_BYTES);

    const b2 = await prover.seal(2, 200, path.join(dir, 'batch-2'));
    assert.equal(b2.ballot_records.length, 2);
    assert.equal(b2.prev_root, b1.new_root);
    assert.deepEqual(b2.dropped, []);

    // L1 queued the forced ballot (`ForcedBallotQueued`) and one claiming another roll: the
    // first is applied in the ballot lane, the second rejected in the priority lane.
    const queued = { election_id: 7, nullifier: forced.nullifier_limbs, ciphertexts: forced.ciphertexts };
    await prover.forced({ ...queued, eligible_root: forced.eligible_root });
    await prover.forced({ ...queued, eligible_root: `0x${'00'.repeat(31)}01` });
    const b3 = await prover.seal(3, 300, path.join(dir, 'batch-3'));
    assert.equal(b3.ballot_records.length, 1);
    assert.match(b3.ballot_records[0], /^0x05/);
    assert.match(b3.ballot_records[0], /01$/);
    assert.equal(b3.priority_records.length, 1);
    assert.match(b3.priority_records[0], /^0x05/);
    // A ballot whose election is over by the batch's time is dropped. Nothing else waits, so
    // no batch is proved for it.
    const { id: _l, ok: _m, ...over } = await prover.request('voter_prove', { election_id: 7, ...voters[0], choices: [2], seed: 11 });
    await prover.ballot(over);
    const none = await prover.seal(4, 600, path.join(dir, 'batch-4'));
    assert.equal(none.batch_number, null);
    assert.equal(none.dropped.length, 1);
    assert.equal(none.dropped[0].commitment, over.commitment);
    const before = await prover.status();
    assert.equal(before.batches, 3);
    await prover.stop();

    const again = await startProver({ ...opts, stateLog });
    try {
      const after = await again.status();
      assert.equal(after.state_root, before.state_root);
      assert.equal(after.batches, 3);
    } finally {
      await again.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
