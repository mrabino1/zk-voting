// NOT FOR PROFIT — civic public good, not a commercial product.
// Uploaded files (../files.mjs).
//
//   GET    /files/<sha256>.<ext>          public
//   GET    /api/site-admin/files          what is there
//   POST   /api/site-admin/files?name=…   the file itself is the body
//   DELETE /api/site-admin/files/:sha     unless something uses it

import express from 'express';

import { hasCapability } from '../capabilities.mjs';
import { LIMITS } from '../files.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { limitPerMinute } from '../rateLimit.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireSession } from '../siteAdminGuard.mjs';

/** Read by everybody. It is only ever a picture, a font or a PDF: nothing in it can run. */
export function publicFiles({ files }) {
  return asyncHandler(async (req, res) => {
    const [, sha, ext] = /^([0-9a-f]{64})\.(png|jpg|webp|woff2|woff|pdf)$/.exec(req.params.name) || [];
    const info = sha && files.info(sha);
    const bytes = info && info.ext === ext ? await files.read(sha) : null;
    if (!bytes) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    res.set({
      'Content-Type': info.type,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-site',
      ...(info.kind === 'document' ? { 'Content-Disposition': `inline; filename="${info.name.replace(/[^\w.-]/g, '_')}"` } : {}),
    });
    res.send(bytes);
  });
}

export function filesRouter({ store, files }) {
  const router = express.Router();
  const may = (req, _res, next) => next(['edit_layout', 'manage_branding'].some((c) => hasCapability(req.user, c)) ? undefined : new HttpError(403, 'your role may not upload files', { code: 'CAPABILITY_REQUIRED' }));
  router.use(requireSession, requireCsrf, may, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const room = () => ({ used: files.list().reduce((n, f) => n + f.bytes, 0), all: LIMITS.all });
  const log = (req, action, detail) => appendSiteAudit(store, { actor: req.user, area: 'files', action, method: req.method, path: req.originalUrl.split('?')[0], result: 200, ...detail });

  router.get('/', (_req, res) => {
    res.json({ files: files.list().filter((f) => f.kind !== 'document').map((f) => ({ ...f, usedBy: files.usedBy(f.sha) })), room: room(), nfp: true });
  });
  router.post(
    '/',
    limitPerMinute(60),
    express.raw({ type: () => true, limit: LIMITS.picture + 1024 }),
    asyncHandler(async (req, res) => {
      const file = await files.add(req.body, { name: req.query.name, user: req.user });
      await log(req, 'file.add', { after: { sha256: file.sha, name: file.name, bytes: file.bytes } });
      res.status(201).json({ file, nfp: true });
    }),
  );
  router.delete(
    '/:sha',
    asyncHandler(async (req, res) => {
      const info = files.info(req.params.sha);
      await files.remove(req.params.sha);
      await log(req, 'file.remove', { before: { sha256: req.params.sha, name: info.name } });
      res.json({ ok: true, room: room(), nfp: true });
    }),
  );
  return router;
}
