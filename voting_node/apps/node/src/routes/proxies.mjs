// NOT FOR PROFIT — civic public good, not a commercial product.
// Proxy appointments for an election (src/proxyVoting.mjs), mounted at
// /api/elections/:id/proxies. Taking the member's vote pass is POST /vote-pass with
// onBehalfOf (routes/elections.mjs); nothing here touches a ballot.

import { Router } from 'express';

import { requireAuth, requireElectionRole } from '../auth.mjs';
import { asyncHandler } from '../http.mjs';
import { uuidParam } from '../recordIds.mjs';
import { isPlatformOperator } from '../roles.mjs';

const OFFICER_ROLES = ['clerk', 'registrar'];

export function proxiesRouter(deps, proxies) {
  const { store } = deps;
  const router = Router({ mergeParams: true });
  router.param('appointmentId', uuidParam('appointmentId'));

  const isOfficer = (user, election) =>
    Boolean(user) && (isPlatformOperator(user) || store.userHasJurisdictionRole(user, OFFICER_ROLES, election.jurisdictionId));

  const reply = (res, row, status = 200) => res.status(status).json({ ok: true, nfp: true, appointment: proxies.present(row) });

  // Settings, counts and (when the election's disclosure is public, or for officers) the list.
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      res.json(proxies.view(election, { user: req.user || null, officer: isOfficer(req.user, election) }));
    }),
  );

  // A member on the roll appoints another member as their proxy.
  router.post(
    '/',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const row = await proxies.appoint(election, req.user, req.body?.proxy ?? req.body?.handle ?? req.body?.email);
      reply(res, row, 201);
    }),
  );

  router.post(
    '/:appointmentId/accept',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const row = await proxies.respond(election, req.user, req.params.appointmentId, true);
      reply(res, row);
    }),
  );

  router.post(
    '/:appointmentId/decline',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const row = await proxies.respond(election, req.user, req.params.appointmentId, false);
      reply(res, row);
    }),
  );

  // The member who appointed the proxy takes it back.
  router.post(
    '/:appointmentId/revoke',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const row = await proxies.revoke(election, req.user, req.params.appointmentId);
      reply(res, row);
    }),
  );

  // An officer (clerk or registrar) revokes with a reason. The reason's hash is public.
  router.post(
    '/:appointmentId/office-revoke',
    requireAuth,
    requireElectionRole(store, ...OFFICER_ROLES),
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const row = await proxies.revoke(election, req.user, req.params.appointmentId, {
        officer: true,
        reason: req.body?.reason,
      });
      reply(res, row);
    }),
  );

  return router;
}
