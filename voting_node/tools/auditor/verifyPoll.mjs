// NOT FOR PROFIT — civic public good, not a commercial product.
// Independent check of a token-poll auditor pack. --offline checks
// signatures, one ballot per address, and the tally math. --rpc re-derives
// every final weight from archive state.

import { hashTypedData, verifyTypedData } from 'viem';

import { finalWeight } from '../../apps/node/src/holdWeight.mjs';
import {
  SIGNAL_LABEL,
  ballotTypedData,
  ballotsRootOf,
  pollBallotFormat,
  pollDecisionRule,
  pollQuestions,
  pollWeighting,
  resultHashOf,
} from '../../apps/node/src/pollTypedData.mjs';
import { snapshotRootOf, verifySnapshotProof } from '../../apps/node/src/snapshotTree.mjs';
import { createViemTokenSource } from '../../apps/node/src/tokenSource.mjs';
import { evaluatePoll, publicPollTally } from '../../apps/node/src/weightedTally.mjs';

export const POLL_AUDITOR_SCHEMA = 'zk-voting.auditor.poll.v1';

function dec(value) {
  return BigInt(value).toString();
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

export const CONTRACT_WALLET_UNVERIFIED = 'unverified (contract wallet)';
export const PENDING_DISCLOSURE = 'pending disclosure';

function typedFor(poll, ballot) {
  return ballotTypedData(poll, ballot);
}

/** Format 2: every answer's ids match its indexes and the question's options. */
function answersMatch(poll, ballot) {
  const questions = pollQuestions(poll);
  if (!Array.isArray(ballot.answers) || ballot.answers.length !== questions.length) return false;
  return ballot.answers.every((a, qi) => {
    const q = questions[qi];
    if (!q || a.questionId !== q.id || Number(a.question) !== qi) return false;
    const ids = (a.choiceIndexes || []).map((i) => q.options[i]?.id);
    return JSON.stringify(ids) === JSON.stringify(a.choices || []);
  });
}

/**
 * ERC-1271: ask the voter contract isValidSignature(hash, sig) at the vote block,
 * then at the latest block if that fails (a wallet deployed or rotated later).
 * The answer says which block accepted it.
 */
async function checkContractSignature(chain, poll, ballot) {
  const digest = hashTypedData(typedFor(poll, ballot));
  const voteBlock = ballot.voteBlock == null ? null : Number(ballot.voteBlock);
  if (voteBlock != null) {
    try {
      if (await chain.isValidSignature(ballot.voter, digest, ballot.sig, voteBlock)) {
        return { status: 'verified', at: 'vote_block', block: voteBlock };
      }
    } catch {
      /* fall through to latest */
    }
  }
  try {
    if (await chain.isValidSignature(ballot.voter, digest, ballot.sig)) {
      return { status: 'verified', at: 'latest', block: null };
    }
  } catch {
    /* rejected below */
  }
  return { status: 'rejected', at: null, block: null };
}

async function checkSignature(poll, ballot) {
  if (ballot.sigKind === 'erc1271') return 'erc1271';
  const typed = typedFor(poll, ballot);
  try {
    const ok = await verifyTypedData({ address: ballot.voter, ...typed, signature: ballot.sig });
    return ok ? 'eoa' : null;
  } catch {
    return null;
  }
}

export async function verifyPollBundle(bundle, { offline = true, rpcUrl = '', source = null } = {}) {
  const errors = [];
  const checks = {};
  function check(name, cond, message) {
    checks[name] = Boolean(cond);
    if (!cond) errors.push(message || name);
  }

  check('object', bundle && typeof bundle === 'object', 'bundle must be an object');
  if (!checks.object) return { ok: false, errors, checks, summary: {} };
  check('schema', bundle.schema === POLL_AUDITOR_SCHEMA, `schema must be ${POLL_AUDITOR_SCHEMA}`);
  check('nfp', bundle.nfp === true, 'nfp must be true');
  check('binding', bundle.binding === false, 'token polls are non-binding');
  check('signal', bundle.signal === SIGNAL_LABEL, 'signal label required');
  walkBanned(bundle, 'bundle', errors);

  const poll = bundle.poll || {};
  const ballots = Array.isArray(bundle.ballots) ? bundle.ballots : [];
  check('ballots', Array.isArray(bundle.ballots), 'ballots must be an array');
  // A pack downloaded while some ballots are still inside their disclosure hour
  // lists only the disclosed ones. The root and the tally cover all of them, so
  // they cannot be re-derived yet: report "pending disclosure", not a failure.
  const total = bundle.ballotCount == null ? ballots.length : Number(bundle.ballotCount);
  const pending = bundle.complete === false || total > ballots.length;
  const contractSignatures = [];
  const seen = new Set();
  for (const [i, ballot] of ballots.entries()) {
    const who = String(ballot?.voter || '').toLowerCase();
    if (!who) {
      errors.push(`ballot[${i}] missing voter`);
      continue;
    }
    if (seen.has(who)) errors.push(`duplicate address at ballot[${i}]`);
    seen.add(who);
    if (pollBallotFormat(poll) === 2) {
      if (!answersMatch(poll, ballot)) errors.push(`ballot[${i}] choices do not match the poll's questions`);
    } else {
      const optionIds = (poll.options || []).map((o) => o.id);
      const fromIndex = (ballot.choiceIndexes || []).map((index) => optionIds[index]);
      if (JSON.stringify(fromIndex) !== JSON.stringify(ballot.choices || [])) {
        errors.push(`ballot[${i}] choices do not match choiceIndexes`);
      }
    }
    if (ballot.sigKind === 'erc1271') {
      check(`sig-${i}`, Boolean(ballot.sig), `ballot[${i}] missing contract signature`);
      // Offline there is no chain to ask; say so for every contract-wallet ballot.
      contractSignatures[i] = { ballot: i, voter: ballot.voter, status: CONTRACT_WALLET_UNVERIFIED, at: null, block: null };
    } else {
      const kind = await checkSignature(poll, ballot);
      if (kind !== 'eoa') errors.push(`ballot[${i}] signature does not match voter`);
    }
    if (poll.weightSource === 'erc20_votes') {
      const proof = ballot.snapshotProof;
      const proofOk = proof && verifySnapshotProof(proof) && proof.root === poll.snapshotRoot;
      if (ballot.status === 'counted' && !proofOk) {
        errors.push(`ballot[${i}] snapshot proof failed`);
      } else if (
        proof &&
        ballot.finalWeight != null &&
        String(proof.weight) !== String(ballot.finalWeight) &&
        ballot.status === 'counted'
      ) {
        errors.push(`ballot[${i}] snapshot weight does not match final weight`);
      }
    } else if (ballot.finalWeight != null && ballot.closeBalance != null) {
      if (BigInt(ballot.finalWeight) > BigInt(ballot.closeBalance)) {
        errors.push(`ballot[${i}] final weight exceeds close balance`);
      }
    }
  }
  if (poll.weightSource === 'erc20_votes') {
    if (!Array.isArray(bundle.snapshotLeaves)) errors.push('snapshot leaves required');
    else if (snapshotRootOf(bundle.snapshotLeaves) !== poll.snapshotRoot) {
      errors.push('snapshot root does not match the leaf list');
    }
  }

  const result = bundle.result;
  const exclusions = Array.isArray(result?.exclusions) ? result.exclusions : [];
  if (result && exclusions.length) {
    // An operator exclusion must be listed in the result, and every listed ballot
    // must be marked excluded (and the other way round).
    const listed = new Set(exclusions.map((row) => String(row.voter || '').toLowerCase()));
    for (const [i, ballot] of ballots.entries()) {
      const isExcluded = ballot.status === 'excluded_checkpoint_mismatch';
      if (isExcluded !== listed.has(String(ballot.voter || '').toLowerCase())) {
        errors.push(`ballot[${i}] exclusion does not match the published exclusions`);
      }
    }
    for (const row of exclusions) {
      if (!String(row.reason || '').trim()) errors.push(`exclusion of ${row.voter} has no published reason`);
    }
  } else if (result) {
    for (const [i, ballot] of ballots.entries()) {
      if (ballot.status === 'excluded_checkpoint_mismatch') errors.push(`ballot[${i}] is excluded without a published decision`);
    }
  }
  if (result && !pending) {
    const votesMode = poll.weightSource === 'erc20_votes';
    let withdrawn = 0n;
    let drift = false;
    const counted = [];
    for (const ballot of ballots) {
      const prov = BigInt(ballot.provisionalWeight || '0');
      const fin = BigInt(ballot.finalWeight || '0');
      if (ballot.consistent === false && !votesMode) drift = true;
      // erc20_votes weight is fixed at the snapshot; nothing is withdrawn by transfer.
      if (votesMode) {
        if (ballot.status === 'counted') counted.push({ choices: ballot.choices, answers: ballot.answers, weight: fin });
      } else if (ballot.status !== 'counted') withdrawn += prov;
      else {
        counted.push({ choices: ballot.choices, answers: ballot.answers, weight: fin });
        if (prov > fin) withdrawn += prov - fin;
      }
    }
    const supply = BigInt(poll.totalSupplyAtClose || '0');
    const again = evaluatePoll(poll, counted, supply);
    if (drift) again.flags = [...again.flags, 'TOKEN_DRIFT'];
    if (exclusions.length) again.flags = [...again.flags, 'BALLOTS_EXCLUDED'];
    const publicResult = publicPollTally({
      pollId: poll.id,
      closeBlock: result.closeBlock,
      math: again,
      withdrawnWeight: withdrawn,
      ballotsRoot: ballotsRootOf(ballots),
      weighting: pollWeighting(poll),
      decisionRule: pollDecisionRule(poll),
      snapshotRoot: votesMode ? poll.snapshotRoot : null,
      snapshotBlock: votesMode ? poll.snapshotBlock : null,
    });
    if (exclusions.length) publicResult.exclusions = exclusions;
    const recomputed = resultHashOf(publicResult);
    if (recomputed !== result.resultHash) errors.push('resultHash does not match recomputed tally');
    if (publicResult.outcome !== result.outcome) errors.push('outcome does not match tally');
    if (publicResult.ballotsRoot !== result.ballotsRoot) errors.push('ballotsRoot does not match ballot rows');
    if (JSON.stringify(publicResult.counts) !== JSON.stringify(result.counts)) {
      errors.push('counts do not match tally');
    }
    if (JSON.stringify(publicResult.questions || null) !== JSON.stringify(result.questions || null)) {
      errors.push('per-question counts do not match tally');
    }
  }

  const chain = source || (rpcUrl && !offline ? createViemTokenSource({ chainId: poll.tokenChainId, primaryUrl: rpcUrl }) : null);
  if (!offline) {
    if (!chain) errors.push('rpc source required to re-derive weights');
    else {
      for (const [i, ballot] of ballots.entries()) {
        if (ballot.sigKind !== 'erc1271') continue;
        const got = await checkContractSignature(chain, poll, ballot);
        contractSignatures[i] = { ballot: i, voter: ballot.voter, ...got };
        if (got.status !== 'verified') errors.push(`ballot[${i}] erc1271 signature rejected`);
      }
    }
    if (!chain) {
      /* reported above */
    } else if (poll.closeBlock == null) errors.push('closeBlock required for rpc verification');
    else {
      for (const [i, ballot] of ballots.entries()) {
        if (ballot.status === 'excluded_checkpoint_mismatch') continue;
        if (poll.weightSource === 'erc20_votes') {
          const power = await chain.getPastVotes(poll.token, ballot.voter, poll.snapshotBlock);
          if (dec(power) !== String(ballot.finalWeight)) {
            errors.push(`ballot[${i}] final weight does not match chain`);
          }
          const block = await chain.getBlock(poll.snapshotBlock);
          if (block.hash !== poll.snapshotBlockHash) errors.push('snapshot block hash changed');
        } else {
          const evidence = await finalWeight({
            source: chain,
            token: poll.token,
            voter: ballot.voter,
            voteBlock: ballot.voteBlock,
            closeBlock: poll.closeBlock,
          });
          if (dec(evidence.finalWeight) !== String(ballot.finalWeight)) {
            errors.push(`ballot[${i}] final weight does not match chain`);
          }
          const got = evidence.touchedBlocks.map((n) => Number(n));
          const claimed = (ballot.touchedBlocks || []).map((n) => Number(n));
          if (JSON.stringify(got) !== JSON.stringify(claimed)) {
            errors.push(`ballot[${i}] touched blocks do not match chain`);
          }
        }
      }
    }
  }

  checks.math = !errors.some((e) => /resultHash|outcome|counts|ballotsRoot|duplicate|signature|choices/.test(e));
  const ok = errors.length === 0 && Object.values(checks).every(Boolean);
  const contractRows = contractSignatures.filter(Boolean);
  const unverifiedContracts = contractRows.filter((row) => row.status === CONTRACT_WALLET_UNVERIFIED).length;
  let status = ok ? 'verified' : 'failed';
  if (ok && pending) status = 'pending_disclosure';
  return {
    ok,
    status,
    complete: !pending,
    errors,
    checks,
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
      contractWalletsUnverified: unverifiedContracts,
      binding: false,
    },
  };
}
