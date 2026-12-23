// NOT FOR PROFIT — civic public good, not a commercial product.

import { Router } from 'express';

import { bodyName } from '../bodies.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { requireAuth, requireRole, requireSuperAdmin, publicUser } from '../auth.mjs';
import { REASON_CODES } from '../reasonCodes.mjs';
import { deliverRolePromotion } from '../promotionMail.mjs';
import { uuidParam } from '../recordIds.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { APPROVAL_CHAIN, isPlatformOperator, isSuperAdmin, OFFICER_ROLES, ROLES } from '../roles.mjs';

function publicJurisdiction(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: bodyName(row),
    metadataURI: row.metadataURI || '',
    l1JurisdictionId: row.l1JurisdictionId || null,
  };
}

function canSeeOfficers(store, user) {
  if (!user) return false;
  if (isPlatformOperator(user)) return true;
  return store.userHasAnyJurisdictionRole(user, OFFICER_ROLES);
}

function presentJurisdiction(store, user, row) {
  const pub = publicJurisdiction(row);
  if (!pub) return null;
  if (!canSeeOfficers(store, user)) return pub;
  return {
    ...pub,
    officers: row.officers || [],
    createdAt: row.createdAt || null,
  };
}

function officerPayload(req) {
  return {
    address: req.body?.address || req.query?.address,
    role: req.body?.role || req.query?.role,
    handle: req.body?.handle || req.query?.handle,
    userId: req.body?.userId || req.query?.userId,
  };
}

async function grantResponse(deps, req, result) {
  const mail = await deliverRolePromotion(deps, {
    role: result.grant.role,
    user: result.user,
    created: Boolean(result.created && result.user),
    skipReason: result.user ? (result.created ? null : 'already_granted') : 'no_user',
    contactEmail: req.body?.contactEmail,
    jurisdictionId: result.jurisdiction.id,
    jurisdictionName: bodyName(result.jurisdiction),
    grantedByHandle: req.user.handle,
  });
  return {
    ok: true,
    ...result,
    created: Boolean(result.created),
    user: publicUser(result.user),
    mail,
    nfp: true,
  };
}

export function adminRouter(deps) {
  const { store } = deps;
  const router = Router();
  router.param('id', uuidParam('id'));

  router.get('/reason-codes', (_req, res) => {
    res.json({ nfp: true, reasonCodes: REASON_CODES });
  });

  router.get('/roles', (_req, res) => {
    res.json({
      nfp: true,
      roles: ROLES,
      officerRoles: OFFICER_ROLES,
      approvalChain: APPROVAL_CHAIN,
    });
  });

  router.get(
    '/jurisdictions',
    asyncHandler(async (req, res) => {
      res.json({
        nfp: true,
        jurisdictions: store.listJurisdictions().map((row) => presentJurisdiction(store, req.user, row)),
        l1JurisdictionDefault: deps.config?.rollup?.jurisdictionId || null,
      });
    }),
  );

  router.post(
    '/jurisdictions',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const jurisdiction = await store.createJurisdiction({
        name: req.body?.name,
        metadataURI: req.body?.metadataURI,
      });
      res.status(201).json({
        ok: true,
        id: jurisdiction.id,
        jurisdiction,
        nfp: true,
      });
    }),
  );

  router.get(
    '/jurisdictions/:id',
    asyncHandler(async (req, res) => {
      const jurisdiction = store.getJurisdiction(req.params.id);
      if (!jurisdiction) throw new HttpError(404, 'jurisdiction not found');
      res.json({ nfp: true, jurisdiction: presentJurisdiction(store, req.user, jurisdiction) });
    }),
  );

  // Which L1 jurisdiction (ZkVotingRollup bytes32 id) this local jurisdiction's civic votes
  // publish under. Unset = the node default (ROLLUP_JURISDICTION_ID).
  router.put(
    '/jurisdictions/:id/l1',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const prior = store.getJurisdiction(req.params.id)?.l1JurisdictionId || null;
      const jurisdiction = await store.setJurisdictionL1Id(req.params.id, req.body?.l1JurisdictionId);
      await appendSiteAudit(store, {
        actor: req.user,
        area: 'jurisdictions',
        action: 'jurisdiction.l1_mapping',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        before: { jurisdictionId: jurisdiction.id, l1JurisdictionId: prior },
        after: { jurisdictionId: jurisdiction.id, l1JurisdictionId: jurisdiction.l1JurisdictionId || null },
      });
      res.json({
        ok: true,
        jurisdiction: publicJurisdiction(jurisdiction),
        l1JurisdictionDefault: deps.config?.rollup?.jurisdictionId || null,
        nfp: true,
      });
    }),
  );

  router.get(
    '/jurisdictions/:id/roles',
    requireAuth,
    asyncHandler(async (req, res) => {
      const jurisdiction = store.getJurisdiction(req.params.id);
      if (!jurisdiction) throw new HttpError(404, 'jurisdiction not found');
      if (!canSeeOfficers(store, req.user)) {
        throw new HttpError(403, 'forbidden', { role: req.user.role });
      }
      res.json({
        nfp: true,
        jurisdictionId: jurisdiction.id,
        officers: jurisdiction.officers || [],
      });
    }),
  );

  router.post(
    '/jurisdictions/:id/roles',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const result = await store.grantJurisdictionRole(req.params.id, officerPayload(req));
      res.json(await grantResponse(deps, req, result));
    }),
  );

  router.delete(
    '/jurisdictions/:id/roles',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const result = await store.revokeJurisdictionRole(req.params.id, officerPayload(req));
      res.json({ ok: true, ...result, user: publicUser(result.user), nfp: true });
    }),
  );

  router.post(
    '/admin/roles',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const jurisdictionId = req.body?.jurisdictionId;
      if (!jurisdictionId) throw new HttpError(400, 'jurisdictionId required');
      const result = await store.grantJurisdictionRole(jurisdictionId, officerPayload(req));
      res.json(await grantResponse(deps, req, result));
    }),
  );

  router.post(
    '/admin/grant',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const jurisdictionId = req.body?.jurisdictionId;
      if (!jurisdictionId) throw new HttpError(400, 'jurisdictionId required');
      const result = await store.grantJurisdictionRole(jurisdictionId, officerPayload(req));
      res.json(await grantResponse(deps, req, result));
    }),
  );

  router.get(
    '/users',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (_req, res) => {
      res.json({
        nfp: true,
        users: store.listUsers().map((user) => ({
          ...publicUser(user),
          jurisdictionRoles: store.listJurisdictionRolesForUser(user),
        })),
      });
    }),
  );

  router.get(
    '/admin/admins',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (_req, res) => {
      res.json({
        nfp: true,
        admins: store.listAdmins().map((user) => publicUser(user)),
      });
    }),
  );

  router.post(
    '/admin/admins',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const priorRole =
        store.resolveOfficerUser({ userId: req.body?.userId, handle: req.body?.handle })?.role || null;
      const approved = await store.approveAdmin({
        userId: req.body?.userId,
        handle: req.body?.handle,
        contactEmail: req.body?.contactEmail,
      });
      const mail = await deliverRolePromotion(deps, {
        role: 'platform_admin',
        user: approved.user,
        created: approved.created,
        skipReason: approved.created ? null : 'already_granted',
        grantedByHandle: req.user.handle,
      });
      if (approved.created) {
        await appendSiteAudit(store, {
          actor: req.user,
          area: 'roles',
          action: 'role.change',
          method: req.method,
          path: req.originalUrl.split('?')[0],
          result: 201,
          before: { userId: approved.user.id, handle: approved.user.handle, role: priorRole },
          after: { userId: approved.user.id, handle: approved.user.handle, role: approved.user.role },
        });
      }
      res.status(201).json({ ok: true, nfp: true, user: publicUser(approved.user), mail });
    }),
  );

  router.delete(
    '/admin/admins',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const user = await store.revokeAdmin({
        userId: req.body?.userId || req.query?.userId,
        handle: req.body?.handle || req.query?.handle,
      });
      await appendSiteAudit(store, {
        actor: req.user,
        area: 'roles',
        action: 'role.change',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        before: { userId: user.id, handle: user.handle, role: 'platform_admin' },
        after: { userId: user.id, handle: user.handle, role: user.role },
      });
      res.json({ ok: true, nfp: true, user: publicUser(user) });
    }),
  );

  router.patch(
    '/users/:id',
    requireAuth,
    requireRole('platform_admin'),
    asyncHandler(async (req, res) => {
      const role = req.body?.role;
      if (!role) throw new HttpError(400, 'role required');
      const target = store.getUser(req.params.id);
      if (!target) throw new HttpError(404, 'user not found');
      const elevating =
        role === 'platform_admin' ||
        role === 'platform_super_admin' ||
        target.role === 'platform_super_admin';
      if (req.apiKey && elevating) {
        throw new HttpError(403, 'api key cannot change platform administration', {
          code: 'API_KEY_SCOPE',
        });
      }
      if (elevating && !isSuperAdmin(req.user)) {
        throw new HttpError(403, 'only a platform super admin may approve admins', {
          role: req.user.role,
        });
      }
      if (target.role === 'platform_super_admin' && role !== 'platform_super_admin') {
        const supers = store.listAdmins().filter((u) => u.role === 'platform_super_admin');
        if (supers.length <= 1) {
          throw new HttpError(400, 'cannot demote the last platform super admin');
        }
      }
      const before = target.role;
      const user = await store.updateUserRole(req.params.id, role);
      if (before !== user.role) {
        await appendSiteAudit(store, {
          actor: req.user,
          area: 'roles',
          action: 'role.change',
          method: req.method,
          path: req.originalUrl.split('?')[0],
          before: { userId: user.id, handle: user.handle, role: before },
          after: { userId: user.id, handle: user.handle, role: user.role },
        });
        await deps.plugins?.emit('user.role_changed', {
          userId: user.id,
          handle: user.handle,
          from: before,
          to: user.role,
          by: req.user.handle,
        });
      }
      const promoted = before !== user.role && user.role !== 'voter' && user.role !== 'observer';
      const mail = promoted
        ? await deliverRolePromotion(deps, {
            role: user.role,
            user,
            created: true,
            grantedByHandle: req.user.handle,
          })
        : { skipped: true, reason: 'not_a_promotion' };
      res.json({ ok: true, user: publicUser(user), mail, nfp: true });
    }),
  );

  return router;
}
