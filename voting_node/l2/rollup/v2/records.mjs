// NOT FOR PROFIT — civic public good, not a commercial product.
// v2 records (docs/proposals/ROLLUP-V2.md §2, voting_node/prover/src/state.rs): what
// ZkVotingRollupV2 queues, turned into the prover service's requests, and what L1 needs back
// from a sealed batch.

import { encodeAbiParameters, keccak256 } from 'viem';

export const OP = Object.freeze({ CREATE: 1, REGISTER: 2, DISQUALIFY: 3, BALLOT: 4, FORCED: 5, CLOSE: 6 });
export const PRIORITY_RECORD_BYTES = 134;
export const BALLOT_RECORD_BYTES = 70;

const strip = (hex) => String(hex).replace(/^0x/i, '').toLowerCase();
const bytesAt = (hex, from, to) => strip(hex).slice(2 * from, 2 * to);
const u = (hex, from, to) => BigInt(`0x${bytesAt(hex, from, to) || '0'}`);

/**
 * Options per question from the compact layout (smart-contracts/src/libraries/BallotLayout.sol):
 * bit i of `questionStarts` is set when option i opens a question.
 */
export function questionSizes(optionCount, questionStarts) {
  const sizes = [];
  for (let i = 0; i < optionCount; i += 1) {
    if (i === 0 || (questionStarts >> i) & 1) sizes.push(0);
    sizes[sizes.length - 1] += 1;
  }
  return sizes;
}

/**
 * A `PriorityRequestQueued` record (CREATE, REGISTER, DISQUALIFY, CLOSE) as the prover
 * service request that queues the same op. FORCED needs `ForcedBallotQueued` (forcedRequest).
 * @param {number} opType
 * @param {string} record 0x hex, as L1 emitted it
 */
export function priorityRequest(opType, record) {
  const type = Number(u(record, 0, 1));
  if (type !== Number(opType)) throw new Error(`record type ${type} does not match op type ${opType}`);
  const electionId = Number(u(record, 1, 5));
  switch (type) {
    case OP.CREATE: {
      // type(1) id(4) config(32) start(4) cutoff(4) options(1) questionStarts(1) jointKey(80) pad(7)
      const jointKey = [];
      for (let i = 0; i < 10; i += 1) jointKey.push(u(record, 47 + 8 * i, 55 + 8 * i).toString());
      return {
        op: 'create',
        election_id: electionId,
        config: `0x${bytesAt(record, 5, 37)}`,
        start: Number(u(record, 37, 41)),
        cutoff: Number(u(record, 41, 45)),
        question_sizes: questionSizes(Number(u(record, 45, 46)), Number(u(record, 46, 47))),
        joint_key: jointKey,
      };
    }
    case OP.REGISTER:
      return { op: 'register', election_id: electionId, commitment: `0x${bytesAt(record, 5, 37)}` };
    case OP.DISQUALIFY:
      return {
        op: 'disqualify',
        election_id: electionId,
        commitment: `0x${bytesAt(record, 5, 37)}`,
        reason: Number(u(record, 37, 39)),
      };
    case OP.CLOSE:
      return { op: 'close', election_id: electionId };
    default:
      throw new Error(`op type ${type} is not a plain priority request`);
  }
}

/** A nullifier as L1 carries it (32 bytes) as the prover's eight 32-bit limbs. */
export function nullifierLimbs(bytes32) {
  const hex = strip(bytes32).padStart(64, '0');
  const limbs = [];
  for (let i = 0; i < 8; i += 1) limbs.push(Number.parseInt(hex.slice(8 * i, 8 * i + 8), 16));
  return limbs;
}

/** The eight limbs back to the 32-byte form (and the receipt key `BigInt` of it). */
export function nullifierHex(limbs) {
  if (!Array.isArray(limbs) || limbs.length !== 8) throw new Error('a v2 nullifier is 8 limbs');
  // A larger limb would name one ballot here and another one in the prover.
  const fine = (l) => (typeof l === 'number' || (typeof l === 'string' && /^\d{1,10}$/.test(l))) && Number.isInteger(Number(l)) && Number(l) >= 0 && Number(l) <= 0xffffffff;
  if (!limbs.every(fine)) throw new Error('a v2 nullifier limb is a 32-bit number');
  return `0x${limbs.map((l) => Number(l).toString(16).padStart(8, '0')).join('')}`;
}

/**
 * `ForcedBallotQueued` as the prover's `forced` request. `ciphertexts` is L1's flat uint64
 * list: per option, c1's ten limbs then c2's.
 */
export function forcedRequest({ electionId, nullifier, eligibleRoot, ciphertexts }) {
  const flat = ciphertexts.map((x) => BigInt(x).toString());
  if (flat.length === 0 || flat.length % 20 !== 0) throw new Error('forced ballot ciphertexts are 20 limbs per option');
  const pairs = [];
  for (let o = 0; o < flat.length; o += 20) pairs.push([flat.slice(o, o + 10), flat.slice(o + 10, o + 20)]);
  return {
    op: 'forced',
    election_id: Number(electionId),
    nullifier: nullifierLimbs(nullifier),
    eligible_root: `0x${strip(eligibleRoot).padStart(64, '0')}`,
    ciphertexts: pairs,
  };
}

const recordType = (record) => Number(u(record, 0, 1));

/** CLOSE records of a batch's priority lane, concatenated (what `executeBatches` takes). */
export function closeRecords(priorityRecords) {
  return `0x${priorityRecords.filter((r) => recordType(r) === OP.CLOSE).map(strip).join('')}`;
}

/** `onchainOpsHash` as `ZkVotingRollupV2._lanes` chains it: keccak(abi.encode(h, keccak(record))). */
export function onchainOpsHash(priorityRecords) {
  let h = `0x${'00'.repeat(32)}`;
  for (const r of priorityRecords) {
    if (recordType(r) !== OP.CLOSE) continue;
    h = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [h, keccak256(`0x${strip(r)}`)]));
  }
  return h;
}

/**
 * L1 queue requests a sealed batch consumes: every priority record (including rejected forced
 * ballots) and every forced ballot applied in the ballot lane (type 5, last byte 1).
 */
export function requestsConsumed({ priority_records: priority = [], ballot_records: ballots = [] }) {
  const forced = ballots.filter((r) => recordType(r) === OP.FORCED && strip(r).endsWith('01')).length;
  return priority.length + forced;
}

/** Ballot-lane records that came from L2 (`POST /v1/ballots`): election id, nullifier key, commitment. */
export function l2BallotKeys(ballotRecords = []) {
  return ballotRecords
    .filter((r) => recordType(r) === OP.BALLOT)
    .map((r) => ({ electionId: Number(u(r, 1, 5)), nullifier: u(r, 5, 37), commitment: `0x${strip(r).slice(74, 138)}` }));
}

/** Concatenate a lane's records for `commitBatch`. */
export function concat(records = []) {
  return `0x${records.map(strip).join('')}`;
}
