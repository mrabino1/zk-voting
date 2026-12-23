// NOT FOR PROFIT — civic public good, not a commercial product.
// Public Terms of Use: page data, PDF download, accept (email PDF), view log.

import { Router } from 'express';

import { asyncHandler, HttpError } from '../http.mjs';
import { userEmail } from '../identity.mjs';
import { mailTransport } from '../mailer.mjs';
import { isAcceptedTermsFlag, requireAcceptedTerms } from '../terms.mjs';

export function termsApiRouter(deps) {
  const { store, terms, termsVersions, config } = deps;
  const router = Router();

  router.get(
    '/terms',
    asyncHandler(async (req, res) => {
      const doc = terms.publicView();
      const mine = req.user ? store.latestTermsAcceptance(req.user.id) : null;
      res.json({
        ...doc,
        accepted: Boolean(req.user && terms.agreed(req.user.id)),
        acceptance: mine ? terms.publicRecord(mine) : null,
        emailMfaVendor: mailTransport(config),
      });
    }),
  );

  // Every version that has ever counted: what somebody agreed to can always be read again.
  router.get('/terms/versions', (_req, res) => {
    res.json({ versions: termsVersions.versions().map(({ version, title, date, changes, askAgain, publishedAt, fileSha256, textSha256 }) => ({ version, title, date, changes, askAgain, publishedAt, pdfSha256: fileSha256, plainTextSha256: textSha256 })), nfp: true });
  });
  router.get(
    '/terms/versions/:version',
    asyncHandler(async (req, res) => {
      const [, number, ext] = /^(\d{1,6})(\.file)?$/.exec(req.params.version) || [];
      const doc = number ? await termsVersions.version(number) : null;
      if (!doc) throw new HttpError(404, 'there is no such version', { code: 'TERMS_UNKNOWN' });
      if (!ext) {
        res.json({ version: doc.version, title: doc.title, lastUpdated: doc.lastUpdated, blocks: doc.blocks, changes: doc.changes, pdfSha256: doc.pdfSha256, plainTextSha256: doc.plainTextSha256, nfp: true });
        return;
      }
      res.set({ 'Content-Type': doc.type, 'Content-Disposition': `inline; filename="${doc.filename}"`, 'X-Pdf-SHA256': doc.pdfSha256 });
      res.send(doc.pdf);
    }),
  );

  router.get(
    '/terms.pdf',
    asyncHandler(async (_req, res) => {
      const doc = terms.document();
      res.setHeader('Content-Type', doc.type || 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${doc.filename}"`);
      res.setHeader('X-Pdf-SHA256', doc.pdfSha256);
      res.setHeader('X-Markdown-SHA256', doc.markdownSha256);
      res.send(doc.pdf);
    }),
  );

  router.post(
    '/terms/view',
    asyncHandler(async (req, res) => {
      if (!req.user) {
        res.json({ nfp: true, recorded: false, ...terms.publicView() });
        return;
      }
      const { record } = await terms.view({
        user: req.user,
        sessionId: req.sessionId,
        source: 'page',
      });
      res.json({
        nfp: true,
        recorded: Boolean(record),
        view: terms.publicRecord(record),
        ...terms.publicView(),
      });
    }),
  );

  router.post(
    '/terms/accept',
    asyncHandler(async (req, res) => {
      if (!req.user) {
        throw new HttpError(401, 'sign in to accept the Terms');
      }
      requireAcceptedTerms(req.body || {});
      // The page says which text it showed. By now another one may count.
      const shown = String(req.body?.plainTextSha256 || '');
      if (shown && shown !== terms.document().plainTextSha256) {
        throw new HttpError(409, 'The Terms have changed since you opened this page. Load it again and read the new text.', { code: 'TERMS_CHANGED' });
      }
      const { record, document } = await terms.accept({
        user: req.user,
        email: userEmail(req.user),
        sessionId: req.sessionId,
        source: req.body?.source || 'page',
        emailPdf: req.body?.emailPdf !== false,
      });
      res.json({
        nfp: true,
        ok: true,
        emailed: Boolean(record.emailed),
        emailSkipped: record.emailSkipped || null,
        pdfSha256: document.pdfSha256,
        markdownSha256: document.markdownSha256,
        termsVersion: document.version,
        acceptance: terms.publicRecord(record),
      });
    }),
  );

  return router;
}

export function termsPdfRouter(deps) {
  const { terms } = deps;
  const router = Router();
  router.get(
    ['/terms.pdf', '/legal/zk-voting-terms.pdf', '/legal/zk-voting-terms.pdf'],
    asyncHandler(async (_req, res) => {
      const doc = terms.document();
      res.setHeader('Content-Type', doc.type || 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${doc.filename}"`);
      res.setHeader('X-Pdf-SHA256', doc.pdfSha256);
      res.setHeader('X-Markdown-SHA256', doc.markdownSha256);
      res.send(doc.pdf);
    }),
  );
  return router;
}

export { isAcceptedTermsFlag };
