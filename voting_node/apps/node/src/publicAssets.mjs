// NOT FOR PROFIT — civic public good, not a commercial product.
// A named host's HTML does not contain the Demo chip. Script URLs carry a
// content version so a reload cannot keep the previous passkey page.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * One version for every script, stylesheet and page. Browsers keep a versioned file for a year,
 * so a change to any of them has to change the version: a fix in the ballot code that did not
 * would never reach a returning voter.
 */
export function assetVersion(dir, more = []) {
  const hash = crypto.createHash('sha256');
  for (const file of more) if (fs.existsSync(file)) hash.update(fs.readFileSync(file));
  const names = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : [];
  for (const name of names.filter((n) => /\.(m?js|css|html)$/.test(n)).sort()) {
    hash.update(`${name}\0`);
    hash.update(fs.readFileSync(path.join(dir, name)));
  }
  return hash.digest('hex').slice(0, 12);
}

export function stripNamedHostDemo(html) {
  return String(html || '')
    .replace(/\s*<span class="topbar-chip" id="topbar-demo"[^>]*>\s*Demo\s*<\/span>/, '')
    .replace(/\s*<p class="footer-meta" id="footer-demo"[\s\S]*?<\/p>/, '');
}

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * A client host's own contact line and, when switched on, its contracting offer
 * (SITE_CONTACT_EMAIL / SITE_CONTRACTING_CTA or /setup; src/siteIdentity.mjs). Nothing
 * when no contact is set: a client site never shows the upstream project's inbox.
 */
function clientContact({ contactEmail = '', contractingCta = false } = {}) {
  if (!contactEmail) return '';
  const mail = escapeAttr(contactEmail);
  let html =
    '<p class="footer-contact-line"><span class="footer-kicker" data-i18n="chrome.footerContact">Contact</span> ' +
    `<a class="footer-mail" href="mailto:${mail}">${mail}</a></p>`;
  if (contractingCta) {
    html +=
      '<p class="footer-contract"><span data-i18n="chrome.footerContract">We are available for contracting for your local implementation.</span> ' +
      `<a class="btn footer-cta" href="mailto:${mail}" data-i18n="chrome.footerContractCta">Email us</a></p>`;
  }
  return html;
}

/** What people look for at the bottom of a page, on every site. */
const SITE_LINKS =
  '<p class="footer-meta footer-links"><a href="/faq" data-nav data-i18n="chrome.navFaq">FAQ</a> · <a href="/receipt" data-nav data-i18n="receipt.title">Check a receipt</a> · ' +
  '<a href="/terms" data-nav data-i18n="terms.title">Terms of Use</a> · <a href="/feedback" data-nav data-i18n="chrome.navFeedback">Feedback</a></p>';

/** AGPL-3.0: whoever uses the site over a network must be offered its source. Always shown. */
function sourceLink(sourceUrl) {
  if (!sourceUrl) return '';
  return `<p class="footer-oss"><a href="${escapeAttr(sourceUrl)}" lang="en">Source code · AGPL-3.0-or-later</a></p>`;
}

/** The discreet credit on a client host. `projectUrl` "" (SITE_PROJECT_URL=none) drops it. */
function poweredBy(projectUrl = 'https://zk-voting.org') {
  if (!projectUrl) return '';
  let host = projectUrl;
  try {
    host = new URL(projectUrl).host;
  } catch {
    /* keep as given */
  }
  return (
    `<p class="powered-by"><a class="powered-by-link" href="${escapeAttr(projectUrl)}">` +
    '<img class="powered-by-mark" src="/brand-mark.svg" alt="" width="16" height="16" />' +
    `powered by ${escapeAttr(host)}</a></p>`
  );
}

/**
 * A deployed host (VOTE_FQDN) is the client's site. Drop the civic ribbon,
 * the "not for profit" badge, and the ZK-Voting footer. Leave the source link and a small
 * powered-by link. Logo, name, and optional link come from clientBrand.
 */
export function applyClientHostHtml(html, clientBrand) {
  if (!clientBrand?.active) return String(html || '');
  let out = String(html || '');
  if (clientBrand.logoUrl) {
    const src = escapeAttr(clientBrand.logoUrl);
    out = out.replace(
      /(<span\b[^>]*\bclass="[^"]*\bbrand-mark\b[^"]*"[^>]*>\s*<img\b[^>]*\ssrc=")[^"]+(")/gi,
      `$1${src}$2`,
    );
  }
  if (clientBrand.href) {
    const href = escapeAttr(clientBrand.href);
    out = out.replace(/<a\b[^>]*\bclass="[^"]*\bbrand\b[^"]*"[^>]*>/gi, (tag) =>
      /\bhref="/.test(tag) ? tag.replace(/\bhref="[^"]*"/, `href="${href}"`) : tag.replace(/<a\b/i, `<a href="${href}"`),
    );
  }
  const civicSub =
    /<span\b[^>]*\bclass="[^"]*\bbrand-sub\b[^"]*"[^>]*\bdata-i18n="chrome\.brandSub"[^>]*>[\s\S]*?<\/span>/gi;
  if (clientBrand.subtitle) {
    const text = escapeAttr(clientBrand.subtitle);
    out = out.replace(civicSub, `<span class="brand-sub">${text}</span>`);
  } else {
    out = out.replace(civicSub, '');
  }
  out = out.replace(/<!--[\s\S]*?-->/g, (comment) =>
    /not for profit|civic public good|not a commercial product/i.test(comment) ? '' : comment,
  );
  out = out.replace(
    /<li>\s*<a\b[^>]*\bhref="https:\/\/(?:www\.|community\.)?zk-voting\.org\/?"[^>]*>[\s\S]*?<\/a>\s*<\/li>/gi,
    '',
  );
  out = out.replace(/<div\b[^>]*\bnfp-banner\b[^>]*>[\s\S]*?<\/div>/gi, '');
  out = out.replace(/<span\b[^>]*\bclass="[^"]*\boffice-badge\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '');
  out = out.replace(/<footer\b([^>]*)>([\s\S]*?)<\/footer>/gi, (full, attrs) => {
    if (!/\bsite-footer\b/.test(attrs)) return full;
    const withClass = /\bsite-footer-client\b/.test(attrs)
      ? attrs
      : attrs.replace(/\bclass="([^"]*)"/, 'class="$1 site-footer-client"');
    return `<footer${withClass}>${SITE_LINKS}${clientContact(clientBrand)}${sourceLink(clientBrand.sourceUrl)}${poweredBy(clientBrand.projectUrl)}</footer>`;
  });
  out = out.replace(/\sdata-i18n="chrome\.titleHome"/g, '');
  out = out.replace(/\sdata-i18n-content="chrome\.metaDescription"/g, '');
  out = out.replace(/ — civic elections/g, '');
  if (/<html\b/i.test(out) && !/\bdata-client-host=/.test(out)) {
    out = out.replace(/<html\b/i, '<html data-client-host="1"');
  }
  return out;
}

export function versionHtmlAssets(html, version) {
  const v = encodeURIComponent(version || '');
  if (!v) return String(html || '');
  return String(html || '').replace(
    /(\s(?:src|href)=["'])(\/(?:[^"'?#]+)\.(?:js|css))(?:\?[^"']*)?(["'])/gi,
    (_, lead, url, quote) => `${lead}${url}?v=${v}${quote}`,
  );
}

export function rewriteModuleSpecifiers(source, version) {
  const v = encodeURIComponent(version || '');
  if (!v) return String(source || '');
  return String(source || '').replace(
    /((?:from|import)\s*(?:\(\s*)?)(['"])(\.{1,2}\/[^'"?#]+\.js)(?:\?[^'"]*)?\2/g,
    (_, lead, quote, spec) => `${lead}${quote}${spec}?v=${v}${quote}`,
  );
}

/**
 * @param {string} html
 * @param {{ voteFqdn?: string, isDemo?: boolean, assetVersion?: string }} [opts]
 */
/** Replace the header mark. An empty URL keeps the built-in /brand-mark.svg. */
export function applyHeaderLogo(html, logoUrl) {
  const src = String(logoUrl || '').trim();
  if (!src) return String(html || '');
  const safe = escapeAttr(src);
  return String(html || '').replace(
    /(<span\b[^>]*\bclass="[^"]*\bbrand-mark\b[^"]*"[^>]*>\s*<img\b[^>]*\ssrc=")[^"]+(")/gi,
    `$1${safe}$2`,
  );
}

export function renderPublicHtml(html, { voteFqdn = '', isDemo = false, assetVersion: version = '', clientBrand = null, logoUrl = '', sourceUrl = '', projectUrl, contactEmail = '', contractingCta = false } = {}) {
  let out = String(html || '');
  if (!isDemo || String(voteFqdn || '').trim()) out = stripNamedHostDemo(out);
  if (String(voteFqdn || '').trim()) {
    const brand = clientBrand?.active ? clientBrand : { active: true };
    out = applyClientHostHtml(out, { ...brand, ...(projectUrl === undefined ? {} : { projectUrl }), sourceUrl, contactEmail, contractingCta });
  }
  const mark = logoUrl || (clientBrand?.active ? clientBrand.logoUrl : '');
  if (mark) out = applyHeaderLogo(out, mark);
  if (version) out = versionHtmlAssets(out, version);
  return out;
}

export function versionedPublicScripts(root, version) {
  const rootResolved = path.resolve(root);
  return function versionedScript(req, res, next) {
    if (!req.path.endsWith('.js')) return next();
    const file = path.resolve(rootResolved, `.${req.path}`);
    if (file !== rootResolved && !file.startsWith(`${rootResolved}${path.sep}`)) return next();
    if (!fs.existsSync(file)) return next();
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return next();
    }
    if (!stat.isFile()) return next();
    const body = rewriteModuleSpecifiers(fs.readFileSync(file, 'utf8'), version);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', req.query?.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(body);
  };
}
