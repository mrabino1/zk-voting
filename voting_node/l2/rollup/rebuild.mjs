// NOT FOR PROFIT — civic public good, not a commercial product.
// Rebuild the operator's state file (rollup-operator.json) from L1.
//
// Everything a batch changed is on L1: the queued requests (PriorityRequestQueued), the
// forced-ballot vectors (BallotForced) and every batch's pubdata (commitBatch calldata).
// Replaying them in order rebuilds the rolls, the nullifier trees, the ballot counts and
// every closed election's sum. The tool checks the result against the state root L1
// stored for each batch.
//
// What L1 never holds, on purpose: the encrypted vector of an L2 ballot. An election that
// is still open has a running sum of those vectors, and it cannot be rebuilt from L1. It
// can be rebuilt when an older copy of the operator file (or several) still holds those
// vectors (`ballotSources`). The tool matches each vector to the ballot commitment in
// pubdata, so a stale or foreign file cannot put a wrong vector in.
//
// Ballots that never reached a batch are not on L1 at all. Those still in an older state
// file are queued again. Those the node took a receipt for (`nodeReceipts`) but that are
// nowhere else are marked "rejected", which is the node's existing signal that the voter
// may cast again.

import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { decodeFunctionData, parseEventLogs } from 'viem';

import * as bc from '../../apps/node/public/ballot-crypto.js';
import { keccak256 } from '../../apps/node/public/keccak.js';
import { batchCommitment, chain, placeOf, storedBatchHash } from './batch.mjs';
import { ROLLUP_ABI } from './l1.mjs';
import { Operator } from './operator.mjs';
import { OP, concat, decodeRequest, fromHex, splitOps, toHex } from './pubdata.mjs';
import { RollupState, STATUS_CLOSED, STATUS_OPEN } from './state.mjs';

export const STATE_FILE = 'rollup-operator.json';
export const LOST_REASON = 'lost when the operator state was rebuilt; cast the ballot again';

const readUint = (b, o, n) => b.subarray(o, o + n).reduce((acc, x) => (acc << 8n) | BigInt(x), 0n);
const key = (v) => BigInt(v).toString();
const OP_NAMES = { 1: 'create', 2: 'register', 3: 'disqualify', 5: 'forced', 6: 'close' };

/**
 * Ballot vectors from older operator files, indexed by ballot commitment, and the ballots
 * those files still held in their queue. Files for another rollup are skipped.
 */
export function loadBallotSources(files, rollup) {
  const byCommitment = new Map();
  const queued = new Map();
  const skipped = [];
  const add = (ciphertexts) => {
    const c = bc.fromJSONSafe(ciphertexts);
    byCommitment.set(bc.ballotCommitment(c).toString(), c);
    return c;
  };
  for (const file of files) {
    let raw;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      skipped.push({ file, reason: `unreadable: ${err.message}` });
      continue;
    }
    if (rollup && String(raw.rollup || '').toLowerCase() !== String(rollup).toLowerCase()) {
      skipped.push({ file, reason: `belongs to rollup ${raw.rollup}` });
      continue;
    }
    for (const e of raw.state?.elections || []) {
      for (const [, ciphertexts] of e.ballots || []) add(ciphertexts);
    }
    for (const b of raw.mempool || []) {
      const ciphertexts = add(b.ciphertexts);
      const ballot = { electionId: Number(b.electionId), nullifier: BigInt(b.nullifier), ciphertexts };
      queued.set(`${ballot.electionId}:${ballot.nullifier}`, ballot);
    }
  }
  return { byCommitment, queued, skipped };
}

/** The node's receipts as `{ electionId, nullifier, commitment? }` (see export-l2-receipts.mjs). */
export function parseNodeReceipts(json) {
  const raw = typeof json === 'string' ? JSON.parse(json) : json;
  const rows = Array.isArray(raw) ? raw : raw?.receipts;
  if (!Array.isArray(rows)) throw new Error('node receipts: expected an array or { receipts: [...] }');
  return rows.map((r) => ({
    electionId: Number(r.electionId),
    nullifier: BigInt(r.nullifier),
    commitment: r.commitment != null ? BigInt(r.commitment) : null,
  }));
}

/** All rollup logs in `[fromBlock, toBlock]`, in pages so public RPCs accept the range. */
async function rollupLogs(l1, fromBlock, toBlock, step) {
  const logs = [];
  for (let a = fromBlock; a <= toBlock; a += step) {
    const b = a + step - 1n < toBlock ? a + step - 1n : toBlock;
    logs.push(...(await l1.publicClient.getLogs({ address: l1.address, fromBlock: a, toBlock: b })));
  }
  return parseEventLogs({ abi: ROLLUP_ABI, logs });
}

/** Read what L1 knows about the rollup, as of block `head`. */
export async function readRollupHistory(l1, { fromBlock = 0n, toBlock, step = 10_000n } = {}) {
  const head = toBlock ?? (await l1.latestBlock()).number;
  const at = (functionName, args = []) =>
    l1.publicClient.readContract({ address: l1.address, abi: ROLLUP_ABI, functionName, args, blockNumber: head });
  const events = await rollupLogs(l1, BigInt(fromBlock), head, BigInt(step));

  const requests = new Map();
  const payloads = new Map();
  const committed = new Map();
  const verified = new Map();
  const executed = new Map();
  for (const ev of events) {
    const a = ev.args;
    switch (ev.eventName) {
      case 'PriorityRequestQueued':
        requests.set(Number(a.requestId), { id: Number(a.requestId), opType: Number(a.opType), pubdata: a.pubdata });
        break;
      case 'BallotForced':
        payloads.set(Number(a.requestId), a.payload);
        break;
      case 'BatchCommitted':
        committed.set(Number(a.batchNumber), {
          stateRoot: BigInt(a.stateRoot),
          commitment: BigInt(a.commitment),
          tx: ev.transactionHash,
          block: ev.blockNumber,
        });
        break;
      case 'BatchVerified':
        verified.set(Number(a.batchNumber), ev.transactionHash);
        break;
      case 'BatchExecuted':
        executed.set(Number(a.batchNumber), ev.transactionHash);
        break;
      case 'BatchesReverted':
        for (const n of [...committed.keys()]) if (n > Number(a.totalBatchesCommitted)) committed.delete(n);
        for (const n of [...verified.keys()]) if (!committed.has(n)) verified.delete(n);
        break;
      default:
    }
  }
  if (!committed.has(0)) {
    throw new Error('the rollup genesis (batch 0) is not in the scanned blocks: start the scan at the deployment block or earlier (--from-block)');
  }
  const genesisBlock = await l1.publicClient.getBlock({ blockNumber: committed.get(0).block });
  return {
    head,
    requests,
    payloads,
    committed,
    verified,
    executed,
    genesis: { block: committed.get(0).block, timestamp: genesisBlock.timestamp, stateRoot: committed.get(0).stateRoot },
    totals: {
      committed: Number(await at('totalBatchesCommitted')),
      verified: Number(await at('totalBatchesVerified')),
      executed: Number(await at('totalBatchesExecuted')),
      committedRequests: Number(await at('totalCommittedPriorityRequests')),
    },
    desertMode: Boolean(await at('desertMode')),
    storedHash: (n) => at('storedBatchHashes', [BigInt(n)]).then(BigInt),
  };
}

/** `commitBatch` calldata of a batch: `{ pubdata, timestamp }`. */
async function batchCalldata(l1, txHash) {
  const tx = await l1.publicClient.getTransaction({ hash: txHash });
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: ROLLUP_ABI, data: tx.input });
  } catch {
    decoded = null;
  }
  if (decoded?.functionName !== 'commitBatch') {
    throw new Error(`transaction ${txHash} is not a direct commitBatch call; its pubdata cannot be read from calldata`);
  }
  const next = decoded.args[1];
  return { pubdata: fromHex(next.pubdata), timestamp: BigInt(next.timestamp) };
}

function decodeCloseResponse(response) {
  const ballotCount = Number(readUint(response, 0, 4));
  const options = response[4];
  const accumulator = [];
  for (let i = 0; i < options; i += 1) {
    const w = (j) => readUint(response, 5 + 128 * i + 32 * j, 32);
    accumulator.push([
      [w(0), w(1)],
      [w(2), w(3)],
    ]);
  }
  return { ballotCount, accumulator };
}

const sameAccumulator = (a, b) => JSON.stringify(bc.toJSONSafe(a)) === JSON.stringify(bc.toJSONSafe(b));

/**
 * Replay L1 into a fresh RollupState and the operator's bookkeeping. Pure apart from the
 * L1 reads. Returns `{ ok, operatorState, report }`; `ok` is false when the state cannot
 * be rebuilt to the root L1 holds (the report says why).
 */
export async function replayFromL1(l1, { fromBlock = 0n, toBlock, step, ballotSources = { byCommitment: new Map(), queued: new Map() }, nodeReceipts = [], now = Date.now() } = {}) {
  const place = await placeOf(l1, await l1.publicClient.getChainId());
  const history = await readRollupHistory(l1, { fromBlock, toBlock, step });
  const report = {
    rollup: l1.address,
    head: history.head.toString(),
    batches: history.totals.committed,
    executed: history.totals.executed,
    desertMode: history.desertMode,
    elections: 0,
    ballotsFromL1: 0,
    vectorsFromOldFiles: 0,
    unrecoverableElections: [],
    requeued: [],
    lostBallots: [],
    notRequeued: [],
    errors: [],
  };

  const state = new RollupState();
  if (state.root !== history.genesis.stateRoot) throw new Error('L1 genesis root is not the empty L2 state');
  let last = {
    batchNumber: 0n,
    timestamp: history.genesis.timestamp,
    priorityOperations: 0n,
    priorityOpsHash: 0n,
    onchainOpsHash: 0n,
    stateRoot: history.genesis.stateRoot,
    commitment: 0n,
  };
  /** electionId → nullifiers whose vector is unknown. The election's sum is unknown until CLOSE. */
  const lost = new Map();
  const receipts = new Map();
  const batches = [];
  const unsettled = [];
  let nextRequest = 0;

  const cast = (e, nullifier, commitment, ciphertexts) => {
    const n = BigInt(nullifier);
    const revote = e.nullifiers.get(n) !== 0n;
    if (!revote) e.ballotCount += 1;
    const unknown = lost.get(e.id);
    const previous = e.ballots.get(key(n));
    if (ciphertexts && !unknown && (!revote || previous)) {
      if (previous) e.accumulator = bc.subCiphertexts(e.accumulator, previous);
      e.accumulator = bc.addCiphertexts(e.accumulator, ciphertexts);
    } else {
      if (!lost.has(e.id)) lost.set(e.id, new Set());
      lost.get(e.id).add(key(n));
    }
    if (ciphertexts) e.ballots.set(key(n), ciphertexts);
    else e.ballots.delete(key(n));
    e.nullifiers.set(n, commitment);
    state._commit(e);
  };

  for (let number = 1; number <= history.totals.committed; number += 1) {
    const ev = history.committed.get(number);
    if (!ev) throw new Error(`batch ${number} is committed on L1 but its BatchCommitted event was not found`);
    const { pubdata, timestamp } = await batchCalldata(l1, ev.tx);
    const prevRoot = last.stateRoot;
    let priorityOpsHash = 0n;
    let onchainOpsHash = 0n;
    let priorityOperations = 0;
    const onchain = [];
    const ops = {};
    const included = [];

    for (const op of splitOps(pubdata)) {
      if (op.type === OP.BALLOT) {
        const electionId = Number(readUint(op.bytes, 1, 4));
        const nullifier = readUint(op.bytes, 5, 32);
        const commitment = readUint(op.bytes, 37, 32);
        const e = state.election(electionId);
        if (!e || e.status !== STATUS_OPEN) throw new Error(`batch ${number}: ballot for election ${electionId}, which is not open`);
        const ciphertexts = ballotSources.byCommitment.get(commitment.toString()) ?? null;
        if (ciphertexts) report.vectorsFromOldFiles += 1;
        cast(e, nullifier, commitment, ciphertexts);
        included.push({ electionId, nullifier, commitment });
        report.ballotsFromL1 += 1;
        ops.ballots = (ops.ballots || 0) + 1;
        continue;
      }
      const id = nextRequest + priorityOperations;
      const queued = history.requests.get(id);
      if (!queued) throw new Error(`batch ${number}: priority request ${id} is not in the scanned blocks`);
      if (toHex(op.request).toLowerCase() !== String(queued.pubdata).toLowerCase()) {
        throw new Error(`batch ${number}: priority request ${id} differs from the one L1 queued`);
      }
      priorityOperations += 1;
      priorityOpsHash = chain(priorityOpsHash, bc.keccakWord(op.request));
      const name = OP_NAMES[op.type];
      const req = decodeRequest(op.request);
      ops[name] = (ops[name] || 0) + (op.type === OP.REGISTER ? req.commitments.length : 1);

      if (op.type === OP.FORCED_BALLOT) {
        if (op.response[0] !== 1) continue;
        const e = state.election(req.electionId);
        const payload = history.payloads.get(id);
        if (!e || !payload) throw new Error(`batch ${number}: accepted forced ballot ${id} has no election or payload`);
        const bytes = fromHex(payload);
        if (BigInt(toHex(keccak256(bytes))) !== req.payloadHash) throw new Error(`batch ${number}: forced ballot ${id} payload hash differs`);
        const body = bc.fromJSONSafe(JSON.parse(Buffer.from(bytes).toString('utf8')));
        if (bc.ballotCommitment(body.ciphertexts) !== req.commitment) throw new Error(`batch ${number}: forced ballot ${id} commitment differs`);
        cast(e, req.nullifier, req.commitment, body.ciphertexts);
      } else if (op.type === OP.CLOSE) {
        const e = state.election(req.electionId);
        if (!e) throw new Error(`batch ${number}: CLOSE of unknown election ${req.electionId}`);
        const result = decodeCloseResponse(op.response);
        if (!lost.has(e.id) && (result.ballotCount !== e.ballotCount || !sameAccumulator(result.accumulator, e.accumulator))) {
          throw new Error(`batch ${number}: the CLOSE response for election ${e.id} differs from the replayed sum`);
        }
        lost.delete(e.id);
        e.accumulator = result.accumulator;
        e.ballotCount = result.ballotCount;
        e.status = STATUS_CLOSED;
        e.ballots.clear();
        state._commit(e);
        onchain.push(op.bytes);
        onchainOpsHash = chain(onchainOpsHash, bc.keccakWord(op.bytes));
      } else {
        state.applyRequest(op.request);
      }
    }

    if (!lost.size && state.root !== ev.stateRoot) {
      throw new Error(`batch ${number}: the replayed state root differs from the one L1 stored`);
    }
    const commitment = batchCommitment({
      ...place,
      prevStateRoot: prevRoot,
      newStateRoot: ev.stateRoot,
      batchNumber: BigInt(number),
      timestamp,
      pubdata,
      priorityOpsHash,
      onchainOpsHash,
    });
    if (commitment !== ev.commitment) throw new Error(`batch ${number}: recomputed commitment differs from L1`);
    const stored = {
      batchNumber: BigInt(number),
      timestamp,
      priorityOperations: BigInt(priorityOperations),
      priorityOpsHash,
      onchainOpsHash,
      stateRoot: ev.stateRoot,
      commitment,
    };
    if (storedBatchHash(stored) !== (await history.storedHash(number))) {
      throw new Error(`batch ${number}: rebuilt StoredBatchInfo does not hash to the one L1 stored`);
    }
    nextRequest += priorityOperations;
    last = stored;

    const isExecuted = number <= history.totals.executed;
    const txs = { commit: ev.tx };
    if (history.verified.has(number)) txs.verify = history.verified.get(number);
    if (history.executed.has(number)) txs.execute = history.executed.get(number);
    batches.push({
      batchNumber: number,
      timestamp: Number(timestamp),
      stateRoot: ev.stateRoot.toString(),
      commitment: commitment.toString(),
      pubdataBytes: pubdata.length,
      ops,
      txs,
      included: included.map((b) => `${b.electionId}:${b.nullifier}`),
      ...(isExecuted ? { executed: true } : {}),
      rebuiltFromL1: true,
    });
    for (const b of included) {
      receipts.set(`${b.electionId}:${b.nullifier}`, {
        status: isExecuted ? 'settled' : 'committed',
        commitment: b.commitment.toString(),
        batchNumber: number,
        stateRoot: ev.stateRoot.toString(),
        l1Tx: ev.tx,
      });
    }
    if (!isExecuted) unsettled.push({ stored, pubdata: toHex(pubdata), onchainOps: toHex(concat(onchain)) });
  }

  if (nextRequest !== history.totals.committedRequests) {
    report.errors.push(`replayed ${nextRequest} priority requests, L1 counts ${history.totals.committedRequests}`);
  }
  for (const [electionId, nullifiers] of lost) {
    report.unrecoverableElections.push({ electionId, ballotsWithoutVector: nullifiers.size });
  }
  if (!lost.size && state.root !== last.stateRoot) report.errors.push('the rebuilt state root differs from the latest root on L1');
  report.elections = state.elections.size;

  // Ballots that never reached a batch.
  const mempool = new Map();
  const isOpen = (e) => e && e.status === STATUS_OPEN;
  for (const [k, b] of ballotSources.queued) {
    const e = state.election(b.electionId);
    const onL1 = e?.nullifiers.get(b.nullifier) ?? 0n;
    const commitment = bc.ballotCommitment(b.ciphertexts);
    if (onL1 === commitment) continue;
    if (!isOpen(e)) {
      report.notRequeued.push({ electionId: b.electionId, nullifier: b.nullifier.toString(), reason: 'the election is closed' });
    } else if (onL1 !== 0n) {
      report.notRequeued.push({ electionId: b.electionId, nullifier: b.nullifier.toString(), reason: 'another ballot under this nullifier is already on L1' });
    } else {
      mempool.set(k, b);
      receipts.set(k, { status: 'pending', commitment: commitment.toString(), receivedAt: now });
      report.requeued.push({ electionId: b.electionId, nullifier: b.nullifier.toString() });
    }
  }
  for (const r of nodeReceipts) {
    const k = `${r.electionId}:${r.nullifier}`;
    const e = state.election(r.electionId);
    if (!e) {
      report.lostBallots.push({ electionId: r.electionId, nullifier: r.nullifier.toString(), canCastAgain: false, reason: 'unknown election' });
      continue;
    }
    if (e.nullifiers.get(r.nullifier) !== 0n || mempool.has(k)) continue;
    const open = isOpen(e);
    if (open) receipts.set(k, { status: 'rejected', reason: LOST_REASON });
    report.lostBallots.push({ electionId: r.electionId, nullifier: r.nullifier.toString(), canCastAgain: open });
  }

  const ok = !lost.size && !report.errors.length;
  return {
    ok,
    report,
    operatorState: ok
      ? {
          state,
          last,
          nextRequest,
          requests: history.requests,
          payloads: history.payloads,
          mempool,
          receipts,
          batches,
          unsettled,
          syncedBlock: history.head,
        }
      : null,
  };
}

/**
 * Rebuild and write `<dataDir>/rollup-operator.json`. Refuses to replace an existing file
 * unless `force`; with `force`, the old file is kept as `rollup-operator.json.bak-<time>`
 * and also used as a source of ballot vectors.
 */
export async function rebuildFromL1(l1, { dataDir, force = false, dryRun = false, sources = [], nodeReceipts = [], chainId, ...opts } = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  const file = path.join(dataDir, STATE_FILE);
  const exists = existsSync(file);
  if (exists && !force && !dryRun) {
    throw Object.assign(new Error(`${file} already exists; pass --force to replace it (a backup copy is kept)`), { code: 'EXISTS' });
  }
  const files = [...sources];
  if (exists) files.push(file);
  const ballotSources = loadBallotSources(files, l1.address);
  const { ok, report, operatorState } = await replayFromL1(l1, { ...opts, ballotSources, nodeReceipts });
  report.sourcesSkipped = ballotSources.skipped;
  report.file = file;
  report.written = false;
  if (!ok || dryRun) return { ok, report };

  if (exists) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(file, backup);
    report.backup = backup;
  }
  const op = new Operator({ l1, dataDir, chainId: chainId ?? (await l1.publicClient.getChainId()) });
  Object.assign(op, operatorState);
  op._save();
  report.written = true;
  report.stateRoot = operatorState.state.root.toString();
  return { ok, report };
}
