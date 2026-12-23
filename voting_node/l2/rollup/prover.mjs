// NOT FOR PROFIT — civic public good, not a commercial product.
// Client for the Rust prover service (voting_node/prover, `zkv_prover`): the L2 state in
// Goldilocks Poseidon with ecGFp5 ballots, and the batch proof pipeline. The service speaks
// one JSON request and one JSON response per line over stdin/stdout.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BINARY = path.resolve(here, '../../prover/target/release/zkv_prover');

/**
 * Start the prover service. Resolves once its circuits are built.
 * @param {object} opts
 * @param {number} opts.chainId
 * @param {string} opts.rollup 0x-prefixed 20-byte address
 * @param {string} [opts.stateLog] file the service appends applied ops to (replayed on start)
 * @param {number[]} [opts.shape] [prioritySlots, ballotSlots, ballotChunks]
 * @param {string} [opts.binary]
 * @param {boolean} [opts.testHelpers] allow the ops that take a voter's or guardian's secret (tests)
 * @param {(line: string) => void} [opts.log]
 * @param {(code: number|null) => void} [opts.onExit] the service stopped by itself
 */
export async function startProver({ chainId, rollup, stateLog, shape, binary = DEFAULT_BINARY, testHelpers = false, log = () => {}, onExit = null }) {
  if (!existsSync(binary)) {
    throw new Error(`prover binary not found at ${binary}; build it with: cd voting_node/prover && cargo build --release`);
  }
  const args = ['--chain-id', String(chainId), '--rollup', rollup];
  if (stateLog) args.push('--state-log', stateLog);
  if (shape) args.push('--shape', shape.join(','));
  if (testHelpers) args.push('--test-helpers');
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  createInterface({ input: child.stderr }).on('line', log);
  const lines = createInterface({ input: child.stdout });
  const waiting = new Map();
  let nextId = 1;
  let ready;
  const readyPromise = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  /** Set once the process is gone: nothing sent to it afterwards would ever be answered. */
  let gone = null;
  let stopping = false;
  let isReady = false;
  child.on('exit', (code) => {
    gone = Object.assign(new Error(`prover exited with code ${code}`), { status: 503, proverGone: true });
    ready.reject(gone);
    for (const { reject } of waiting.values()) reject(gone);
    waiting.clear();
    if (isReady && !stopping && onExit) onExit(code);
  });
  child.stdin.on('error', () => {
    /* the pipe breaks when the process dies; `exit` reports it */
  });
  lines.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) return ready.resolve(msg);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.ok) w.resolve(msg);
    else w.reject(Object.assign(new Error(msg.error), { prover: true }));
  });
  const info = await readyPromise;
  isReady = true;

  /** Send one request; resolves with the response (or rejects with the service's error). */
  function request(op, fields = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      if (gone) {
        reject(gone);
        return;
      }
      waiting.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ id, op, ...fields })}\n`);
    });
  }

  return {
    shape: info.shape,
    request,
    alive: () => gone === null,
    status: () => request('status'),
    create: (f) => request('create', f),
    register: (electionId, commitment) => request('register', { election_id: electionId, commitment }),
    disqualify: (electionId, commitment, reason) => request('disqualify', { election_id: electionId, commitment, reason }),
    close: (electionId) => request('close', { election_id: electionId }),
    ballot: (b) => request('ballot', b),
    /** Prove the queued ops; `proof` (0x hex) is what `ZkVotingRollup.verifyBatch` takes. */
    seal: (batchNumber, timestamp, outDir) => request('seal', { batch_number: batchNumber, timestamp, out_dir: outDir }),
    /** A ballot's proof for L1's forced-ballot path (`FriForcedBallotVerifier`). */
    forceProve: (b) => request('force_prove', b),
    /** An L1 forced ballot (`ForcedBallotQueued`), queued in L1 order with the priority ops. */
    forced: (f) => request('forced', f),
    async stop() {
      stopping = true;
      child.stdin.end();
      return exited;
    },
  };
}
