// NOT FOR PROFIT — civic public good, not a commercial product.
// Runs on a machine that makes proofs for a voting site, in the container that ../../prover.sh starts.
// It asks the site for work over HTTPS, gives it to the prover (`zkv_prover worker`, Rust) and sends
// the answer back. The other end is l2/rollup/v2/machines.mjs.
//
//   SITE    the site's address, https://vote.example.org
//   TOKEN   from Site admin > Civic votes: proofs. It lets this machine work for that site, and nothing else

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const ALIVE_MS = 12_000;
const ANSWER_MS = 90_000;
const say = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the site and its machines compare: the same one means the same circuits. */
export function versionOf(binary) {
  try {
    return readFileSync(path.join(path.dirname(binary), 'version'), 'utf8').trim();
  } catch {
    return 'unknown';
  }
}

/** The prover: one job after another. */
export function startWorker(binary, onExit) {
  const child = spawn(binary, ['worker'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = [];
  let ready;
  const started = new Promise((resolve) => (ready = resolve));
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (/worker ready/.test(line)) ready();
    else say(line);
  });
  createInterface({ input: child.stdout }).on('line', (line) => waiting.shift()?.(line));
  child.stdin.on('error', () => {});
  child.on('error', (err) => onExit(err.message));
  child.on('exit', (code, signal) => onExit(signal === 'SIGILL' ? 'it was built for another processor; run ./prover.sh again on this machine' : `it stopped (${signal || code})`));
  let last = Promise.resolve();
  return {
    started,
    /** Both lines give jobs; the prover uses the whole machine for one at a time. */
    run(job) {
      const mine = last.then(
        () =>
          new Promise((resolve) => {
            waiting.push(resolve);
            child.stdin.write(`${job}\n`);
          }),
      );
      last = mine;
      return mine;
    },
    stop: () => child.kill(),
  };
}

/**
 * @param {{ site: string, token: string, version: string, worker: { run: (job: string) => Promise<string> },
 *   fetchImpl?: typeof fetch, signal?: AbortSignal, pause?: number }} opts
 * Works until `signal`. Throws when the site does not want this machine: { status, code }.
 */
export async function workFor({ site, token, version, worker, fetchImpl = fetch, signal, pause = 5_000 }) {
  const post = async (what, body = '', type = 'application/json') => {
    const res = await fetchImpl(new URL(`/l2/v2/work/${what}`, site), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': type },
      body,
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: 'error',
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (res.ok) return text;
    let said = {};
    try {
      said = JSON.parse(text);
    } catch {
      /* a page of a proxy in between */
    }
    throw Object.assign(new Error(said.error || `the site answers HTTP ${res.status}`), { status: res.status, code: said.code });
  };
  const over = () => signal?.aborted;
  /** Again until it works. Only the site itself can say that it does not want this machine. */
  const insist = async (ask, stopAt = []) => {
    for (let n = 0; !over(); n += 1) {
      try {
        return await ask();
      } catch (err) {
        if (stopAt.includes(err.status)) throw err;
        if (n === 0 || n % 20 === 0) say(`${err.message}; trying again`);
        await sleep(Math.min(pause * (n + 1), 12 * pause));
      }
    }
    return null;
  };
  const hello = () => post('hello', JSON.stringify({ version, processors: os.availableParallelism(), memoryGb: Math.round(os.totalmem() / 2 ** 30) }));
  const said = await insist(hello, [401, 409]);
  if (over()) return;
  say(`connected to ${site}`);

  let refused = null;
  const line = async (name) => {
    while (!over() && !refused) {
      let job;
      try {
        job = await post(`next?line=${name}`);
      } catch (err) {
        if (err.status === 401) refused = err;
        // The site was started anew and has forgotten who is here, or has another version now.
        else if (err.status === 409) await hello().catch((e) => ([401, 409].includes(e.status) ? (refused = e) : sleep(pause)));
        else await sleep(pause);
        continue;
      }
      if (!job) continue;
      const started = Date.now();
      const answer = await worker.run(job);
      const kind = /^\{"(\w+)"/.exec(job)?.[1] || 'job';
      const mb = (text) => `${(text.length / 1e6).toFixed(1)} MB`;
      say(`${kind}: ${((Date.now() - started) / 1000).toFixed(1)} s, ${mb(job)} in and ${mb(answer)} out${answer.startsWith('{"Err"') ? `, no proof: ${answer.slice(0, 200)}` : ''}`);
      // A proof is worth sending twice; a job that somebody else has by now is not.
      await insist(() => post(`done?line=${name}`, answer), [400, 401, 409]).catch((err) => say(err.message));
    }
  };
  const alive = setInterval(() => post('alive').catch(() => {}), ALIVE_MS);
  try {
    await Promise.all(JSON.parse(said).lines.map(line));
  } finally {
    clearInterval(alive);
  }
  if (refused) throw refused;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { SITE = '', TOKEN = '' } = process.env;
  const binary = process.env.ZKV_PROVER_BIN || '/prover/zkv_prover';
  if (!/^https?:\/\//.test(SITE) || !TOKEN) {
    console.error('SITE (https://…) and TOKEN are needed. ./prover.sh asks for them.');
    process.exit(2);
  }
  // Docker starts this again; not at once, or the log would be full of it.
  const end = async (why, seconds) => {
    say(why);
    await sleep(seconds * 1000);
    process.exit(1);
  };
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
  say(`getting ready (${os.availableParallelism()} processors, ${Math.round(os.totalmem() / 2 ** 30)} GB); this takes a minute`);
  const worker = startWorker(binary, (why) => end(`the prover: ${why}`, 10));
  await worker.started;
  try {
    await workFor({ site: SITE, token: TOKEN, version: versionOf(binary), worker });
  } catch (err) {
    await end(err.message, 60);
  }
}
