/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * All that a voter's device does in an election on the v2 rollup. It believes the page it runs
 * in, and Ethereum. What the operator of the L2 says is checked against Ethereum first:
 *
 *   - the questions are the ones that every guardian has signed;
 *   - the ballot is encrypted to those guardians, not to somebody who wants to read it;
 *   - the roll is the one that everybody votes with, not one made to recognise this voter.
 *
 *   const booth = await openBooth({ place: { chainId, rollup, l2Id }, rpc, operator, election });
 *   show(booth.manifest.questions);
 *   const vote = await booth.vote({ secret, choices });   // choices[q]: an option, from 0
 *   ...
 *   await booth.counted(vote.nullifier);                  // later: is it on Ethereum?
 *
 * With a `relay` (`l2/relay`) the ballot goes there, sealed to the operator, and so do all
 * questions to the operator. Then nobody sees both the voter's network address and the ballot,
 * unless relay and operator work together.
 */

import { createBallotMaker } from './ballot.js';
import { fromHex, seal, toHex } from './seal.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** No cookies, no address of the page: a request says nothing about who sends it. */
const plain = { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };

/**
 * A site that is being updated answers 502 to 504 for some seconds, or not at all, and so does a
 * weak connection. A ballot counts once however often it arrives, so it is sent again meanwhile.
 * @param {() => Promise<Response>} ask @param {number[]} [waits] milliseconds between the tries
 */
export async function patiently(ask, waits = [1000, 2000, 3000, 4000, 5000, 5000, 5000]) {
  for (const wait of waits) {
    const res = await ask().catch(() => null);
    if (res && ![502, 503, 504].includes(res.status)) return res;
    await sleep(wait);
  }
  return ask();
}

async function get(url, { patient = false } = {}) {
  const ask = () => fetch(url, plain);
  const res = await (patient ? patiently(ask) : ask());
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `${new URL(url).host} answered ${res.status}`);
  return res;
}

const word = (n) => BigInt(n).toString(16).padStart(64, '0');

/** `eth_call`; the answer's words of 32 bytes. */
async function call(url, to, data) {
  const res = await fetch(url, {
    ...plain,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] }),
  });
  const { result, error } = await res.json();
  if (error || !result) throw new Error(error?.message || 'no answer');
  return result.slice(2).match(/.{64}/g) || [];
}

/**
 * What Ethereum has of an election, and the L2's state after batch `number`.
 * @param {{ rpc: string | string[], place: { rollup: string, l2Id: number }, election: number, number: number }} what
 *   Several servers have to agree; one that does not answer is left out.
 */
export async function onEthereum({ rpc, place: { rollup, l2Id }, election, number }) {
  const asked = [].concat(rpc).map(async (url) => {
    // getL2, getBatch and getElection of ZkVotingRollupV2.
    const [l2, batch, e] = await Promise.all([
      call(url, rollup, `0x33a3b85b${word(l2Id)}`),
      call(url, rollup, `0x47991fad${word(l2Id)}${word(number)}`),
      call(url, rollup, `0x03ff50e3${word(l2Id)}${word(election)}`),
    ]);
    const n = (words, i) => Number(BigInt(`0x${words[i]}`));
    if (n(l2, 7) < number) throw new Error('that batch is not final on Ethereum');
    return JSON.stringify({
      state: `0x${batch[1]}`,
      requests: n(batch, 2),
      status: ['none', 'open', 'closing', 'counted', 'withheld', 'cancelled', 'unopened'][n(e, 0)],
      start: n(e, 4),
      end: n(e, 5),
      leastBallots: n(e, 6),
      rollRequests: n(e, 9),
      configHash: `0x${e[11]}`,
    });
  });
  const answers = await Promise.allSettled(asked);
  const good = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value);
  if (!good.length) throw new Error(`Ethereum could not be asked: ${answers[0]?.reason?.message || 'no server is named'}`);
  if (good.some((a) => a !== good[0])) throw new Error('two Ethereum servers say different things; try again');
  return JSON.parse(good[0]);
}

const sha256 = async (bytes) => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

/**
 * @param {object} what
 * @param {{ chainId: number, rollup: string, l2Id: number }} what.place from the page itself, never
 *   from a server that it asks
 * @param {string | string[]} what.rpc Ethereum servers, best run by different people
 * @param {string} [what.operator] address of the L2's operator; not needed with a relay
 * @param {string | null} [what.relay] address of a relay that somebody else runs
 * @param {number} what.election
 * @param {ReturnType<typeof createBallotMaker> | null} [what.maker] one can serve several elections;
 *   null for a booth that only looks at an election and does not vote
 */
export async function openBooth({ place, rpc, operator, relay = null, election, maker = createBallotMaker() }) {
  const under = (path) => new URL(path, `${(relay ?? operator).replace(/\/$/, '')}/`).href;
  const at = (path) => under(`v2/elections/${Number(election)}${path}`);
  const said = await (await get(at(''))).json();
  if (!said.evidence) throw new Error('this election is not on Ethereum yet; try again later');
  if (!said.manifest) throw new Error('this operator does not have the questions of the election');
  const real = await onEthereum({ rpc, place, election, number: said.number });
  if (real.requests < real.rollRequests) throw new Error('the roll was changed; try again later');
  if ((await sha256(new TextEncoder().encode(said.manifest))) !== real.configHash) {
    throw new Error('these are not the questions that the guardians have signed');
  }
  const manifest = JSON.parse(said.manifest);
  const checked = {
    ...place,
    election: Number(election),
    jointKey: said.jointKey,
    questionSizes: manifest.questions.map((q) => q.options.length),
    state: real.state,
    evidence: said.evidence,
  };

  async function send({ ballot, proof }) {
    const bytes = new Uint8Array([...fromHex(ballot), ...fromHex(proof)]);
    const post = (url, body) => patiently(() => fetch(url, { ...plain, method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body }));
    if (!relay) {
      const res = await post(under('v2/ballots'), bytes);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `the operator answered ${res.status}`);
      return;
    }
    // The key is in the manifest, the same for everybody. A key for one voter only would tell
    // the operator whose box it opens.
    const res = await post(relay, await seal(manifest.sealKey, bytes));
    const { id, error } = await res.json();
    if (!res.ok) throw new Error(error || `the relay answered ${res.status}`);
    for (;;) {
      const now = await (await get(under(id), { patient: true })).json();
      if (now.state === 'accepted') return;
      if (now.state === 'refused') throw new Error(now.error);
      await sleep(3000);
    }
  }

  let roll = null;
  let made = null;
  const theRoll = async () => (roll ??= new Uint8Array(await (await get(at('/roll'))).arrayBuffer()));
  /** Is this among them: `size` bytes each, one after the other? */
  const among = (list, item, size) => {
    const mine = fromHex(item);
    for (let i = 0; i + size <= list.length; i += size) if (mine.every((b, k) => list[i + k] === b)) return true;
    return false;
  };
  return {
    /** The questions and all else that voters are shown, as the guardians have signed it. */
    manifest,
    start: real.start,
    end: real.end,
    /** How long a ballot may wait here for others, in seconds, as the operator says; or null. */
    wait: Number.isFinite(said.wait) ? Math.max(0, said.wait) : null,
    /** Resolves when the device is ready to make the ballot at once. */
    ready: maker?.ready ?? null,
    /** Whether this entry may vote. The device looks for itself, and tells nobody whom it looks for. */
    onRoll: async (entry) => among(await theRoll(), entry, 32),
    /**
     * Makes the ballot and sends it. If only sending fails, calling it again sends the same
     * ballot; it counts once however often it arrives.
     * @param {{ secret: string, choices: number[] }} what
     * @returns {Promise<{ election: number, nullifier: string }>} the nullifier is the voter's
     *   receipt. Nobody else can tell whose it is, so it should stay with the voter.
     */
    async vote({ secret, choices }) {
      const key = JSON.stringify([secret, choices]);
      if (made?.key !== key) made = { key, ballot: await maker.make({ ...checked, secret, choices }, await theRoll()) };
      await send(made.ballot);
      return { election: made.ballot.election, nullifier: made.ballot.nullifier };
    },
    /** The ballot itself, for whoever wants to send it to Ethereum without the operator. */
    ballot: () => made?.ballot ?? null,
    /**
     * Whether Ethereum has a ballot. The device gets all nullifiers and looks for its own: to
     * ask for one would tell the operator who is asking.
     */
    async counted(nullifier) {
      return among(new Uint8Array(await (await get(at('/ballots'))).arrayBuffer()), nullifier, 8);
    },
  };
}
