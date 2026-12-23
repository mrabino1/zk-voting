// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic votes, on whichever rollup each of them is. New ones go to ZkVotingRollupV2 where this
// site has an L2 on it (civicVote.mjs). Votes that were put on the first rollup (service.mjs)
// stay there until they are counted: an update of the site moves nobody's vote.

import { createRollupClient } from './client.mjs';
import { createRollupClientV2 } from './clientV2.mjs';
import { CivicVotes, isV2 } from './civicVote.mjs';
import { lastsOnFirst } from './purse.mjs';
import { RollupService } from './service.mjs';

/** What is asked about one vote goes to the service that has it. */
const ABOUT_A_VOTE = [
  'addDealing', 'addSignature', 'acceptGuardianInvite', 'ballotContext', 'booth', 'callOff', 'canRecast', 'castBallot', 'close',
  'commitGuardian', 'dispute', 'enrollGuardian', 'finalize', 'finalizeKey', 'guardianRoster', 'inbox', 'inviteGuardian',
  'markSharesReceived', 'myGuardianSlots', 'papers', 'postShareMessage', 'postShares', 'prepare', 'publish', 'receipt',
  'registerGuardianKey', 'reinviteGuardian', 'removeGuardian', 'reopen', 'replaceGuardian', 'reportProblem',
  'setGuardianSchedule', 'syncRoll', 'view',
];

export class Rollups {
  /** @param {{ store, first: RollupService, second: CivicVotes }} parts */
  constructor({ store, first, second }) {
    Object.assign(this, { store, first, second });
    for (const name of ABOUT_A_VOTE) {
      this[name] = (electionId, ...args) => {
        const service = this.of(this.store.requireElection(electionId));
        if (typeof service[name] !== 'function') {
          throw Object.assign(new Error('this vote does not have that step'), { status: 409, extra: { code: 'NOT_FOR_THIS_VOTE' } });
        }
        return service[name](electionId, ...args);
      };
    }
  }

  of(election) {
    if (isV2(election)) return this.second;
    if (election?.rollup?.electionId) return this.first;
    return this.second.enabled || !this.first.enabled ? this.second : this.first;
  }

  /** The one that new votes go to. */
  get current() {
    return this.second.enabled || !this.first.enabled ? this.second : this.first;
  }

  get enabled() {
    return this.first.enabled || this.second.enabled;
  }
  get version() {
    return this.current === this.second ? 2 : 1;
  }
  get client() {
    return this.current.client;
  }
  set events(bus) {
    this.first.events = bus;
    this.second.events = bus;
  }

  /** A new vote on ZkVotingRollupV2 has its room for guardians from the first minute. */
  async start(election) {
    this.second.recordOf(election);
    await this.store.persist();
  }
  adoptDrafts() {
    return this.second.adoptDrafts();
  }

  requireEnabled() {
    this.current.requireEnabled();
  }
  l2Health() {
    return this.current.l2Health();
  }
  /** What keeps the operator from its work, in its own words. The first contract's says it in its health. */
  async l2Troubles() {
    return this.current === this.second ? this.second.l2Troubles() : [];
  }
  /** What this site has for its steps on L1, and how many votes that lasts; null without an account. */
  async funding() {
    if (this.current === this.second) return this.second.purse?.look() ?? null;
    const bal = await this.first.client?.accountBalance();
    return bal ? { account: this.first.client.account, ...lastsOnFirst(bal) } : null;
  }
  /**
   * Is this vote only for trying it out? True on every network but Ethereum itself, and for all votes
   * on the first contract, which believes its operator. The voter has to know that before they vote.
   */
  practiceOf(election) {
    if (!election?.rollup) return false;
    if (!isV2(election)) return true;
    const plan = election.rollup.plan ? JSON.parse(election.rollup.plan) : null;
    return Number(plan?.chainId ?? this.second.client?.chainId ?? 0) !== 1;
  }
  rollSummary(election) {
    return this.of(election).rollSummary(election);
  }
  l1JurisdictionFor(election) {
    return this.first.l1JurisdictionFor(election);
  }
  async remindGuardians(options) {
    return [...(await this.first.remindGuardians(options)), ...(await this.second.remindGuardians(options))];
  }
  async tick() {
    await Promise.all([this.first.tick(), this.second.tick()]);
  }
}

/** @param {{ store, config, log?: Function, nowFn?: () => number }} deps */
export function createRollups({ store, config, log, nowFn }) {
  const common = { store, config, log, ...(nowFn ? { nowFn } : {}) };
  return new Rollups({
    store,
    // `rollupV1`: an older contract next to the new one, for the votes that are on it.
    first: new RollupService({ ...common, client: createRollupClient(config.rollupV1 ?? config.rollup) }),
    second: new CivicVotes({ ...common, client: createRollupClientV2(config.rollup) }),
  });
}
