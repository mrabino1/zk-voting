// NOT FOR PROFIT — civic public good, not a commercial product.
// Other machines that make proofs for this L2 (voting_node/prover/box, ../../../prover.sh).
//
// Such a machine asks for work over HTTPS, so it needs no address of its own and no open port:
//
//   POST /v2/work/hello         { version, processors, memoryGb }: may it work here?
//   POST /v2/work/next?line=a   the next job, or 204 when there is none for 25 seconds
//   POST /v2/work/done?line=a   the answer to that job
//   POST /v2/work/alive         every few seconds, so that a job is not lost with its machine
//
// It says who it is with a token that somebody made in Site admin (INSTALL_DIR/provers.json has its
// hash). `line`: a machine takes a second job while it is at the first, and does not wait for the
// network in between. Every line is a worker of the prover service, over a socket of its own
// (`zkv_prover serve --join`, prover/src/pipeline.rs `Door`). When it breaks, the job goes to another.
//
// A machine sees encrypted ballots and their proofs, never who voted or how. What it gives back is
// checked by the next proof, and in the end by L1: it can waste time, not change a result.

import { createHash, timingSafeEqual } from 'node:crypto';
import { connect } from 'node:net';

/** How long a question for work waits. Shorter than what proxies cut off. */
const WAIT_MS = 25_000;
/** Nothing heard for so long: the machine is gone, and somebody else does its job. */
const GONE_MS = 45_000;
const LINES = ['a', 'b'];
/** The largest answer is the proof of one step. */
const MAX_ANSWER = 8 * 1024 * 1024;

export const hashOf = (token) => createHash('sha256').update(String(token)).digest('hex');
const fail = (status, message, more = {}) => Object.assign(new Error(message), { status, ...more });

/**
 * @param {object} opts
 * @param {string} opts.socket where the prover service lets workers in. Empty: nothing is proved
 *   here (the contract believes everybody), so whoever comes is welcome and has nothing to do
 * @param {() => { id: string, name: string, hash: string }[]} opts.known who may work here
 * @param {string} opts.version of the prover on this side; another one has other circuits
 * @param {(...a: unknown[]) => void} [opts.log]
 * @param {number} [opts.waitMs] @param {number} [opts.goneMs]
 */
export function createMachines({ socket, known, version, log = () => {}, waitMs = WAIT_MS, goneMs = GONE_MS }) {
  /** id → { hello, seen, lines, jobs, failed, seconds } */
  const machines = new Map();

  const row = (id) => {
    if (!machines.has(id)) machines.set(id, { hello: null, seen: 0, lines: new Map(), jobs: 0, failed: 0, seconds: 0 });
    return machines.get(id);
  };

  /** One worker of the service: gives its jobs one at a time, and wants an answer to each. */
  function openLine(machine) {
    const line = { conn: connect(socket), text: '', parts: [], job: null, out: 0, wake: null, closed: false };
    line.conn.setEncoding('utf8');
    line.conn.on('data', (chunk) => {
      const end = chunk.indexOf('\n');
      line.parts.push(end < 0 ? chunk : chunk.slice(0, end));
      if (end < 0) return;
      line.job = line.parts.join('');
      line.parts = [];
      line.wake?.();
    });
    const over = () => {
      line.closed = true;
      line.wake?.();
      for (const [name, l] of machine.lines) if (l === line) machine.lines.delete(name);
    };
    line.conn.on('error', over);
    line.conn.on('close', over);
    return line;
  }

  /** @returns {{ id: string, name: string }} who sent this; throws otherwise */
  function whoIs(req) {
    const given = Buffer.from(hashOf(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')), 'hex');
    const found = known().find((k) => /^[0-9a-f]{64}$/.test(k.hash) && timingSafeEqual(Buffer.from(k.hash, 'hex'), given));
    if (!found) throw fail(401, 'this site does not know this machine (any more): add it in Site admin');
    return found;
  }

  function hello(id, name, said) {
    const m = row(id);
    m.hello = {
      version: String(said?.version || '').slice(0, 64),
      processors: Number(said?.processors) || 0,
      memoryGb: Number(said?.memoryGb) || 0,
    };
    m.seen = Date.now();
    if (m.hello.version !== version) throw fail(409, 'this machine has another version of the prover than the site: run ./prover.sh there again', { code: 'VERSION', version });
    log(`the machine "${name}" makes proofs (${m.hello.processors} processors)`);
    return { ok: true, lines: LINES };
  }

  async function next(id, name) {
    const m = row(id);
    if (m.hello?.version !== version) throw fail(409, 'say hello first', { code: 'HELLO' });
    if (!socket) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return null;
    }
    // It asks again although it has a job: it was started anew, and the job is lost.
    if (m.lines.get(name)?.out) m.lines.get(name).conn.destroy();
    let line = m.lines.get(name);
    if (!line || line.out || line.closed) {
      line = openLine(m);
      m.lines.set(name, line);
    }
    if (!line.job) {
      // Only the last question counts, should there be two.
      line.wake?.();
      let mine;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        mine = () => {
          clearTimeout(timer);
          resolve();
        };
        line.wake = mine;
      });
      if (line.wake === mine) line.wake = null;
    }
    m.seen = Date.now();
    if (line.closed) throw fail(503, 'the prover service has closed the line; ask again');
    if (!line.job || line.out) return null;
    line.out = Date.now();
    return line.job;
  }

  function done(id, name, answer) {
    const m = row(id);
    const line = m.lines.get(name);
    if (!line?.out || line.closed) throw fail(409, 'that took too long: somebody else does this job now');
    // {"Ok": …} or {"Err": "why"}. What it proves is looked at by whoever uses it.
    const good = answer.startsWith('{"Ok":');
    if ((!good && !answer.startsWith('{"Err":')) || answer.includes('\n')) throw fail(400, 'not an answer to a job');
    m.jobs += 1;
    if (!good) m.failed += 1;
    m.seconds = Math.round((Date.now() - line.out) / 100) / 10;
    line.job = null;
    line.out = 0;
    line.conn.write(`${answer}\n`);
  }

  const sweep = () => {
    const ids = new Map(known().map((k) => [k.id, k]));
    for (const [id, m] of machines) {
      if (ids.has(id) && Date.now() - m.seen < goneMs) continue;
      if (m.lines.size) log(`the machine "${ids.get(id)?.name ?? id}" ${ids.has(id) ? 'does not answer any more' : 'was removed'}; others do its work`);
      for (const line of m.lines.values()) line.conn.destroy();
      if (!ids.has(id)) machines.delete(id);
    }
  };
  const timer = setInterval(sweep, Math.min(5_000, goneMs / 3));
  timer.unref?.();

  return {
    maxAnswer: MAX_ANSWER,
    /**
     * @param {import('node:http').IncomingMessage} req
     * @param {string} what hello, next, done or alive
     * @param {string | null} lineName
     * @param {() => Promise<string>} body read only when the token is right
     * @returns {Promise<string | object | null>}
     */
    async answer(req, what, lineName, body) {
      const { id, name } = whoIs(req);
      if (what === 'hello') {
        let said;
        try {
          said = JSON.parse(await body());
        } catch (err) {
          throw err.status ? err : fail(400, 'not JSON');
        }
        return hello(id, name, said);
      }
      row(id).seen = Date.now();
      if (what === 'alive') return { ok: true };
      if (!LINES.includes(String(lineName))) throw fail(400, `line is one of ${LINES.join(', ')}`);
      if (what === 'next') return next(id, lineName);
      if (what === 'done') {
        done(id, lineName, await body());
        return { ok: true };
      }
      throw fail(404, 'not found');
    },
    /** For Site admin, over the inner network. */
    list() {
      return known().map(({ id }) => {
        const m = machines.get(id);
        if (!m) return { id, state: 'never' };
        const here = Date.now() - m.seen < goneMs;
        const other = m.hello && m.hello.version !== version;
        return {
          id,
          state: other ? 'other_version' : !here ? 'away' : [...m.lines.values()].some((l) => l.out) ? 'working' : 'waiting',
          seen: m.seen ? new Date(m.seen).toISOString() : null,
          processors: m.hello?.processors || null,
          memoryGb: m.hello?.memoryGb || null,
          jobs: m.jobs,
          failed: m.failed,
          seconds: m.seconds,
        };
      });
    },
    stop() {
      clearInterval(timer);
      for (const m of machines.values()) for (const line of m.lines.values()) line.conn.destroy();
    },
  };
}
