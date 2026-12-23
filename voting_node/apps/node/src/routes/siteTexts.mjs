// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Texts and Emails (../siteTexts.mjs). Session only, CSRF on every write.
//
//   GET    /api/site-admin/texts?language=es   every text, with the site's own words
//   PUT    /api/site-admin/texts/:language     { key, text, sure? }: in use at once
//   DELETE /api/site-admin/texts/:language     { key }: back to the original

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler } from '../http.mjs';
import { LANGUAGE_NAMES } from '../settings.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireSession } from '../siteAdminGuard.mjs';

export function siteTextsRouter({ store, config, siteTexts }) {
  const router = express.Router();
  router.use(requireSession, requireCsrf, requireCapability('edit_texts'));

  router.get('/', (req, res) => {
    const language = siteTexts.languages().includes(req.query.language) ? req.query.language : config.defaultLanguage || 'en';
    res.set('Cache-Control', 'no-store');
    res.json({
      language,
      languages: siteTexts.languages().map((id) => ({ id, name: LANGUAGE_NAMES[id] || id })),
      texts: siteTexts.list(language),
      orphans: siteTexts.orphans(language),
      nfp: true,
    });
  });

  const change = (text) =>
    asyncHandler(async (req, res) => {
      const { language } = req.params;
      const key = String(req.body?.key || '');
      const before = siteTexts.own(language, key) ?? null;
      const row = await siteTexts.save(language, key, text(req), { user: req.user, sure: req.body?.sure === true });
      await appendSiteAudit(store, {
        actor: req.user,
        area: 'texts',
        action: 'text.change',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        result: 200,
        before: { language, key, text: before },
        after: { language, key, text: row.text },
      });
      res.json({ text: row, nfp: true });
    });
  router.put('/:language', change((req) => String(req.body?.text ?? '')));
  router.delete('/:language', change(() => ''));
  return router;
}
