// NOT FOR PROFIT — civic public good, not a commercial product.
// Client for the v2 prover service (voting_node/prover, `zkv_prover serve`): the L2's state, the
// ballots that wait, and the proofs. One line of JSON is a request, one line its answer; the
// service also says by itself when a batch is proved.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The prover to run here. There can be a second one, 1.5 times as fast, for processors with
 * AVX-512: for a build that has to run on several machines.
 */
export function proverFor(dir, cpuinfo = existsSync('/proc/cpuinfo') ? readFileSync('/proc/cpuinfo', 'utf8') : '') {
  const flags = new Set(/^flags\s*:(.*)$/m.exec(cpuinfo)?.[1].trim().split(' '));
  const fast = path.join(dir, 'zkv_prover-avx512');
  const can = ['avx512f', 'avx512bw', 'avx512cd', 'avx512dq', 'avx512vl'].every((f) => flags.has(f));
  return can && existsSync(fast) ? fast : path.join(dir, 'zkv_prover');
}
export const DEFAULT_BINARY = proverFor(path.resolve(here, '../../prover/target/release'));

/** What prover/build.sh has written next to a prover: the same version has the same circuits. */
export function proverVersion(binary) {
  try {
    return readFileSync(path.join(path.dirname(binary), 'version'), 'utf8').trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Starts the service. Resolves when it is ready.
 * @param {object} opts
 * @param {number} opts.chainId
 * @param {string} opts.rollup
 * @param {number} opts.l2Id
 * @param {string} opts.dataDir where it keeps the state and the ballots that are not settled
 * @param {string} [opts.workers] commands that start provers, separated by ";"; one of them for
 *   each machine, e.g. "zkv_prover worker; ssh prover-2 zkv_prover worker". Default: one here;
 *   "none": no one until somebody comes through `join`
 * @param {string} [opts.join] a Unix socket through which more workers may come (v2/machines.mjs)
 * @param {number} [opts.batchBallots] ballots in one batch at most
 * @param {boolean} [opts.proofs] false: proves nothing (for a rollup with a mock verifier)
 * @param {string} [opts.binary]
 * @param {(line: string) => void} [opts.log]
 * @param {(event: { event: 'proved' | 'failed', number: number, reason?: string }) => void} [opts.onEvent]
 * @param {(code: number | null) => void} [opts.onExit] the service stopped by itself
 */
export async function startProver({
  chainId,
  rollup,
  l2Id,
  dataDir,
  workers = '',
  join = '',
  batchBallots = null,
  proofs = true,
  binary = DEFAULT_BINARY,
  log = () => {},
  onEvent = () => {},
  onExit = null,
}) {
  if (!existsSync(binary)) {
    throw new Error(`prover binary not found at ${binary}: build it with npm run prover:build, or the image without PROVER=none (L2_PROVER)`);
  }
  const args = ['serve', '--chain-id', String(chainId), '--rollup', rollup, '--l2-id', String(l2Id), '--data', dataDir];
  if (workers) args.push('--workers', workers);
  if (join) args.push('--join', join);
  if (batchBallots) args.push('--batch-ballots', String(batchBallots));
  if (!proofs) args.push('--no-proofs');
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  createInterface({ input: child.stderr }).on('line', log);
  const waiting = new Map();
  let nextId = 1;
  /** Set once the process is gone: nothing sent to it afterwards would ever be answered. */
  let gone = null;
  let stopping = false;
  let isReady = false;
  let ready;
  const started = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.on('exit', (code, signal) => {
    const why =
      signal === 'SIGILL'
        ? 'the prover was built for another processor: build the image on this machine, or with PROVER_CPU=x86-64 (L2_PROVER_CPU)'
        : `prover exited with ${signal ? `signal ${signal}` : `code ${code}`}`;
    gone = Object.assign(new Error(why), { status: 503, proverGone: true });
    ready.reject(gone);
    for (const { reject } of waiting.values()) reject(gone);
    waiting.clear();
    if (isReady && !stopping && onExit) onExit(code);
  });
  child.on('error', (err) => ready.reject(err));
  child.stdin.on('error', () => {
    /* the pipe breaks when the process dies; `exit` reports it */
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) return ready.resolve();
    if (msg.event) return onEvent(msg);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    const { id, ok, error, ...answer } = msg;
    if (ok) w.resolve(answer);
    else w.reject(Object.assign(new Error(error), { prover: true }));
  });
  await started;
  isReady = true;
  return {
    /** Sends one request (`prover/src/service.rs` has the list); rejects with the service's error. */
    request(op, fields = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (gone) return reject(gone);
        waiting.set(id, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ id, op, ...fields })}\n`);
      });
    },
    alive: () => gone === null,
    pid: child.pid,
    async stop() {
      stopping = true;
      child.stdin.end();
      // Workers may be in the middle of a proof that nobody needs now.
      const timer = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}
