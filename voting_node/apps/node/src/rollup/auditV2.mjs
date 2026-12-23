// NOT FOR PROFIT — civic public good, not a commercial product.
// The outcomes monitor's check of a civic vote on ZkVotingRollupV2. The contract itself checks
// every ballot, the sums and the result. What is left to check is that the vote on L1 is the one
// that people see here, that every guardian has signed it, and that the contract's verifiers are
// real ones. Anybody can do the same with GET …/rollup/papers and any Ethereum server.

import { createHash } from 'node:crypto';

import * as ceremony from '../../../../packages/ballot/ceremony.js';
import { sameQuestions } from '../../public/ballot-v2.js';
import { arithmetic, OVER } from './civicVote.mjs';

const sha256 = (text) => `0x${createHash('sha256').update(text).digest('hex')}`;

/** @returns {Promise<null | { ok: boolean, checks: object, details: object, errors: string[], summary: object }>} */
export async function auditV2(election, service) {
  const r = election.rollup;
  if (!r?.electionId || !service.client) return null;
  const checks = {};
  const details = {};
  const check = (name, ok, detail) => {
    checks[name] = Boolean(ok);
    details[name] = detail;
  };
  const view = await service.view(election.id);
  const l1 = await service.client.election(r.electionId);
  check('onL1', Boolean(l1), `election ${r.electionId} of L2 ${service.client.l2Id} on ${service.client.address}`);
  if (l1) {
    check('questionsOnL1', l1.configHash === sha256(r.manifest), 'L1 has the hash of the questions that the guardians signed');
    check('questionsShown', sameQuestions(JSON.parse(r.manifest), election), 'this site shows the same questions and options');
    check('times', l1.start === Number(election.startTime) && l1.end === Number(election.cutoffTime), 'L1 has the same start and end');
    const { plan, election: made } = await ceremony.electionOf(await arithmetic(), service.papersOf(r));
    check('guardiansSigned', ceremony.unsigned(plan, made, service.papersOf(r).signs) === null, `all ${plan.guardians.length} guardians have signed it`);
    check('threshold', l1.threshold === plan.threshold && l1.leastBallots === plan.leastBallots, `${plan.threshold} guardians open the result, from ${plan.leastBallots} ballots on`);
    if (l1.status === 'counted') {
      const counts = view.result?.counts || [];
      const sizes = view.l1.questionSizes;
      let at = 0;
      const fits = sizes.every((n) => counts.slice(at, (at += n)).reduce((a, b) => a + b, 0) === l1.ballots);
      check('countsFit', fits, 'in every question the counts add up to the number of ballots');
    }
    if (OVER.includes(l1.status)) check('resultShown', view.stage === l1.status, 'this site shows the outcome that L1 has');
  }
  const mock = await service.client.isMock();
  check('proofsChecked', !mock, mock ? 'this chain has practice verifiers, which believe everybody: not for a real vote' : 'L1 checks the proof of every batch and of the result');
  const errors = Object.entries(checks)
    // A practice chain says so on the page. It is no error of this vote.
    .filter(([name, ok]) => !ok && name !== 'proofsChecked')
    .map(([name]) => details[name].replace(/^/, 'not true: '));
  return {
    ok: errors.length === 0,
    checks,
    details,
    errors,
    summary: { version: 2, status: l1?.status ?? 'unknown', ballots: OVER.includes(l1?.status) ? l1.ballots : null, practice: mock },
  };
}
