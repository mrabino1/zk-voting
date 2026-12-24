// NOT FOR PROFIT — civic public good, not a commercial product.
// ZK-Voting node: JSON API + static page host.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import cors from 'cors';
import express from 'express';

import { attachAuth, enforceApiKeyAccess, isUnloggedRequest } from './auth.mjs';
import { corsOptionsDelegate } from './corsPolicy.mjs';
import { installConsoleCapture, recordLog, setLogLevel, watchSecrets } from './superAdmin/logs.mjs';
import { superAdminRouter } from './routes/superAdmin.mjs';
import { createRollups } from './rollup/index.mjs';
import { ensureLocalRollup } from './rollup/localChain.mjs';
import { createEventBus, EVENTS } from './events.mjs';
import { createNotifier } from './notify.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { createAlerts } from './alerts.mjs';
import { alertsRouter } from './routes/alerts.mjs';
import { rollupRouter } from './routes/rollup.mjs';
import { BALLOT_FILES, ballotFile, l2Router } from './routes/l2.mjs';
import { civicRollRouter } from './routes/civicRoll.mjs';
import { getConfig, secondsSetting } from './config.mjs';
import { announceGeneratedSetupToken } from './setupToken.mjs';
import { Explorer } from './explorer.mjs';
import { errorHandler } from './http.mjs';
import { openNodeWriter, standbyGuard } from './writerMode.mjs';
import { createPasskeyService } from './passkey.mjs';
import { createMailer } from './mailer.mjs';
import { createMfaService } from './mfa.mjs';
import { installChainIdAccessor } from './setup.mjs';
import { registerDemoPurgeSchedule } from './demoPurge.mjs';
import { createPinService } from './pin.mjs';
import { createTermsService } from './terms.mjs';
import { createTermsVersions } from './termsVersions.mjs';
import { createSettings } from './settings.mjs';
import { useOwnTexts } from './ownTexts.mjs';
import { createSiteTexts, withSiteTexts } from './siteTexts.mjs';
import { HTML_LANG } from '../public/i18n.js';
import { Store } from './store.mjs';
import { applyPlatformEnv, recordFilled } from './platformEnv.mjs';
import { applySiteIdentityHtml, resolveSiteIdentity, withIdentityMeta } from './siteIdentity.mjs';

const { applyInstallEnv } = createRequire(import.meta.url)('@zk-voting/chain-client/install');
import { isVoteElection, voteResultsSealed } from './electionType.mjs';
import { loadReceiptPdfSecret } from './receipts.mjs';
import { createVotePassService } from './votePass.mjs';
import { adminRouter } from './routes/admin.mjs';
import { apiKeysRouter } from './routes/apiKeys.mjs';
import { botDocsRouter, repoLlmsRouter } from './routes/botDocs.mjs';
import { selfHostingDocsRouter } from './routes/selfHostingDocs.mjs';
import { authRouter } from './routes/auth.mjs';
import { setupRouter } from './routes/setup.mjs';
import { electionsRouter } from './routes/elections.mjs';
import { pollsRouter } from './routes/polls.mjs';
import { delegatesRouter } from './routes/delegates.mjs';
import { createPollTallyService } from './pollTally.mjs';
import { createTokenRegistry } from './tokenSource.mjs';
import { explorerRouter } from './routes/explorer.mjs';
import { configRouter, healthRouter } from './routes/health.mjs';
import { identityRouter } from './routes/identity.mjs';
import { pinRouter } from './routes/pin.mjs';
import { mailRouter } from './routes/mail.mjs';
import { meRouter } from './routes/me.mjs';
import { pagesRouter } from './routes/pages.mjs';
import { receiptsRouter } from './routes/receipts.mjs';
import { outcomesRouter } from './routes/outcomes.mjs';
import { outcomeReportsRouter } from './routes/outcomeReports.mjs';
import { termsApiRouter, termsPdfRouter } from './routes/terms.mjs';
import { feedbackRouter } from './routes/feedback.mjs';
import { ceremonyAdminRouter, ceremonyPublicRouter } from './routes/ceremony.mjs';
import { createCeremonyService } from './ceremony/service.mjs';
import { ceremonyCsp, ceremonyHtmlFile, snarkjsVendorRoute } from './ceremony/web.mjs';
import { zkArtifactRoute } from './voteProof.mjs';
import { layoutPublicRouter, siteAdminRouter } from './routes/siteAdmin.mjs';
import { siteProofsRouter } from './routes/siteProofs.mjs';
import { siteSettingsRouter } from './routes/siteSettings.mjs';
import { siteTextsRouter } from './routes/siteTexts.mjs';
import { filesRouter, publicFiles } from './routes/files.mjs';
import { createOffice } from './office.mjs';
import { createUpdates } from './updates.mjs';
import { createSiteTally } from './siteTally.mjs';
import { officeRouter } from './routes/office.mjs';
import { siteTermsRouter } from './routes/siteTerms.mjs';
import { createFiles } from './files.mjs';
import { backupRouter } from './routes/backup.mjs';
import { escapeHtml, getBranding, renderBrandedHtml, setBrandingProvider } from './branding.mjs';
import { createLayoutService } from './layout.mjs';
import { createLandingService, cssVersion } from './landing.mjs';
import { customCssRoute, landingRouter } from './routes/landing.mjs';
import { createPluginManager } from './plugins/manager.mjs';
import { canonicalPublicPath } from '../public/audience.js';
import { assetVersion, renderPublicHtml, versionedPublicScripts } from './publicAssets.mjs';

const LOADING_SHELL = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>%BRAND_NAME%</title>
  <style>
    body { font-family: "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif; margin: 2rem; line-height: 1.5; color: #19191c; background: #f5f5f5; }
    @media (prefers-color-scheme: dark) { body { color: #ebebeb; background: #0e1014; } .muted { color: #adaeb0; } }
    h1 { font-weight: 500; font-size: 1.5rem; text-decoration: underline; text-underline-offset: 0.28rem; text-decoration-color: #708f13; }
    .nfp { font-weight: 600; letter-spacing: 0.06em; font-size: 0.75rem; }
    .muted { color: #525355; }
  </style>
</head>
<body>
  <p class="nfp">NOT FOR PROFIT</p>
  <h1>%BRAND_NAME%</h1>
  <p class="muted">The UI is loading. This Node process serves the civic voting API and vanilla JS pages from <code>public/</code> (or <code>dist/</code> if present).</p>
  <p class="muted">%BRAND_NAME% · civic public good, not a commercial product.</p>
</body>
</html>
`;

function htmlCandidate(config, pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  let file = 'index.html';
  const ceremonyFile = ceremonyHtmlFile(clean);
  if (ceremonyFile) file = ceremonyFile;
  else if (clean === '/explorer' || clean.startsWith('/explorer/')) file = 'explorer.html';
  else if (clean === '/admin' || clean.startsWith('/admin/')) file = 'admin.html';
  else if (clean === '/back-office' || clean.startsWith('/back-office/')) file = 'back-office.html';
  else if (clean === '/site-admin' || clean.startsWith('/site-admin/')) file = 'site-admin.html';
  else if (clean === '/docs' || clean.startsWith('/docs/')) file = 'docs.html';
  else if (/^\/guardian\/[^/]+$/.test(clean)) file = 'guardian.html';
  return [
    path.join(config.distDir, file),
    path.join(config.publicDir, file),
    path.join(config.distDir, 'index.html'),
    path.join(config.publicDir, 'index.html'),
  ];
}

const OFFICE_PAGE_RE = /^\/(admin|back-office|office|site-admin)(\/|$)/i;

/**
 * CSP for every page: scripts only from this origin, never inline and no eval, so markup that
 * slips past a sanitizer cannot run. Styles, images and fonts may come from any https host,
 * because custom CSS and landing sections may use them. No other site may frame a page (a
 * framed ballot can be click-jacked) unless FRAME_ANCESTORS names it.
 */
export function pageCsp(config = {}) {
  const { version, browserRpcs = [], relay = null } = config.rollup || {};
  // Voters' devices make their ballots with WebAssembly, and ask Ethereum themselves.
  const onDevice = Number(version) === 2;
  const elsewhere = onDevice ? [...new Set([...browserRpcs, ...(relay ? [relay] : [])].map((url) => new URL(url).origin))] : [];
  return [
    "default-src 'self'",
    onDevice ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "font-src 'self' data:",
    "media-src 'self' https:",
    ["connect-src 'self'", ...elsewhere].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${config.frameAncestors?.length ? `'self' ${config.frameAncestors.join(' ')}` : "'none'"}`,
  ].join('; ');
}

/** Pages where someone signs in, holds a key or runs the site: no other site may frame them, whatever FRAME_ANCESTORS says. */
const NEVER_FRAMED_RE = /^\/(admin|back-office|office|site-admin|setup|guardian|signin|register|me|profile)(\/|$)/i;

/** Headers every page gets. The ceremony and site-admin pages set a CSP of their own first. */
function setPageSecurityHeaders(req, res, config) {
  if (!res.getHeader('Content-Security-Policy')) {
    res.setHeader('Content-Security-Policy', pageCsp(NEVER_FRAMED_RE.test(req.path || '') ? { ...config, frameAncestors: [] } : config));
  }
  // The same rule for old browsers. X-Frame-Options cannot name an allowed site, so it is left
  // out only where the policy above names one.
  if (/frame-ancestors 'none'/.test(String(res.getHeader('Content-Security-Policy')))) res.setHeader('X-Frame-Options', 'DENY');
  // The address of a receipt or ballot page is nobody else's business.
  res.setHeader('Referrer-Policy', 'same-origin');
}

/** A logo on another host (Appearance > Branding) shows on the strict pages too: that host, images only. */
function allowLogoHost(res, logoUrl) {
  const csp = String(res.getHeader('Content-Security-Policy') || '');
  if (!/^https:/i.test(logoUrl || '') || /img-src [^;]*https:/.test(csp)) return;
  res.setHeader('Content-Security-Policy', csp.replace("img-src 'self'", `img-src 'self' ${new URL(logoUrl).origin}`));
}

/**
 * Strict CSP for the site-admin page and plugin pages: external scripts and
 * styles from this origin only, no inline script, no eval.
 */
export const SITE_ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function siteAdminCsp() {
  return function siteAdminCspMiddleware(req, res, next) {
    if (/^\/site-admin(\/|$)/i.test(req.path || '')) {
      res.set('Content-Security-Policy', SITE_ADMIN_CSP);
      res.set('X-Frame-Options', 'DENY');
      res.set('Referrer-Policy', 'same-origin');
    }
    next();
  };
}

/** Public URLs are /admin not /admin.html. Files on disk stay *.html. */
export function cleanHtmlUrls() {
  return function cleanHtmlMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const pathOnly = req.path || '';
    if (!/\.html$/i.test(pathOnly)) return next();
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(301, `${canonicalPublicPath(pathOnly)}${q}`);
  };
}

function serveStaticNoHtml(root) {
  const serve = express.static(root, { index: false, redirect: false });
  return function staticNoHtml(req, res, next) {
    if (/\.html$/i.test(req.path || '')) return next();
    return serve(req, res, next);
  };
}

function officePageGuard() {
  return function officeGuardMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const clean = canonicalPublicPath(req.path);
    if (!OFFICE_PAGE_RE.test(clean)) {
      return next();
    }
    if (req.user) return next();
    const search = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(302, `/signin?next=${encodeURIComponent(`${clean}${search}`)}`);
  };
}

function electionShortLinks(store) {
  return function shortLinkMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const outcomeQr = /^\/o\/([^/]+)\/?$/.exec(req.path);
    if (outcomeQr) {
      let token = outcomeQr[1];
      try {
        token = decodeURIComponent(token);
      } catch {
        /* keep raw */
      }
      res.redirect(302, `/outcomes/verify?id=${encodeURIComponent(token)}`);
      return;
    }
    const match = /^\/(v|e)\/([^/]+)\/?$/.exec(req.path);
    if (!match) return next();
    let code = match[2];
    try {
      code = decodeURIComponent(code);
    } catch {
      /* keep raw */
    }
    const election = store.getElection(code);
    if (!election) return next();
    res.redirect(302, `/vote/${encodeURIComponent(election.id)}`);
  };
}

/**
 * Server-render branding into a page: replace the %BRAND_*% placeholders and
 * add <meta name="brand-*"> tags so client scripts (i18n `{brand}`) agree.
 */
const BRAND_ICON_LINKS = [
  '<link rel="icon" href="/brand-mark.svg" type="image/svg+xml"/>',
  '<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32"/>',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180"/>',
  '<link rel="manifest" href="/site.webmanifest"/>',
];

/** @param {Record<string, string>} [icons] size → address, when the site has its own */
function withBrandIcons(html, icons = null) {
  const own = icons && [`<link rel="icon" href="${icons[32]}" type="image/png" sizes="32x32"/>`, `<link rel="icon" href="${icons[192]}" type="image/png" sizes="192x192"/>`, `<link rel="apple-touch-icon" href="${icons[180]}" sizes="180x180"/>`, BRAND_ICON_LINKS[3]];
  if (/rel="(?:icon|manifest|apple-touch-icon)"/.test(html)) {
    if (!own) return html;
    html = html.replace(/\s*<link\b[^>]*rel="(?:icon|manifest|apple-touch-icon)"[^>]*>/g, '');
  }
  return html.replace(/<head([^>]*)>/i, (match) => `${match}\n    ${(own || BRAND_ICON_LINKS).join('\n    ')}`);
}

/** What other sites and messengers show for a link to this one. */
function withSharePicture(html, picture) {
  if (!picture || /property="og:image"/.test(html)) return html;
  return html.replace(/<\/head>/i, () => `    <meta property="og:image" content="${escapeHtml(picture)}"/>\n    <meta name="twitter:card" content="summary_large_image"/>\n  </head>`);
}

function brandHtml(html, branding, { icons = null, share = '' } = {}) {
  let out = withSharePicture(withBrandIcons(renderBrandedHtml(html, branding), icons), share);
  if (!/<meta name="brand-name"/.test(out)) {
    const meta =
      `<meta name="brand-name" content="${escapeHtml(branding.name)}"/>\n` +
      `  <meta name="brand-short-name" content="${escapeHtml(branding.shortName)}"/>\n` +
      `  <meta name="brand-tagline" content="${escapeHtml(branding.tagline)}"/>\n`;
    const charset = /<meta charset[^>]*>\s*/i;
    out = charset.test(out)
      ? out.replace(charset, (m) => `${m}${meta}  `)
      : out.replace(/<head([^>]*)>\s*/i, (m) => `${m}${meta}  `);
  }
  return out;
}

/** `<html data-nav="top|sidebar">`, set before the page paints so the shell never jumps. */
function withNavPlacement(html, placement) {
  if (/<html\b[^>]*\bdata-nav=/i.test(html)) return html;
  return html.replace(/<html\b/i, `<html data-nav="${placement === 'sidebar' ? 'sidebar' : 'top'}"`);
}

/**
 * Pages that never load the operator's custom CSS, so a broken stylesheet can
 * never lock the operator out: site admin, admin, back office, office, setup.
 */
const NO_CUSTOM_CSS_RE = /^\/(admin|back-office|office|site-admin|setup)(\/|$)/i;
const NO_CUSTOM_CSS_FILES = new Set(['admin.html', 'back-office.html', 'site-admin.html', 'admin-ceremony.html']);

/**
 * The site's own words, and its language for whoever has not chosen one (public/i18n.js). Not on
 * the pages of whoever runs it, and not in safe mode: something odd in them must not lock anybody out.
 */
export function withLanguage(html, { pathname, file, safeMode, siteTexts, defaultLanguage = 'en' }) {
  if (safeMode || !siteTexts || NO_CUSTOM_CSS_RE.test(pathname) || NO_CUSTOM_CSS_FILES.has(path.basename(file || ''))) return html;
  const own = siteTexts.forPages();
  const first = defaultLanguage === 'en' ? html : html.replace(/<html\b([^>]*?) lang="en"/i, (_m, rest) => `<html${rest} lang="${HTML_LANG[defaultLanguage]}"${defaultLanguage === 'ar' ? ' dir="rtl"' : ''}`);
  // For lang-init.js, which comes before the texts.
  const offered = own.languages ? first.replace(/<html\b/i, `<html data-languages="${escapeHtml(own.languages.join(' '))}"`) : first;
  return withSiteTexts(offered, own);
}

/** `?safe_mode=1` (Discourse-style recovery): the built-in page, no custom CSS / HTML / sections. */
export function isSafeMode(query) {
  return /^(1|true|yes|on)$/i.test(String(query?.safe_mode ?? query?.safeMode ?? ''));
}

/** Add a stylesheet link after the page's last one. */
function linkAfterStyles(html, link) {
  const head = /<\/head>/i.exec(html);
  if (!head) return html;
  const before = html.slice(0, head.index);
  let last = null;
  for (const m of before.matchAll(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi)) last = m;
  if (!last) return `${before}    ${link}\n  ${html.slice(head.index)}`;
  const at = last.index + last[0].length;
  return `${html.slice(0, at)}\n    ${link}${html.slice(at)}`;
}

/**
 * Link the Appearance colours on every page, before it paints and before the custom CSS, which
 * therefore has the last word. Nothing is linked while no colour is set.
 */
export function withThemeColors(html, { css = '', layout = null }) {
  if (!css) return html;
  // The bar of the browser on a phone takes the colour of the page.
  const { light = {}, dark = {} } = layout?.theme || {};
  const tinted = html.replace(/(<meta name="theme-color" content=")([^"]+)("(?: media="\(prefers-color-scheme: (light|dark)\)")?)/g, (all, a, _old, c, mode) => {
    const colour = (mode === 'dark' && dark.canvas) || light.canvas;
    return colour ? `${a}${escapeHtml(colour)}${c}` : all;
  });
  return linkAfterStyles(tinted, `<link rel="stylesheet" href="/api/layout/theme-${cssVersion(css)}.css" data-layout-theme />`);
}

/** Link the custom stylesheet after the page's last stylesheet (public and voter pages only). */
export function withCustomCss(html, { pathname, file, safeMode, landingService }) {
  if (safeMode || !landingService) return html;
  if (NO_CUSTOM_CSS_RE.test(pathname) || NO_CUSTOM_CSS_FILES.has(path.basename(file || ''))) return html;
  let css = '';
  try {
    css = landingService.published().css;
  } catch {
    return html;
  }
  if (!css) return html;
  return linkAfterStyles(html, `<link rel="stylesheet" href="/site/custom-${landingService.cssVersion()}.css" data-custom-css />`);
}

/** size → address, or null when the site has no icon of its own. */
function ownIcons(layout, files) {
  const icons = Object.entries(layout?.assets?.icons || {}).map(([size, sha]) => [size, files?.url(sha)]);
  return icons.length && icons.every(([, url]) => url) ? Object.fromEntries(icons) : null;
}

function spaFallback(config, layoutService, store, landingService = null, siteTexts = null, files = null) {
  const currentBranding = () => {
    const b = layoutService.effective().layout.branding;
    const client = config.clientBrand;
    const logoUrl = b.logoUrl || '';
    if (client?.active && client.name) {
      return { name: client.name, shortName: client.name, tagline: b.tagline, logoUrl };
    }
    return { name: b.productName, shortName: b.shortName, tagline: b.tagline, logoUrl };
  };
  return function spaMiddleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path === '/health' || req.path.startsWith('/api')) return next();
    if (path.extname(req.path)) return next();

    let branding;
    try {
      branding = currentBranding();
    } catch {
      branding = getBranding();
    }
    let placement = 'top';
    let layout = null;
    const own = { icons: null, share: '' };
    try {
      layout = layoutService.effective().layout;
      placement = layout.nav?.placement || 'top';
      own.icons = ownIcons(layout, files);
      const share = files?.url(layout.assets?.share);
      if (share) own.share = `${String(config.publicBaseUrl || '').replace(/\/+$/, '')}${share}`;
    } catch {
      /* keep the default */
    }
    setPageSecurityHeaders(req, res, config);
    allowLogoHost(res, branding.logoUrl);
    for (const file of htmlCandidate(config, req.path)) {
      if (fs.existsSync(file)) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        // Who runs this site and which project it runs (src/siteIdentity.mjs): a fork's
        // pages never advertise the upstream project's inbox or services.
        let identity = null;
        try {
          identity = resolveSiteIdentity({ saved: store?.data?.siteIdentity });
        } catch {
          identity = null;
        }
        fs.promises.readFile(file, 'utf8').then(
          (page) => {
            const html = withLanguage(page, { pathname: canonicalPublicPath(req.path), file, safeMode: isSafeMode(req.query), siteTexts, defaultLanguage: config.defaultLanguage });
            res.send(renderPublicHtml(withCustomCss(withThemeColors(withIdentityMeta(applySiteIdentityHtml(withNavPlacement(brandHtml(html, branding, own), placement), identity), identity), {
            css: isSafeMode(req.query) ? '' : layoutService.css(),
            layout,
          }), {
            pathname: canonicalPublicPath(req.path),
            file,
            safeMode: isSafeMode(req.query),
            landingService,
          }), {
            voteFqdn: config.voteFqdn,
            isDemo: config.isDemo === true,
            assetVersion: config.assetVersion,
            clientBrand: config.clientBrand,
            logoUrl: branding.logoUrl,
            sourceUrl: identity ? identity.sourceUrl : '',
            projectUrl: identity ? identity.projectUrl : undefined,
            contactEmail: identity ? identity.contactEmail : '',
            contractingCta: identity ? identity.contractingCta : false,
          }));
          },
          (err) => next(err),
        );
        return;
      }
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(brandHtml(LOADING_SHELL, branding));
  };
}

export async function createApp(overrides = {}) {
  const {
    passkeyHooks,
    rollupService: rollupOverride,
    tokenRegistry: tokenRegistryOverride,
    alertFetch,
    ...configOverrides
  } = overrides;
  const config = getConfig(configOverrides);
  config.assetVersion = assetVersion(config.publicDir, BALLOT_FILES.map(ballotFile));
  watchSecrets([config.setupToken]);
  announceGeneratedSetupToken(config);
  const writer = openNodeWriter(config);
  config.writerActive = writer.active;
  config.writerLeaseHandle = writer.lease;
  // What is saved in the site's data goes on top of the environment as soon as the store is open.
  const settings = createSettings({ config, overrides: configOverrides });
  const store = await Store.open(config, { onLoaded: (opened) => settings.attach(opened) });
  const siteTexts = createSiteTexts({ store, config });
  useOwnTexts((locale, key) => siteTexts.own(locale, key));
  // One chain id accessor: env CHAIN_ID > first-run setup choice > 27427.
  installChainIdAccessor(config, store);
  store.writerActive = writer.active;
  store.lease = writer.lease;
  const runtime = store.data.runtime || {};
  if (runtime.logLevel) {
    config.logLevel = runtime.logLevel;
    try {
      setLogLevel(runtime.logLevel);
    } catch {
      /* ignore a corrupt runtime level */
    }
  }
  installConsoleCapture([config.superAdminEmail, config.superAdminApiPepper, config.setupToken]);
  config.receiptPdfSecret = await loadReceiptPdfSecret(config, { mint: writer.active });
  if (store.data.__passLinksDirty && store.writerActive !== false) await store.persist();
  const explorer = await Explorer.open(config);
  explorer.writerActive = writer.active;
  explorer.disclosurePolicy = () => ({
    delaySeconds: config.disclosureDelaySeconds,
    minBlockVotes: config.disclosureMinBlockVotes,
    minVotes: config.resultsMinVotes,
    electionContext(id) {
      const election = store.getElection(id);
      const now = config.nowFn();
      if (!election) {
        return { submittedVotes: 0, endTime: null, tallied: false, resultsSealed: false, known: false };
      }
      const sealed = voteResultsSealed(election, now);
      return {
        submittedVotes: store.visibleAcceptedBallots(election),
        endTime: election.cutoffTime,
        tallied: sealed ? false : Boolean(election.tally),
        resultsSealed: sealed,
        vote: isVoteElection(election),
        known: true,
        ...(isVoteElection(election) ? { minVotes: 0 } : {}),
      };
    },
  });
  const passkeys = createPasskeyService(config, store, passkeyHooks);
  const mailer = configOverrides.mailer || createMailer(config);
  const files = createFiles({ store, config });
  const termsVersions = createTermsVersions({ store, config, files });
  await termsVersions.load();
  const terms = configOverrides.terms || createTermsService({ store, mailer, config, getDocument: termsVersions.document, agreed: termsVersions.agreed });
  const mfa = createMfaService({ config, store, mailer, terms });
  const pin = createPinService({ store, config });
  const votePass = createVotePassService(config, { store });
  const rollup = rollupOverride || createRollups({ store, config, nowFn: config.nowFn, log: (msg) => console.warn(msg) });
  const tokenRegistry = tokenRegistryOverride || createTokenRegistry(config);
  // Event bus → notifications (in-app + email per person) and operator alerts.
  const events = createEventBus({ log: (msg) => console.warn(msg) });
  const notifier = createNotifier({ store, mailer, config, events, log: (msg) => console.warn(msg) });
  if (rollup && typeof rollup === 'object') rollup.events = events;
  const lifecycle = createLifecycle({ store, config, events, notifier, nowFn: config.nowFn });
  const alerts = createAlerts({ store, config, events, notifier, rollup, writer, mailer, log: (msg) => console.warn(msg), ...(alertFetch ? { fetchFn: alertFetch } : {}) });
  const deps = {
    config,
    settings,
    siteTexts,
    files,
    termsVersions,
    store,
    explorer,
    rollup,
    passkeys,
    mailer,
    mfa,
    terms,
    pin,
    votePass,
    tokenRegistry,
    writer,
    events,
    notifier,
    lifecycle,
    alerts,
    // Shared install volume (/setup writes the voting mode there). Unset outside Compose.
    installDir: overrides.installDir ?? (isTestEnv() ? '' : String(process.env.INSTALL_DIR || '').trim()),
    // A settings change applies by restarting: SIGTERM runs the normal graceful shutdown
    // and the container's restart policy starts a fresh process.
    // Only under a supervisor that brings the process back (RESTART_ON_SETUP=1, set by
    // docker-compose.coolify.yml); `npm start` would just stop.
    requestRestart:
      overrides.requestRestart ??
      (!isTestEnv() && /^(1|true|yes|on)$/i.test(String(process.env.RESTART_ON_SETUP || '').trim())
        ? () => setTimeout(() => process.kill(process.pid, 'SIGTERM'), 750).unref?.()
        : null),
    // Tests only: an in-memory token chain for /setup's token poll checks (src/pollsSetup.mjs).
    tokenSetupHooks: overrides.tokenSetupHooks ?? null,
    mailTestImpl: overrides.mailTestImpl ?? null,
  };
  deps.ceremonies = createCeremonyService({
    config,
    store,
    ...(typeof config.ceremonyNowMs === 'function' ? { now: config.ceremonyNowMs } : {}),
  });
  deps.siteTally = createSiteTally(config, { store });
  deps.office = createOffice(deps);
  deps.updates = createUpdates({ config, store });
  const layoutService = await createLayoutService({ store, config, files });
  const plugins = await createPluginManager({ store, config, layout: layoutService });
  deps.layoutService = layoutService;
  // Landing page builder + custom CSS / header / footer (src/landing.mjs). Bad fork files log and fall back.
  deps.landingService = createLandingService({ store, config, log: (msg) => console.error(msg) });
  // Server modules (mail, PDFs, receipts, WebAuthn rpName) read the brand from here.
  setBrandingProvider(() => {
    const b = layoutService.effective().layout.branding;
    const client = config.clientBrand;
    if (client?.active && client.name) {
      return { name: client.name, shortName: client.name, tagline: b.tagline };
    }
    return { name: b.productName, shortName: b.shortName, tagline: b.tagline };
  });
  deps.plugins = plugins;
  let updateInterval = config.pluginUpdateIntervalMs;
  settings.onChange(() => {
    if (updateInterval !== config.pluginUpdateIntervalMs) plugins.rearmUpdates();
    updateInterval = config.pluginUpdateIntervalMs;
  });
  // Token-poll tally job (src/pollTally.mjs). The tick is armed by startServer on the writer.
  deps.pollTally = createPollTallyService(deps);
  // A tally job that fails or needs review notifies the super admin and tally operators.
  deps.pollTally.on('poll.tally_failed', ({ pollId, error }) =>
    events.emit(EVENTS.POLL_TALLY_FAILED, { pollId, error: { ...(error || {}), extra: { code: error?.code } } }),
  );

  const app = express();
  app.locals.quiet = Boolean(config.quiet);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  // Before the accounts, the log and everything else that could tell who sends a ballot.
  app.use(l2Router({ config, fetchImpl: overrides.l2Fetch }));

  app.use(cors(corsOptionsDelegate(config)));
  app.use('/api/feedback', (req, res, next) => {
    if (req.method !== 'POST') return next();
    const len = Number(req.headers['content-length'] || 0);
    if (len > config.feedbackMaxBodyBytes) {
      res.status(413).json({ error: 'Feedback is too large.', nfp: true, code: 'PAYLOAD_TOO_LARGE' });
      return;
    }
    next();
  });
  // Scoped CSP for the ceremony pages, their scripts, and the snarkjs worker.
  // No global CSP exists yet; this adds none elsewhere. See docs/ceremony-web.md#csp.
  app.use(ceremonyCsp());
  app.use(express.json({ limit: '2mb' }));
  app.use(standbyGuard(writer));
  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'invalid JSON', nfp: true });
      return;
    }
    next(err);
  });
  app.use(attachAuth(store, config));
  app.use(enforceApiKeyAccess);

  if (!config.quiet) {
    app.use((req, res, next) => {
      // Ballot unlinkability: no line and no timestamp for a request about one ballot,
      // so access logs cannot be lined up with vote-pass issuance or sessions.
      if (isUnloggedRequest(req)) return next();
      const t = Date.now();
      res.on('finish', () => {
        const line = `[zk-voting] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - t}ms`;
        recordLog('info', line, [config.superAdminEmail, config.superAdminApiPepper]);
        if (config.logLevel === 'error' || config.logLevel === 'warn') return;
        console.log(line);
      });
      next();
    });
  }

  app.use('/api/_sa/v1', superAdminRouter(deps));
  app.use('/api/ceremonies', ceremonyPublicRouter({ ...deps, limits: config.ceremonyRateLimits || {} }));
  app.use('/api/ceremony-admin', ceremonyAdminRouter(deps));
  app.use(healthRouter(deps));
  app.use(termsPdfRouter(deps));
  app.use('/api/setup', setupRouter(deps));
  app.use('/api/auth', authRouter(deps));
  app.use('/api/elections/:id/rollup', rollupRouter(deps));
  app.use('/api/office', officeRouter(deps));
  app.use('/api', civicRollRouter(deps));
  app.use('/api/elections', electionsRouter(deps));
  if (config.pollsReady) {
    app.use('/api/polls', pollsRouter(deps));
    app.use('/api/delegates', delegatesRouter(deps));
  }
  app.use('/api/explorer', explorerRouter(deps));
  app.use('/api', identityRouter(deps));
  app.use('/api', pinRouter(deps));
  app.use('/api', meRouter(deps));
  app.use('/api', alertsRouter(deps));
  app.use('/api', apiKeysRouter(deps));
  app.use('/api', mailRouter(deps));
  app.use('/api', adminRouter(deps));
  app.use('/api', pagesRouter(deps));
  app.use('/api', termsApiRouter(deps));
  app.use('/api/feedback', feedbackRouter(deps));
  app.use('/api', receiptsRouter(deps));
  app.use('/api', outcomeReportsRouter(deps));
  app.use('/api', outcomesRouter(deps));
  app.use('/api', configRouter(deps));
  app.use('/api', botDocsRouter());
  app.use('/api/site-admin/backup', backupRouter(deps));
  app.use('/api/site-admin/settings', siteSettingsRouter(deps));
  app.use('/api/site-admin/proofs', siteProofsRouter(deps));
  app.use('/api/site-admin/texts', siteTextsRouter(deps));
  app.use('/api/site-admin/files', filesRouter(deps));
  app.use('/api/site-admin/terms', siteTermsRouter(deps));
  app.get('/files/:name', publicFiles(deps));
  app.use('/api/site-admin', siteAdminRouter(deps));
  app.use('/api', layoutPublicRouter(deps));
  app.use('/api/landing', landingRouter(deps));
  app.use('/api/plugins/:name', plugins.routeDispatcher());
  app.use(repoLlmsRouter());
  app.use(selfHostingDocsRouter());
  app.get('/vendor/snarkjs.min.js', snarkjsVendorRoute());
  // The dependency-free QR encoder (src/qr.mjs) for the poll page's "open on your phone" code.
  app.get('/vendor/qr.js', (_req, res) => {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'qr.mjs'));
  });
  app.use(zkArtifactRoute());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not found', nfp: true });
  });

  app.get('/site.webmanifest', (_req, res) => {
    const branding = getBranding();
    const { layout } = layoutService.effective();
    const own = ownIcons(layout, files);
    res.set('Cache-Control', 'no-cache');
    res.type('application/manifest+json');
    res.json({
      name: branding.name,
      short_name: branding.shortName,
      icons: own ? [32, 180, 192, 512].flatMap((n) => (n < 192 ? ['any'] : ['any', 'maskable']).map((purpose) => ({ src: own[n], sizes: `${n}x${n}`, type: 'image/png', purpose }))) : [
        { src: '/favicon-32.png', sizes: '32x32', type: 'image/png', purpose: 'any' },
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
        { src: '/brand-mark.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      ],
      theme_color: layout.theme?.light?.project || '#03173A',
      // #0e0f11 is this app's canvas. The landing manifest uses #0d0d0f, which is that page's background.
      background_color: layout.theme?.light?.canvas || '#0e0f11',
      display: 'standalone',
    });
  });
  app.get('/plugins-assets/:name/*', plugins.assetHandler());
  // /site/custom.css revalidates by ETag; /site/custom-<hash>.css (what pages link) is immutable.
  app.get(/^\/site\/custom(?:-[0-9a-f]{16})?\.css$/, customCssRoute(deps));
  app.use(siteAdminCsp());
  app.use(electionShortLinks(store));
  app.use(cleanHtmlUrls());
  app.use(officePageGuard());
  app.use(versionedPublicScripts(config.distDir, config.assetVersion));
  app.use(versionedPublicScripts(config.publicDir, config.assetVersion));
  app.use(serveStaticNoHtml(config.distDir));
  app.use(serveStaticNoHtml(config.publicDir));
  app.use(spaFallback(config, layoutService, store, deps.landingService, siteTexts, files));

  app.use((req, res) => {
    if (req.path.startsWith('/api') || req.path === '/health') {
      res.status(404).json({ error: 'not found', nfp: true });
      return;
    }
    res.status(404).type('text').send('Not found');
  });

  app.use(errorHandler);
  return { app, store, office: deps.office, siteTally: deps.siteTally, settings, siteTexts, files, layoutService, termsVersions, explorer, rollup, config, mailer, mfa, terms, pin, votePass, writer, plugins, ceremonies: deps.ceremonies, events, notifier, lifecycle, alerts, pollTally: deps.pollTally };
}

export async function startServer(overrides = {}) {
  const created = await createApp(overrides);
  const { app, config } = created;
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(config.port, config.host, () => resolve(s));
    s.on('error', reject);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  if (!config.quiet) {
    console.log(
      `${getBranding().name} node (NOT FOR PROFIT) listening on ${config.host}:${port}  chainId=${config.chainId}`,
    );
  }
  const demoPurge = registerDemoPurgeSchedule({ config, store: created.store });
  // Only the active writer sends L1 transactions; a standby arms this when it is promoted.
  let rollupTimer = null;
  const armRollupTick = () => {
    if (rollupTimer || !created.rollup?.enabled || created.config.writerActive === false) return;
    // Votes that were being prepared before this site moved to ZkVotingRollupV2.
    created.rollup.adoptDrafts?.().catch((err) => console.error(`civic votes in preparation: ${err.message}`));
    const seconds = secondsSetting('ROLLUP_TICK_SECONDS', process.env.ROLLUP_TICK_SECONDS, { min: 5, fallback: 15 });
    rollupTimer = setInterval(() => created.rollup.tick(), seconds * 1000);
    if (typeof rollupTimer.unref === 'function') rollupTimer.unref();
  };
  armRollupTick();
  // Token-poll tick on the active writer: resolves announced snapshots, and tallies closed polls
  // unless POLL_AUTO_TALLY=0.
  let pollTallyTimer = null;
  const armPollTallyTick = () => {
    if (pollTallyTimer || !created.config.pollsEnabled || !created.pollTally) return;
    if (created.config.writerActive === false) return;
    const seconds = secondsSetting('POLL_TALLY_TICK_SECONDS', created.config.pollTallyTickSeconds, { min: 5, fallback: 60 });
    pollTallyTimer = setInterval(() => {
      created.pollTally.tick().catch((err) => console.warn('poll tally tick failed:', err?.message || err));
    }, seconds * 1000);
    if (typeof pollTallyTimer.unref === 'function') pollTallyTimer.unref();
  };
  armPollTallyTick();
  // Lifecycle notices, the notification email digest and operator alert checks (active writer only).
  let opsTimer = null;
  const armOpsTimer = () => {
    if (opsTimer || created.config.writerActive === false || !created.lifecycle) return;
    created.siteTally.adopt(created.explorer).catch((err) => console.error(`polls from an older version: ${err.message}`));
    const seconds = secondsSetting('NOTIFY_SCAN_SECONDS', process.env.NOTIFY_SCAN_SECONDS, { min: 15, fallback: 60 });
    const run = async () => {
      for (const step of [() => created.alerts.check(), () => created.office.tick(), () => created.lifecycle.scan(), () => created.notifier.flush()]) {
        await step().catch((err) => console.warn(`ops timer: ${err?.message || err}`));
      }
    };
    opsTimer = setInterval(run, seconds * 1000);
    if (typeof opsTimer.unref === 'function') opsTimer.unref();
  };
  armOpsTimer();
  if (created.writer?.enabled && !created.writer.active) {
    const timer = setInterval(async () => {
      if (!created.writer.tryPromote()) return;
      clearInterval(timer);
      try {
        if (typeof created.store.reloadFromDisk === 'function') await created.store.reloadFromDisk();
        created.settings.attach(created.store);
        await created.layoutService?.loadFonts();
        await created.termsVersions?.load();
        if (typeof created.explorer.refresh === 'function') await created.explorer.refresh();
        if (typeof created.store.claimWriter === 'function') await created.store.claimWriter();
        if (typeof created.explorer.claimWriter === 'function') await created.explorer.claimWriter();
        created.config.receiptPdfSecret = await loadReceiptPdfSecret(created.config, { mint: true });
        created.store.writerActive = true;
        created.explorer.writerActive = true;
        created.config.writerActive = true;
        armRollupTick();
        armPollTallyTick();
        armOpsTimer();
        await created.store.adoptSuperAdminEmail(created.config);
        if (typeof created.plugins?.onPromoted === 'function') await created.plugins.onPromoted();
        console.log(`node writer active epoch=${created.writer.epoch()}`);
      } catch (err) {
        console.error('node promote failed:', err);
      }
    }, created.writer.lease?.pollMs || 1000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return {
    ...created,
    server,
    port,
    demoPurge,
    stopPollTally() {
      if (pollTallyTimer) clearInterval(pollTallyTimer);
      pollTallyTimer = null;
    },
  };
}

function isTestEnv() {
  return process.env.NODE_ENV === 'test';
}

const isMain = path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url);
if (isMain) {
  // Fill blanks a fresh fork cannot be expected to type: the domain and database from the
  // hosting platform (Coolify), and what /setup saved on the shared install volume. An
  // explicit environment variable always wins. See src/platformEnv.mjs and
  // packages/chain-client/install.js.
  const fromPlatform = applyPlatformEnv(process.env);
  recordFilled(Object.keys(fromPlatform), 'platform');
  const fromSetup = applyInstallEnv(process.env, { role: 'node' });
  recordFilled(fromSetup.filled, 'setup');
  if (fromSetup.mode === 'local-test') {
    // The site itself puts the voting contract on the built-in chain, with the first start and
    // after an update that brings a new one.
    const place = (waitMs) => ensureLocalRollup({ dir: process.env.INSTALL_DIR, waitMs, log: (line) => console.log(line) });
    await place(10_000).catch((err) => {
      console.warn(`civic votes wait: ${err.message}`);
      // The chain came later than the site: then the site starts anew with it.
      const timer = setInterval(() => place(0).then(() => process.kill(process.pid, 'SIGTERM'), () => {}), 15_000);
      timer.unref();
    });
  }
  const filled = [...Object.keys(fromPlatform), ...fromSetup.filled];
  if (filled.length) console.log(`settings filled automatically (env still wins): ${filled.sort().join(', ')}`);
  startServer()
    .then((created) => {
      let stopping = false;
      const shutdown = () => {
        if (stopping) return;
        stopping = true;
        console.log('node stopping');
        created.demoPurge?.stop?.();
        created.stopPollTally?.();
        created.plugins?.stop?.();
        created.writer?.beginDrain();
        const force = setTimeout(() => process.exit(0), 20_000);
        if (typeof force.unref === 'function') force.unref();
        created.server.close(async () => {
          try {
            if (created.store?.writerActive !== false) await created.store.persist();
          } catch (err) {
            console.warn('node flush failed:', err.message || err);
          }
          try {
            created.writer?.release();
          } catch {
            // lease already released
          }
          clearTimeout(force);
          process.exit(0);
        });
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
