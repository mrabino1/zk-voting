// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Texts and Emails (../siteTexts.mjs). Session only, CSRF on every write.
//
//   GET    /api/site-admin/texts?language=es   every text, with the site's own words
//   PUT    /api/site-admin/texts/:language     { key, text, sure? }: in use at once
//   DELETE /api/site-admin/texts/:language     { key }: back to the original
//   GET    /api/site-admin/texts/mails         the emails that there are
//   POST   /api/site-admin/texts/mails/:id/preview   { language, subject?, body? }: the address of
//                                                    a document that shows how it will look
//   POST   /api/site-admin/texts/mails/:id/test      the same, to the own address of whoever asks

import { randomUUID } from 'node:crypto';

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { emailHint, userEmail } from '../identity.mjs';
import { MAILS, sampleMail } from '../mails/index.mjs';
import { LANGUAGE_NAMES } from '../settings.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireSession } from '../siteAdminGuard.mjs';

export function siteTextsRouter({ store, config, siteTexts, mailer }) {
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

  router.get('/mails', (_req, res) => {
    res.json({ mails: Object.entries(MAILS).map(([id, m]) => ({ id, title: m.title })), canSend: Boolean(mailer?.ready), nfp: true });
  });
  const draftOf = (req) => {
    const { language = 'en', subject, body } = req.body || {};
    const mail = sampleMail(req.params.id, {
      locale: siteTexts.languages().includes(language) ? language : 'en',
      draft: { subject: String(subject ?? '').slice(0, 300), body: String(body ?? '').slice(0, 10_000) },
      base: String(config.publicBaseUrl || '').replace(/\/+$/, ''),
    });
    if (!mail) throw new HttpError(404, 'there is no such email', { code: 'MAIL_UNKNOWN' });
    return mail;
  };
  // A mail has its styles in it, which the pages of Site admin refuse. So the preview is a document
  // of its own, without scripts and without anything from the network, kept for some minutes.
  const previews = new Map();
  router.post('/mails/:id/preview', (req, res) => {
    const { subject, html } = draftOf(req);
    const id = randomUUID();
    previews.set(id, html);
    setTimeout(() => previews.delete(id), 5 * 60_000).unref();
    if (previews.size > 200) previews.delete(previews.keys().next().value);
    res.json({ subject, url: `/api/site-admin/texts/preview/${id}`, nfp: true });
  });
  router.get('/preview/:id', (req, res) => {
    const html = previews.get(req.params.id);
    if (!html) throw new HttpError(404, 'this preview is gone; look again', { code: 'PREVIEW_GONE' });
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox",
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'no-store',
    });
    res.send(html);
  });
  router.post(
    '/mails/:id/test',
    asyncHandler(async (req, res) => {
      const to = userEmail(req.user) || req.user.contactEmail;
      if (!to) throw new HttpError(409, 'Add an email address under Profile first: the test goes there.', { code: 'EMAIL_REQUIRED' });
      const mail = draftOf(req);
      await mailer.send({ to, ...mail, subject: `[Test] ${mail.subject}`, meta: { purpose: 'mail-preview' } });
      res.json({ ok: true, to: emailHint(to), nfp: true });
    }),
  );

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
