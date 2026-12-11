// NOT FOR PROFIT — civic public good, not a commercial product.
// EIP-712 domain for token polls. The signature proves control of the
// holding address. It is not an identity check and it is not a nullifier.

import { concat, encodeAbiParameters, keccak256, stringToHex } from 'viem';

import { stableStringify } from './ballotSpec.mjs';

export const SIGNAL_LABEL = 'Signal only · non-binding · NOT FOR PROFIT';
export const ABSTAIN_ID = 'abstain';
export const ZK_VOTING_CHAIN_ID = 27427n;
export const POLL_SCHEMA = 'zk-voting.auditor.poll.v1';
export const POLL_RECEIPT_SCHEMA = 'zk-voting.receipt.poll.v1';

export const TOKEN_POLL_TYPES = {
  TokenPollBallot: [
    { name: 'pollDomain', type: 'bytes32' },
    { name: 'token', type: 'address' },
    { name: 'voter', type: 'address' },
    { name: 'choices', type: 'uint16[]' },
    { name: 'ballotSpecHash', type: 'bytes32' },
    { name: 'zkVotingChainId', type: 'uint256' },
    { name: 'issuedAt', type: 'uint64' },
  ],
};

// Same ballot, plus the Poseidon snapshot root. The root binds the signature
// to one delegated-power commitment. It is not an L2 transaction.
export const TOKEN_POLL_VOTES_TYPES = {
  TokenPollBallot: [
    ...TOKEN_POLL_TYPES.TokenPollBallot,
    { name: 'snapshotRoot', type: 'bytes32' },
  ],
};

export function pollDomainOf(nodeId, pollId) {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'string' }, { type: 'string' }],
      ['zk-voting:token-poll:v1', String(nodeId), String(pollId)],
    ),
  );
}

export function tokenPollTypedData({
  tokenChainId,
  pollDomain,
  token,
  voter,
  choiceIndexes,
  ballotSpecHash,
  issuedAt,
  weightSource,
  snapshotRoot,
}) {
  const votesMode = weightSource === 'erc20_votes';
  const message = {
    pollDomain,
    token,
    voter,
    choices: choiceIndexes.map((n) => Number(n)),
    ballotSpecHash,
    zkVotingChainId: ZK_VOTING_CHAIN_ID,
    issuedAt: BigInt(issuedAt),
  };
  // zkVotingChainId names this software. The signature is verified against
  // the token's Ethereum chain id in `domain.chainId`. Nothing is submitted
  // on chain for an erc20_votes ballot.
  if (votesMode) message.snapshotRoot = snapshotRoot;
  return {
    domain: {
      name: 'ZK-Voting Token Poll',
      version: '1',
      chainId: Number(tokenChainId),
    },
    types: votesMode ? TOKEN_POLL_VOTES_TYPES : TOKEN_POLL_TYPES,
    primaryType: 'TokenPollBallot',
    message,
  };
}

export function pollWeighting(poll) {
  return poll?.weighting === 'quadratic' ? 'quadratic' : 'gross';
}

/** Legacy polls with no stored rule keep most-votes plurality. */
export function pollDecisionRule(poll) {
  const raw = poll?.decisionRule;
  if (raw === 'simple_majority' || raw === 'plurality' || raw === 'ranked_irv') return raw;
  return poll?.pollType === 'ranked_irv' ? 'ranked_irv' : 'plurality';
}

export function canonicalPollParams(poll) {
  return {
    title: poll.title,
    summary: String(poll.summary || ''),
    body: String(poll.body || ''),
    tags: Array.isArray(poll.tags) ? poll.tags.map((tag) => String(tag)) : [],
    discussionUrl: poll.discussionUrl || null,
    options: (poll.options || []).map((o) => ({ id: o.id, label: o.label })),
    includeAbstain: true,
    pollType: poll.pollType,
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    token: poll.token,
    tokenChainId: Number(poll.tokenChainId),
    startTime: Number(poll.startTime),
    cutoffTime: Number(poll.cutoffTime),
    quorum: poll.quorum || null,
    passThresholdBps: poll.passThresholdBps == null ? null : Number(poll.passThresholdBps),
    minBallotWeight: String(poll.minBallotWeight),
    weightSource: poll.weightSource || 'balance_hold',
    weightProof: poll.weightSource === 'erc20_votes' ? 'poseidon_snapshot_v1' : null,
    snapshotBlock: poll.snapshotBlock == null ? null : Number(poll.snapshotBlock),
    snapshotBlockHash: poll.snapshotBlockHash || null,
    snapshotRoot: poll.snapshotRoot || null,
    snapshotScheme: poll.snapshotScheme || null,
    // Announced erc20_votes polls only: the time holders were told to delegate by.
    // Absent otherwise, so older pollParamsHash values do not change.
    ...(poll.snapshotTime != null ? { snapshotTime: Number(poll.snapshotTime) } : {}),
    privacyMode: 'public_weighted',
    // Optional label. A poll without one commits null.
    jurisdictionId: poll.jurisdictionId == null || poll.jurisdictionId === '' ? null : String(poll.jurisdictionId),
    ballotSpecHash: poll.ballotSpecHash,
  };
}

export function hashCanonical(value) {
  return keccak256(stringToHex(stableStringify(value)));
}

export function choicesHashOf(choiceIndexes) {
  return hashCanonical(choiceIndexes.map((n) => Number(n)));
}

export function canonicalBallotRow(ballot) {
  return {
    voter: ballot.voter,
    choiceIndexes: ballot.choiceIndexes.map((n) => Number(n)),
    choices: ballot.choices,
    voteBlock: Number(ballot.voteBlock),
    provisionalWeight: String(ballot.provisionalWeight),
    finalWeight: ballot.finalWeight == null ? null : String(ballot.finalWeight),
    status: ballot.status,
    ballotDigest: ballot.ballotDigest,
    ...(ballot.weightSource === 'erc20_votes'
      ? { weightSource: 'erc20_votes', snapshotRoot: ballot.snapshotRoot }
      : {}),
  };
}

export function merkleRoot(rows) {
  let level = rows.map((row) => hashCanonical(row));
  if (!level.length) return keccak256(stringToHex('zk-voting:token-poll:empty'));
  while (level.length > 1) {
    if (level.length % 2 === 1) level = [...level, level[level.length - 1]];
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(keccak256(concat([level[i], level[i + 1]])));
    }
    level = next;
  }
  return level[0];
}

export function ballotsRootOf(ballots) {
  const rows = [...ballots]
    .map(canonicalBallotRow)
    .sort((a, b) => String(a.voter).toLowerCase().localeCompare(String(b.voter).toLowerCase()));
  return merkleRoot(rows);
}

/** Hash the public result. Caller omits resultHash, tallyAt, tallyBy, and l1TxHash. */
export function resultHashOf(publicResult) {
  return hashCanonical(publicResult);
}

export function dec(value) {
  return BigInt(value).toString();
}
