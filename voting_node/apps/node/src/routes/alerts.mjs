// NOT FOR PROFIT — civic public good, not a commercial product.
// Operator alerts (src/alerts.mjs) and per-person notification settings (src/notify.mjs).

import { Router } from 'express';

import { canSeeAlerts } from '../alerts.mjs';
import { requireAuth, requireSuperAdmin } from '../auth.mjs';
import { HttpError, asyncHandler } from '../http.mjs';
import { emailOf } from '../notify.mjs';
import { isSuperAdmin } from '../roles.mjs';

function asHttp(err) {
  if (err instanceof HttpError) return err;
  if (err?.status) return new HttpError(err.status, err.message);
  return err;
}

export function alertsRouter(deps) {
  const { store, alerts, notifier } = deps;
  const router = Router();

  router.get(
    '/me/notification-prefs',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({
        nfp: true,
        prefs: notifier.prefs(req.user),
        hasEmail: Boolean(emailOf(req.user)),
        mailEnabled: notifier.mailEnabled(),
        superAdmin: isSuperAdmin(req.user),
      });
    }),
  );

  router.put(
    '/me/notification-prefs',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const prefs = await notifier.setPrefs(req.user, req.body || {});
        res.json({ ok: true, nfp: true, prefs });
      } catch (err) {
        throw asHttp(err);
      }
    }),
  );

  router.get(
    '/ops/alerts',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!canSeeAlerts(store, req.user)) throw new HttpError(403, 'forbidden');
      const locale = notifier.prefs(req.user).locale;
      const status = alerts.status();
      res.json({
        nfp: true,
        alerts: alerts.visible().map((a) => alerts.publicAlert(a, locale)),
        status: {
          checkedAt: status.checkedAt,
          rollupEnabled: status.rollupEnabled,
          account: status.account,
          balance: status.balance,
          l2: status.l2,
        },
        canResolve: isSuperAdmin(req.user),
        settings: isSuperAdmin(req.user) ? alerts.settings() : null,
      });
    }),
  );

  router.post(
    '/ops/alerts/check',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      const status = await alerts.check();
      res.json({ ok: true, nfp: true, status, alerts: alerts.visible().map((a) => alerts.publicAlert(a)) });
    }),
  );

  router.post(
    '/ops/alerts/:id/resolve',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      try {
        const alert = await alerts.resolveById(String(req.params.id), { by: req.user.handle || req.user.id });
        res.json({ ok: true, nfp: true, alert: alerts.publicAlert(alert) });
      } catch (err) {
        throw asHttp(err);
      }
    }),
  );

  router.get(
    '/ops/alert-settings',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ nfp: true, settings: alerts.settings() });
    }),
  );

  router.put(
    '/ops/alert-settings',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      try {
        res.json({ ok: true, nfp: true, settings: await alerts.saveSettings(req.body || {}) });
      } catch (err) {
        throw asHttp(err);
      }
    }),
  );

  router.post(
    '/ops/alert-settings/test',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      if (!alerts.settings().webhookUrl) throw new HttpError(409, 'no alert webhook is set', { code: 'NO_WEBHOOK' });
      const result = await alerts.postWebhook('test', null);
      if (!result.ok) throw new HttpError(502, result.error || 'the webhook did not accept the test', { code: 'WEBHOOK_FAILED' });
      res.json({ ok: true, nfp: true });
    }),
  );

  return router;
}
