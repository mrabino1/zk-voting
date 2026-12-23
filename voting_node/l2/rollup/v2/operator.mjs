// NOT FOR PROFIT — civic public good, not a commercial product.
// The operator of one L2 on ZkVotingRollupV2 (docs/proposals/ROLLUP-V2.md): takes ballots, makes
// batches, and settles them on L1. The L2's state, the waiting ballots and the proofs are with
// the prover service (voting_node/prover, started by ../prover.mjs); L1 has the truth.
//
// `tick` compares the two and does what comes next: requests from L1 to the prover, sealed
// batches to L1, proofs to L1, then a new batch, then results. It can be stopped anywhere, and
// another operator, or anybody when a request is overdue, can go on: each of them finds out in
// the same way what is left to do.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { newSealKeys, open } from '../../../packages/ballot/seal.js';
import { BATCHES_WHILE_OPEN, gasOf, priceOf } from './gas.mjs';

/** `MAX_BATCH_AGE`: a batch with ballots must be on L1 this long after its time. */
const MAX_BATCH_AGE = 15 * 60;
/** Of that, kept for the transaction to get into a block. */
const COMMIT_ALLOWANCE = 3 * 60;
/** `RESULT_TIME`: after this an election without a result can be given up. */
const RESULT_TIME = 90 * 24 * 60 * 60;
/** How often the files of waiting ballots lose their times (see `blur` in prover/src/service.rs). */
const BLUR_MS = 60_000;
/** Voters' devices check the election in a final batch, so it must be in one by the start. */
const READY_BEFORE_START = 30 * 60;
/**
 * L1 takes ballots for `MAX_BATCH_AGE` after the end of an election and never again. So those that
 * are here so long before the end go then, whatever becomes of this server at the end itself.
 */
const BEFORE_END = 15 * 60;
/** Batches while people vote are at least and at most so far apart, unless it is set or the money is short. */
const SHORTEST_WAIT = 10 * 60;
const LONGEST_WAIT = 6 * 60 * 60;
/** How often L1 is asked for the balance. */
const MONEY_MS = 60_000;
const BALLOT_BYTES = 640;

const fail = (status, message, more = {}) => Object.assign(new Error(message), { status, ...more });
const hex = (b) => `0x${Buffer.from(b).toString('hex')}`;
const bytes = (h) => Buffer.from(String(h).slice(2), 'hex');

export class OperatorV2 {
  /**
   * @param {object} opts
   * @param {ReturnType<import('./l1.mjs').createL1V2>} opts.l1
   * @param {{ request: Function, alive?: () => boolean }} opts.prover ../prover.mjs `startProver`
   * @param {string} opts.dataDir
   * @param {number} [opts.fromBlock] the block in which the rollup was deployed
   * @param {number} [opts.confirmations] how deep a request must be on L1 before it counts here
   * @param {number | null} [opts.maxWaitSeconds] how long requests and ballots may wait for a fuller
   *        batch. Null: the operator spreads some twelve batches over the time that a vote is open.
   * @param {number} [opts.batchBallots] a batch is full with so many
   * @param {number} [opts.atLeast] so many ballots of an election go together, except its last
   * @param {number} [opts.maxOpen] batches that may wait for their proofs at the same time
   * @param {boolean} [opts.proofs] false: the verifiers on L1 are mocks
   * @param {() => number} [opts.now] ms
   */
  constructor({
    l1,
    prover,
    dataDir,
    fromBlock = 0,
    confirmations = 0,
    maxWaitSeconds = 0,
    batchBallots = 5_100,
    atLeast = 1,
    maxOpen = 4,
    proofs = true,
    now = Date.now,
    log = () => {},
  }) {
    Object.assign(this, { version: 2, l1, prover, dataDir, confirmations, maxWaitSeconds, batchBallots, atLeast, maxOpen, proofs, now, log });
    /** L1 blocks up to here are read. */
    this.synced = Number(fromBlock) - 1;
    /** What L1 has of each election besides the L2's state; with it the guardians' parts. */
    this.elections = new Map();
    /** Transactions of each batch, for the explorer. */
    this.batches = new Map();
    this.requests = 0;
    this.l2 = null;
    this.l1TimeAt = 0;
    this.settledTo = 0;
    /** When the first ballot came that is in no batch. In memory only. */
    this.firstBallotAt = null;
    this.blurredAt = 0;
    this.troubles = new Map();
    this.sealKeys = null;
    this.busy = false;
    /** How long ballots wait for a batch, in seconds (`_wait`); null before the first look. */
    this.wait = null;
    /** What the account's ETH is worth in gas, and when L1 was asked. */
    this.money = { gas: null, at: -Infinity };
  }

  // ---------------------------------------------------------------- start

  async init() {
    mkdirSync(this.dataDir, { recursive: true });
    const saved = this._read('operator.json');
    if (saved) {
      if (saved.rollup !== this.l1.address || saved.l2Id !== this.l1.l2Id) throw new Error(`${this.dataDir} belongs to another L2`);
      this.synced = saved.synced;
      this.elections = new Map(saved.elections.map((e) => [e.election, e]));
      this.batches = new Map(saved.batches.map((b) => [b.number, b]));
    }
    this.sealKeys = this._read('seal-key.json');
    if (!this.sealKeys) {
      this.sealKeys = await newSealKeys();
      this._write('seal-key.json', this.sealKeys);
    }
    await this.follow();
    if ((await this.prover.request('status')).waiting) this.firstBallotAt = this.now();
    return this;
  }

  _read(name) {
    const file = path.join(this.dataDir, name);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }

  _write(name, value) {
    const file = path.join(this.dataDir, name);
    writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  _save() {
    const { address, l2Id } = this.l1;
    this._write('operator.json', {
      rollup: address,
      l2Id,
      synced: this.synced,
      elections: [...this.elections.values()],
      batches: [...this.batches.values()].slice(-1000),
    });
  }

  /** L1's clock, as far as its last block tells. */
  time() {
    return this.l2.time + Math.floor((this.now() - this.l1TimeAt) / 1000);
  }

  // -------------------------------------------------------------- the loop

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this._step('blurring', () => this._blur());
      const running = [...this.elections.values()].filter((e) => ['open', 'closing'].includes(e.status));
      await this._step("the test chain's clock", () => this.l1.keepTime(running.flatMap((e) => [e.start, e.end])));
      if (!(await this._step('reading L1', () => this.follow()))) return;
      if ((await this.l1.ledger('batches')).broken) {
        this._trouble('verifier', new Error("this L2's verifiers are proven broken; its admin has to adopt a new version"));
        return;
      }
      this.wait = await this._wait(this.time());
      await this._step('settling', () => this.settle());
      await this._step('committing', () => this.commit());
      await this._step('sealing', () => this.seal());
      // A batch without ballots of others in the way can go to L1 at once.
      await this._step('committing', () => this.commit());
      for (const e of this.elections.values()) await this._step(`election ${e.election}`, () => this.finish(e));
    } finally {
      this.busy = false;
    }
  }

  /** One part of a tick. What fails is told and tried again; it does not stop the others. */
  async _step(name, f) {
    try {
      await f();
      this.troubles.delete(name);
      return true;
    } catch (err) {
      if (err.proverGone) throw err;
      this._trouble(name, err);
      return false;
    }
  }

  async _blur() {
    if (this.now() - this.blurredAt < BLUR_MS) return;
    await this.prover.request('blur');
    this.blurredAt = this.now();
  }

  _trouble(name, err) {
    const text = err.shortMessage || err.message;
    if (this.troubles.get(name) !== text) this.log(`${name}: ${text}`);
    this.troubles.set(name, text);
  }

  /** Reads L1: its clock, new requests, and batches that others have made. */
  async follow() {
    this.l2 = await this.l1.now();
    this.l1TimeAt = this.now();
    const to = this.l2.block - this.confirmations;
    if (to > this.synced) {
      const commits = [];
      for (const e of await this.l1.events(this.synced + 1, to)) {
        if (e.name === 'BatchCommitted') commits.push(e);
        else if (e.name === 'BatchesReverted') while (commits.length && commits.at(-1).number > e.last) commits.pop();
        else await this._event(e);
      }
      for (const c of commits) await this._committed(c);
      this.synced = to;
      this._save();
    }
    const settled = Math.min(await this.l1.settled(), (await this.prover.request('status')).batches);
    if (settled > this.settledTo) {
      await this.prover.request('settled', { number: settled });
      this.settledTo = settled;
    }
  }

  async _event(e) {
    const id = e.electionId;
    const request = async (kind, fields = {}) => {
      await this.prover.request('request', { index: Number(e.index), kind, election: id, ...fields });
      this.requests = Math.max(this.requests, Number(e.index) + 1);
    };
    const election = this.elections.get(id);
    switch (e.name) {
      case 'ElectionCreated': {
        const x = e.election;
        const questionStarts = x.questionSizes.slice(0, -1).reduce(([bits, at], n) => [bits | (1 << (at + n)), at + n], [1, 0])[0];
        const jointKey = `0x${x.jointKey.map((v) => v.toString(16).padStart(16, '0')).join('')}`;
        await request('create', { start: x.start, end: x.end, jointKey, options: x.questionSizes.reduce((a, n) => a + n, 0), questionStarts });
        this.elections.set(id, {
          election: id,
          status: 'open',
          created: Number(e.index),
          lastRequest: Number(e.index),
          configHash: x.configHash,
          start: x.start,
          end: x.end,
          leastBallots: x.leastBallots,
          questionSizes: [...x.questionSizes],
          jointKey,
          threshold: x.threshold,
          guardians: [...x.guardians],
          ceremony: x.ceremony,
          manifest: election?.manifest ?? null,
          keys: election?.keys ?? null,
          shares: election?.shares ?? [],
          result: null,
        });
        break;
      }
      case 'RollPage':
        await request('page', { page: e.page, entries: e.entries });
        election.lastRequest = Number(e.index);
        break;
      case 'ForcedBallot':
        await request('forced', { nullifier: e.nullifier, roll: e.roll, key: e.key, ballot: e.ballot });
        break;
      case 'ElectionClosing':
        await request('close');
        election.status = 'closing';
        election.closing = Number(e.index);
        break;
      case 'ElectionCancelled':
        election.status = 'cancelled';
        break;
      case 'ElectionResult': {
        const l1 = await this.l1.election(id);
        election.status = l1.status;
        election.result = { ballots: e.ballots, totals: e.totals.slice(0, election.questionSizes.reduce((a, n) => a + n, 0)), tx: e.tx };
        break;
      }
      default:
    }
  }

  /** A batch on L1 that may not be ours. */
  async _committed(c) {
    const number = Number(c.number);
    const batch = { number, time: c.time, requests: Number(c.requests), commit: c.tx };
    this.batches.set(number, { ...this.batches.get(number), ...batch });
    const { batches } = await this.prover.request('status');
    // One that was taken back in the meantime comes again, or never.
    if (number > this.l2.committed || (await this.l1.batch(number)).claim !== c.claim) return;
    if (number <= batches) {
      if (BigInt((await this.prover.request('batch', { number })).commitment) === c.claim) return;
      this.log(`batch ${number} on L1 is another operator's; ours is undone`);
      await this.prover.request('unseal', { number });
    } else if (number !== batches + 1) {
      throw new Error(`batch ${batches + 1} is missing here`);
    }
    await this.prover.request('import', { time: c.time, requests: Number(c.requests), records: [...c.records] });
    this.log(`batch ${number} taken over from L1`);
  }

  /** Brings the proofs of batches that L1 has, and makes them final. */
  async settle() {
    let last = this.l2.finalized;
    for (let n = last + 1; n <= this.l2.committed; n += 1) {
      const { claim } = await this.l1.batch(n);
      if (!(await this.l1.proven('batches', claim))) {
        if (!this.l1.account || !(await this._bring(n, claim))) break;
      }
      last = n;
    }
    if (last === this.l2.finalized && last < this.l2.committed && this.l2.overdue && (await this._imported(last + 1))) {
      // Whoever sent the next batch has not proved it, and a request has waited for days. Back
      // to the last batch that is final; then anybody can go on.
      await this.l1.send('revertBatches', [this.l1.l2Id, BigInt(last)]);
      this.log(`batches after ${last} are taken back: nobody has proved them`);
      this.l2 = await this.l1.now();
      return;
    }
    if (last === this.l2.finalized || !this.l1.account) return;
    const receipt = await this.l1.send('finalizeBatches', [this.l1.l2Id, BigInt(last)]);
    for (let n = this.l2.finalized + 1; n <= last; n += 1) this.batches.get(n) && (this.batches.get(n).final = receipt.transactionHash);
    this.log(`batches up to ${last} are final`);
    this.l2 = await this.l1.now();
    this._save();
  }

  /** The proof of batch n to L1, if it is there. */
  async _bring(n, claim) {
    const p = await this.prover.request('proof', { number: n });
    // A batch taken over from L1: whoever made it has to prove it.
    if (p.stage === 'proved' && p.proof === '0x') return false;
    if (!this.proofs) {
      await this.l1.bring('batches', claim, null);
      return true;
    }
    if (p.stage === 'failed') {
      this.log(`batch ${n} was not proved (${p.reason}); trying again`);
      await this.prover.request('prove', { number: n });
    }
    if (p.stage !== 'proved') return false;
    const txs = await this.l1.bring('batches', claim, p.proof);
    const b = this.batches.get(n);
    if (b && txs.length) b.proof = txs;
    return true;
  }

  /** Whether the prover has batch n only from L1: then its proof is somebody else's to make. */
  async _imported(n) {
    const p = await this.prover.request('proof', { number: n });
    return p.stage === 'proved' && p.proof === '0x';
  }

  /** Sends sealed batches that L1 does not have. */
  async commit() {
    const { batches } = await this.prover.request('status');
    if (!this.l1.account) return;
    for (let n = this.l2.committed + 1; n <= batches; n += 1) {
      // L1 has taken back another operator's batch. It is not ours to send again.
      if (await this._imported(n)) return void (await this.prover.request('unseal', { number: n }));
      const b = await this.prover.request('batch', { number: n });
      const late = b.records.length > 0 && (this.l2.overdue || b.time + MAX_BATCH_AGE < this.time() + 12);
      if (late) {
        // L1 would refuse it. Its ballots wait again.
        await this.prover.request('unseal', { number: n });
        this.firstBallotAt = this.now();
        throw new Error(`batch ${n} is too late for L1; it is made again`);
      }
      // While a request is overdue, and always for those who are no operators: the proof first.
      if ((this.l2.overdue || !this.l2.operator) && !(await this._bring(n, BigInt(b.commitment)))) return;
      try {
        const receipt = await this.l1.send('commitBatch', [this.l1.l2Id, b.state[1], b.time, BigInt(b.requests), b.records]);
        this.batches.set(n, { number: n, time: b.time, requests: b.requests, ballots: b.ballots, commit: receipt.transactionHash });
        this.log(`batch ${n} is on L1: ${b.requests} requests, ${b.ballots} ballots`);
      } catch (err) {
        // Perhaps another one is there by now. If not, this one is made again from the start.
        const now = await this.l1.now();
        if (now.committed < n && /reverted/i.test(err.message)) await this.prover.request('unseal', { number: n });
        throw err;
      }
      this.l2 = await this.l1.now();
      this._save();
    }
  }

  /** Makes a batch when it is time for one. */
  async seal() {
    const may = this.l1.account && (this.l2.operator || this.l2.overdue);
    const s = await this.prover.request('status');
    // First everything that others have on L1.
    if (!may || s.batches < this.l2.committed || s.batches - this.l2.finalized >= this.maxOpen) return;
    const requestsOnly = this.l2.overdue || !this.l2.operator;
    const at = await this._timeForBatch(s, requestsOnly);
    if (at == null) return;
    const { batch, dropped } = await this.prover.request('seal', { time: at, atLeast: this.atLeast, requestsOnly });
    if (dropped.length) this._dropped(dropped);
    // What still waits goes on waiting; what is new since then starts to.
    if (batch) this.firstBallotAt = (await this.prover.request('status')).waiting ? this.now() : null;
    if (batch) this.log(`batch ${batch.number} sealed: ${batch.requests} requests, ${batch.ballots} ballots`);
  }

  /**
   * Ballots that can never get to L1. That somebody votes twice is no matter; but one that came in
   * time and did not get there in time was lost by this server, and everybody may know that.
   */
  _dropped(dropped) {
    this.log(`${dropped.length} ballots were dropped: ${[...new Set(dropped.map((d) => d.reason))].join(', ')}`);
    for (const d of dropped) {
      const e = this.elections.get(Number(d.election));
      if (e && d.reason !== 'this nullifier has voted') e.tooLate = (e.tooLate ?? 0) + 1;
    }
    this._save();
  }

  /**
   * How long ballots wait for others now, in seconds. As it is set; or by itself, some twelve
   * batches for the time that a vote is open. Longer when the money would not last to the end of
   * the votes that are going on: a ballot that gets to L1 later is better than one that never does.
   * Infinity: there is money for the end only.
   */
  async _wait(now) {
    if (this.maxWaitSeconds === 0) return 0;
    const open = [...this.elections.values()].filter((e) => e.status === 'open' && e.start <= now && now < e.end);
    const spread = open.map((e) => Math.max(SHORTEST_WAIT, Math.floor((e.end - e.start) / BATCHES_WHILE_OPEN)));
    const own = this.maxWaitSeconds ?? Math.min(LONGEST_WAIT, ...spread);
    if (!open.length) return own;
    const spare = await this._spare(now).catch(() => null);
    if (spare == null) return own;
    if (!spare) return Infinity;
    const toTheEnd = Math.max(...open.map((e) => e.end)) - now;
    return Math.max(own, Math.ceil(toTheEnd / (spare + 1)));
  }

  /**
   * For how many batches the account has ETH while people vote, without what the votes that are
   * going on need for their end: three batches and the result, or one and the result when the end is
   * on L1 already. Null when nobody pays here.
   */
  async _spare(now) {
    if (!this.l1.account) return null;
    if (this.now() - this.money.at >= MONEY_MS) {
      const { publicClient, account } = this.l1;
      const [balance, price] = await Promise.all([publicClient.getBalance({ address: account }), publicClient.getGasPrice()]);
      this.money = { gas: BigInt(balance) / priceOf(price), at: this.now() };
    }
    const { batch, result } = gasOf(!this.proofs);
    let left = this.money.gas;
    for (const e of this.elections.values()) {
      if (e.status === 'closing') left -= batch + result;
      else if (e.status === 'open' && e.start <= now + READY_BEFORE_START) left -= 3n * batch + result;
    }
    return left > 0n ? Number(left / batch) : 0;
  }

  /** The time of a batch that should be made now, or null. */
  async _timeForBatch(s, requestsOnly) {
    const waiting = requestsOnly ? 0 : s.waiting;
    const requests = s.requests - s.nextRequest;
    if (!requests && !waiting) return null;
    const wall = Math.floor(this.now() / 1000);
    // The last block's time, or on an idle test chain nearly the wall clock's.
    let at = Math.max(s.time, this.l2.time >= wall - 600 ? this.l2.time : wall - 60);
    const now = this.time();
    const wait = this.wait ?? (await this._wait(now));
    let due = requestsOnly || !wait || waiting >= this.batchBallots;
    if (this.firstBallotAt != null && this.now() - this.firstBallotAt >= wait * 1000) due = true;
    // Requests cost nothing while they wait, but nobody may wait for days: L1 would let others go on.
    if (requests && now - (await this._requestTime(s.nextRequest)) >= Math.min(wait, LONGEST_WAIT)) due = true;
    for (const e of this.elections.values()) {
      if (!['open', 'closing'].includes(e.status)) continue;
      if (e.lastRequest >= s.nextRequest && now >= e.start - READY_BEFORE_START) due = true;
      // After the end the guardians wait for this batch.
      if (e.closing >= s.nextRequest) due = true;
      // Once, shortly before the end.
      if (waiting && now >= e.end - BEFORE_END && now < e.end && s.time < e.end - BEFORE_END && (await this._waiting(e.election))) due = true;
      // An election has ended and ballots of it wait. L1 still takes them for a few minutes, in
      // a batch from before the end.
      if (waiting && now >= e.end && now < e.end + MAX_BATCH_AGE && (await this._waiting(e.election))) {
        due = true;
        if (e.end - 1 >= Math.max(s.time, now - MAX_BATCH_AGE + COMMIT_ALLOWANCE)) at = Math.min(at, e.end - 1);
      }
    }
    return due ? at : null;
  }

  async _requestTime(index) {
    return Number((await this.l1.read('getRequest', [this.l1.l2Id, BigInt(index)])).time);
  }

  async _waiting(election) {
    return (await this.prover.request('election', { election })).waiting;
  }

  /** What an election needs after its end: its end on L1, then its result. */
  async finish(e) {
    if (!this.l1.account || !['open', 'closing'].includes(e.status) || this.time() < e.end) return;
    if (e.status === 'open') {
      if (this.l2.time < e.end) return;
      await this.l1.send('closeElection', [this.l1.l2Id, e.election]);
      return;
    }
    if (this.l2.time >= e.end + RESULT_TIME) {
      await this.l1.send('giveUp', [this.l1.l2Id, e.election]);
      return;
    }
    const now = await this._evidence(e.election);
    if (now?.evidence.status !== 2) return;
    const enough = now.evidence.ballots >= e.leastBallots;
    if (enough && (!e.keys || e.shares.length < e.threshold)) return;
    const result = await this.prover.request('open', {
      election: e.election,
      number: now.number,
      leastBallots: e.leastBallots,
      ...(enough ? { keys: e.keys, shares: e.shares.slice(0, e.threshold) } : {}),
    });
    await this.l1.bring('results', BigInt(result.claim), this.proofs ? result.proof : null);
    await this.l1.send('postResult', [this.l1.l2Id, e.election, BigInt(now.number), result.ballots, result.totals]);
    this.log(`election ${e.election}: the result is on L1`);
  }

  // --------------------------------------------------------------- ballots

  /** Takes a ballot: 640 bytes, then its proof. Throws with why not. */
  async submitBallot(raw) {
    const b = Buffer.from(raw);
    if (b.length <= BALLOT_BYTES) throw fail(400, 'not a ballot');
    if (!this.l2) throw fail(503, 'starting; try again soon', { later: true });
    try {
      const fields = { ballot: hex(b.subarray(0, BALLOT_BYTES)), proof: hex(b.subarray(BALLOT_BYTES)), time: this.time() };
      const taken = await this.prover.request('ballot', fields);
      this.firstBallotAt ??= this.now();
      return taken;
    } catch (err) {
      if (err.proverGone) throw fail(503, 'the prover is restarting; try again in a minute', { later: true });
      if (err.prover) throw fail(400, err.message);
      throw err;
    }
  }

  /** Boxes from a relay. The same ballot again is as good as the first time. */
  async submitBoxes(boxes) {
    return Promise.all(
      boxes.map(async (box) => {
        try {
          await this.submitBallot(await open(this.sealKeys.privateKey, new Uint8Array(Buffer.from(box, 'base64'))));
          return { ok: true };
        } catch (err) {
          return err.later || (err.status ?? 400) >= 500 ? { later: true } : { error: err.message };
        }
      }),
    );
  }

  // -------------------------------------------------------------- elections

  _election(id) {
    const e = this.elections.get(Number(id));
    if (!e) throw fail(404, 'unknown election');
    return e;
  }

  /** The election in the last batch that is final on L1, with its path to the state there. */
  async _evidence(election) {
    const number = this.l2.finalized;
    if (!number || number > (await this.prover.request('status')).batches) return null;
    try {
      return { number, ...(await this.prover.request('evidence', { election, number })) };
    } catch (err) {
      if (err.proverGone) throw err;
      return null;
    }
  }

  /** What anybody may know of an election. Not how many ballots wait. */
  async view(id) {
    const { created, lastRequest, closing: _closing, shares, tooLate = 0, ...e } = this._election(id);
    const now = await this._evidence(e.election);
    return {
      ...e,
      // How long a ballot that comes now may wait for a batch; and how many did not get to L1 in time.
      wait: this.wait == null ? null : Math.max(0, Math.min(this.wait, e.end - this.time())),
      tooLate,
      ...(now ? { number: now.number, evidence: now.evidence } : { number: null, evidence: null }),
      opened: shares.map((s) => s.guardian),
    };
  }

  async roll(id) {
    const e = this._election(id);
    const { pages } = await this.prover.request('election', { election: e.election });
    const parts = [];
    for (let page = 0; page < pages; page += 1) parts.push(bytes((await this.prover.request('roll', { election: e.election, page })).entries));
    return Buffer.concat(parts);
  }

  /** Nullifiers of all ballots in final batches, 8 bytes each. */
  async voted(id) {
    const e = this._election(id);
    if (!this.l2.finalized) return Buffer.alloc(0);
    return bytes((await this.prover.request('nullifiers', { election: e.election, number: this.l2.finalized })).nullifiers);
  }

  /** The questions, as the guardians have signed them. L1 has their hash. */
  setManifest(id, text) {
    const e = this._election(id);
    if (hex(createHash('sha256').update(text).digest()) !== e.configHash) throw fail(400, 'L1 has other questions for this election');
    e.manifest = text;
    this._save();
  }

  /** The guardians' ceremony, whose fingerprint L1 has: `{ceremony, threshold, dealings}`. */
  async setCeremony(id, { ceremony, dealings }) {
    const e = this._election(id);
    const { keys, digest } = await this._ask('keys', { ceremony, threshold: e.threshold, dealings });
    if (digest !== e.ceremony || keys.jointKey !== e.jointKey) throw fail(400, 'L1 has another ceremony for this election');
    e.keys = keys;
    this._save();
  }

  /** A guardian's part of the result. */
  async addShare(id, share) {
    const e = this._election(id);
    if (!e.keys) throw fail(409, 'the ceremony of this election is not known here yet');
    const now = await this._evidence(e.election);
    if (now?.evidence.status !== 2) throw fail(409, 'the election is not closed on L1 yet');
    if (e.shares.some((s) => s.guardian === share?.guardian)) return;
    await this._ask('share', { election: e.election, number: now.number, keys: e.keys, share });
    e.shares.push(share);
    this._save();
  }

  async _ask(op, fields) {
    try {
      return await this.prover.request(op, fields);
    } catch (err) {
      throw err.prover ? fail(400, err.message) : err;
    }
  }

  // ----------------------------------------------------------------- views

  status() {
    return {
      rollupVersion: 2,
      chainId: this.l1.chainId,
      rollup: this.l1.address,
      l2Id: this.l1.l2Id,
      operator: this.l1.account,
      sealKey: this.sealKeys?.publicKey ?? null,
      committed: this.l2?.committed ?? null,
      finalized: this.l2?.finalized ?? null,
      overdue: this.l2?.overdue ?? null,
      l1Time: this.l2?.time ?? null,
      prover: this.prover.alive?.() === false ? 'stopped' : 'running',
      trustedSettlement: !this.proofs,
      troubles: Object.fromEntries(this.troubles),
    };
  }
}
