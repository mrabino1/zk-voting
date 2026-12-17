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

// Ballot format 2: several questions, and approval or weighted (split) answers.
// Every answer names its question and the option indexes it picks; `shares`
// carries a weighted ballot's split (empty otherwise). Domain version '2'
// keeps a format-1 signature from ever verifying as a format-2 ballot.
export const ANSWER_TYPE = [
  { name: 'question', type: 'uint16' },
  { name: 'choices', type: 'uint16[]' },
  { name: 'shares', type: 'uint32[]' },
];

export const TOKEN_POLL_V2_TYPES = {
  TokenPollBallot: [
    { name: 'pollDomain', type: 'bytes32' },
    { name: 'token', type: 'address' },
    { name: 'voter', type: 'address' },
    { name: 'answers', type: 'Answer[]' },
    { name: 'ballotSpecHash', type: 'bytes32' },
    { name: 'zkVotingChainId', type: 'uint256' },
    { name: 'issuedAt', type: 'uint64' },
  ],
  Answer: ANSWER_TYPE,
};

export const TOKEN_POLL_V2_VOTES_TYPES = {
  TokenPollBallot: [...TOKEN_POLL_V2_TYPES.TokenPollBallot, { name: 'snapshotRoot', type: 'bytes32' }],
  Answer: ANSWER_TYPE,
};

/** Question types a format-2 poll may use. */
export const QUESTION_TYPES = Object.freeze(['plurality', 'ranked_irv', 'approval', 'weighted']);

/** A format-1 poll is one question, plurality or ranked choice, signed as a flat choice list. */
export function pollBallotFormat(poll) {
  return Number(poll?.ballotFormat) === 2 ? 2 : 1;
}

/**
 * The poll's questions. Format 1 polls have one implied question (id q1) built
 * from poll.options and poll.pollType, so every caller can treat both alike.
 */
export function pollQuestions(poll) {
  if (pollBallotFormat(poll) === 2 && Array.isArray(poll.questions)) return poll.questions;
  return [
    {
      id: 'q1',
      prompt: poll?.title || '',
      pollType: poll?.pollType === 'ranked_irv' ? 'ranked_irv' : 'plurality',
      options: poll?.options || [],
    },
  ];
}

/** Answers as signed: question index, option indexes, and shares (weighted only). */
export function canonicalAnswers(answers) {
  return (answers || []).map((a) => ({
    question: Number(a.question),
    choices: (a.choiceIndexes || a.choices || []).map((n) => Number(n)),
    shares: (a.shares || []).map((n) => Number(n)),
  }));
}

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
  answers,
  ballotFormat = 1,
  ballotSpecHash,
  issuedAt,
  weightSource,
  snapshotRoot,
}) {
  const votesMode = weightSource === 'erc20_votes';
  if (Number(ballotFormat) === 2) {
    const message = {
      pollDomain,
      token,
      voter,
      answers: canonicalAnswers(answers),
      ballotSpecHash,
      zkVotingChainId: ZK_VOTING_CHAIN_ID,
      issuedAt: BigInt(issuedAt),
    };
    if (votesMode) message.snapshotRoot = snapshotRoot;
    return {
      domain: { name: 'ZK-Voting Token Poll', version: '2', chainId: Number(tokenChainId) },
      types: votesMode ? TOKEN_POLL_V2_VOTES_TYPES : TOKEN_POLL_V2_TYPES,
      primaryType: 'TokenPollBallot',
      message,
    };
  }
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

/** The typed data a stored ballot was signed over (Node, auditor and receipts). */
export function ballotTypedData(poll, ballot) {
  return tokenPollTypedData({
    tokenChainId: poll.tokenChainId,
    pollDomain: poll.pollDomain,
    token: poll.token,
    voter: ballot.voter,
    choiceIndexes: ballot.choiceIndexes,
    answers: ballot.answers,
    ballotFormat: pollBallotFormat(poll),
    ballotSpecHash: poll.ballotSpecHash,
    issuedAt: ballot.issuedAt,
    weightSource: poll.weightSource,
    snapshotRoot: poll.snapshotRoot,
  });
}

/** Legacy polls with no stored rule keep most-votes plurality. */
export function pollDecisionRule(poll) {
  const raw = poll?.decisionRule;
  if (
    raw === 'simple_majority' ||
    raw === 'plurality' ||
    raw === 'ranked_irv' ||
    raw === 'approval' ||
    raw === 'per_question'
  ) {
    return raw;
  }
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
    // Format 2 only, so a format-1 pollParamsHash is unchanged.
    ...(pollBallotFormat(poll) === 2
      ? {
          ballotFormat: 2,
          questions: pollQuestions(poll).map(canonicalQuestion),
        }
      : {}),
    // Present only when revoting is allowed.
    ...(poll.allowRevote === true ? { allowRevote: true } : {}),
    // Present only for a poll an ERC-20 holder proposed.
    ...(poll.proposer ? { proposer: poll.proposer } : {}),
  };
}

export function canonicalQuestion(q) {
  return {
    id: q.id,
    prompt: q.prompt,
    pollType: q.pollType,
    options: (q.options || []).map((o) => ({ id: o.id, label: o.label })),
    ...(q.pollType === 'approval' ? { maxSelections: Number(q.maxSelections) } : {}),
  };
}

export function hashCanonical(value) {
  return keccak256(stringToHex(stableStringify(value)));
}

export function choicesHashOf(choiceIndexes, answers = null) {
  if (answers) return hashCanonical(canonicalAnswers(answers));
  return hashCanonical(choiceIndexes.map((n) => Number(n)));
}

export function canonicalBallotRow(ballot) {
  if (Array.isArray(ballot.answers)) {
    return {
      voter: ballot.voter,
      answers: ballot.answers.map((a) => ({
        question: Number(a.question),
        questionId: a.questionId,
        choiceIndexes: (a.choiceIndexes || []).map((n) => Number(n)),
        choices: a.choices,
        shares: (a.shares || []).map((n) => Number(n)),
      })),
      voteBlock: Number(ballot.voteBlock),
      provisionalWeight: String(ballot.provisionalWeight),
      finalWeight: ballot.finalWeight == null ? null : String(ballot.finalWeight),
      status: ballot.status,
      ballotDigest: ballot.ballotDigest,
      ...(Number(ballot.revision) > 0 ? { revision: Number(ballot.revision) } : {}),
      ...(ballot.weightSource === 'erc20_votes'
        ? { weightSource: 'erc20_votes', snapshotRoot: ballot.snapshotRoot }
        : {}),
    };
  }
  return {
    voter: ballot.voter,
    choiceIndexes: ballot.choiceIndexes.map((n) => Number(n)),
    choices: ballot.choices,
    voteBlock: Number(ballot.voteBlock),
    provisionalWeight: String(ballot.provisionalWeight),
    finalWeight: ballot.finalWeight == null ? null : String(ballot.finalWeight),
    status: ballot.status,
    ballotDigest: ballot.ballotDigest,
    ...(Number(ballot.revision) > 0 ? { revision: Number(ballot.revision) } : {}),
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
