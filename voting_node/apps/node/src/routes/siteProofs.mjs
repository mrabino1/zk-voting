// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Civic votes: proofs (../provers.mjs). Session only, CSRF on every write; the super admin alone changes
// something, shortly after signing in.
//
//   GET    /api/site-admin/proofs                 this server, the other machines, what waits
//   PUT    /api/site-admin/proofs                 { here }: does this server make proofs?
//   POST   /api/site-admin/proofs/machines        { name }: the code for it, shown once
//   DELETE /api/site-admin/proofs/machines/:id    it is out at once

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { addMachine, proofsStatus, removeMachine, setHere } from '../provers.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireRecentLogin, requireSession } from '../siteAdminGuard.mjs';

export function siteProofsRouter(deps) {
  const { store, config } = deps;
  const router = express.Router();
  router.use(requireSession, requireCsrf, requireCapability('manage_settings'), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const owner = [
    (req, _res, next) => next(req.user.role === 'platform_super_admin' ? undefined : new HttpError(403, 'Only the super admin can change this.', { code: 'SETTING_OWNER_ONLY' })),
    requireRecentLogin(config.pluginReauthMs),
  ];
  const note = (req, action, after) =>
    appendSiteAudit(store, { actor: req.user, area: 'proofs', action, method: req.method, path: req.originalUrl.split('?')[0], result: 200, before: null, after });

  router.get('/', asyncHandler(async (_req, res) => res.json({ ...(await proofsStatus(deps)), nfp: true })));
  router.put(
    '/',
    ...owner,
    asyncHandler(async (req, res) => {
      setHere(deps, req.body?.here);
      await note(req, 'proofs.here', { here: req.body?.here !== false });
      res.json({ ...(await proofsStatus(deps)), nfp: true });
    }),
  );
  router.post(
    '/machines',
    ...owner,
    asyncHandler(async (req, res) => {
      const made = addMachine(deps, req.body?.name);
      await note(req, 'proofs.machine_added', made.machine);
      res.status(201).json({ ...made, nfp: true });
    }),
  );
  router.delete(
    '/machines/:id',
    ...owner,
    asyncHandler(async (req, res) => {
      await note(req, 'proofs.machine_removed', removeMachine(deps, req.params.id));
      res.json({ ...(await proofsStatus(deps)), nfp: true });
    }),
  );
  return router;
}
