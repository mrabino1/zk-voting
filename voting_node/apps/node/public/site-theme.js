/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Applies the operator's theme to public pages: custom header / footer HTML
 * (rebuilt through safe-html.js), the custom stylesheet the server linked,
 * the draft preview (?landingPreview=1, editors only) and safe mode
 * (safe-mode.js). Office and setup screens never show custom CSS or HTML, even
 * when the SPA navigates there from a public page.
 */

import { t } from "./i18n.js";
import { safeHtmlFragment } from "./safe-html.js";
import { isSafeMode } from "./safe-mode.js";

const PREVIEW_KEY = "zkv_landing_preview";
const OPERATOR_PATH_RE = /^\/(admin|back-office|office|site-admin|setup)(\/|$)/i;

let cached = null;
let started = false;

function storage() {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Read ?landingPreview once per page load; it sticks for the tab. */
function readFlags() {
  const params = new URLSearchParams(location.search);
  const store = storage();
  const preview = params.get("landingPreview");
  if (preview != null) {
    if (/^(1|true|yes)$/i.test(preview)) store?.setItem(PREVIEW_KEY, "1");
    else store?.removeItem(PREVIEW_KEY);
  }
}

export { isSafeMode };

export function isLandingPreview() {
  readFlagsOnce();
  return !isSafeMode() && storage()?.getItem(PREVIEW_KEY) === "1";
}

/** GET /api/landing once per page load (the draft in preview). Null in safe mode or on error. */
export function loadSiteTheme() {
  readFlagsOnce();
  if (isSafeMode()) return Promise.resolve(null);
  if (!cached) {
    const url = isLandingPreview() ? "/api/landing?preview=1" : "/api/landing";
    cached = fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return cached;
}

const onOperatorPage = () => OPERATOR_PATH_RE.test(location.pathname);

function stylesheet(data) {
  let link = document.querySelector("link[data-custom-css]");
  const off = isSafeMode() || onOperatorPage();
  if (data?.preview && data.cssUrl) {
    if (!link) {
      link = document.createElement("link");
      link.rel = "stylesheet";
      link.dataset.customCss = "";
      document.head.append(link);
    }
    if (link.getAttribute("href") !== data.cssUrl) link.setAttribute("href", data.cssUrl);
  } else if (data?.preview && !data.cssUrl && link) {
    link.disabled = true;
    return;
  }
  if (link) link.disabled = off;
}

/** The full-width row between the site header and the page: banners, then the custom header. */
function pageStrip() {
  let strip = document.querySelector(".page-strip");
  if (strip) return strip;
  strip = document.createElement("div");
  strip.className = "page-strip";
  const header = document.getElementById("site-header") || document.querySelector("header.site-header");
  const main = document.getElementById("main");
  if (header) header.after(strip);
  else if (main) main.before(strip);
  else document.body.prepend(strip);
  return strip;
}

function host(kind) {
  let el = document.querySelector(`[data-custom-html="${kind}"]`);
  if (el) return el;
  el = document.createElement("div");
  el.className = `custom-${kind}`;
  el.dataset.customHtml = kind;
  if (kind === "header") {
    pageStrip().append(el);
  } else {
    const footer = document.getElementById("site-footer") || document.querySelector("footer.site-footer");
    if (footer) footer.prepend(el);
    else document.body.append(el);
  }
  return el;
}

function customHtml(data) {
  for (const kind of ["header", "footer"]) {
    const html = data?.[`${kind}Html`] || "";
    const existing = document.querySelector(`[data-custom-html="${kind}"]`);
    if (!html) {
      existing?.remove();
      continue;
    }
    const el = existing || host(kind);
    if (el.dataset.rendered !== html) {
      el.replaceChildren(safeHtmlFragment(html));
      el.dataset.rendered = html;
    }
    el.hidden = onOperatorPage();
  }
}

function modeBanner(data) {
  const existing = document.getElementById("site-mode-banner");
  let text = "";
  let link = null;
  if (isSafeMode()) {
    text = t("landing.safeModeOn");
    link = { href: `${location.pathname}?safe_mode=0`, label: t("landing.safeModeLeave") };
  } else if (isLandingPreview() && data?.preview) {
    text = t("landing.previewOn");
    link = { href: "/site-admin/landing", label: t("landing.previewBack") };
  }
  if (!text) {
    existing?.remove();
    return;
  }
  const box = existing || document.createElement("div");
  box.id = "site-mode-banner";
  box.className = "notice notice-warn site-mode-banner";
  box.setAttribute("role", "status");
  const p = document.createElement("p");
  p.textContent = `${text} `;
  const a = document.createElement("a");
  a.href = link.href;
  a.textContent = link.label;
  p.append(a);
  box.replaceChildren(p);
  if (!existing) pageStrip().prepend(box);
}

/** Re-apply after every SPA render (the route may have moved to or from an operator screen). */
export async function applySiteTheme() {
  readFlagsOnce();
  if (isSafeMode()) {
    modeBanner(null);
    stylesheet(null);
    customHtml(null);
    return null;
  }
  const data = await loadSiteTheme();
  modeBanner(data);
  stylesheet(data);
  customHtml(data);
  return data;
}

let flagsRead = false;
function readFlagsOnce() {
  if (flagsRead) return;
  flagsRead = true;
  readFlags();
}

/** Start once: apply now, and again whenever <main> is re-rendered or history changes. */
export function startSiteTheme() {
  if (started || typeof document === "undefined") return;
  started = true;
  readFlagsOnce();
  const run = () => {
    applySiteTheme().catch(() => {});
  };
  run();
  const main = document.getElementById("main");
  if (main && typeof MutationObserver !== "undefined") new MutationObserver(run).observe(main, { childList: true });
  window.addEventListener("popstate", run);
}

if (typeof document !== "undefined" && document.documentElement?.dataset?.siteTheme !== "manual") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startSiteTheme);
  else startSiteTheme();
}
