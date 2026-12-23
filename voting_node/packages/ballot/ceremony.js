/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * What the guardians of an election do, the same in their browser (the site's guardian page) and
 * in a terminal (`npm run desk`). Nobody else is needed for it: every step checks what the others
 * have done, and what a guardian must keep to themselves never leaves their device.
 *
 *   join    a key to receive values with, signed by the guardian's account
 *   deal    once all have joined and the plan is fixed: their part of the election's key
 *   sign    once all have dealt: checks everything, then signs the election
 *   open    after the end: their part of the result
 *
 * The papers of an election hold nothing secret, and anybody may read them:
 *
 *   {
 *     plan:     text of {chainId, rollup, l2Id, room, start, end, leastBallots, threshold, guardians},
 *     manifest: text of {title, questions: [{text, options: [text]}], sealKey, ...},
 *     joins:    [{receiver, signature}],     one a guardian, in the order of plan.guardians
 *     deals:    [{dealing}],
 *     signs:    [{election, signature}],
 *   }
 *
 * `client` is `openClient()` of `wasm.js` or `nodeClient()` of `node.js`.
 */

import { onEthereum } from './booth.js';
import { electionDigest, signDigest, signerOf, textDigest } from './ethereum.js';
import { toHex } from './seal.js';

const bytes = (text) => new TextEncoder().encode(text);
const sha256 = async (data) => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));

export const MAX_GUARDIANS = 16;
/** So many of them at most are needed to open a result. */
export const MAX_THRESHOLD = 8;
export const MAX_OPTIONS = 8;
/** `ZkVotingRollupV2.MIN_BALLOTS`: with fewer nobody gets to see a result. */
export const LEAST_BALLOTS = 5;

/**
 * Checks what voters will be shown: `{title, questions: [{text, options: [text]}], sealKey}`,
 * and anything else that a page wants to show. One option a question; at most 8 options in all.
 */
export function checkManifest(text) {
  const m = JSON.parse(text);
  if (!m.title || !Array.isArray(m.questions) || !m.questions.length) throw new Error('manifest.json needs a title and questions');
  for (const q of m.questions) {
    if (!q.text || !Array.isArray(q.options) || q.options.length < 2) throw new Error('every question needs a text and two or more options');
  }
  if (m.questions.reduce((n, q) => n + q.options.length, 0) > MAX_OPTIONS) throw new Error('an election has at most 8 options over all its questions');
  if (!/^0x04[0-9a-f]{128}$/.test(m.sealKey || '')) throw new Error("manifest.json needs sealKey, the operator's key for sealed ballots (GET /v2/status)");
  return m;
}

/** Checks the plan of an election, as the contract will. */
export function checkPlan(text) {
  const p = JSON.parse(text);
  const n = p.guardians?.length;
  if (!Array.isArray(p.guardians) || !p.guardians.every((a) => /^0x[0-9a-fA-F]{40}$/.test(a))) throw new Error('guardians are Ethereum addresses');
  if (!(p.threshold >= 2 && p.threshold <= Math.min(MAX_THRESHOLD, n) && n <= MAX_GUARDIANS)) throw new Error('2 to 8 guardians open the result, of at most 16');
  if (p.guardians.some((a, i) => i > 0 && BigInt(a) <= BigInt(p.guardians[i - 1]))) throw new Error('the guardians are not in ascending order');
  if (!(Number.isSafeInteger(p.leastBallots) && p.leastBallots >= LEAST_BALLOTS)) throw new Error('at least 5 ballots are needed for a result');
  if (!(Number.isSafeInteger(p.start) && Number.isSafeInteger(p.end) && p.end > p.start)) throw new Error('the election ends before it starts');
  if (!/^0x[0-9a-f]{64}$/.test(p.room || '')) throw new Error('plan.json has no room');
  if (!(Number.isSafeInteger(p.chainId) && Number.isSafeInteger(p.l2Id)) || !/^0x[0-9a-fA-F]{40}$/.test(p.rollup)) throw new Error('plan.json does not say where the election will be');
  return p;
}

/** Guardians in the order that the contract wants. */
export const inOrder = (addresses) => [...addresses].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));

/** 32 random bytes, for the room in which the guardians of one election meet. */
export const newRoom = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

/** Ties what guardians exchange to this plan and these questions. */
export const ceremonyOf = ({ plan, manifest }) => sha256(bytes(`${plan}\0${manifest}`));

/**
 * The same for everybody who sees the same plan, questions and guardians. Guardians who read it
 * to each other know that nobody has shown one of them something else.
 */
export const checkCode = (ceremony) => ceremony.slice(2, 34).match(/.{4}/g).join(' ');

export const joinText = (room, receiver) => `zk-voting guardian\nroom ${room}\nreceives with ${receiver}`;

/** Was this key for receiving values signed by that guardian, for this election? */
export const joinedBy = (room, { receiver, signature }) => signerOf(textDigest(joinText(room, String(receiver))), signature);

function all(list, plan, what) {
  const missing = plan.guardians.filter((_, i) => !list?.[i]);
  if (missing.length) throw new Error(`still missing: ${what} of ${missing.join(', ')}`);
  return plan.guardians.map((_, i) => list[i]);
}

/** The keys that guardians receive values with, each signed by its guardian. */
function receivers(plan, joins) {
  return all(joins, plan, 'join').map((j, i) => {
    if (joinedBy(plan.room, j) !== plan.guardians[i]) throw new Error(`the key of guardian ${i + 1} was not signed by ${plan.guardians[i]}`);
    return j.receiver;
  });
}

/** The same whatever the order of the fields, which a database may change. */
const plain = (value) =>
  JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

/** All dealings, after looking for this guardian's own: nobody can have changed it on its way. */
function dealings(plan, papers, secret, me) {
  const list = all(papers.deals, plan, 'deal').map((d) => d.dealing);
  if (!secret.dealing) throw Object.assign(new Error('your part was not made here, so it cannot be checked here'), { code: 'NOT_DEALT_HERE' });
  if (plain(list[me - 1]) !== plain(secret.dealing)) throw new Error('your own dealing was altered on its way; stop, and tell the others');
  return list;
}

/**
 * The election that these papers make, as the contract wants it, after checking every dealing.
 * With `me` and `receive` also that guardian's own share, after checking what they were sent.
 */
export async function electionOf(client, papers, own = null) {
  const plan = checkPlan(papers.plan);
  const manifest = checkManifest(papers.manifest);
  const { keys, digest, share } = client.call('guardianKeys', {
    ceremony: await ceremonyOf(papers),
    threshold: plan.threshold,
    dealings: all(papers.deals, plan, 'deal').map((d) => d.dealing),
    ...(own ? { me: own.me, receive: own.receive } : {}),
  });
  const election = {
    configHash: await sha256(bytes(papers.manifest)),
    start: plan.start,
    end: plan.end,
    leastBallots: plan.leastBallots,
    questionSizes: manifest.questions.map((q) => q.options.length),
    jointKey: keys.jointKey.slice(2).match(/.{16}/g).map((x) => `0x${x}`),
    threshold: plan.threshold,
    guardians: plan.guardians,
    ceremony: digest,
  };
  return { plan, manifest, election, share };
}

/** Each guardian's number, from 1, in this plan. */
export function numberOf(plan, address) {
  const me = plan.guardians.indexOf(address) + 1;
  if (!me) throw new Error(`${address} is not a guardian of this election`);
  return me;
}

// ------------------------------------------------------------------- a guardian's steps

/** A key to receive values with. `secret` stays with the guardian, `file` goes to the others. */
export async function join(client, room, account) {
  const { receive, receiver } = client.call('guardianNew');
  const signature = await signDigest(textDigest(joinText(room, receiver)), account.key);
  return { secret: { room, receive }, file: { receiver, signature } };
}

/** This guardian's part of the election's key, and a value for every other guardian in it. */
export async function deal(client, papers, secret, account) {
  const plan = checkPlan(papers.plan);
  checkManifest(papers.manifest);
  if (secret.room !== plan.room) throw new Error('your key was made for another election');
  const me = numberOf(plan, account.address);
  const ceremony = await ceremonyOf(papers);
  const to = receivers(plan, papers.joins);
  // What was dealt once stays: a second, different dealing would leave the others with a wrong one.
  if (secret.ceremony === ceremony && secret.dealing) return { secret, file: { dealing: secret.dealing } };
  const dealing = client.call('guardianDeal', { ceremony, from: me, threshold: plan.threshold, receivers: to });
  return { secret: { ...secret, ceremony, dealing }, file: { dealing } };
}

/** Checks everything that the others have sent, then signs the election. */
export async function sign(client, papers, secret, account) {
  const plan = checkPlan(papers.plan);
  const me = numberOf(plan, account.address);
  dealings(plan, papers, secret, me);
  const { election } = await electionOf(client, papers, { me, receive: secret.receive });
  return { election, signature: await signDigest(electionDigest(plan, election), account.key) };
}

/** Has every guardian signed this election? The first whose signature is missing or wrong, or null. */
export function unsigned(plan, election, signs) {
  const digest = electionDigest(plan, election);
  return plan.guardians.find((a, i) => signerOf(digest, signs?.[i]?.signature) !== a) ?? null;
}

/**
 * This guardian's part of the result. Whether the election is over, and what its sums are, it
 * asks Ethereum and not the operator. All it takes is the key from `join`: a copy that was made
 * then is good enough. The dealings need no second look, because the share they make fits the
 * key that Ethereum has, or it opens nothing.
 * @param {{ rpc: string | string[], election: number, said: { number: number, evidence: object } }} where
 *   `said` is what the operator answers to GET /v2/elections/:id
 */
export async function open(client, papers, secret, account, { rpc, election, said }) {
  const plan = checkPlan(papers.plan);
  const me = numberOf(plan, account.address);
  if (!said?.evidence) throw new Error('the election is not on L1 yet');
  const real = await onEthereum({ rpc, place: plan, election, number: said.number });
  if (real.configHash !== (await sha256(bytes(papers.manifest)))) throw new Error('these are the papers of another election');
  const { share } = client.call('guardianKeys', {
    ceremony: await ceremonyOf(papers),
    threshold: plan.threshold,
    dealings: all(papers.deals, plan, 'deal').map((d) => d.dealing),
    me,
    receive: secret.receive,
  });
  return client.call('guardianOpen', { me, share, election, leastBallots: real.leastBallots, state: real.state, evidence: said.evidence });
}
