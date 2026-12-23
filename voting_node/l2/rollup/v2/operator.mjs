// NOT FOR PROFIT — civic public good, not a commercial product.
// The v2 L2 operator (docs/proposals/ROLLUP-V2.md, step 4): follows ZkVotingRollupV2's queue,
// hands every request and ballot to the Rust prover service (voting_node/prover, `zkv_prover`,
// started by ../prover.mjs), which holds the Goldilocks state and proves each batch down to
// the Keccak last layer `FriBatchVerifier` checks, and settles the batch on L1:
// commitBatch (records) → verifyBatch (proof) → executeBatches (CLOSE records).
//
// What it assumes and does not do (separate protocol track, ROLLUP-V2 §4 and step 5):
//   - Ballots arrive already made on ecGFp5 with their Plonky2 voter proof (what the
//     browser will compute; today only the prover's `voter_prove` test helper makes them).
//   - The joint key comes with CREATE from the clerk; there is no guardian ceremony, no KEY
//     op and no TALLY yet, so a closed v2 election has a final ballot count and accumulator
//     digest on L1 but no published result.
//   - No v2 desert-exit helper: in desert mode the operator stops; `desertExit` needs a
//     Merkle path the prover service does not export yet.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { genesisBatch } from './l1.mjs';
import {
  closeRecords,
  concat,
  forcedRequest,
  l2BallotKeys,
  nullifierHex,
  onchainOpsHash,
  priorityRequest,
  requestsConsumed,
  OP,
} from './records.mjs';

/** Seconds before an election's cutoff by which its waiting ballots are always sealed. */
const CUTOFF_MARGIN_SECONDS = 120;
/** ZkVotingRollupV2.MAX_TIMESTAMP_LAG: a batch timestamp may trail the L1 block by this much. */
export const MAX_TIMESTAMP_LAG_SECONDS = 15 * 60;
/** Of that, kept for proving a batch and landing its commit. */
const PROVING_ALLOWANCE_SECONDS = 7 * 60;
/** The empty L2 state (`ZkVotingRollupV2.EMPTY_STATE_ROOT`, `SparseTree::new(32).root()`). */
export const EMPTY_STATE_ROOT = '0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83';

const fail = (status, message) => Object.assign(new Error(message), { status });
const keyOf = (electionId, nullifier) => `${Number(electionId)}:${BigInt(nullifier)}`;

export class OperatorV2 {
  /**
   * @param {object} opts
   * @param {ReturnType<import('./l1.mjs').createL1V2>} opts.l1
   * @param {object} opts.prover the prover service client (../prover.mjs `startProver`)
   * @param {number} opts.chainId
   * @param {string} [opts.dataDir]
   * @param {number|null} [opts.fromBlock] first L1 block to read (the deployment block)
   * @param {number} [opts.batchMaxWaitSeconds] how long ballots may wait for a fuller batch
   * @param {() => number} [opts.now] wall clock in ms
   */
  constructor({ l1, prover, chainId, dataDir, fromBlock = null, batchMaxWaitSeconds = 0, now = Date.now, log = () => {} }) {
    this.version = 2;
    this.l1 = l1;
    this.prover = prover;
    this.chainId = Number(chainId);
    this.dataDir = dataDir;
    this.fromBlock = fromBlock == null ? 0n : BigInt(fromBlock);
    this.batchMaxWaitSeconds = Math.max(0, Number(batchMaxWaitSeconds) || 0);
    this.now = now;
    this.log = log;

    this.last = genesisBatch(EMPTY_STATE_ROOT);
    /** L1 requests by id: { id, opType, record, forced? }. */
    this.requests = new Map();
    /** First L1 request not yet in a sealed batch. */
    this.nextRequest = 0;
    /** First L1 request not yet handed to the prover (this process only). */
    this.fed = 0;
    /** A request the prover refused: the queue is stuck at it. */
    this.stuck = null;
    /** Why no batch may be sent any more (the prover's state is not L1's). */
    this.broken = null;
    /** The batch whose proof failed last time: { batchNumber, reason }. */
    this.unproved = null;
    /** L2 ballots accepted by the prover, not yet in a sealed batch (raw, re-fed on restart). */
    this.mempool = new Map();
    /** When each of them came in. Memory only: a stored or public time next to a nullifier
     *  could be matched with who was online then. */
    this.arrivals = new Map();
    this.receipts = new Map();
    this.elections = new Map();
    this.batches = [];
    /** Sealed batch not yet committed on L1. */
    this.sealed = null;
    /** Committed batches still waiting for verify/execute, oldest first. */
    this.unsettled = [];
    this.syncedBlock = this.fromBlock - 1n;
    this.l1Time = 0;
    this.l1TimeAt = 0;
    this.desert = false;
    this.busy = false;
    this.state = {
      publicView: (id) => this.publicView(id),
      // The voter's roll path comes from the prover state (step 5: an export op).
      rollPath: () => null,
      desertProof: () => {
        throw fail(501, 'v2 desert exits need a Merkle path export from the prover service (not built yet)');
      },
    };
  }

  // ---------------------------------------------------------------- lifecycle

  async init() {
    if (this.dataDir && existsSync(this._file())) this._load(JSON.parse(readFileSync(this._file(), 'utf8')));
    const empty = await this.l1.read('EMPTY_STATE_ROOT');
    if (String(empty).toLowerCase() !== EMPTY_STATE_ROOT) throw new Error('L1 EMPTY_STATE_ROOT is not the prover’s empty state');
    // The prover replays its state log; it must be where this operator left it.
    const status = await this.prover.status();
    const expectBatches = Number(this.sealed ? this.sealed.batchNumber : this.last.batchNumber);
    const expectRoot = this.sealed ? this.sealed.newRoot : this.last.stateRoot;
    if (Number(status.batches) !== expectBatches || String(status.state_root).toLowerCase() !== String(expectRoot).toLowerCase()) {
      throw new Error(
        `prover state (batch ${status.batches}, root ${status.state_root}) does not match the operator's (batch ${expectBatches}, root ${expectRoot}); ` +
          'restore the prover state log that belongs to this data directory',
      );
    }
    this.fed = this.nextRequest;
    await this.sync();
    // Ballots accepted before a restart are only in our mempool; the prover's queue is empty.
    for (const [key, raw] of [...this.mempool]) {
      try {
        await this.prover.ballot(raw);
      } catch (err) {
        if (!err.prover) throw err;
        this._forget(key);
        this.receipts.set(key, { status: 'rejected', reason: String(err.message || 'refused') });
      }
    }
    return this;
  }

  /** Pull new L1 events and the L1 clock, then hand new requests to the prover in order. */
  async sync() {
    const head = await this.l1.latestBlock();
    this.l1Time = Number(head.timestamp);
    this.l1TimeAt = this.now();
    if (head.number > this.syncedBlock) {
      const { requests, forced, elections } = await this.l1.eventsBetween(this.syncedBlock + 1n, head.number);
      for (const r of requests) this.requests.set(r.id, { ...r, forced: forced.get(r.id) || null });
      for (const e of elections) this._election(e);
      this.syncedBlock = head.number;
    }
    this.desert = Boolean(await this.l1.read('desertMode'));
    await this._feed();
    this._save();
  }

  async _feed() {
    if (this.stuck) return;
    for (;;) {
      const r = this.requests.get(this.fed);
      if (!r) return;
      let req;
      try {
        req = r.opType === OP.FORCED ? forcedRequest(r.forced || {}) : priorityRequest(r.opType, r.record);
        if (r.opType === OP.FORCED && !r.forced) throw new Error('forced ballot payload missing');
        const { op, ...fields } = req;
        await this.prover.request(op, fields);
      } catch (err) {
        if (err.proverGone) throw err;
        // A request the state cannot take holds the L1 queue; after PRIORITY_EXPIRATION
        // anyone can open desert mode. Say so loudly; do not skip it.
        this.stuck = { id: this.fed, opType: r.opType, reason: String(err.message || err) };
        this.log(`L1 request ${this.fed} (op ${r.opType}) refused by the prover: ${this.stuck.reason}`);
        return;
      }
      this.fed += 1;
    }
  }

  _election(e) {
    const cur = this.elections.get(e.id) || { id: e.id };
    if (e.event === 'created') Object.assign(cur, { ...e, status: 'open' });
    else if (e.event === 'closing') cur.status = 'closing';
    else if (e.event === 'closed') Object.assign(cur, { status: 'closed', ballotCount: e.ballotCount, accumulatorDigest: e.accumulatorDigest });
    delete cur.event;
    this.elections.set(e.id, cur);
  }

  publicView(id) {
    const e = this.elections.get(Number(id));
    return e ? { ...e, rollupVersion: 2 } : null;
  }

  // ------------------------------------------------------------------ ballots

  /**
   * Check and queue one v2 ballot: `{ electionId, nullifier: [8 limbs], ciphertexts:
   * [[c1, c2], …] (ten limbs a point), proof: 0x Plonky2 voter proof }`. The prover checks
   * the voter proof (this deployment, this election, matching ciphertexts) on arrival.
   */
  async submitBallot(body = {}) {
    if (this.desert) throw fail(503, 'the rollup is in desert mode');
    const electionId = Number(body.electionId ?? body.election_id);
    if (!Number.isInteger(electionId) || electionId <= 0) throw fail(400, 'bad election id');
    const e = this.elections.get(electionId);
    if (!e) throw fail(404, 'unknown election');
    if (e.status !== 'open') throw fail(409, 'the election is not open');
    const t = this.estimatedL1Time();
    if (t < e.startTime) throw fail(409, 'the election has not started');
    if (t >= e.cutoffTime) throw fail(409, 'the election is closed');
    let n;
    try {
      n = BigInt(nullifierHex(body.nullifier));
    } catch {
      throw fail(400, 'bad nullifier');
    }
    if (!Array.isArray(body.ciphertexts) || typeof body.proof !== 'string') throw fail(400, 'a v2 ballot has ciphertexts and a proof');
    if (!/^(0x)?[0-9a-f]*$/i.test(body.proof)) throw fail(400, 'the proof is hex');
    const raw = { election_id: electionId, nullifier: body.nullifier.map(Number), ciphertexts: body.ciphertexts, proof: body.proof };
    let res;
    try {
      res = await this.prover.ballot(raw);
    } catch (err) {
      if (err.prover) throw fail(400, `ballot refused: ${err.message}`);
      if (err.proverGone) throw fail(503, 'the prover is restarting; send the ballot again in a few minutes');
      throw err;
    }
    // One ballot waits per nullifier, here and in the prover: the last one.
    const key = keyOf(electionId, n);
    this.mempool.set(key, { ...raw, commitment: res.commitment });
    if (!this.arrivals.has(key)) this.arrivals.set(key, this.now());
    this.receipts.set(key, { status: 'pending', commitment: res.commitment });
    this._save();
    return { electionId, nullifier: n.toString(), commitment: res.commitment, status: 'pending' };
  }

  receipt(electionId, nullifier) {
    return this.receipts.get(keyOf(electionId, nullifier)) ?? null;
  }

  estimatedL1Time() {
    return this.l1Time + Math.floor((this.now() - this.l1TimeAt) / 1000);
  }

  // ------------------------------------------------------------------ batches

  async tick() {
    if (this.busy) return null;
    this.busy = true;
    try {
      await this.sync();
      if (this.desert) return null;
      if (this.broken) throw new Error(this.broken);
      await this._finishUnsettled();
      if (this.sealed) return await this._commitSealed();
      const requests = this.fed - this.nextRequest;
      if (!requests && !this.mempool.size) return null;
      if (!requests && !this.ballotsDue()) return null;
      return await this._seal();
    } finally {
      this.busy = false;
    }
  }

  /** As v1: on a public chain ballots wait up to `batchMaxWaitSeconds`, never past a cutoff. */
  ballotsDue(nowMs = this.now()) {
    if (!this.batchMaxWaitSeconds) return true;
    const l1Now = this.estimatedL1Time();
    for (const [key, raw] of this.mempool) {
      // Unknown after a restart: then it has waited long enough.
      const receivedAt = this.arrivals.get(key) ?? 0;
      if (nowMs - receivedAt >= this.batchMaxWaitSeconds * 1000) return true;
      const e = this.elections.get(raw.election_id);
      if (e && e.cutoffTime - l1Now <= this.batchMaxWaitSeconds + CUTOFF_MARGIN_SECONDS) return true;
    }
    return false;
  }

  /**
   * The batch timestamp: the latest L1 block's, or (on an idle local chain whose last block is
   * old) a minute before the wall clock, so it is still inside MAX_TIMESTAMP_LAG when the
   * commit lands. Proving must finish within that window.
   *
   * A ballot accepted before its election's cutoff counts only in a batch whose time is
   * before the cutoff too. L1 takes such a batch for a while after the cutoff, so the batch
   * is dated back when that is what it takes to keep an accepted ballot.
   */
  batchTimestamp() {
    const wall = Math.floor(this.now() / 1000);
    let at = this.l1Time >= wall - 10 * 60 ? this.l1Time : wall - 60;
    const earliest = Math.max(Number(this.last.timestamp || 0), at - (MAX_TIMESTAMP_LAG_SECONDS - PROVING_ALLOWANCE_SECONDS));
    for (const raw of this.mempool.values()) {
      const cutoff = Number(this.elections.get(raw.election_id)?.cutoffTime);
      if (cutoff <= at && cutoff - 1 >= earliest) at = cutoff - 1;
    }
    return at;
  }

  async _seal() {
    const number = BigInt(this.last.batchNumber) + 1n;
    const timestamp = this.batchTimestamp();
    const outDir = this.dataDir ? path.join(this.dataDir, 'batches', String(number)) : undefined;
    if (outDir) mkdirSync(outDir, { recursive: true });
    const started = this.now();
    let r;
    try {
      r = await this.prover.seal(Number(number), timestamp, outDir);
    } catch (err) {
      // The service is back where it was before this batch, so the next tick tries it again.
      this.unproved = { batchNumber: Number(number), reason: String(err.message || err) };
      throw err;
    }
    this.unproved = null;
    for (const d of r.dropped || []) {
      const key = keyOf(d.election_id, nullifierHex(d.nullifier));
      // The voter may have sent another ballot since: that one still waits.
      if (d.commitment && this.mempool.get(key)?.commitment !== d.commitment) continue;
      this._forget(key);
      this.receipts.set(key, { status: 'rejected', reason: String(d.reason || 'dropped') });
    }
    if (r.batch_number == null) {
      // Nothing was left to prove.
      this._save();
      return null;
    }
    if (String(r.prev_root).toLowerCase() !== String(this.last.stateRoot).toLowerCase()) {
      // L1 would take the commit and could never verify it, and every later batch would wait
      // behind it. Send nothing.
      this.broken = `the prover sealed batch ${number} from root ${r.prev_root}, but L1 is at ${this.last.stateRoot}; restore the prover state log that belongs to this data directory`;
      throw new Error(this.broken);
    }
    const consumed = requestsConsumed(r);
    this.sealed = {
      batchNumber: Number(number),
      timestamp,
      prevRoot: r.prev_root,
      newRoot: r.new_root,
      commitment: r.commitment,
      priorityRecords: r.priority_records,
      ballotRecords: r.ballot_records,
      consumed,
      firstRequest: this.nextRequest,
      // The service also writes the proof to out_dir/proof.bin; keep ~320 KB of hex out of
      // the state file when it did.
      proofFile: outDir && existsSync(path.join(outDir, 'proof.bin')) ? path.join(outDir, 'proof.bin') : null,
      proof: outDir && existsSync(path.join(outDir, 'proof.bin')) ? null : r.proof,
      seconds: r.seconds ?? (this.now() - started) / 1000,
    };
    this.nextRequest += consumed;
    for (const { electionId, nullifier, commitment } of l2BallotKeys(r.ballot_records)) {
      const key = keyOf(electionId, nullifier);
      // The voter may have sent another ballot since: its receipt stays pending.
      const waiting = this.mempool.get(key);
      if (waiting && waiting.commitment !== commitment) continue;
      this._forget(key);
      this.receipts.set(key, { status: 'sealed', commitment, batchNumber: Number(number) });
    }
    this._save();
    this.log(`batch ${number} sealed in ${Number(this.sealed.seconds).toFixed(1)} s: ${r.priority_records.length} priority, ${r.ballot_records.length} ballot records`);
    return this._commitSealed();
  }

  _forget(key) {
    this.mempool.delete(key);
    this.arrivals.delete(key);
  }

  _proofOf(sealed) {
    if (sealed.proof) return sealed.proof;
    return `0x${readFileSync(sealed.proofFile).toString('hex')}`;
  }

  _storedOf(s) {
    return {
      batchNumber: BigInt(s.batchNumber),
      timestamp: BigInt(s.timestamp),
      priorityOperations: BigInt(s.consumed),
      stateRoot: s.newRoot,
      onchainOpsHash: onchainOpsHash(s.priorityRecords),
      commitment: s.commitment,
    };
  }

  async _commitSealed() {
    const s = this.sealed;
    const stored = this._storedOf(s);
    const record = {
      batchNumber: s.batchNumber,
      timestamp: s.timestamp,
      stateRoot: s.newRoot,
      commitment: s.commitment,
      priorityRecords: s.priorityRecords.length,
      ballotRecords: s.ballotRecords.length,
      provingSeconds: s.seconds,
      txs: {},
    };
    const committed = BigInt(await this.l1.read('totalBatchesCommitted'));
    if (committed < stored.batchNumber) {
      if (Number(s.timestamp) + MAX_TIMESTAMP_LAG_SECONDS < this.estimatedL1Time()) {
        // L1 would refuse the timestamp (BadTimestamp). The prover has already applied this
        // batch and cannot roll back yet: an operator must restore its state log (follow-up).
        throw new Error(`sealed batch ${s.batchNumber} is older than L1's ${MAX_TIMESTAMP_LAG_SECONDS} s timestamp window; it cannot be committed`);
      }
      const res = await this.l1.commitBatch(this.last, {
        newStateRoot: s.newRoot,
        timestamp: s.timestamp,
        priorityRecords: concat(s.priorityRecords),
        ballotRecords: concat(s.ballotRecords),
      });
      record.txs.commit = res.receipt.transactionHash;
      if (String(res.commitment).toLowerCase() !== String(s.commitment).toLowerCase()) {
        throw new Error(`L1 batch commitment ${res.commitment} differs from the proven one ${s.commitment}`);
      }
    }
    this.last = stored;
    this.batches.push(record);
    for (const [, r] of this.receipts) if (r.status === 'sealed' && r.batchNumber === s.batchNumber) r.status = 'committed';
    this.unsettled.push({ stored, proofFile: s.proofFile, proof: s.proof, closeRecords: closeRecords(s.priorityRecords) });
    this.sealed = null;
    this._save();
    await this._finishUnsettled();
    return record;
  }

  /** Verify and execute committed batches in order. Safe to retry. */
  async _finishUnsettled() {
    while (this.unsettled.length) {
      const u = this.unsettled[0];
      const number = BigInt(u.stored.batchNumber);
      const record = this.batches.find((b) => BigInt(b.batchNumber) === number) || { txs: {} };
      if (BigInt(await this.l1.read('totalBatchesVerified')) < number) {
        record.txs.verify = (await this.l1.verifyBatch(u.stored, this._proofOf(u))).transactionHash;
      }
      if (BigInt(await this.l1.read('totalBatchesExecuted')) < number) {
        record.txs.execute = (await this.l1.executeBatches([u.stored], [u.closeRecords])).transactionHash;
      }
      record.executed = true;
      for (const [, r] of this.receipts) if (r.batchNumber === Number(number) && r.status === 'committed') r.status = 'settled';
      this.unsettled.shift();
      this._save();
      this.log(`batch ${number} settled`);
    }
  }

  // ------------------------------------------------------------- persistence

  _file() {
    return path.join(this.dataDir, 'rollup-operator-v2.json');
  }

  _save() {
    if (!this.dataDir) return;
    mkdirSync(this.dataDir, { recursive: true });
    const big = (_k, v) => (typeof v === 'bigint' ? v.toString() : v);
    const body = {
      version: 2,
      rollup: this.l1.address,
      last: this.last,
      nextRequest: this.nextRequest,
      requests: [...this.requests.values()],
      elections: [...this.elections.values()],
      mempool: [...this.mempool],
      receipts: [...this.receipts],
      batches: this.batches,
      sealed: this.sealed,
      unsettled: this.unsettled,
      syncedBlock: this.syncedBlock,
    };
    const tmp = `${this._file()}.tmp`;
    writeFileSync(tmp, JSON.stringify(body, big), { mode: 0o600 });
    renameSync(tmp, this._file());
  }

  _load(raw) {
    if (raw.rollup !== this.l1.address) throw new Error(`state belongs to rollup ${raw.rollup}`);
    const stored = (b) => ({ ...b, batchNumber: BigInt(b.batchNumber), timestamp: BigInt(b.timestamp), priorityOperations: BigInt(b.priorityOperations) });
    this.last = stored(raw.last);
    this.nextRequest = raw.nextRequest;
    this.requests = new Map(raw.requests.map((r) => [Number(r.id), r]));
    this.elections = new Map(raw.elections.map((e) => [Number(e.id), e]));
    this.mempool = new Map(raw.mempool);
    // Older files kept the time each ballot came in. Leave it behind.
    this.receipts = new Map(raw.receipts.map(([key, { receivedAt, ...receipt }]) => [key, receipt]));
    this.batches = raw.batches;
    this.sealed = raw.sealed;
    this.unsettled = raw.unsettled.map((u) => ({ ...u, stored: stored(u.stored) }));
    this.syncedBlock = BigInt(raw.syncedBlock);
  }

  // ------------------------------------------------------------------- views

  status() {
    return {
      rollupVersion: 2,
      rollup: this.l1.address,
      chainId: this.chainId,
      submitMode: this.l1.submitMode,
      desertMode: this.desert,
      lastBatch: Number(this.last.batchNumber),
      stateRoot: this.last.stateRoot,
      queued: Math.max(0, this.requests.size - this.nextRequest),
      stuck: this.stuck,
      ...(this.broken ? { broken: this.broken } : {}),
      ...(this.unproved ? { unproved: this.unproved } : {}),
      prover: this.prover.alive?.() === false ? 'stopped' : 'running',
      pendingBallots: this.mempool.size,
      l1Time: this.l1Time,
    };
  }
}
