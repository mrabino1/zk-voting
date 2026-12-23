// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Settings (../settings.mjs). Session only, CSRF on every write.
//
//   GET    /api/site-admin/settings         every setting, with its value, limits and default
//   PUT    /api/site-admin/settings/:name   { value }: saves it; in use at once
//   DELETE /api/site-admin/settings/:name   back to the default

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { GROUPS } from '../settings.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireRecentLogin, requireSession } from '../siteAdminGuard.mjs';

export function siteSettingsRouter({ store, config, settings }) {
  const router = express.Router();
  router.use(requireSession, requireCsrf, requireCapability('manage_settings'), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const recent = requireRecentLogin(config.pluginReauthMs);

  router.get('/', (_req, res) => {
    res.json({ groups: GROUPS, settings: settings.list(), nfp: true });
  });

  /** Some are for the super admin alone, shortly after signing in: they open the site to others. */
  function guarded(req, res, next) {
    const s = settings.get(req.params.name);
    if (!s.owner) return next();
    if (req.user.role !== 'platform_super_admin') return next(new HttpError(403, `${s.title}: only the super admin can change this.`, { code: 'SETTING_OWNER_ONLY' }));
    return recent(req, res, next);
  }

  const change = (raw) =>
    asyncHandler(async (req, res) => {
      const { name } = req.params;
      const { before, after } = await settings.save(name, raw(req), req.user);
      await appendSiteAudit(store, {
        actor: req.user,
        area: 'settings',
        action: 'setting.change',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        result: 200,
        before: { [name]: before },
        after: { [name]: after },
      });
      res.json({ setting: settings.view(name), nfp: true });
    });
  router.put('/:name', guarded, change((req) => {
    if (!req.body || !('value' in req.body) || req.body.value === undefined) throw new HttpError(400, 'there is no value', { code: 'SETTING_REFUSED' });
    return req.body.value;
  }));
  router.delete('/:name', guarded, change(() => undefined));
  return router;
}
