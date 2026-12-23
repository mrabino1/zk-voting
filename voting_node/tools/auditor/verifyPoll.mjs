// NOT FOR PROFIT — civic public good, not a commercial product.
// Independent check of a token-poll auditor pack.
//
// Offline: the rules shown are the rules that were signed, every ballot follows them and is
// signed by its address, one ballot per address, and the result follows from the ballots.
// Token weights are then still the Node's word. With an RPC everything that comes from
// Ethereum is read again: weights, the close block, the total supply, the snapshot, and the
// signatures of contract wallets.

import { hashTypedData, isAddress, verifyTypedData } from 'viem';

import { stableStringify } from '../../apps/node/src/ballotSpec.mjs';
import { finalWeight } from '../../apps/node/src/holdWeight.mjs';
import { mapLimit } from '../../apps/node/src/mapLimit.mjs';
import {
  ABSTAIN_ID,
  SIGNAL_LABEL,
  ballotSpecHashOf,
  ballotTypedData,
  ballotsRootOf,
  canonicalPollParams,
  hashCanonical,
  pollBallotFormat,
  pollDecisionRule,
  pollHoldFrom,
  pollQuestions,
  pollSignatureFormat,
  pollWeighting,
  resultHashOf,
} from '../../apps/node/src/pollTypedData.mjs';
import { snapshotRootOf, verifySnapshotProof } from '../../apps/node/src/snapshotTree.mjs';
import { createViemTokenSource } from '../../apps/node/src/tokenSource.mjs';
import { MAX_SHARE, evaluatePoll, publicPollTally } from '../../apps/node/src/weightedTally.mjs';

export const POLL_AUDITOR_SCHEMA = 'zk-voting.auditor.poll.v1';
export const CONTRACT_WALLET_UNVERIFIED = 'unverified (contract wallet)';
export const PENDING_DISCLOSURE = 'pending disclosure';

const EXCLUDED = 'excluded_checkpoint_mismatch';
const VOTES = 'erc20_votes';

const low = (value) => String(value || '').toLowerCase();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function dec(value) {
  return BigInt(value).toString();
}

/** A whole number as text, or null: a pack is data from someone else. */
function amount(value) {
  return /^\d{1,78}$/.test(String(value ?? '')) ? BigInt(value) : null;
}

function walkBanned(value, path, errors) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkBanned(item, `${path}[${i}]`, errors));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'userId' || key === 'user_id' || key === 'nullifier') {
      errors.push(`${path}.${key} is not allowed on a token poll`);
    }
    walkBanned(child, `${path}.${key}`, errors);
  }
}

/** The rules printed in the pack must be the ones behind pollParamsHash. */
function checkRules(bundle, poll, errors) {
  let params = null;
  try {
    params = canonicalPollParams(poll);
    if (ballotSpecHashOf(poll) !== poll.ballotSpecHash) errors.push('ballotSpecHash does not match the title, questions and options');
  } catch (err) {
    errors.push(`the poll's rules cannot be read: ${err?.message || err}`);
    return;
  }
  const hash = hashCanonical(params);
  if (hash !== poll.pollParamsHash) errors.push('pollParamsHash does not match the rules shown for this poll');
  if (bundle.pollParamsHash != null && bundle.pollParamsHash !== poll.pollParamsHash) errors.push('the pack names two different pollParamsHash');
  if (bundle.params != null && stableStringify(bundle.params) !== stableStringify(params)) {
    errors.push('params do not match the poll shown in the pack');
  }
}

/** The answers of a ballot, one per question, for either ballot format. */
function answersOf(poll, ballot) {
  if (pollBallotFormat(poll) === 2) return Array.isArray(ballot.answers) ? ballot.answers : [];
  return [{ question: 0, questionId: 'q1', choiceIndexes: ballot.choiceIndexes, choices: ballot.choices, shares: [] }];
}

/** What a voter may choose, or a reason why this ballot could not have been accepted. */
function choiceProblem(poll, ballot) {
  const questions = pollQuestions(poll);
  const answers = answersOf(poll, ballot);
  if (answers.length !== questions.length) return 'choices do not match the poll\'s questions';
  // Older polls accepted Abstain inside a ranking; the count skipped it.
  const strict = pollSignatureFormat(poll) != null;
  for (const [i, answer] of answers.entries()) {
    const q = questions[i];
    const indexes = answer.choiceIndexes || [];
    if (answer.questionId !== q.id || Number(answer.question) !== i) return 'choices do not match the poll\'s questions';
    if (!indexes.length || new Set(indexes).size !== indexes.length) return 'choices are empty or repeat';
    if (!same(indexes.map((n) => q.options[n]?.id ?? null), answer.choices || [])) return 'choices do not match choiceIndexes';
    if (strict && indexes.length > 1 && answer.choices.includes(ABSTAIN_ID)) return 'choices mix Abstain with an option';
    if (q.pollType === 'plurality' && indexes.length !== 1) return 'choices: one is allowed';
    if (q.pollType === 'approval' && indexes.length > Number(q.maxSelections)) return `choices: at most ${q.maxSelections} are allowed`;
    if (q.pollType === 'weighted') {
      const shares = answer.shares || [];
      const fine = shares.length === indexes.length && shares.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_SHARE);
      if (!fine) return 'choices: the split is not valid';
    }
  }
  return null;
}

/** Weight, status and proof, as the Node must have set them when it counted. */
function weightProblem(poll, ballot) {
  const provisional = amount(ballot.provisionalWeight);
  const final = amount(ballot.finalWeight);
  const floor = amount(poll.minBallotWeight) ?? 1n;
  if (provisional == null || final == null) return 'has no readable weight';
  if (ballot.status === EXCLUDED) return final === 0n ? null : 'is excluded but still has a weight';
  if (poll.weightSource === VOTES) {
    const proof = ballot.snapshotProof;
    let proofOk = false;
    try {
      proofOk = Boolean(proof) && verifySnapshotProof(proof) && proof.root === poll.snapshotRoot && low(proof.address) === low(ballot.voter);
    } catch {
      proofOk = false;
    }
    if (!proofOk) return 'snapshot proof failed';
    if (amount(proof.weight) !== final || provisional !== final) return 'snapshot weight does not match final weight';
    if (ballot.status !== (final < floor ? 'below_min_weight' : 'counted')) return `status ${ballot.status} does not follow from its weight`;
    return null;
  }
  const close = amount(ballot.closeBalance);
  if (close != null && final > close) return 'final weight exceeds close balance';
  if (final > provisional) return 'final weight exceeds the weight at the vote block';
  if (ballot.status !== (final < floor ? 'withdrawn_by_transfer' : 'counted')) return `status ${ballot.status} does not follow from its weight`;
  return null;
}

/** An operator exclusion must be listed in the result, and every listed ballot marked (and the other way round). */
function checkExclusions(result, ballots, errors) {
  const exclusions = Array.isArray(result?.exclusions) ? result.exclusions : [];
  const listed = new Set(exclusions.map((row) => low(row.voter)));
  ballots.forEach((ballot, i) => {
    const excluded = ballot.status === EXCLUDED;
    if (excluded && !listed.size) errors.push(`ballot[${i}] is excluded without a published decision`);
    else if (excluded !== listed.has(low(ballot.voter))) errors.push(`ballot[${i}] exclusion does not match the published exclusions`);
  });
  for (const row of exclusions) {
    if (!String(row.reason || '').trim()) errors.push(`exclusion of ${row.voter} has no published reason`);
  }
  return exclusions;
}

/** Count again from the ballots and compare every published number. */
function checkResult(poll, ballots, result, exclusions, errors, notes) {
  const votesMode = poll.weightSource === VOTES;
  let withdrawn = 0n;
  let drift = false;
  const counted = [];
  for (const ballot of ballots) {
    const prov = amount(ballot.provisionalWeight) ?? 0n;
    const fin = amount(ballot.finalWeight) ?? 0n;
    if (ballot.consistent === false && !votesMode) drift = true;
    // erc20_votes weight is fixed at the snapshot; nothing is withdrawn by transfer.
    if (ballot.status === 'counted') counted.push({ choices: ballot.choices, answers: ballot.answers, weight: fin });
    if (votesMode) continue;
    if (ballot.status !== 'counted') withdrawn += prov;
    else if (prov > fin) withdrawn += prov - fin;
  }
  if (!drift && !votesMode && (result.flags || []).includes('TOKEN_DRIFT') && ballots.every((b) => b.consistent == null)) {
    drift = true;
    notes.push('The result says TOKEN_DRIFT; this older pack does not show for which ballot.');
  }
  const again = evaluatePoll(poll, counted, amount(poll.totalSupplyAtClose) ?? 0n);
  if (drift) again.flags = [...again.flags, 'TOKEN_DRIFT'];
  if (exclusions.length) again.flags = [...again.flags, 'BALLOTS_EXCLUDED'];
  const mine = publicPollTally({
    pollId: poll.id,
    closeBlock: poll.closeBlock ?? result.closeBlock,
    math: again,
    withdrawnWeight: withdrawn,
    ballotsRoot: ballotsRootOf(ballots),
    weighting: pollWeighting(poll),
    decisionRule: pollDecisionRule(poll),
    snapshotRoot: votesMode ? poll.snapshotRoot : null,
    snapshotBlock: votesMode ? poll.snapshotBlock : null,
  });
  if (exclusions.length) mine.exclusions = exclusions;
  if (resultHashOf(mine) !== result.resultHash) errors.push('resultHash does not match recomputed tally');
  for (const [key, message] of [
    ['closeBlock', 'closeBlock of the result is not the poll\'s'],
    ['outcome', 'outcome does not match tally'],
    ['winner', 'winner does not match tally'],
    ['participation', 'participation does not match ballot weights'],
    ['ballotsRoot', 'ballotsRoot does not match ballot rows'],
    ['counts', 'counts do not match tally'],
    ['questions', 'per-question counts do not match tally'],
  ]) {
    if (!same(mine[key] ?? null, result[key] ?? null)) errors.push(message);
  }
}

/**
 * ERC-1271: ask the voter contract isValidSignature(hash, sig) at the block where the Node
 * asked. Older packs do not name it: the vote block, then the latest block (a wallet
 * deployed or rotated later). The answer says which block accepted it.
 */
async function checkContractSignature(chain, poll, ballot) {
  const digest = hashTypedData(ballotTypedData(poll, ballot));
  const asked = ballot.sigBlock != null;
  const blocks = asked
    ? [['checked_block', Number(ballot.sigBlock)]]
    : [...(ballot.voteBlock == null ? [] : [['vote_block', Number(ballot.voteBlock)]]), ['latest', null]];
  for (const [at, block] of blocks) {
    if (await chain.isValidSignature(ballot.voter, digest, ballot.sig, block ?? undefined)) return { status: 'verified', at, block };
  }
  return { status: 'rejected', at: null, block: null };
}

/** Everything in the pack that came from Ethereum, read again. */
async function checkChain(chain, poll, ballots, contractSignatures, errors, notes) {
  const votesMode = poll.weightSource === VOTES;
  if (poll.closeBlock == null) {
    errors.push('closeBlock required for rpc verification');
    return;
  }
  const close = await chain.blockBeforeTimestamp(poll.cutoffTime);
  if (!close || Number(close.number) !== Number(poll.closeBlock)) {
    errors.push(`closeBlock is not the last block before the cutoff (${close ? close.number : 'none'})`);
  } else if (poll.closeBlockHash && close.hash !== poll.closeBlockHash) errors.push('close block hash does not match chain');

  if (votesMode) {
    const snap = await chain.getBlock(poll.snapshotBlock);
    if (snap.hash !== poll.snapshotBlockHash) errors.push('snapshot block hash changed');
    if (poll.snapshotTime != null) {
      const at = await chain.blockBeforeTimestamp(Number(poll.snapshotTime) + 1);
      if (!at || Number(at.number) !== Number(poll.snapshotBlock)) errors.push('snapshotBlock is not the last block at the announced snapshot time');
    }
  }
  const supply = await chain.totalSupplyAt(poll.token, votesMode ? poll.snapshotBlock : poll.closeBlock);
  if (dec(supply) !== String(poll.totalSupplyAtClose)) errors.push('total supply does not match chain');
  if (pollWeighting(poll) === 'quadratic') {
    const info = await chain.probeToken(poll.token);
    if (Number(info.decimals) !== Number(poll.decimals)) errors.push('token decimals do not match chain, so the quadratic counts are wrong');
  }

  let holdStart = null;
  if (!votesMode && pollHoldFrom(poll) === 'start') {
    holdStart = await chain.blockBeforeTimestamp(poll.startTime);
    if (!holdStart || Number(holdStart.number) !== Number(poll.holdStartBlock)) {
      errors.push('holdStartBlock is not the last block before voting opened');
      return;
    }
  }

  await mapLimit([...ballots.entries()], 4, async ([i, ballot]) => {
    if (!isAddress(String(ballot.voter || ''))) return;
    if (ballot.sigKind === 'erc1271') {
      const got = await checkContractSignature(chain, poll, ballot);
      contractSignatures[i] = { ballot: i, voter: ballot.voter, ...got };
      if (got.status !== 'verified') errors.push(`ballot[${i}] erc1271 signature rejected`);
    }
    if (votesMode) {
      const power = dec(await chain.getPastVotes(poll.token, ballot.voter, poll.snapshotBlock));
      if (ballot.status === EXCLUDED) {
        if (power === String(ballot.provisionalWeight)) {
          notes.push(`ballot[${i}] was excluded for a checkpoint mismatch, but this RPC finds its full weight ${power}. Ask the operator why.`);
        }
      } else if (power !== String(ballot.finalWeight)) errors.push(`ballot[${i}] final weight does not match chain`);
      return;
    }
    const voteBlock = await chain.getBlock(ballot.voteBlock);
    if (ballot.voteBlockHash && voteBlock.hash !== ballot.voteBlockHash) errors.push(`ballot[${i}] vote block hash does not match chain`);
    const evidence = await finalWeight({
      source: chain,
      token: poll.token,
      voter: ballot.voter,
      voteBlock: holdStart ? holdStart.number : ballot.voteBlock,
      closeBlock: poll.closeBlock,
    });
    if (dec(evidence.finalWeight) !== String(ballot.finalWeight)) errors.push(`ballot[${i}] final weight does not match chain`);
    // Older Nodes listed every block with any event of the token here.
    const claimed = (ballot.touchedBlocks || []).map(Number);
    if (pollSignatureFormat(poll) != null && !same(evidence.touchedBlocks.map(Number), claimed)) {
      errors.push(`ballot[${i}] touched blocks do not match chain`);
    }
  });
}

/**
 * status: 'verified' (with an RPC, everything was read again), 'consistent' (offline: the pack
 * agrees with itself and its signatures; weights are the Node's word), 'pending_disclosure',
 * or 'failed'. `notChecked` says in words what the answer does not cover.
 */
export async function verifyPollBundle(bundle, { offline = true, rpcUrl = '', source = null } = {}) {
  const errors = [];
  const notes = [];
  const checks = {};
  function check(name, cond, message) {
    checks[name] = Boolean(cond);
    if (!cond) errors.push(message || name);
  }

  check('object', bundle && typeof bundle === 'object', 'bundle must be an object');
  if (!checks.object) return { ok: false, status: 'failed', complete: false, errors, checks, notes, notChecked: [], summary: {} };
  check('schema', bundle.schema === POLL_AUDITOR_SCHEMA, `schema must be ${POLL_AUDITOR_SCHEMA}`);
  check('nfp', bundle.nfp === true, 'nfp must be true');
  check('binding', bundle.binding === false, 'token polls are non-binding');
  check('signal', bundle.signal === SIGNAL_LABEL, 'signal label required');
  walkBanned(bundle, 'bundle', errors);

  const poll = bundle.poll || {};
  const ballots = Array.isArray(bundle.ballots) ? bundle.ballots : [];
  check('ballots', Array.isArray(bundle.ballots), 'ballots must be an array');
  const before = errors.length;
  checkRules(bundle, poll, errors);
  checks.rules = errors.length === before;

  // A pack downloaded while some ballots are still inside their disclosure hour
  // lists only the disclosed ones. The root and the tally cover all of them, so
  // they cannot be re-derived yet: report "pending disclosure", not a failure.
  const total = bundle.ballotCount == null ? ballots.length : Number(bundle.ballotCount);
  const pending = bundle.complete === false || total > ballots.length;
  const result = bundle.result || null;
  const contractSignatures = [];
  const seen = new Set();
  for (const [i, ballot] of ballots.entries()) {
    const who = low(ballot?.voter);
    if (!isAddress(who)) {
      errors.push(`ballot[${i}] missing voter`);
      continue;
    }
    if (seen.has(who)) errors.push(`duplicate address at ballot[${i}]`);
    seen.add(who);
    if (ballot.pollId != null && ballot.pollId !== poll.id) errors.push(`ballot[${i}] is for another poll`);
    const problem = choiceProblem(poll, ballot);
    if (problem) {
      errors.push(`ballot[${i}] ${problem}`);
      continue;
    }
    const issuedAt = Number(ballot.issuedAt);
    if (!(issuedAt >= Number(poll.startTime) && issuedAt < Number(poll.cutoffTime))) errors.push(`ballot[${i}] was signed outside the voting time`);
    let typed = null;
    try {
      typed = ballotTypedData(poll, ballot);
      if (hashTypedData(typed) !== ballot.ballotDigest) errors.push(`ballot[${i}] ballotDigest does not match what was signed`);
    } catch {
      errors.push(`ballot[${i}] signature cannot be rebuilt from the pack`);
      continue;
    }
    if (ballot.sigKind === 'erc1271') {
      // Offline there is no chain to ask; say so for every contract-wallet ballot.
      contractSignatures[i] = { ballot: i, voter: ballot.voter, status: CONTRACT_WALLET_UNVERIFIED, at: null, block: null };
    } else {
      const ok = await verifyTypedData({ address: ballot.voter, ...typed, signature: ballot.sig }).catch(() => false);
      if (!ok) errors.push(`ballot[${i}] signature does not match voter`);
    }
    if (result) {
      const weight = weightProblem(poll, ballot);
      if (weight) errors.push(`ballot[${i}] ${weight}`);
    }
  }
  if (poll.weightSource === VOTES) {
    if (!Array.isArray(bundle.snapshotLeaves)) errors.push('snapshot leaves required');
    else {
      let root = null;
      try {
        root = snapshotRootOf(bundle.snapshotLeaves);
      } catch {
        root = null;
      }
      if (root !== poll.snapshotRoot) errors.push('snapshot root does not match the leaf list');
    }
  }
  const exclusions = result ? checkExclusions(result, ballots, errors) : [];
  if (result && !pending) checkResult(poll, ballots, result, exclusions, errors, notes);

  const chain = source || (rpcUrl && !offline ? createViemTokenSource({ chainId: poll.tokenChainId, primaryUrl: rpcUrl }) : null);
  if (!offline) {
    if (!chain) errors.push('rpc source required to re-derive weights');
    else {
      try {
        await checkChain(chain, poll, ballots, contractSignatures, errors, notes);
      } catch (err) {
        errors.push(`reading the token chain failed: ${err?.message || err}${err?.detail ? ` (${err.detail})` : ''}`);
      }
    }
  }

  checks.math = !errors.some((e) => /resultHash|outcome|counts|ballotsRoot|duplicate|signature|choices/.test(e));
  const ok = errors.length === 0 && Object.values(checks).every(Boolean);
  const contractRows = contractSignatures.filter(Boolean);
  const unverified = contractRows.filter((row) => row.status === CONTRACT_WALLET_UNVERIFIED).length;
  const notChecked = [];
  if (offline && ballots.length) {
    notChecked.push('Token weights, the close block and the total supply are what the Node says. Run again with --rpc to read them from Ethereum.');
  }
  if (offline && unverified) {
    notChecked.push(`${unverified} ballot(s) come from contract wallets, and only the chain can say whether they signed. Run again with --rpc.`);
  }
  if (pollSignatureFormat(poll) == null) {
    notChecked.push('This poll is older than signature format 3: its ballots do not sign the quorum, threshold, times or weighting.');
  }
  let status = offline ? 'consistent' : 'verified';
  if (!ok) status = 'failed';
  else if (pending) status = 'pending_disclosure';
  return {
    ok,
    status,
    complete: !pending,
    errors,
    checks,
    notes,
    notChecked,
    contractSignatures: contractRows,
    ...(pending
      ? {
          pendingDisclosure: {
            note: `${PENDING_DISCLOSURE}: ${Math.max(0, total - ballots.length)} ballot(s) are not public yet. The ballots root and the tally were not re-derived. Download the pack again after ${bundle.pendingDisclosure?.completeAfter ?? 'the disclosure hour'}.`,
            undisclosedBallots: Math.max(0, total - ballots.length),
            completeAfter: bundle.pendingDisclosure?.completeAfter ?? null,
          },
        }
      : {}),
    summary: {
      status,
      ballots: ballots.length,
      ballotCount: total,
      outcome: result?.outcome || null,
      exclusions: exclusions.length,
      contractWalletsUnverified: unverified,
      binding: false,
    },
  };
}
