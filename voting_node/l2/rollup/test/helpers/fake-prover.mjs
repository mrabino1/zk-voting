// NOT FOR PROFIT — civic public good, not a commercial product.
// A stand-in for the Rust prover service (voting_node/prover, ../../prover.mjs) at its JSON
// boundary, for operator tests that should not spend minutes proving. It keeps the queue,
// builds the records as state.rs lays them out, and computes the batch commitment as L1 does,
// so a ZkVotingRollupV2 deployed with VERIFIER=mock settles its batches. Its "proof" is 0x01.
// Not modelled: state roots (any digest is accepted by L1) and forced ballots (their record
// carries a Goldilocks Poseidon binding).

import { createHash } from 'node:crypto';

const hex = (n, bytes) => BigInt(n).toString(16).padStart(2 * bytes, '0');
const strip = (h) => String(h).replace(/^0x/, '');
const zeros = (bytes) => '00'.repeat(bytes);
export const EMPTY_STATE_ROOT = '0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83';

const sha256 = (h) => createHash('sha256').update(Buffer.from(strip(h), 'hex')).digest('hex');

/** `ZkVotingRollupV2.commitBatch`'s commitment for these records. */
export function batchCommitment({ prevRoot, newRoot, batchNumber, timestamp, chainId, rollup, records }) {
  let ops = zeros(32);
  for (const r of records) ops = sha256(ops + strip(r));
  const h = BigInt(`0x${sha256(strip(prevRoot) + strip(newRoot) + hex(batchNumber, 8) + hex(timestamp, 8) + hex(chainId, 8) + strip(rollup).toLowerCase() + ops)}`);
  return `0x${hex(h & ((1n << 253n) - 1n), 32)}`;
}

export function createFakeProver({ chainId, rollup, failOn = null }) {
  const pending = [];
  const ballots = [];
  const counts = new Map();
  let root = EMPTY_STATE_ROOT;
  let batches = 0;
  let accepted = 0;
  const calls = [];

  function priorityRecord(op, f) {
    const id = hex(f.election_id, 4);
    switch (op) {
      case 'create':
      {
        // type id config start(4) cutoff(4) options(1) questionStarts(1) jointKey(80) pad(7)
        const sizes = f.question_sizes;
        const options = sizes.reduce((n, q) => n + q, 0);
        let starts = 0;
        sizes.reduce((at, q) => ((starts |= 1 << at), at + q), 0);
        return `0x01${id}${strip(f.config)}${hex(f.start, 4)}${hex(f.cutoff, 4)}${hex(options, 1)}${hex(starts, 1)}${f.joint_key.map((l) => hex(l, 8)).join('')}${zeros(7)}`;
      }
      case 'register':
        return `0x02${id}${strip(f.commitment)}${zeros(97)}`;
      case 'disqualify':
        return `0x03${id}${strip(f.commitment)}${hex(f.reason, 2)}${zeros(95)}`;
      case 'close':
        return `0x06${id}${hex(counts.get(f.election_id) || 0, 4)}${'11'.repeat(32)}${zeros(93)}`;
      default:
        throw new Error(`fake prover: unsupported op ${op}`);
    }
  }

  async function request(op, fields = {}) {
    calls.push({ op, ...fields });
    if (failOn && failOn(op, fields)) throw Object.assign(new Error(`refused ${op}`), { prover: true });
    if (op === 'status') return { state_root: root, batches, pending_priority: pending.length, pending_ballots: ballots.length };
    if (op === 'ballot') {
      if (fields.proof === '0xbad') throw Object.assign(new Error('voter proof does not verify'), { prover: true });
      accepted += 1;
      const commitment = `0x${zeros(31)}${hex(accepted, 1)}`;
      // One waits per nullifier, as in the service.
      const at = ballots.findIndex((b) => b.election_id === fields.election_id && String(b.nullifier) === String(fields.nullifier));
      if (at >= 0) ballots.splice(at, 1);
      ballots.push({ ...fields, commitment });
      return { queued: ballots.length, commitment };
    }
    if (op === 'seal') {
      if (fields.batch_number !== batches + 1) throw new Error(`next batch is ${batches + 1}`);
      const priority = pending.splice(0, 4).map(({ op: o, ...f }) => priorityRecord(o, f));
      const taken = ballots.splice(0, 8);
      const ballotRecords = taken.map((b) => {
        counts.set(b.election_id, (counts.get(b.election_id) || 0) + 1);
        const nullifier = b.nullifier.map((l) => hex(l, 4)).join('');
        return `0x04${hex(b.election_id, 4)}${nullifier}${strip(b.commitment)}${'00'}`;
      });
      const prev = root;
      root = `0x${zeros(24)}${hex(fields.batch_number, 8)}`;
      batches = fields.batch_number;
      const commitment = batchCommitment({
        prevRoot: prev,
        newRoot: root,
        batchNumber: fields.batch_number,
        timestamp: fields.timestamp,
        chainId,
        rollup,
        records: [...priority, ...ballotRecords],
      });
      return {
        batch_number: batches,
        timestamp: fields.timestamp,
        prev_root: prev,
        new_root: root,
        commitment,
        proof: '0x01',
        priority_records: priority,
        ballot_records: ballotRecords,
        dropped: [],
        seconds: 0,
      };
    }
    if (['create', 'register', 'disqualify', 'close'].includes(op)) {
      pending.push({ op, ...fields });
      return { queued: pending.length };
    }
    throw new Error(`fake prover: unknown op ${op}`);
  }

  return {
    shape: { priority_slots: 4, ballot_slots: 8, ballot_chunks: 1 },
    calls,
    request,
    status: () => request('status'),
    ballot: (b) => request('ballot', b),
    seal: (batchNumber, timestamp, outDir) => request('seal', { batch_number: batchNumber, timestamp, out_dir: outDir }),
    stop: async () => 0,
  };
}
