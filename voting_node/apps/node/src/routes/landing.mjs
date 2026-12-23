// NOT FOR PROFIT — civic public good, not a commercial product.
// Landing page builder API: landing sections, custom CSS, header / footer HTML.
//
// One API for everyone: the Site admin editor calls these same routes with
// its session (+ CSRF), and a bot calls them with a personal API key whose
// owner holds `edit_layout` (GET: any key level; writes: an `officer` key).
// Every write is validated by validateTheme() (src/landing.mjs), checked
// against `revision` (If-Match or baseRevision → 409 on mismatch),
// rate-limited, and written to the site-admin audit log with the key id.
// See docs/self-hosting/customizing.md.

import express from 'express';

import { apiKeyLevelAllows } from '../apiKeys.mjs';
import { hasCapability } from '../capabilities.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import {
  BUILTIN_SECTION_TYPES,
  BUTTON_STYLES,
  CONTENT_SECTION_TYPES,
  ELECTION_FILTERS,
  HISTORY_MAX,
  LANDING_LANGS,
  MAX_SECTIONS,
  STAT_KEYS,
  cssVersion,
  exportTheme,
  sectionsForViewer,
  themeWarnings,
} from '../landing.mjs';
import { AUDIENCES } from '../layout.mjs';
import { CLIENT_SLOTS } from '../plugins/manifest.mjs';
import { isOfficerRole, isPlatformOperator } from '../roles.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { requireCsrf } from '../siteAdminGuard.mjs';
import { CUSTOM_CSS_MAX, CUSTOM_HTML_MAX } from '../themeSanitize.mjs';

export const LANDING_CAPABILITY = 'edit_layout';
const WRITE_LIMIT = 60;
const WRITE_WINDOW_MS = 60_000;

function viewerOf(user) {
  if (!user) return null;
  return {
    officer: isOfficerRole(user.role),
    admin: isPlatformOperator(user) || hasCapability(user, 'access_site_admin'),
  };
}

/** Preview (draft) is only for a caller who could edit it; anyone else gets the live page. */
function canPreview(req) {
  return Boolean(req.user && hasCapability(req.user, LANDING_CAPABILITY));
}

function wantsPreview(req) {
  return /^(1|true|yes)$/i.test(String(req.query.preview || req.query.landingPreview || ''));
}

function publicTheme(theme, req, extra = {}) {
  return {
    landing: { version: theme.landing.version, sections: sectionsForViewer(theme.landing.sections, viewerOf(req.user)) },
    headerHtml: theme.headerHtml,
    footerHtml: theme.footerHtml,
    hasCustomCss: Boolean(theme.css),
    ...extra,
    nfp: true,
  };
}

function summary(theme) {
  if (!theme) return null;
  return {
    sections: theme.landing.sections.map((s) => `${s.id}:${s.type}${s.visible ? '' : ':hidden'}`),
    cssBytes: theme.css.length,
    headerBytes: theme.headerHtml.length,
    footerBytes: theme.footerHtml.length,
  };
}

function baseRevisionOf(req) {
  const header = req.get('if-match');
  if (header && header !== '*') return header;
  return req.body?.baseRevision ?? null;
}

/** Fixed-window write limit per account + key. */
function writeLimiter() {
  const hits = new Map();
  return function limit(req, res, next) {
    const key = `${req.user?.id || 'anon'}:${req.apiKey?.id || 'session'}`;
    const now = Date.now();
    let row = hits.get(key);
    if (!row || now - row.start >= WRITE_WINDOW_MS) {
      row = { start: now, count: 0 };
      hits.set(key, row);
    }
    row.count += 1;
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start >= WRITE_WINDOW_MS) hits.delete(k);
    if (row.count > WRITE_LIMIT) {
      const retry = Math.ceil((row.start + WRITE_WINDOW_MS - now) / 1000);
      res.set('Retry-After', String(retry));
      next(new HttpError(429, 'too many landing page changes; wait a minute', { code: 'RATE_LIMITED', retryAfter: retry }));
      return;
    }
    next();
  };
}

/**
 * Editor gate. Session callers need CSRF on writes; API-key callers are bearer
 * authenticated (no CSRF) and need an officer-level key to write. Both need
 * the account to hold edit_layout.
 */
function requireEditor(req, res, next) {
  if (!req.user) {
    next(new HttpError(401, 'unauthenticated'));
    return;
  }
  if (!hasCapability(req.user, LANDING_CAPABILITY)) {
    next(new HttpError(403, 'missing capability', { code: 'CAPABILITY', capability: LANDING_CAPABILITY }));
    return;
  }
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (req.apiKey) {
    if (write && !apiKeyLevelAllows(req.apiKey.level, 'officer')) {
      next(new HttpError(403, 'api key cannot call this route', { code: 'API_KEY_SCOPE', level: req.apiKey.level, required: 'officer' }));
      return;
    }
    next();
    return;
  }
  if (!req.session) {
    next(new HttpError(401, 'unauthenticated'));
    return;
  }
  requireCsrf(req, res, next);
}

export function landingRouter(deps) {
  const { store, landingService: svc, plugins } = deps;
  const router = express.Router();
  const limit = writeLimiter();
  const write = [requireEditor, limit];

  function editorPayload(req, extra = {}) {
    const draft = svc.draft();
    const meta = svc.meta();
    return {
      draft,
      meta,
      revision: meta.revision,
      warnings: [
        ...meta.draftProblems.map((message) => ({ code: 'LEFT_OUT', message: `Left out of the draft: ${message}` })),
        ...meta.publishedProblems.map((message) => ({ code: 'LEFT_OUT', message: `Left out of the live page: ${message}` })),
        ...themeWarnings(draft),
      ],
      ...extra,
      nfp: true,
    };
  }

  function sendEditor(req, res, extra = {}, status = 200) {
    const body = editorPayload(req, extra);
    res.set('ETag', `"${body.revision}"`);
    res.set('Cache-Control', 'no-store');
    res.status(status).json(body);
  }

  async function audit(req, action, before, after) {
    await appendSiteAudit(store, {
      actor: req.user,
      keyId: req.apiKey?.id || null,
      area: 'landing',
      action,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      before,
      after,
    });
  }

  // ---- public -------------------------------------------------------------
  router.get('/', (req, res) => {
    const preview = wantsPreview(req) && canPreview(req);
    const theme = preview ? svc.draft() : svc.published();
    res.set('Cache-Control', 'no-store');
    res.json(
      publicTheme(theme, req, {
        preview,
        cssVersion: cssVersion(theme.css),
        cssUrl: theme.css ? (preview ? '/site/custom.css?preview=1' : `/site/custom-${cssVersion(theme.css)}.css`) : null,
      }),
    );
  });

  // ---- editor (session or API key) -----------------------------------------
  router.get('/draft', requireEditor, (req, res) => {
    sendEditor(req, res, {
      published: svc.published(),
      fork: svc.fork(),
      schema: {
        builtinTypes: BUILTIN_SECTION_TYPES,
        contentTypes: CONTENT_SECTION_TYPES,
        audiences: AUDIENCES,
        langs: LANDING_LANGS,
        electionFilters: ELECTION_FILTERS,
        statKeys: STAT_KEYS,
        buttonStyles: BUTTON_STYLES,
        slots: CLIENT_SLOTS.filter((s) => !s.startsWith('site-admin')),
        plugins: (plugins?.clientManifest?.(req.user) || []).map((p) => ({ name: p.name, slots: p.slots || [] })),
      },
      limits: { cssBytes: CUSTOM_CSS_MAX, htmlBytes: CUSTOM_HTML_MAX, sections: MAX_SECTIONS, history: HISTORY_MAX },
    });
  });

  router.put(
    '/draft',
    ...write,
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const input = body.theme && typeof body.theme === 'object' ? body.theme : body;
      const before = summary(svc.draft());
      const saved = await svc.saveDraft(
        { landing: input.landing, css: input.css, headerHtml: input.headerHtml, footerHtml: input.footerHtml },
        { actor: req.user.handle, baseRevision: baseRevisionOf(req) },
      );
      await audit(req, 'landing.draft_save', before, summary(saved));
      sendEditor(req, res);
    }),
  );

  router.post(
    '/draft/sections',
    ...write,
    asyncHandler(async (req, res) => {
      const section = req.body?.section ?? req.body;
      const { result } = await svc.addSection(section, {
        position: req.body?.position,
        actor: req.user.handle,
        baseRevision: baseRevisionOf(req),
      });
      await audit(req, 'landing.section_add', null, { id: result, type: section?.type || null });
      sendEditor(req, res, { sectionId: result }, 201);
    }),
  );

  router.patch(
    '/draft/sections/:sectionId',
    ...write,
    asyncHandler(async (req, res) => {
      await svc.updateSection(req.params.sectionId, req.body?.section ?? req.body, {
        actor: req.user.handle,
        baseRevision: baseRevisionOf(req),
      });
      await audit(req, 'landing.section_update', null, { id: req.params.sectionId });
      sendEditor(req, res, { sectionId: req.params.sectionId });
    }),
  );

  router.delete(
    '/draft/sections/:sectionId',
    ...write,
    asyncHandler(async (req, res) => {
      await svc.deleteSection(req.params.sectionId, { actor: req.user.handle, baseRevision: baseRevisionOf(req) });
      await audit(req, 'landing.section_delete', { id: req.params.sectionId }, null);
      sendEditor(req, res);
    }),
  );

  router.post(
    '/draft/sections/:sectionId/move',
    ...write,
    asyncHandler(async (req, res) => {
      const { result } = await svc.moveSection(
        req.params.sectionId,
        { direction: req.body?.direction, to: req.body?.to },
        { actor: req.user.handle, baseRevision: baseRevisionOf(req) },
      );
      await audit(req, 'landing.section_move', null, { id: req.params.sectionId, to: result });
      sendEditor(req, res, { sectionId: req.params.sectionId, position: result });
    }),
  );

  router.post(
    '/draft/sections/:sectionId/duplicate',
    ...write,
    asyncHandler(async (req, res) => {
      const { result } = await svc.duplicateSection(req.params.sectionId, {
        actor: req.user.handle,
        baseRevision: baseRevisionOf(req),
      });
      await audit(req, 'landing.section_duplicate', { id: req.params.sectionId }, { id: result });
      sendEditor(req, res, { sectionId: result }, 201);
    }),
  );

  router.post(
    '/publish',
    ...write,
    asyncHandler(async (req, res) => {
      const before = summary(svc.published());
      const { version, theme } = await svc.publish({
        actor: req.user.handle,
        keyId: req.apiKey?.id || null,
        baseRevision: baseRevisionOf(req),
      });
      await audit(req, 'landing.publish', before, { version, ...summary(theme) });
      sendEditor(req, res, { version });
    }),
  );

  router.post(
    '/discard',
    ...write,
    asyncHandler(async (req, res) => {
      const before = summary(svc.draft());
      await svc.discardDraft({ baseRevision: baseRevisionOf(req) });
      await audit(req, 'landing.discard_draft', before, null);
      sendEditor(req, res);
    }),
  );

  router.post(
    '/reset',
    ...write,
    asyncHandler(async (req, res) => {
      const before = summary(svc.published());
      await svc.reset({ baseRevision: baseRevisionOf(req) });
      await audit(req, 'landing.reset', before, { source: svc.meta().source });
      sendEditor(req, res);
    }),
  );

  router.get('/history', requireEditor, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ history: svc.history(), revision: svc.revision(), nfp: true });
  });

  router.get('/history/:version', requireEditor, (req, res) => {
    const h = svc.historyEntry(req.params.version);
    res.set('Cache-Control', 'no-store');
    res.json({ version: h.version, publishedAt: h.publishedAt, by: h.by, theme: h.theme, nfp: true });
  });

  router.post(
    '/history/:version/restore',
    ...write,
    asyncHandler(async (req, res) => {
      const saved = await svc.restore(req.params.version, { actor: req.user.handle, baseRevision: baseRevisionOf(req) });
      await audit(req, 'landing.restore', null, { version: Number(req.params.version), ...summary(saved) });
      if (req.body?.publish === true) {
        const { version, theme } = await svc.publish({ actor: req.user.handle, keyId: req.apiKey?.id || null });
        await audit(req, 'landing.publish', null, { version, restoredFrom: Number(req.params.version), ...summary(theme) });
        sendEditor(req, res, { version });
        return;
      }
      sendEditor(req, res);
    }),
  );

  router.get('/export', requireEditor, (req, res) => {
    const source = req.query.source === 'draft' ? 'draft' : 'published';
    const theme = source === 'draft' ? svc.draft() : svc.published();
    const body = exportTheme(theme, { name: String(req.query.name || '').slice(0, 120) });
    const day = body.exportedAt.slice(0, 10);
    res.set('Cache-Control', 'no-store');
    res.set('Content-Disposition', `attachment; filename="theme-${source}-${day}.json"`);
    res.json(body);
  });

  router.post(
    '/import',
    ...write,
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const file = body.file && typeof body.file === 'object' ? body.file : body;
      const before = summary(svc.draft());
      const saved = await svc.importTheme(file, { actor: req.user.handle, baseRevision: baseRevisionOf(req) });
      await audit(req, 'landing.import', before, { name: String(file.name || '').slice(0, 120), ...summary(saved) });
      sendEditor(req, res);
    }),
  );

  return router;
}

/**
 * GET /site/custom.css — the published custom CSS (or the draft for an editor
 * with ?preview=1). /site/custom-<hash>.css is immutable; the bare URL revalidates by ETag.
 */
export function customCssRoute(deps) {
  const { landingService: svc } = deps;
  return function customCss(req, res) {
    const preview = wantsPreview(req) && canPreview(req);
    const css = preview ? svc.draft().css : svc.published().css;
    const version = cssVersion(css);
    res.set({ 'Content-Type': 'text/css; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    if (preview) {
      res.set('Cache-Control', 'no-store');
      res.send(css);
      return;
    }
    res.set('ETag', `"${version}"`);
    const pinned = /custom-([0-9a-f]{16})\.css$/.exec(req.path)?.[1];
    if (pinned && pinned !== version) {
      // An old page asking for an older version: send the current CSS, but do not let it be cached forever.
      res.set('Cache-Control', 'no-cache');
    } else {
      res.set('Cache-Control', pinned ? 'public, max-age=31536000, immutable' : 'no-cache');
    }
    const inm = String(req.get('if-none-match') || '');
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === `"${version}"`)) {
      res.status(304).end();
      return;
    }
    res.send(css ? `/* Custom CSS (Site admin > Custom CSS & HTML, or site/custom.css). */\n${css}\n` : '');
  };
}
