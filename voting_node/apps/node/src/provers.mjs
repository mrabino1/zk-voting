// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Civic votes: proofs: which machines make the proofs of this site's civic votes. This server, others
// that somebody has added (voting_node/prover.sh), or both. INSTALL_DIR/provers.json has it, and the
// L2 operator reads it (l2/rollup/v2/machines.mjs). The code of a machine is shown once; what is
// kept is its hash.

import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';

import { HttpError } from './http.mjs';
import { resolveSiteIdentity } from './siteIdentity.mjs';
import { PROOFS_NEED_GB } from './votingSetup.mjs';

const install = createRequire(import.meta.url)('@zk-voting/chain-client/install');
const FILE = install.INSTALL_FILES.provers;
const MOST = 100;

const read = (dir) => install.readProvers(dir);
const write = (dir, value) => install.writeJsonFile(dir, FILE, value);

function place(deps) {
  const dir = deps.installDir || '';
  if (!dir) throw new HttpError(409, 'This installation has no shared settings volume, so machines are set up with ZKV_PROVER_WORKERS (docs/L2.md).', { code: 'NO_INSTALL_DIR' });
  return dir;
}

/** What the page shows. `live`: what the L2 operator knows; null when it does not answer. */
export async function proofsStatus(deps, { fetchImpl = globalThis.fetch } = {}) {
  const dir = deps.installDir || '';
  const { config } = deps;
  const saved = read(dir);
  let live = null;
  if (Number(config.rollup?.version) === 2 && config.rollup.l2Url) {
    live = await fetchImpl(new URL('/v2/work', config.rollup.l2Url), { signal: AbortSignal.timeout(4_000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  const states = new Map((live?.machines || []).map((m) => [m.id, m]));
  return {
    available: Boolean(dir),
    civicVotes: Number(config.rollup?.version) === 2,
    /** The contract believes everybody without a proof: the practice chain, or a practice contract. */
    practice: live ? live.proofs === false : null,
    answers: Boolean(live),
    /** Batches that are on Ethereum and wait for their proof. */
    waiting: live?.waiting ?? null,
    here: saved.here,
    server: { memoryGb: Math.round(os.totalmem() / 2 ** 30), processors: os.availableParallelism(), needsGb: PROOFS_NEED_GB },
    machines: saved.machines.map(({ id, name, at }) => ({ state: 'unknown', ...states.get(id), id, name, addedAt: at || null })),
    sourceUrl: resolveSiteIdentity({ saved: deps.store?.data?.siteIdentity }).sourceUrl,
  };
}

/** @returns {{ machine: { id: string, name: string }, code: string }} */
export function addMachine(deps, name) {
  const dir = place(deps);
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 60) throw new HttpError(400, 'Give the machine a name of at most 60 characters, so that you know it again.', { code: 'MACHINE_NAME' });
  const saved = read(dir);
  if (saved.machines.some((m) => m.name.toLowerCase() === clean.toLowerCase())) throw new HttpError(409, 'There is a machine with that name already.', { code: 'MACHINE_NAME' });
  if (saved.machines.length >= MOST) throw new HttpError(409, `At most ${MOST} machines.`, { code: 'MACHINES_MANY' });
  const code = randomBytes(24).toString('base64url');
  const machine = { id: randomBytes(6).toString('hex'), name: clean, hash: createHash('sha256').update(code).digest('hex'), at: new Date().toISOString() };
  write(dir, { here: saved.here, machines: [...saved.machines, machine] });
  return { machine: { id: machine.id, name: machine.name }, code };
}

/** Its code is worth nothing from this moment on. */
export function removeMachine(deps, id) {
  const dir = place(deps);
  const saved = read(dir);
  const machine = saved.machines.find((m) => m.id === id);
  if (!machine) throw new HttpError(404, 'There is no such machine.', { code: 'MACHINE_UNKNOWN' });
  write(dir, { here: saved.here, machines: saved.machines.filter((m) => m !== machine) });
  return { id: machine.id, name: machine.name };
}

/** Whether this server makes proofs. The L2 operator starts anew to do as it is told. */
export function setHere(deps, here) {
  const dir = place(deps);
  const saved = read(dir);
  write(dir, { ...saved, here: here !== false });
}
