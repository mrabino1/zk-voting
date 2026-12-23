// NOT FOR PROFIT — civic public good, not a commercial product.
// The guardians of a civic vote as Ethereum has them, read without the node. A guardian uses
// this (scripts/rollup-guardian.mjs check) to see that the key on L1 for their seat is theirs:
// a site that published other keys could open every ballot, and its own pages would not say so.

import { createRequire } from 'node:module';

import { createPublicClient, getAddress, http } from 'viem';

import { l1ViemHttp } from '../../../../l2/l1RpcAuth.js';

const require = createRequire(import.meta.url);
const { ROLLUP_ABI, decodeElectionInfo } = require('@zk-voting/chain-client');

const same = (a, b) => Array.isArray(a) && Array.isArray(b) && String(a[0]) === String(b[0]) && String(a[1]) === String(b[1]);

/** `{ chainId, rollup, electionId, status, threshold, guardians: [{ index, key, committed, excluded }] }` */
export async function readCommittee({ rpc, rollup, electionId, client, env = process.env }) {
  const pub = client || createPublicClient({ transport: l1ViemHttp(http, rpc, env) });
  const address = getAddress(rollup);
  const read = (functionName, args) => pub.readContract({ address, abi: ROLLUP_ABI, functionName, args });
  const info = decodeElectionInfo(await read('election', [Number(electionId)]));
  const guardians = [];
  for (let index = 1; index <= Number(info.guardianCount); index += 1) {
    const [x, y, committed, excluded] = await read('guardian', [Number(electionId), index]);
    guardians.push({ index, key: [String(x), String(y)], committed, excluded });
  }
  return {
    chainId: await pub.getChainId(),
    rollup: address,
    electionId: Number(electionId),
    status: info.status,
    threshold: Number(info.threshold),
    guardians,
  };
}

/** Reasons to stop, in words. `view` is the node's own answer, when there is one to compare. */
export function committeeProblems({ committee, me, index, view = null }) {
  const problems = [];
  const mine = committee.guardians.find((g) => g.index === Number(index));
  if (!mine) problems.push(`there is no guardian ${index} in this election on Ethereum`);
  else if (!same(mine.key, me.identityKey)) {
    problems.push(`STOP: the key on Ethereum for guardian ${index} is not yours. Whoever holds it takes your part. Tell the other guardians and do not continue.`);
  }
  if (!view) return problems;
  if (getAddress(view.l1.rollup) !== committee.rollup) problems.push(`the site uses another rollup contract: ${view.l1.rollup}`);
  if (Number(view.l1.chainId) !== Number(committee.chainId)) problems.push(`the site says chain ${view.l1.chainId}, your RPC is on chain ${committee.chainId}`);
  if (Number(view.l1.threshold) !== committee.threshold) problems.push(`the site says ${view.l1.threshold} guardians are needed, Ethereum says ${committee.threshold}`);
  for (const g of committee.guardians) {
    const shown = (view.guardians || []).find((row) => Number(row.index) === g.index);
    if (!shown || !same(shown.identityKey, g.key)) problems.push(`the site shows another key for guardian ${g.index} than Ethereum has`);
  }
  if ((view.guardians || []).length !== committee.guardians.length) problems.push('the site shows another number of guardians than Ethereum has');
  return problems;
}
