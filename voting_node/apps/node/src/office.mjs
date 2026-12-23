// NOT FOR PROFIT — civic public good, not a commercial product.
// The office in plain words (/office, public/office-votes.js): every vote that somebody runs, with
// what it waits for; and what the site does by itself, so that nobody has to think of it. The roll
// of a poll closes when its voting starts, and a poll is counted when the time for objections is
// over. A civic vote on the rollup does its part of that by itself already (rollup/civicVote.mjs).

import { bodyName } from './bodies.mjs';
import { getBranding } from './branding.mjs';
import { publicEligibilitySummary, rollCloseTime } from './civicRoll.mjs';
import { countPoll } from './countPoll.mjs';
import { electionState } from './electionState.mjs';
import { ELECTION_TYPE_VOTE, electionTypeOf } from './electionType.mjs';
import { isPlatformOperator } from './roles.mjs';
import { siteHeld } from './siteTally.mjs';
import { tallyAllowedAt } from './supplementaryBatch.mjs';
import { votingSetupStatus } from './votingSetup.mjs';

const PEOPLE = ['clerk', 'registrar'];
const ANY = ['clerk', 'registrar', 'disqualification_officer', 'tally_operator', 'election_staff'];

/** Closes the roll of a poll: from now on people can vote, and nobody can join. */
export async function closeRoll({ store, explorer }, id) {
  const election = await store.freezeElection(id);
  await explorer.append('roll_frozen', {
    electionId: String(election.id),
    eligibleRoot: election.eligibleRoot,
    disqualificationRoot: election.disqualificationRoot,
    frozenEligibleRoot: election.frozenEligibleRoot,
    frozenDisqualificationRoot: election.frozenDisqualificationRoot,
    participantCount: election.participantCount,
    eligibleCount: election.eligibleCount,
  });
  return election;
}

export function createOffice(deps) {
  const { store, config, rollup, mailer } = deps;
  const said = new Map();
  /** Counted on Ethereum, not on this site. */
  const onL1 = (election) => Boolean(election.rollup) || (electionTypeOf(election) === ELECTION_TYPE_VOTE && Boolean(rollup?.enabled));

  /**
   * Whose vote it is when nobody says. Most sites are one town, club or company: its first body
   * is made by itself and has the site's name. Null: somebody has to choose.
   */
  async function bodyFor(user) {
    const mine = store.listJurisdictions().filter((j) => store.userHasJurisdictionRole(user, 'clerk', j.id));
    if (mine.length) return mine.length === 1 || isPlatformOperator(user) ? mine[0].id : null;
    if (store.listJurisdictions().length || !isPlatformOperator(user)) return null;
    return (await store.createJurisdiction({ name: getBranding().name })).id;
  }

  /** One vote as the office's list shows it. Nothing in it tells about a voter or a ballot. */
  async function row(election, user) {
    const now = config.nowFn();
    const may = (roles) => store.userHasJurisdictionRole(user, roles, election.jurisdictionId);
    const vote = electionTypeOf(election) === ELECTION_TYPE_VOTE;
    const out = {
      id: String(election.id),
      title: election.title,
      kind: vote ? 'vote' : 'poll',
      shortCode: election.shortCode,
      body: store.getJurisdiction(election.jurisdictionId)?.name || null,
      startTime: Number(election.startTime),
      cutoffTime: Number(election.cutoffTime),
      state: electionState(election, now),
      cancelled: Boolean(election.cancelled),
      archived: Boolean(election.archivedAt),
      counted: Boolean(election.tally),
      runsItself: onL1(election) || (election.runsItself === true && siteHeld(election)),
      rollFrozen: Boolean(election.rollFrozen),
      rollClosesAt: rollCloseTime(election) ?? Number(election.startTime),
      emptyAtStart: election.emptyAtStart === Number(election.startTime),
      countFrom: tallyAllowedAt(election, config.tallyChallengeSeconds),
      onRoll: Number(election.eligibleCount ?? election.participantCount ?? 0),
      waiting: store.listRegistrationRequests(election.id, { status: 'pending' }).length,
      list: publicEligibilitySummary(election),
      may: { change: may('clerk'), people: may(PEOPLE), guardians: may(['clerk', 'tally_operator']) },
      practice: Boolean(rollup?.practiceOf?.(election)),
      rollup: null,
    };
    if (onL1(election)) {
      out.rollup = await rollup.view(election.id).catch((err) => ({ error: err.message, guardians: [], version: election.rollup?.version ?? null }));
    }
    return out;
  }

  const mayOpen = (user, election) => store.userHasJurisdictionRole(user, ANY, election.jurisdictionId) || store.userIsElectionStaff(user, election);

  /** What a poll waits for by the clock, done. Civic votes on L1 are not touched. */
  async function step(election, now) {
    const [start, end] = [Number(election.startTime), Number(election.cutoffTime)];
    if (!election.rollFrozen) {
      if (now < start || now >= end || election.emptyAtStart === start) return;
      if (Number(election.eligibleCount ?? election.participantCount ?? 0) > 0) return void (await closeRoll(deps, election.id));
      // Nobody could vote. Closing the roll as soon as the first person joins would shut out the
      // second, so from here on somebody decides: a later start, or "open now".
      election.emptyAtStart = start;
      await store.persist();
      return;
    }
    if (siteHeld(election) && !election.votingPaused && now >= tallyAllowedAt(election, config.tallyChallengeSeconds)) await countPoll(deps, election);
  }

  return {
    bodyFor,
    row,
    mayOpen,
    /** Every vote that this person has to do with, the next one first. */
    async list(user) {
      const mine = store.listElections().filter((e) => e && !e.is_deleted && mayOpen(user, e));
      const rows = await Promise.all(mine.map((e) => row(e, user)));
      return rows.sort((a, b) => b.startTime - a.startTime);
    },
    /** What the form for a new vote has to know about this site. */
    about(user) {
      const bodies = store.listJurisdictions().filter((j) => store.userHasJurisdictionRole(user, 'clerk', j.id));
      const v2 = Boolean(rollup?.enabled && rollup.version === 2);
      const place = votingSetupStatus(deps);
      return {
        mayMake: bodies.length > 0 || isPlatformOperator(user),
        bodies: bodies.map((j) => ({ id: j.id, name: bodyName(j) })),
        civicVotes: v2,
        practice: v2 && place.practice,
        network: v2 ? place.networks.find((n) => n.id === place.network)?.name || null : null,
        rollLead: v2 ? rollup.current.rollLead : 0,
        countAfter: tallyAllowedAt({ cutoffTime: 0 }, config.tallyChallengeSeconds),
        mail: Boolean(mailer?.ready),
      };
    },
    /** Called every minute. */
    async tick() {
      const now = config.nowFn();
      for (const election of store.listElections()) {
        if (!election?.runsItself || election.is_deleted || election.cancelled || election.archivedAt || election.tally) continue;
        if (onL1(election)) continue;
        try {
          await step(election, now);
          said.delete(election.id);
        } catch (err) {
          if (said.get(election.id) !== err.message) console.warn(`${election.title}: ${err.message}`);
          said.set(election.id, err.message);
        }
      }
    },
  };
}
