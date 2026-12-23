// NOT FOR PROFIT — civic public good, not a commercial product.
// The one account that the office sends ETH to pays for everything on L1: what the site does there
// itself, and the batches, which the operator settles from an account of its own. This keeps the
// operator's account filled, and says how long the money lasts. Voters never pay.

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
const BATCHES = 3n;

/** What one election takes, so many batches of ballots: from the site and from the operator. */
export function gasOfAnElection(practice) {
  return {
    site: GAS.election,
    operator: practice ? BATCHES * GAS.practiceBatch + GAS.practiceResult : BATCHES * GAS.batch + GAS.result,
  };
}

/** Gas prices move: count on half as much again. */
export const priceOf = (gasPriceWei) => (BigInt(gasPriceWei) * 3n) / 2n || 1n;

/** How long the money lasts. `level`: ok; low (not enough for another election); empty. */
export function lasts({ balanceWei, gasPriceWei, practice }) {
  const { site, operator } = gasOfAnElection(practice);
  const one = (site + operator) * priceOf(gasPriceWei);
  const balance = BigInt(balanceWei);
  return {
    level: balance >= one ? 'ok' : balance * 4n >= one ? 'low' : 'empty',
    balanceWei: balance.toString(),
    gasPriceWei: BigInt(gasPriceWei).toString(),
    electionWei: one.toString(),
    electionsLeft: Number((balance * 10n) / one) / 10,
  };
}

/** The same for the first rollup, where one account sends all: a vote is some twenty calls. */
export function lastsOnFirst({ balanceWei, gasPriceWei }) {
  const one = 20n * 300_000n * (BigInt(gasPriceWei) || 1n);
  const balance = BigInt(balanceWei);
  return {
    level: balance >= one ? 'ok' : balance * 20n >= one ? 'low' : 'empty',
    balanceWei: balance.toString(),
    gasPriceWei: BigInt(gasPriceWei).toString(),
    electionWei: one.toString(),
    electionsLeft: Number((balance * 10n) / one) / 10,
  };
}

const EVERY_SECONDS = 600;

export class Purse {
  /** @param {{ client: object, nowFn: () => number, log?: Function }} deps `client`: clientV2.mjs */
  constructor({ client, nowFn, log = () => {} }) {
    Object.assign(this, { client, now: nowFn, log, last: 0, practice: null });
  }

  /** Both accounts, and how long the money lasts. Null without an account. */
  async look() {
    if (!this.client.account) return null;
    this.practice ??= await this.client.isMock();
    // The operator says which account it uses; L1 says whether that is an operator of this L2.
    const said = (await this.client.l2Status().catch(() => null))?.operator;
    const operator = said && said !== this.client.account && (await this.client.isOperator(said)) ? said : null;
    const { balances, gasPriceWei } = await this.client.balances([this.client.account, ...(operator ? [operator] : [])]);
    return {
      account: this.client.account,
      operator,
      accountWei: balances[0],
      operatorWei: balances[1] ?? 0n,
      practice: this.practice,
      ...lasts({ balanceWei: balances.reduce((a, b) => a + b, 0n), gasPriceWei, practice: this.practice }),
    };
  }

  /** Fills the operator's account up when it has less than half of an election left. */
  async share({ force = false } = {}) {
    if (!force && this.now() - this.last < EVERY_SECONDS) return null;
    this.last = this.now();
    const p = await this.look();
    if (!p?.operator) return null;
    const price = priceOf(p.gasPriceWei);
    const gas = gasOfAnElection(p.practice);
    const [want, keep] = [gas.operator * price, (gas.site * price) / 2n];
    if (p.operatorWei * 2n >= want || p.accountWei <= keep) return null;
    const amount = want - p.operatorWei < p.accountWei - keep ? want - p.operatorWei : p.accountWei - keep;
    // A payment costs gas as well.
    if (amount <= 100_000n * price) return null;
    const tx = await this.client.pay(p.operator, amount);
    this.log(`the L2 operator's account has got ${amount} wei from the site's (${tx})`);
    return { to: p.operator, amount, tx };
  }
}
