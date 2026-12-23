// NOT FOR PROFIT — civic public good, not a commercial product.
// What a civic vote takes on L1. The site reckons with it how long its money lasts
// (apps/node/src/rollup/purse.mjs), and the operator how often it can afford a batch.

/** Gas, as measured (docs/proposals/ROLLUP-V2.md, section 9), with a little room. */
export const GAS = Object.freeze({
  /** To put an election on L1, with a roll of a thousand people. */
  election: 2_000_000n,
  batch: 13_500_000n,
  result: 12_500_000n,
  // Without proofs.
  practiceBatch: 600_000n,
  practiceResult: 200_000n,
});

/** Batches of every vote, however few people vote: for its roll, shortly before its end, for its last ballots, for its end. */
export const LEAST_BATCHES = 4;

/** A batch costs the same for one ballot as for thousands. So there are about this many while a vote is open. */
export const BATCHES_WHILE_OPEN = 12;

export const gasOf = (practice) => ({
  election: GAS.election,
  batch: practice ? GAS.practiceBatch : GAS.batch,
  result: practice ? GAS.practiceResult : GAS.result,
});

/** Gas prices move: count on half as much again. */
export const priceOf = (gasPriceWei) => (BigInt(gasPriceWei) * 3n) / 2n || 1n;
