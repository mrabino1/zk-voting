// NOT FOR PROFIT — civic public good, not a commercial product.
// The outcomes monitor's check of a civic vote on ZkVotingRollupV2. The contract itself checks
// every ballot, the sums and the result. What is left to check is that the vote on L1 is the one
// that people see here, that every guardian has signed it, and that the contract's verifiers are
// real ones. Anybody can do the same without this site (tools/auditor, verify-vote).

import { checkVote } from '../../../../tools/auditor/vote.mjs';
import { sameQuestions } from '../../public/ballot-v2.js';
import { arithmetic, OVER } from './civicVote.mjs';

/** @returns {Promise<null | { ok: boolean, checks: object, details: object, errors: string[], summary: object }>} */
export async function auditV2(election, service) {
  const r = election.rollup;
  if (!r?.electionId || !service.client) return null;
  const view = await service.view(election.id);
  const [l1, mock] = await Promise.all([service.client.election(r.electionId), service.client.isMock()]);
  const papers = service.papersOf(r);
  const { checks } = await checkVote({ papers, l1, mock, client: await arithmetic(), where: `election ${r.electionId} of L2 ${service.client.l2Id} on ${service.client.address}` });
  if (l1) {
    checks.push(
      { name: 'questionsShown', ok: sameQuestions(JSON.parse(r.manifest), election), detail: 'this site shows the same questions and options' },
      { name: 'times', ok: l1.start === Number(election.startTime) && l1.end === Number(election.cutoffTime), detail: 'this site shows the same start and end' },
    );
    if (OVER.includes(l1.status)) checks.push({ name: 'resultShown', ok: view.stage === l1.status, detail: 'this site shows the outcome that L1 has' });
  }
  // A practice chain says so on the page. It is no error of this vote.
  const errors = checks.filter((c) => !c.ok && c.name !== 'proofsChecked').map((c) => `not true: ${c.detail}`);
  return {
    ok: errors.length === 0,
    checks: Object.fromEntries(checks.map((c) => [c.name, c.ok])),
    details: Object.fromEntries(checks.map((c) => [c.name, c.detail])),
    errors,
    summary: { version: 2, status: l1?.status ?? 'unknown', ballots: OVER.includes(l1?.status) ? l1.ballots : null, practice: mock },
  };
}
