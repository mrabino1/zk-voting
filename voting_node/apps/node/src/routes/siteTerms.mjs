// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Terms (../termsVersions.mjs). Session only, CSRF on every write.
//
//   GET  /api/site-admin/terms            what counts now, the draft, and every version
//   PUT  /api/site-admin/terms/draft      { title, markdown }
//   POST /api/site-admin/terms/look       { title, markdown }: how it will look, what is left to fill in
//   POST /api/site-admin/terms/file       the same as the file that people will get
//   POST /api/site-admin/terms/publish    { title, markdown, changes, askAgain }: from now on it counts

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler } from '../http.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireRecentLogin, requireSession } from '../siteAdminGuard.mjs';

export function siteTermsRouter({ store, config, termsVersions }) {
  const router = express.Router();
  router.use(requireSession, requireCsrf, requireCapability('edit_terms'), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', (_req, res) => {
    res.json({ ...termsVersions.admin(), nfp: true });
  });
  router.put(
    '/draft',
    asyncHandler(async (req, res) => {
      res.json({ ...(await termsVersions.saveDraft(req.body || {}, req.user)), nfp: true });
    }),
  );
  router.post('/look', (req, res) => {
    res.json({ ...termsVersions.look(req.body || {}), nfp: true });
  });
  router.post('/file', (req, res) => {
    const { bytes, type, ext } = termsVersions.draftFile(req.body || {});
    res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="terms-draft.${ext}"` });
    res.send(bytes);
  });
  router.post(
    '/publish',
    requireRecentLogin(config.pluginReauthMs),
    asyncHandler(async (req, res) => {
      const { row, before } = await termsVersions.publish(req.body || {}, req.user);
      await appendSiteAudit(store, {
        actor: req.user,
        area: 'terms',
        action: 'terms.publish',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        result: 200,
        before: { version: before.version, sha256: before.pdfSha256 },
        after: { version: row.version, sha256: row.fileSha256, askAgain: row.askAgain },
      });
      res.json({ ...termsVersions.admin(), published: row.version, nfp: true });
    }),
  );
  return router;
}
