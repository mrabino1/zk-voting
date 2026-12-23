// NOT FOR PROFIT — civic public good, not a commercial product.
// The tally key of a poll that has no guardians: this site holds it.
//
// It is the guardian scheme with one guardian, the node. Ballots are encrypted in the browser
// under this key, only their sum is opened, and the opening carries the same Chaum-Pedersen
// proof a guardian's does, so anyone can check that the counts are what the sum decrypts to.
//
// What it does not give: secrecy from the site operator, who has the key and the ciphertexts
// and so could open a single ballot. The ballot does not say whose it is (the vote pass is
// blind), and the poll page says who holds the key. A poll that needs more uses guardians.

import { loadElectionSecret } from './electionSecrets.mjs';
import { aggregateCiphertexts, aggregateOptionId } from './aggregateBallot.mjs';
import { BASE, hexToScalar, pointToHex, pointXBytes, randomScalar, scalarToHex } from './guardians/p256.mjs';
import { partialDecrypt } from './guardians/threshold.mjs';
import { HttpError } from './http.mjs';
import { blockAggregateId, productForChoiceBlock, serverChoicePlan } from './pollChoiceBlocks.mjs';
import { rankingForTally, rankingTag } from './rankedTally.mjs';
import { parseRankingEnvelope } from '../public/ranked-envelope.js';
import { ciphertextForTally } from './tallyOpen.mjs';

/** The node is guardian 1 of 1. */
const INDEX = 1;

export const siteHeld = (election) => election?.tallyCeremony?.siteHeld === true;

export function createSiteTally(config, { store }) {
  async function load(electionId, mint = null) {
    const stored = await loadElectionSecret(config, { kind: 'poll-tally-key', electionId, mint });
    if (!stored?.x) {
      throw new HttpError(503, 'the tally key of this poll is missing on this node', { code: 'TALLY_KEY_MISSING' });
    }
    return hexToScalar(stored.x);
  }

  function partial(election, x, tag, ephemeral) {
    return partialDecrypt({
      shareScalar: x,
      index: INDEX,
      electionId: election.id,
      ballotHash: tag,
      jointPublicKey: election.tallyCeremony.publicKey,
      ephemeral,
    });
  }

  const tally = {
    /** Gives polls from older versions a key, when nobody has voted in them yet (store.mjs). */
    async adopt(explorer) {
      for (const election of store.adoptPollsWithoutKey()) {
        await tally.open(election);
        await explorer?.append('tally_key', { electionId: String(election.id), tallyPubKey: election.tallyPubKey });
        console.log(`the poll "${election.title}" is from an older version and had no key: it has one now`);
      }
    },

    /** Make the poll's key and publish its public half. Called once, when the poll is created. */
    async open(election) {
      const x = await load(election.id, async () => ({ x: scalarToHex(randomScalar()) }));
      const Y = BASE.multiply(x);
      const raw = Y.toRawBytes(false);
      return store.markCeremonyReady(election.id, {
        publicKey: pointToHex(Y),
        publicKeyX: `0x${Buffer.from(pointXBytes(Y)).toString('hex')}`,
        publicKeyY: `0x${Buffer.from(raw.subarray(33, 65)).toString('hex')}`,
        verificationKeys: { [INDEX]: pointToHex(Y) },
      });
    },

    /** The node's proved share of the final sum, and of each sealed ranking on a ranked poll. */
    async partials(election, envelopes) {
      const live = envelopes.filter((env) => env && env.is_deleted !== true);
      if (!live.length) return { sum: [], rankings: [] };
      const x = await load(election.id);
      const product = aggregateCiphertexts(live.map((env) => ciphertextForTally(env)));
      const rankings = live
        .map((env) => rankingForTally(env))
        .filter((r) => r?.id)
        .map((r) => partial(election, x, rankingTag(r.id), parseRankingEnvelope(r.envelope).c1Hex));
      return {
        sum: [{ index: INDEX, partials: product.options.map((o, j) => partial(election, x, aggregateOptionId(j), o.c1Hex)) }],
        rankings: rankings.length ? [{ index: INDEX, partials: rankings }] : [],
      };
    },

    /** Open the interim blocks a poll's disclosure policy has released, once each. */
    async openDueBlocks(election, deps) {
      if (!siteHeld(election) || election.tally || (deps.writer && !deps.writer.acceptingWrites())) return;
      const plan = serverChoicePlan(election, deps);
      const done = new Set((store.guardianMaterial(election.id)?.choiceBlockPartials || []).map((row) => row.blockId));
      const due = (plan?.publish || []).filter((block) => !done.has(block.id));
      if (!due.length) return;
      const x = await load(election.id);
      const byNullifier = new Map();
      for (const env of store.listEnvelopes(election.id)) byNullifier.set(String(env.nullifier).toLowerCase(), env);
      for (const block of due) {
        const product = productForChoiceBlock(block, byNullifier);
        if (!product) continue;
        await store.saveChoiceBlockPartials(election.id, {
          blockId: block.id,
          index: INDEX,
          partials: product.options.map((o, j) => partial(election, x, blockAggregateId(block.id, j), o.c1Hex)),
        });
      }
    },
  };
  return tally;
}
