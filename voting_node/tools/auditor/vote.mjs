// NOT FOR PROFIT — civic public good, not a commercial product.
// Checks a civic vote on ZkVotingRollupV2 from Ethereum. The contract has checked every ballot,
// every sum and the result itself. What is left to see: that the vote there is the one whose
// questions every guardian has signed, that the contract's verifiers are real ones, and what came
// out. The site and its L2 are asked for the signed papers only, and nothing they say is believed.

import { createHash } from 'node:crypto';

import { createL1V2 } from '../../l2/rollup/v2/l1.mjs';
import * as ceremony from '../../packages/ballot/ceremony.js';
import { nodeClient } from '../../packages/ballot/node.js';

export const VOTE_AUDIT_SCHEMA = 'zk-voting.vote-audit.v2';
const sha256 = (text) => `0x${createHash('sha256').update(text).digest('hex')}`;

/** The votes of each option, from the one number that L1 keeps them in. */
export const countsOf = (totals, options) => Array.from({ length: options }, (_, i) => Number((BigInt(totals) >> BigInt(32 * (7 - i))) & 0xffffffffn));

/**
 * @param {object} what
 * @param {object} what.papers the answer of GET /api/elections/:id/rollup/papers
 * @param {object | null} what.l1 the election as L1 has it (createL1V2().election)
 * @param {boolean} what.mock do the verifiers of this L2 believe everybody?
 * @param {object} what.client the arithmetic (packages/ballot)
 * @param {string} [what.where] for the reader
 * @returns {Promise<{ checks: { name: string, ok: boolean, detail: string }[], counts: number[] | null, plan: object | null }>}
 */
export async function checkVote({ papers, l1, mock, client, where = '' }) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  let counts = null;
  let plan = null;
  check('onL1', l1, where || 'the vote is on Ethereum');
  if (l1) {
    check('questionsOnL1', l1.configHash === sha256(papers.manifest), 'L1 has the hash of the questions that the guardians signed');
    // Questions, times and keys go into every guardian's proofs: with one letter changed nothing fits.
    const made = await ceremony.electionOf(client, papers).catch((err) => ({ wrong: err.message }));
    if (made.wrong) check('guardiansSigned', false, `the guardians' papers do not fit together: ${made.wrong}`);
    else {
      plan = made.plan;
      check('timesOnL1', l1.start === plan.start && l1.end === plan.end, 'L1 has the start and the end that the guardians signed');
      check('guardiansSigned', ceremony.unsigned(plan, made.election, papers.signs) === null, `all ${plan.guardians.length} guardians have signed it`);
      check('threshold', l1.threshold === plan.threshold && l1.leastBallots === plan.leastBallots, `${plan.threshold} guardians open the result, from ${plan.leastBallots} ballots on`);
    }
    if (l1.status === 'counted') {
      counts = countsOf(l1.totals, l1.optionCount);
      let at = 0;
      const sizes = JSON.parse(papers.manifest).questions.map((q) => q.options.length);
      const fits = sizes.every((n) => counts.slice(at, (at += n)).reduce((a, b) => a + b, 0) === l1.ballots);
      check('countsFit', fits, 'in every question the counts add up to the number of ballots');
    }
  }
  check('proofsChecked', !mock, mock ? 'this chain has practice verifiers, which believe everybody: not for a real vote' : 'L1 checks the proof of every batch and of the result');
  return { checks, counts, plan };
}

/** `https://vote.example.org/elections/<id>/results`, or any other page of that vote. */
export function voteAt(address) {
  const url = new URL(address);
  const id = /[0-9a-f]{8}-[0-9a-f-]{27}/i.exec(url.pathname)?.[0];
  if (!id) throw new Error(`${address} is not the address of a vote`);
  return { site: url.origin, id };
}

/**
 * @param {{ page: string, rpc: string, contract?: string, env?: object }} what `contract`: the one
 *   that you know to be right; without it, compare the address in the answer yourself
 */
export async function auditVote({ page, rpc, contract = '', env = process.env }) {
  const { site, id } = voteAt(page);
  if (!URL.canParse(rpc)) throw new Error(`--rpc needs the address of an Ethereum server, and this is none: ${rpc}`);
  // Only the name of the server is said: the rest of such an address is often a key.
  const silent = (what) => (err) => {
    throw new Error(`${what} does not answer as it should: ${err.details || err.cause?.code || err.shortMessage || err.message}`);
  };
  const res = await fetch(`${site}/api/elections/${id}/rollup/papers`).catch(silent(`The site ${site}`));
  const papers = await res.json().catch(() => null);
  if (!res.ok) throw new Error(papers?.error || `${site} answered ${res.status}`);
  if (papers.election == null) throw new Error('this vote is not on Ethereum yet');
  const { chainId, rollup, l2Id } = JSON.parse(papers.plan);
  const l1 = createL1V2({ rpcUrl: rpc, chainId, rollup, l2Id, env });
  const on = Number(await l1.publicClient.getChainId().catch(silent(`The Ethereum server ${new URL(rpc).host}`)));
  if (on !== Number(chainId)) throw new Error(`this vote is on chain ${chainId}, and that Ethereum server is on chain ${on}`);
  const [found, mock] = await Promise.all([l1.election(papers.election), l1.isMock()]);
  const election = found.status === 'none' ? null : found;
  const { checks, counts, plan } = await checkVote({ papers, l1: election, mock, client: await nodeClient(), where: `election ${papers.election} of L2 ${l2Id} on ${l1.address}, chain ${chainId}` });
  if (contract) checks.unshift({ name: 'contract', ok: contract.toLowerCase() === l1.address.toLowerCase(), detail: `it is on the contract ${contract}` });
  const manifest = JSON.parse(papers.manifest);
  let at = 0;
  return {
    schema: VOTE_AUDIT_SCHEMA,
    // A vote with practice verifiers can be in order, and is still no real one.
    ok: checks.every((c) => c.ok || c.name === 'proofsChecked'),
    practice: mock,
    title: manifest.title,
    status: election?.status ?? 'unknown',
    start: election?.start ?? null,
    end: election?.end ?? null,
    ballots: counts ? election.ballots : null,
    questions: manifest.questions.map((q) => ({ text: q.text, options: q.options.map((text) => ({ text, votes: counts ? counts[at++] : null })) })),
    guardians: plan ? { needed: plan.threshold, names: papers.names, accounts: plan.guardians } : null,
    checks,
  };
}

const STATUS = {
  open: 'not counted yet',
  closing: 'over, and waiting for its guardians',
  counted: 'counted',
  withheld: 'not opened: too few people voted',
  cancelled: 'called off before it started',
  unopened: 'not opened: its guardians did not come in time',
  unknown: 'not on Ethereum',
};

/** For somebody who reads it. */
export function report(a) {
  const width = Math.max(5, ...a.questions.flatMap((q) => q.options.map((o) => String(o.votes ?? '').length)));
  return [
    a.title,
    `${STATUS[a.status] ?? a.status}${a.ballots == null ? '' : `, ${a.ballots} ballots`}`,
    '',
    ...a.questions.flatMap((q) => [`  ${q.text}`, ...q.options.map((o) => `  ${String(o.votes ?? '-').padStart(width)}  ${o.text}`), '']),
    ...(a.guardians ? [`  Guardians: ${a.guardians.names.join(', ')}. ${a.guardians.needed} of them open the result.`, ''] : []),
    ...a.checks.map((c) => `  ${c.ok ? 'yes' : 'NO '}  ${c.detail}`),
    '',
    a.ok ? (a.practice ? 'In order, but only practice: this contract believes whoever runs the site.' : 'Everything is in order.') : 'NOT in order.',
    '',
  ].join('\n');
}
