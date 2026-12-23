// NOT FOR PROFIT — civic public good, not a commercial product.
// Offline verification of a ZK-Voting auditor bundle. No Node private DB.

import { aggregateCiphertexts, hexToBytes, provenBallotHash } from '../../apps/node/public/aggregate-ballot.js';
import { pollBallotProblem } from '../../apps/node/public/poll-ballot.js';
import { ballotSetHash, verifyTallyProof } from '../../apps/node/public/tally-proof.js';

export const AUDITOR_SCHEMA = 'zk-voting.auditor.v1';

const BANNED_FIELDS = ['choice', 'optionId', 'option_id', 'userId', 'passkeyUserId', 'plaintext', 'voteFor'];

function asHex(value) {
  if (value == null || value === '') return '';
  const s = String(value).toLowerCase();
  return s.startsWith('0x') ? s : s;
}

function uniqueKey(value) {
  const s = asHex(value).replace(/^0x/, '');
  if (!s) return '';
  return s.padStart(64, '0');
}

/**
 * Verify public election artifacts: unique nullifiers (one accepted ballot
 * each), tally bounds, and no choice fields leaked. Double voting is impossible.
 * A labeled multi-question tally is checked per aspect; a legacy flat vector
 * must still sum to acceptedBallots.
 *
 * @param {object} bundle
 * @returns {{ ok: boolean, errors: string[], checks: Record<string, boolean>, summary: object }}
 */
export function verifyAuditorBundle(bundle) {
  const errors = [];
  const checks = {};

  function check(name, cond, message) {
    checks[name] = Boolean(cond);
    if (!cond) errors.push(message || name);
  }

  check('object', bundle && typeof bundle === 'object', 'bundle must be a JSON object');
  if (!checks.object) {
    return { ok: false, errors, checks, summary: {} };
  }

  check('nfp', bundle.nfp === true, 'bundle.nfp must be true');
  check(
    'schema',
    bundle.schema === AUDITOR_SCHEMA || bundle.schema === 'zk-voting.auditor.v1',
    `schema must be ${AUDITOR_SCHEMA}`,
  );
  check('electionId', bundle.electionId != null && String(bundle.electionId) !== '', 'electionId required');

  const roots = bundle.roots || {};
  check('eligibleRoot', Boolean(roots.eligibleRoot), 'roots.eligibleRoot required');
  check('disqualificationRoot', roots.disqualificationRoot != null, 'roots.disqualificationRoot required');
  check('ballotSpecHash', Boolean(roots.ballotSpecHash), 'roots.ballotSpecHash required');

  const window = bundle.window || {};
  const start = Number(window.startTime);
  const cutoff = Number(window.cutoffTime);
  check('window', Number.isFinite(start) && Number.isFinite(cutoff) && start < cutoff, 'startTime must be before cutoffTime');

  // A civic vote's pack names the rollup contract and its L1 election id. A poll
  // pack has none; it still verifies uniqueness / tally / no-choice-leak offline.
  const rollup = bundle.rollup || {};
  checks.addressesPresent = Boolean(rollup.address);
  checks.addresses = true;

  const ballots = Array.isArray(bundle.disclosedBallots) ? bundle.disclosedBallots : [];
  check('ballotsArray', Array.isArray(bundle.disclosedBallots), 'disclosedBallots must be an array');

  const seen = new Map();
  let leakedChoice = 0;
  for (const [i, row] of ballots.entries()) {
    if (!row || typeof row !== 'object') {
      errors.push(`ballot[${i}] is not an object`);
      continue;
    }
    for (const key of Object.keys(row)) {
      if (BANNED_FIELDS.includes(key)) leakedChoice += 1;
    }
    if (row.choice != null || row.optionId != null || row.userId != null) leakedChoice += 1;
    const n = uniqueKey(row.nullifier);
    if (!row.nullifier && row.nullifier !== 0) {
      errors.push(`ballot[${i}] missing nullifier`);
      continue;
    }
    if (seen.has(n)) {
      errors.push(`duplicate current nullifier at ballot[${i}]`);
    } else {
      seen.set(n, row);
    }
    const current = uniqueKey(row.ballotHash);
    if (!current && row.ballotHash == null) {
      errors.push(`ballot[${i}] missing ballotHash`);
    }
    const superseded = Array.isArray(row.supersededHashes) ? row.supersededHashes : [];
    if (superseded.length > 0) {
      errors.push(`ballot[${i}] supersededHashes is not allowed (one ballot per nullifier)`);
    }
    if (row.generation != null && Number(row.generation) !== 1) {
      errors.push(`ballot[${i}] generation must be omitted or 1 (no re-vote)`);
    }
  }
  check('noChoiceLeak', leakedChoice === 0, 'disclosed ballots must not include choice, optionId, or userId');
  check('uniqueNullifiers', errors.every((e) => !e.includes('duplicate current nullifier')), 'each nullifier appears once among current ballots');

  const accepted = Number(bundle.acceptedBallots);
  check(
    'acceptedBallotsCount',
    Number.isInteger(accepted) && accepted >= 0 && accepted >= seen.size,
    `acceptedBallots (${accepted}) must be >= unique disclosed nullifiers (${seen.size})`,
  );

  const publicRaw = bundle.publicAcceptedBallots;
  const publicAccepted = Number(publicRaw);
  check(
    'publicAcceptedLeq',
    publicRaw != null && Number.isInteger(publicAccepted) && publicAccepted >= 0 && publicAccepted <= accepted,
    'publicAcceptedBallots is required and must be <= acceptedBallots',
  );

  const labeledQuestions = Array.isArray(bundle.tally?.questions)
    ? bundle.tally.questions.filter((q) => q && q.tallied !== false && q.tallyMethod !== 'irv')
    : [];
  const flatCounts = bundle.tally && Array.isArray(bundle.tally.counts) ? bundle.tally.counts : null;

  function nonNegativeInts(arr) {
    return Array.isArray(arr) && arr.every((n) => Number.isInteger(Number(n)) && Number(n) >= 0);
  }

  if (labeledQuestions.length) {
    let boundsOk = true;
    let nonNeg = true;
    for (const q of labeledQuestions) {
      const slice = Array.isArray(q.counts) ? q.counts : [];
      if (!nonNegativeInts(slice)) {
        nonNeg = false;
        boundsOk = false;
        continue;
      }
      const sum = slice.reduce((a, b) => a + Number(b), 0);
      if (q.type === 'MULTI_CHOICE') {
        const maxSel = Number(q.maxSelections) || slice.length;
        if (slice.some((n) => Number(n) > accepted) || sum > maxSel * accepted) {
          boundsOk = false;
        }
      } else if (sum > accepted) {
        boundsOk = false;
      }
    }
    check(
      'tallySum',
      boundsOk,
      'each plurality question tally must respect acceptedBallots (concatenated multi-question vectors do not sum to unique voters)',
    );
    check('tallyNonNegative', nonNeg, 'tally counts must be non-negative integers');
  } else if (flatCounts) {
    const sum = flatCounts.reduce((a, b) => a + Number(b), 0);
    check(
      'tallySum',
      sum === accepted,
      `sum(tally.counts)=${sum} must equal acceptedBallots=${accepted}`,
    );
    check('tallyNonNegative', nonNegativeInts(flatCounts), 'tally counts must be non-negative integers');
  } else {
    checks.tallySum = true;
    checks.tallyNonNegative = true;
  }

  if (bundle.coercion) {
    check(
      'receiptsHideChoice',
      bundle.coercion.receiptsProveChoice === false,
      'coercion.receiptsProveChoice must be false',
    );
    if (bundle.coercion.policy != null) {
      check(
        'oneBallotPolicy',
        bundle.coercion.policy === 'one-ballot-per-nullifier',
        'coercion.policy must be one-ballot-per-nullifier (one current ballot per nullifier)',
      );
    }
  } else {
    checks.receiptsHideChoice = true;
  }

  return {
    ok: errors.length === 0,
    errors,
    checks,
    summary: {
      electionId: bundle.electionId,
      uniqueNullifiers: seen.size,
      acceptedBallots: accepted,
      tallied: Boolean(bundle.tally && Array.isArray(bundle.tally.counts)),
    },
  };
}

/**
 * Are the published counts what the encrypted ballots add up to? `ok` is null when there is
 * nothing to check here: no tally yet, or a civic vote (see verify-rollup).
 *
 * @returns {Promise<{ ok: boolean|null, checks: Record<string, boolean>, errors: string[] }>}
 */
export async function verifyTally(bundle) {
  const result = { ok: null, checks: {}, errors: [] };
  const check = (name, cond, message) => {
    result.checks[name] = Boolean(cond);
    if (!cond) result.errors.push(message);
    result.ok = result.errors.length === 0;
  };
  const { tally } = bundle || {};
  if (!tally || bundle.rollup?.electionId) return result;
  if (!tally.proof) {
    check('tallyProof', false, 'the counts carry no proof: someone typed them in, and nobody can check them against the ballots');
    return result;
  }
  const opened = await verifyTallyProof({
    electionId: String(bundle.electionId),
    tallyPubKey: bundle.tallyPubKey,
    counts: tally.counts,
    proof: tally.proof,
  });
  check('tallyProof', opened.ok, opened.error);
  const counted = Number(tally.proof.ballots);
  const disclosed = (bundle.disclosedBallots || []).map((row) => row.ballotHash);
  // A replaced ballot stays listed under its first hash, and an excluded one stays listed.
  if (counted && !bundle.coercion?.allowRevote && !bundle.excluded?.count) {
    check(
      'countedBallots',
      disclosed.length === counted && (await ballotSetHash(disclosed)) === tally.proof.ballotSetHash,
      `the ${counted} counted ballots are not the ${disclosed.length} published ones`,
    );
  } else {
    check('countedBallots', counted <= Number(bundle.acceptedBallots), 'more ballots were counted than accepted');
  }
  return result;
}

/**
 * The whole poll again from its encrypted ballots (GET /api/elections/:id/envelopes, which the
 * tally operator can hand to an auditor): every ballot proves that it is one valid vote, and
 * together they add up to the sum the published proof opens.
 */
export async function verifyPollBallots({ bundle, envelopes }) {
  const tally = await verifyTally(bundle);
  const errors = [...tally.errors];
  const live = (envelopes || []).filter((env) => env && env.excluded !== true && env.is_deleted !== true);
  const valid = [];
  for (const env of live) {
    const encryptedBallot = env.tallyEncryptedBallot || env.encryptedBallot;
    const problem = pollBallotProblem({
      encryptedBallot,
      jointPublicKey: bundle.tallyPubKey,
      electionId: String(bundle.electionId),
      nullifier: env.nullifier,
      questions: bundle.questions,
    });
    if (problem) errors.push(`ballot ${env.nullifier}: ${problem}`);
    else valid.push(encryptedBallot);
  }
  const proof = bundle.tally?.proof;
  if (proof && live.length !== Number(proof.ballots)) errors.push(`${proof.ballots} ballots were counted, but ${live.length} were given`);
  if (proof && valid.length) {
    const sum = aggregateCiphertexts(valid).options;
    if (sum.some((o, j) => o.c1Hex !== proof.sum?.[j]?.c1 || o.c2Hex !== proof.sum?.[j]?.c2)) {
      errors.push('the ballots do not add up to the published encrypted sum');
    }
    if ((await ballotSetHash(valid.map((b) => provenBallotHash(hexToBytes(b))))) !== proof.ballotSetHash) errors.push('the published proof counts another set of ballots');
  }
  return { ok: Boolean(proof) && errors.length === 0, ballots: live.length, errors, checks: tally.checks };
}
