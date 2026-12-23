// NOT FOR PROFIT — civic public good, not a commercial product.
// Token polls proposed by ERC-20 holders (POLL_PROPOSERS=holders or both).
// The holder signs the exact poll parameters with the address that holds the
// tokens; the Node checks the holding against POLL_PROPOSAL_THRESHOLD at a
// finalized block and schedules the poll. The site owner moderates (cancel with
// a public reason) but cannot edit a holder's poll.

import { encodeAbiParameters, keccak256 } from 'viem';

export const PROPOSAL_TYPES = {
  TokenPollProposal: [
    { name: 'nodeDomain', type: 'bytes32' },
    { name: 'token', type: 'address' },
    { name: 'proposer', type: 'address' },
    { name: 'title', type: 'string' },
    { name: 'draftHash', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
  ],
};

/** A signed proposal must reach the Node within this many seconds of issuedAt. */
export const PROPOSAL_FRESH_SECONDS = 600;

/** Binds a proposal signature to one Node, so it cannot be replayed on another. */
export function proposalNodeDomain(nodeId) {
  return keccak256(
    encodeAbiParameters([{ type: 'string' }, { type: 'string' }], ['zk-voting:token-poll-proposal:v1', String(nodeId)]),
  );
}

export function proposalTypedData({ tokenChainId, nodeDomain, token, proposer, title, draftHash, issuedAt }) {
  return {
    domain: { name: 'ZK-Voting Token Poll Proposal', version: '1', chainId: Number(tokenChainId) },
    types: PROPOSAL_TYPES,
    primaryType: 'TokenPollProposal',
    message: { nodeDomain, token, proposer, title, draftHash, issuedAt: BigInt(issuedAt) },
  };
}

/** Threshold in base units: an absolute amount, or a share of total supply. */
export function proposalThresholdUnits(rules, totalSupply) {
  const t = rules?.threshold || { kind: 'bps_of_supply', value: '100' };
  if (t.kind === 'absolute') return BigInt(t.value);
  const units = (BigInt(totalSupply) * BigInt(t.value) + 9999n) / 10000n;
  return units > 0n ? units : 1n;
}

/** The rules as /api/config shows them. */
export function publicProposalRules(rules) {
  if (!rules) return { mode: 'super_admin', holders: false, superAdmin: true };
  return {
    mode: rules.mode,
    holders: Boolean(rules.holders),
    superAdmin: Boolean(rules.superAdmin),
    threshold: rules.threshold,
    weight: rules.weight,
    minDelaySeconds: rules.minDelaySeconds,
    minDurationSeconds: rules.minDurationSeconds,
    maxDurationSeconds: rules.maxDurationSeconds,
    maxActivePerProposer: rules.maxActivePerProposer,
    maxActive: rules.maxActive,
  };
}
