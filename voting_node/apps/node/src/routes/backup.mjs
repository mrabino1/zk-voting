// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin → Backup: a super admin downloads an encrypted backup of this node.
//
// Session only (API keys are refused), CSRF, the export_backup capability (super admin
// only), a recent sign-in, a per-admin rate limit and one export at a time. Every attempt
// is written to the site-admin audit log before any byte is sent. The archive is built
// and encrypted as it streams: nothing is written to disk, let alone to the web root.

import express from 'express';

import { requireCapability } from '../capabilities.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf, requireRecentLogin, requireSession } from '../siteAdminGuard.mjs';
import { usingPostgres } from '../db.mjs';
import { BackupCryptoError, checkPassphrase } from '../backup/crypto.mjs';
import { backupFileName, createBackupStream, installFiles } from '../backup/collect.mjs';

export const BACKUP_RATE = Object.freeze({ limit: 3, windowMs: 60 * 60 * 1000 });

export function backupRouter(deps) {
  const { store, config } = deps;
  // The install volume as the app sees it (createApp resolves INSTALL_DIR; tests pass their own).
  const env = { INSTALL_DIR: deps.installDir || '' };
  const router = express.Router();
  const recent = new Map();
  let running = false;

  router.use(requireSession, requireCsrf, requireCapability('export_backup'));

  const audit = (req, action, result, after) =>
    appendSiteAudit(store, { actor: req.user, area: 'backup', action, method: req.method, path: req.originalUrl.split('?')[0], result, after });

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const install = await installFiles(env, { includeKeys: false });
      res.set('Cache-Control', 'no-store');
      res.json({
        backend: usingPostgres(config) ? 'postgres' : 'json',
        installDir: Boolean(install.dir),
        installKeys: install.withheld,
        limit: { count: BACKUP_RATE.limit, windowSeconds: BACKUP_RATE.windowMs / 1000 },
        nfp: true,
      });
    }),
  );

  router.post(
    '/',
    requireRecentLogin(config.pluginReauthMs),
    asyncHandler(async (req, res) => {
      const includeKeys = req.body?.includeKeys === true;
      let passphrase;
      try {
        passphrase = checkPassphrase(req.body?.passphrase);
      } catch (err) {
        throw new HttpError(400, err.message, { code: err.code });
      }
      if (includeKeys && req.body?.acknowledgeKeys !== true) {
        throw new HttpError(400, 'confirm that the backup may contain the install keys', { code: 'KEYS_NOT_ACKNOWLEDGED' });
      }
      const now = Date.now();
      const who = String(req.user.id);
      const times = (recent.get(who) || []).filter((t) => now - t < BACKUP_RATE.windowMs);
      if (running || times.length >= BACKUP_RATE.limit) {
        await audit(req, 'backup.export_limited', 429, { includeKeys });
        res.set('Retry-After', running ? '30' : String(Math.ceil((times[0] + BACKUP_RATE.windowMs - now) / 1000)));
        throw new HttpError(429, running ? 'a backup is already being made; try again shortly' : 'too many backups; try again later', {
          code: 'RATE_LIMIT',
        });
      }
      times.push(now);
      recent.set(who, times);
      // Audit first: if the log cannot be written, no backup leaves the node.
      await audit(req, 'backup.export', 200, { includeKeys });

      running = true;
      const summary = {};
      const name = backupFileName(new Date(now));
      let stream;
      try {
        stream = createBackupStream({ passphrase, config, env, includeKeys, now: new Date(now), summary });
      } catch (err) {
        running = false;
        throw err instanceof BackupCryptoError ? new HttpError(400, err.message, { code: err.code }) : err;
      }
      passphrase = null;
      res.status(200);
      res.set({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      let finished = false;
      const done = (err) => {
        if (finished) return;
        finished = true;
        running = false;
        if (err) {
          if (!config.quiet) console.error('[zk-voting] backup failed:', err.message);
          audit(req, 'backup.export_failed', 500, { includeKeys, error: String(err.message || '').slice(0, 200) }).catch(() => {});
          res.destroy(err);
        }
      };
      stream.on('error', done);
      res.on('close', () => {
        if (!res.writableFinished) stream.destroy();
        done();
      });
      stream.pipe(res).on('finish', () => done());
    }),
  );

  return router;
}
