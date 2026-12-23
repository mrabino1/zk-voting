// NOT FOR PROFIT — civic public good, not a commercial product.
// The one account that the office sends ETH to pays for everything on L1: what the site does there
// itself, and the batches, which the operator settles from an account of its own. This keeps the
// operator's account filled, and says how long the money lasts. Voters never pay.

import { BATCHES_WHILE_OPEN, LEAST_BATCHES, gasOf, priceOf } from '../../../../l2/rollup/v2/gas.mjs';

export { priceOf };

/**
 * What one election takes, from the site and from the operator: at least, or (`full`) with as many
 * batches while people vote as the operator makes when the money is there. It makes fewer when it is
 * not, so the least is what a vote needs, and more of it gets ballots to L1 sooner.
 */
export function gasOfAnElection(practice, { full = false } = {}) {
  const gas = gasOf(practice);
  return { site: gas.election, operator: BigInt(LEAST_BATCHES + (full ? BATCHES_WHILE_OPEN : 0)) * gas.batch + gas.result };
}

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

  /**
   * Fills the operator's account up when it has less than half of what it may need: for an election
   * at least, or for the `going` ones, in which people vote or soon will, with all their batches.
   */
  async share({ force = false, going = 0 } = {}) {
    if (!force && this.now() - this.last < EVERY_SECONDS) return null;
    this.last = this.now();
    const p = await this.look();
    if (!p?.operator) return null;
    const price = priceOf(p.gasPriceWei);
    const gas = gasOfAnElection(p.practice, { full: going > 0 });
    const [want, keep] = [BigInt(Math.max(1, going)) * gas.operator * price, (gas.site * price) / 2n];
    if (p.operatorWei * 2n >= want || p.accountWei <= keep) return null;
    const amount = want - p.operatorWei < p.accountWei - keep ? want - p.operatorWei : p.accountWei - keep;
    // A payment costs gas as well.
    if (amount <= 100_000n * price) return null;
    const tx = await this.client.pay(p.operator, amount);
    this.log(`the L2 operator's account has got ${amount} wei from the site's (${tx})`);
    return { to: p.operator, amount, tx };
  }
}
