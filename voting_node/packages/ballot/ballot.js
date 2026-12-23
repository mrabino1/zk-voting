/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Makes ballots on the voter's own device: encrypts the choices to the guardians and proves,
 * without saying who it is, that the voter is on the roll and has one vote. The device does
 * not ask anybody anything that would tell who is voting.
 *
 *   const maker = createBallotMaker();          // starts the work that every ballot needs
 *   const ballot = await maker.make({ ... });   // {election, nullifier, ballot, proof}
 *
 * The hashing, most of the work, is spread over workers that share no memory. So a page needs
 * no special headers for it, only `worker-src 'self'` and `script-src 'wasm-unsafe-eval'`
 * where it has a content security policy.
 */

/**
 * Is this a voter's entry for a roll: four numbers of the circuits' field, eight bytes each? The
 * circuits would read any 32 bytes as one, but then the same entry could look like two.
 */
export const isEntry = (entry) =>
  /^0x[0-9a-f]{64}$/.test(entry) && entry.slice(2).match(/.{16}/g).every((x) => BigInt(`0x${x}`) < 0xffffffff00000001n) && !/^0x0+$/.test(entry);

/** Asks a worker, one promise for each question. */
export function ask(worker) {
  const waiting = new Map();
  let next = 0;
  let broken = null;
  const fail = (err) => {
    broken = err;
    for (const { reject } of waiting.values()) reject(err);
    waiting.clear();
  };
  const answer = ({ id, value, error }) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (error != null) w?.reject(new Error(error));
    else w?.resolve(value);
  };
  if (worker.on) {
    worker.on('message', answer);
    worker.on('error', fail);
  } else {
    worker.onmessage = (e) => answer(e.data);
    worker.onerror = (e) => fail(new Error(e.message || 'the worker did not start'));
  }
  return (op, args = [], transfer = []) =>
    new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, op, args }, transfer);
    });
}

const inBrowser = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

/** How many workers hash: all processors but one, at most eight. */
const usual = () => Math.min(8, Math.max(1, (globalThis.navigator?.hardwareConcurrency || 2) - 1));

/**
 * @param {{ helpers?: number, newWorker?: () => Worker, onProgress?: (share: number) => void }} [options]
 *   `onProgress` hears how much of a ballot is done, from 0 to 1
 */
export function createBallotMaker({ helpers = usual(), newWorker = inBrowser, onProgress = () => {} } = {}) {
  const workers = Array.from({ length: helpers + 1 }, newWorker);
  const [main, ...others] = workers.map(ask);
  let steps = 0;

  /** Hashes what the maker has, until it has nothing more; gives its last answer. */
  async function finish(work, of) {
    for (steps = 0; work.parts; steps += 1) {
      onProgress(Math.min(1, (steps + 0.5) / of));
      const { parts, width } = work;
      const out = [];
      let next = 0;
      await Promise.all(
        others.map(async (hash) => {
          for (let i = next++; i < parts; i = next++) {
            const rows = await main('rows', [i]);
            out[i] = await hash('hash', [rows, width], [rows.buffer]);
          }
        }),
      );
      const all = new Uint8Array(await new Blob(out).arrayBuffer());
      work = await main('call', ['hashed', {}, all], [all.buffer]);
    }
    return work;
  }

  // One thing at a time. What fails leaves the circuit in place for the next ballot.
  let queue = main('call', ['build']).then((work) => finish(work, 1));
  const ready = queue;
  ready.catch(() => {});

  return {
    /** Resolves when the first ballot can start. */
    ready,
    /**
     * @param {object} what `{chainId, rollup, l2Id, election, jointKey, questionSizes}` from L1,
     *   the voter's `secret`, and `choices`: the chosen option of each question, from 0
     * @param {Uint8Array} roll the whole roll from L1, 32 bytes an entry
     * @returns {Promise<{ election: number, nullifier: string, ballot: string, proof: string }>}
     */
    make(what, roll) {
      const made = queue
        .catch(() => ready)
        .then(async () => {
          const work = await main('call', ['ballot', what, roll]);
          const { ballot } = await finish(work, 3);
          onProgress(1);
          return ballot;
        });
      queue = made;
      return made;
    },
    /** Runs another of the client's functions, such as `newVoter`. */
    call: (name, input, data) => main('call', [name, input, data]),
    close: () => workers.forEach((w) => w.terminate()),
  };
}
