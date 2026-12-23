// NOT FOR PROFIT — civic public good, not a commercial product.
// Plurality tally decrypts the product of one-hot ciphertexts.
// Individual envelopes are not opened here. Sealed rankings open in rankedTally.mjs.

import { ballotSetHash } from '../public/tally-proof.js';
import { aggregateCiphertexts, aggregateOptionId, decryptAggregateCounts, parseAggregateEnvelope } from './aggregateBallot.mjs';
import { HttpError } from './http.mjs';
import { TALLY_SCHEME_OPENS_BALLOTS, countsEqual, expectedCountLength } from './tallyCrypto.mjs';

export function isOpensBallots(election) {
  return (
    election?.tallyScheme === TALLY_SCHEME_OPENS_BALLOTS ||
    election?.tallyScheme === 1 ||
    election?.tallyScheme === 'opens_ballots'
  );
}

function httpFromCrypto(err) {
  if (err instanceof HttpError) throw err;
  const code = err.code || 'DECRYPT_FAILED';
  const status = code === 'THRESHOLD_NOT_MET' || code === 'CEREMONY_INCOMPLETE' ? 409 : 400;
  throw new HttpError(status, err.message, {
    code,
    ...(err.index != null ? { index: err.index } : {}),
    ...(err.have != null ? { have: err.have, threshold: err.threshold } : {}),
  });
}

/** The final tally uses the latest ciphertext. Published blocks keep the original. */
export function ciphertextForTally(env) {
  if (!env) return null;
  return env.tallyEncryptedBallot || env.encryptedBallot;
}

function sameNullifier(left, right) {
  try {
    return BigInt(left).toString() === BigInt(right).toString();
  } catch {
    return String(left) === String(right);
  }
}

/** Drop excluded ballots before a sum. Soft-deleted exclusions are not counted twice. */
export function withoutExcludedEnvelopes(envelopes, excludedNullifiers) {
  const all = Array.isArray(envelopes) ? envelopes : [];
  const ids = Array.isArray(excludedNullifiers) ? excludedNullifiers : [];
  if (!ids.length) return { envelopes: all, excludedLive: 0 };
  const kept = [];
  let excludedLive = 0;
  for (const env of all) {
    const excluded = ids.some((id) => sameNullifier(id, env?.nullifier));
    if (!excluded) {
      kept.push(env);
      continue;
    }
    if (env?.is_deleted !== true) excludedLive += 1;
  }
  return { envelopes: kept, excludedLive };
}

function splitSoftDeleted(envelopes) {
  const all = Array.isArray(envelopes) ? envelopes : [];
  const hidden = all.filter((env) => env && env.is_deleted === true).length;
  const live = all.filter((env) => !env || env.is_deleted !== true);
  return { live, hidden };
}

/**
 * Sum AG envelopes and threshold-decrypt each option total.
 * The returned object has counts only. There is no per-ballot openings list.
 */
export async function openBallots(election, envelopes, partialGroups, questions, excludedCount = 0) {
  const ceremony = election?.tallyCeremony;
  if (!ceremony || ceremony.status !== 'ready' || !ceremony.publicKey || !ceremony.verificationKeys) {
    throw new HttpError(409, 'guardian ceremony is not ready', { code: 'CEREMONY_INCOMPLETE' });
  }
  // Soft-deleted envelopes stay in the store (a purge is not a hard delete)
  // but they are not part of a live tally. When none are hidden, the check
  // is the same as comparing the array length to acceptedBallots.
  const { live, hidden } = splitSoftDeleted(envelopes);
  const accepted = Number(election.acceptedBallots) || 0;
  const excluded = Number(excludedCount) || 0;
  const expected = Math.max(0, accepted - hidden - excluded);
  if (live.length !== expected) {
    throw new HttpError(409, 'envelope count does not match acceptedBallots', {
      code: 'ENVELOPE_GAP',
      envelopes: live.length,
      acceptedBallots: expected,
    });
  }
  const nSlots = Math.max(expectedCountLength(questions || election.questions), 1);
  const ciphertexts = live.map((env) => ciphertextForTally(env));
  const proofBase = {
    scheme: ceremony.scheme,
    tallyPubKey: ceremony.publicKey,
    threshold: ceremony.threshold,
    verificationKeys: ceremony.verificationKeys,
    ballots: live.length,
  };
  if (!live.length) {
    // Nobody voted: nothing to add up or open.
    const zeros = Array(nSlots).fill(0);
    return { counts: zeros, nSlots, aggregation: 'homomorphic', proof: { ...proofBase, sum: zeros.map(() => null), shares: [] } };
  }
  let product;
  try {
    product = aggregateCiphertexts(ciphertexts);
  } catch (err) {
    httpFromCrypto(err);
  }
  if (product.nOptions !== nSlots) {
    throw new HttpError(400, 'aggregate envelope width does not match the ballot', {
      code: 'OPTION_RANGE',
      nOptions: product.nOptions,
      nSlots,
    });
  }
  let counts;
  try {
    counts = decryptAggregateCounts({
      product,
      electionId: election.id,
      jointPublicKey: ceremony.publicKey,
      verificationKeys: ceremony.verificationKeys,
      partialGroups,
      threshold: ceremony.threshold,
      maxCount: expected,
    });
  } catch (err) {
    httpFromCrypto(err);
  }
  const sumTags = new Set(counts.map((_, j) => aggregateOptionId(j)));
  return {
    counts,
    nSlots,
    aggregation: 'homomorphic',
    // Public: the encrypted sum and the shares that open it. verifyTallyProof checks them.
    proof: {
      ...proofBase,
      ballotSetHash: await ballotSetHash(ciphertexts.map((c) => parseAggregateEnvelope(c).ballotHash)),
      sum: product.options.map((o) => ({ c1: o.c1Hex, c2: o.c2Hex })),
      shares: (partialGroups || [])
        .map((g) => ({ index: Number(g.index), partials: (g.partials || []).filter((row) => sumTags.has(row.ballotHash)) }))
        .filter((g) => g.partials.length === counts.length)
        .sort((a, b) => a.index - b.index)
        .slice(0, ceremony.threshold),
    },
  };
}

export function rejectInventedCounts(submitted, derived) {
  if (!countsEqual(submitted, derived)) {
    throw new HttpError(400, 'counts[] do not match the aggregate tally', {
      code: 'INVENTED_COUNTS',
      submitted,
      derived,
    });
  }
}
