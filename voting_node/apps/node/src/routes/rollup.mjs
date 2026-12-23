// NOT FOR PROFIT — civic public good, not a commercial product.
// /api/elections/:id/rollup — civic votes on the ZK-Voting rollup (src/rollup/service.mjs).

import { Router } from 'express';

import { requireAuth, requireElectionRole } from '../auth.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { isPlatformOperator, isElectionGuardian } from '../roles.mjs';
import { sendGuardianInvite } from '../rollup/guardianInvites.mjs';
import { proxyRollupError, proxyVotingEnabled } from '../proxyVoting.mjs';

/**
 * Guardian of this election for the slot `slotOf(req)` names (the per-election
 * `election_guardian` role, src/roles.mjs), or one of the staff `roles` of its jurisdiction.
 * `slotOf` returns a slot number, `'any'` for any slot of this election, or null to refuse.
 */
export function requireGuardianOr(store, roles, slotOf) {
  return function guardianOrStaff(req, _res, next) {
    if (!req.user) return next(new HttpError(401, 'unauthenticated'));
    const election = store.getElection(req.params.id);
    if (!election) return next(new HttpError(404, 'election not found'));
    req.election = election;
    if (isPlatformOperator(req.user) || store.userHasJurisdictionRole(req.user, roles, election.jurisdictionId)) {
      req.guardianActor = false;
      return next();
    }
    const slot = slotOf(req);
    if (slot != null && isElectionGuardian(election, req.user, slot === 'any' ? null : slot)) {
      req.guardianActor = true;
      return next();
    }
    return next(new HttpError(403, 'only this guardian or a tally operator may do this', { code: 'NOT_YOUR_GUARDIAN_SLOT' }));
  };
}

const num = (v) => (v == null || v === '' || !/^\d+$/.test(String(v)) ? null : Number(v));

export function rollupRouter({ store, rollup, mailer, config }) {
  const router = Router({ mergeParams: true });
  const staff = (...roles) => [requireAuth, requireElectionRole(store, ...roles)];
  const guardianOr = (slotOf, ...roles) => [requireAuth, requireGuardianOr(store, roles.length ? roles : ['tally_operator'], slotOf)];
  const ok = (res, body, status = 200) => res.status(status).json({ ...body, nfp: true });
  const invited = async (req, out) => {
    const election = store.requireElection(req.params.id);
    const delivery = out.token ? await sendGuardianInvite({ mailer, config, election, slot: out.slot, token: out.token }) : null;
    return {
      guardian: { index: out.slot.index, label: out.slot.label, invited: Boolean(out.token) },
      ...(delivery ? { emailSent: delivery.sent, invitePath: delivery.path } : {}),
    };
  };

  // Public: status, guardians, L1 election, result.
  router.get('/', asyncHandler(async (req, res) => ok(res, await rollup.view(req.params.id))));

  // Public: what a browser needs to encrypt a ballot.
  router.get('/ballot-context', asyncHandler(async (req, res) => ok(res, await rollup.ballotContext(req.params.id))));

  // Votes on ZkVotingRollupV2 (src/rollup/civicVote.mjs). Public: what a voter's device needs to
  // vote by itself, and the papers that the guardians have signed.
  router.get('/booth', asyncHandler(async (req, res) => ok(res, await rollup.booth(req.params.id))));
  router.get('/papers', asyncHandler(async (req, res) => ok(res, rollup.papers(req.params.id))));

  // Public: a voter checks their own ballot by nullifier. The voter page posts it without
  // cookies, so the request does not say whose ballot it is; GET is for scripts and auditors.
  router.post(
    '/receipts',
    asyncHandler(async (req, res) => {
      const nullifier = String(req.body?.nullifier ?? '');
      if (!/^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(nullifier)) throw new HttpError(400, 'nullifier required', { code: 'BAD_NULLIFIER' });
      const receipt = await rollup.receipt(req.params.id, nullifier);
      return receipt ? ok(res, receipt) : res.status(404).json({ error: 'no ballot under this nullifier', nfp: true });
    }),
  );
  router.get(
    '/receipts/:nullifier',
    asyncHandler(async (req, res) => {
      const receipt = await rollup.receipt(req.params.id, req.params.nullifier);
      return receipt ? ok(res, receipt) : res.status(404).json({ error: 'no ballot under this nullifier', nfp: true });
    }),
  );

  router.post(
    '/prepare',
    ...staff('clerk', 'tally_operator'),
    asyncHandler(async (req, res) => ok(res, { rollup: await rollup.prepare(req.params.id, req.body || {}) })),
  );
  router.post(
    '/guardians',
    ...staff('tally_operator'),
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      if (body.email && body.identityKey == null && body.key == null) {
        return ok(res, await invited(req, await rollup.inviteGuardian(req.params.id, body, req.user)), 201);
      }
      return ok(res, { guardian: await rollup.enrollGuardian(req.params.id, body, req.user) }, 201);
    }),
  );

  // Guardian roster before publish: remove, replace, re-invite, deadlines. All audited.
  router.get(
    '/guardians/roster',
    ...staff('tally_operator', 'clerk'),
    asyncHandler(async (req, res) => ok(res, rollup.guardianRoster(req.params.id))),
  );
  router.put(
    '/guardians/schedule',
    ...staff('tally_operator', 'clerk'),
    asyncHandler(async (req, res) => ok(res, { schedule: await rollup.setGuardianSchedule(req.params.id, req.body || {}, req.user) })),
  );
  router.delete(
    '/guardians/:index',
    ...staff('tally_operator'),
    asyncHandler(async (req, res) => ok(res, await rollup.removeGuardian(req.params.id, req.params.index, req.body || {}, req.user))),
  );
  router.put(
    '/guardians/:index',
    ...staff('tally_operator'),
    asyncHandler(async (req, res) =>
      ok(res, await invited(req, await rollup.replaceGuardian(req.params.id, req.params.index, req.body || {}, req.user))),
    ),
  );
  router.post(
    '/guardians/:index/reinvite',
    ...staff('tally_operator'),
    asyncHandler(async (req, res) => ok(res, await invited(req, await rollup.reinviteGuardian(req.params.id, req.params.index, req.user)))),
  );

  // The guardian's own side: accept the invite, see your seat and deadlines, register your key.
  router.post(
    '/guardians/accept',
    requireAuth,
    asyncHandler(async (req, res) => ok(res, { guardian: await rollup.acceptGuardianInvite(req.params.id, req.body?.token, req.user) })),
  );
  router.get(
    '/guardians/me',
    requireAuth,
    asyncHandler(async (req, res) => ok(res, rollup.myGuardianSlots(req.params.id, req.user))),
  );
  router.post(
    '/guardians/:index/key',
    ...guardianOr((req) => num(req.params.index)),
    asyncHandler(async (req, res) =>
      ok(res, { guardian: await rollup.registerGuardianKey(req.params.id, req.params.index, req.body?.key ?? req.body?.identityKey, req.user) }),
    ),
  );
  // What a guardian's device has made, for votes on ZkVotingRollupV2. It is checked here, and by
  // every other guardian. Staff may hand in what a guardian made with the desk tool.
  for (const [step, method] of [['dealing', 'addDealing'], ['signature', 'addSignature'], ['problem', 'reportProblem']]) {
    router.post(
      `/guardians/:index/${step}`,
      ...guardianOr((req) => num(req.params.index)),
      asyncHandler(async (req, res) => ok(res, await rollup[method](req.params.id, req.params.index, req.body || {}, req.user))),
    );
  }
  router.post(
    '/guardians/:index/received',
    ...guardianOr((req) => num(req.params.index)),
    asyncHandler(async (req, res) => ok(res, await rollup.markSharesReceived(req.params.id, req.params.index, req.body || {}))),
  );
  router.post(
    '/publish',
    ...staff('clerk'),
    asyncHandler(async (req, res) => {
      // Proxy ballots need a nullifier the voter's own passkey makes; the rollup cannot take them.
      if (proxyVotingEnabled(store.getElection(req.params.id))) throw proxyRollupError();
      ok(res, await rollup.publish(req.params.id, req.body || {}, req.user), 201);
    }),
  );
  // Before the vote is on L1: stops the guardians' signing, so that something can be changed.
  router.post('/reopen', ...staff('clerk'), asyncHandler(async (req, res) => ok(res, await rollup.reopen(req.params.id, req.body || {}, req.user))));

  // Guardian ceremony relay. The bodies carry the guardians' own signatures or proofs.
  // Each call is checked against the slot it acts for: a guardian may only act as themself.
  router.post(
    '/guardians/:index/commit',
    ...guardianOr((req) => num(req.params.index)),
    asyncHandler(async (req, res) => ok(res, await rollup.commitGuardian(req.params.id, req.params.index, req.body))),
  );
  router.post(
    '/mailbox',
    ...guardianOr((req) => num(req.body?.from)),
    asyncHandler(async (req, res) => ok(res, await rollup.postShareMessage(req.params.id, req.body || {}), 201)),
  );
  router.get(
    '/mailbox/:index',
    ...guardianOr((req) => num(req.params.index)),
    asyncHandler(async (req, res) => ok(res, { messages: rollup.inbox(req.params.id, req.params.index) })),
  );
  router.post(
    '/disputes/:action',
    // open/complain are signed by the recipient; reveal by the dealer; expire is anyone's.
    ...guardianOr((req) =>
      req.params.action === 'reveal' ? num(req.body?.dealer) : req.params.action === 'expire' ? 'any' : num(req.body?.recipient),
    ),
    asyncHandler(async (req, res) => ok(res, await rollup.dispute(req.params.id, req.params.action, req.body))),
  );
  router.post(
    '/finalize-key',
    ...guardianOr(() => 'any'),
    asyncHandler(async (req, res) => ok(res, await rollup.finalizeKey(req.params.id))),
  );
  router.post(
    '/roll/sync',
    ...staff('registrar', 'clerk'),
    asyncHandler(async (req, res) => ok(res, await rollup.syncRoll(req.params.id))),
  );

  // After cutoff: close is permissionless on L1, so any signed-in user may trigger it here.
  router.post('/close', requireAuth, asyncHandler(async (req, res) => ok(res, await rollup.close(req.params.id))));
  router.post(
    '/guardians/:index/shares',
    ...guardianOr((req) => num(req.params.index)),
    asyncHandler(async (req, res) =>
      ok(res, await rollup.postShares(req.params.id, req.params.index, req.body?.shares)),
    ),
  );
  router.post('/finalize', requireAuth, asyncHandler(async (req, res) => ok(res, await rollup.finalize(req.params.id))));

  return router;
}
