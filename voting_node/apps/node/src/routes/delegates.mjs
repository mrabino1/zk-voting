// NOT FOR PROFIT — civic public good, not a commercial product.
// Delegate directory and gasless delegation queue. Mounted with the poll routes
// (POLLS_ENABLED=1 and VOTING_TOKEN_ADDRESS). The Node never sends a transaction.

import { Router } from 'express';

import { requireAuth, requireSuperAdmin } from '../auth.mjs';
import {
  delegationTypedDataView,
  getDelegate,
  listDelegates,
  listDelegations,
  moderateProfile,
  profileTypedDataView,
  publishProfile,
  submitDelegation,
  withdrawProfile,
} from '../delegates.mjs';
import { asyncHandler } from '../http.mjs';
import { limitPerMinute } from '../rateLimit.mjs';

export function delegatesRouter(deps) {
  const router = Router();
  // Anyone may call these, and each one reads the token through this site's RPC account.
  const reads = limitPerMinute(120);
  const writes = limitPerMinute(20);

  router.get(
    '/',
    reads,
    asyncHandler(async (req, res) => {
      res.json(await listDelegates(deps, req.user, { hidden: req.query.hidden }));
    }),
  );

  // Non-mutating: the exact profile (or withdrawal) typed data to sign.
  router.post(
    '/typed-data',
    asyncHandler(async (req, res) => {
      res.json(profileTypedDataView(deps, req.body || {}));
    }),
  );

  router.post(
    '/',
    writes,
    asyncHandler(async (req, res) => {
      res.status(201).json({ nfp: true, profile: await publishProfile(deps, req.body || {}) });
    }),
  );

  router.get(
    '/delegation-typed-data',
    reads,
    asyncHandler(async (req, res) => {
      res.json(await delegationTypedDataView(deps, req.query || {}));
    }),
  );

  router.get(
    '/delegations',
    reads,
    asyncHandler(async (req, res) => {
      res.json(
        await listDelegations(deps, {
          delegatee: req.query.delegatee,
          holder: req.query.holder,
          status: req.query.status,
        }),
      );
    }),
  );

  router.post(
    '/delegations',
    writes,
    asyncHandler(async (req, res) => {
      const out = await submitDelegation(deps, req.body || {});
      res.status(out.created ? 201 : 200).json({ nfp: true, ...out });
    }),
  );

  router.get(
    '/:address',
    reads,
    asyncHandler(async (req, res) => {
      res.json(await getDelegate(deps, req.params.address, req.user));
    }),
  );

  router.post(
    '/:address/withdraw',
    writes,
    asyncHandler(async (req, res) => {
      res.json({ nfp: true, profile: await withdrawProfile(deps, req.params.address, req.body || {}) });
    }),
  );

  router.post(
    '/:address/moderation',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json({ nfp: true, profile: await moderateProfile(deps, req.user, req.params.address, req.body || {}) });
    }),
  );

  return router;
}
