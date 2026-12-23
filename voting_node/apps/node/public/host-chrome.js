/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Every installation is the site of whoever runs it. The Demo label and the sample elections are
 * for a demo (IS_DEMO=1) that has no address of its own. A site with an address (VOTE_FQDN) also
 * drops the project's banner and footer for its own.
 */

import { t } from "./i18n.js";

export function namedVotingHost(config) {
  return Boolean(String(config?.vote?.fqdn || "").trim());
}

/** Somebody's own site. False for a demo, and while /api/config has not answered yet. */
export function ownSite(config) {
  return Boolean(config) && (namedVotingHost(config) || config.isDemo !== true);
}

export function showsDemoChrome(config) {
  return Boolean(config) && !ownSite(config);
}

/** Invented elections are for a demo only: on a site of somebody's own an empty list is empty. */
export function allowSampleRoll(config) {
  return showsDemoChrome(config);
}

export function footerMetaKey(config) {
  return ownSite(config) ? "chrome.footerMetaHost" : "chrome.footerMeta";
}

function clientBrandOf(config) {
  const brand = config?.clientBrand;
  if (brand?.active) return brand;
  if (!namedVotingHost(config)) return null;
  return { active: true, name: "", logoUrl: "", href: "", subtitle: "" };
}

/** Drop civic chrome once /api/config says this process has a VOTE_FQDN. */
export function paintClientHost(doc, config) {
  if (!doc?.documentElement) return;
  const brand = clientBrandOf(config);
  if (!brand) {
    if (config) delete doc.documentElement.dataset.clientHost;
    return;
  }
  doc.documentElement.dataset.clientHost = "1";
  doc.querySelectorAll(".nfp-banner, .office-badge, .poll-signal").forEach((el) => el.remove());
  const sub = doc.querySelector('.brand-sub[data-i18n="chrome.brandSub"]');
  if (sub) {
    sub.removeAttribute("data-i18n");
    if (brand.subtitle) sub.textContent = brand.subtitle;
    else sub.remove();
  }
  const link = doc.querySelector("a.brand");
  if (link && brand.href) link.setAttribute("href", brand.href);
  const mark = doc.querySelector(".brand-mark img");
  if (mark && brand.logoUrl && mark.dataset.brandLogo !== "layout") mark.setAttribute("src", brand.logoUrl);
  const nameEl = doc.querySelector(".brand-name");
  if (nameEl && brand.name) {
    nameEl.setAttribute("title", brand.name);
    nameEl.textContent = brand.name;
  }
  const footer = doc.querySelector("footer.site-footer");
  // The server writes this site's project link (SITE_PROJECT_URL, "" when hidden).
  const projectMeta = doc.querySelector('meta[name="site-project-url"]');
  const projectUrl = projectMeta ? projectMeta.getAttribute("content") || "" : "https://zk-voting.org";
  // The server already wrote this site's footer (contact, offer, powered-by): keep it.
  if (footer && footer.classList.contains("site-footer-client")) {
    /* server-rendered client footer */
  } else if (footer && !footer.querySelector(".powered-by") && !projectUrl) {
    footer.classList.add("site-footer-client");
    footer.textContent = "";
  } else if (footer && !footer.querySelector(".powered-by")) {
    footer.classList.add("site-footer-client");
    footer.textContent = "";
    const p = doc.createElement("p");
    p.className = "powered-by";
    const a = doc.createElement("a");
    a.className = "powered-by-link";
    a.href = projectUrl;
    const img = doc.createElement("img");
    img.className = "powered-by-mark";
    img.src = "/brand-mark.svg";
    img.alt = "";
    img.width = 16;
    img.height = 16;
    let host = projectUrl;
    try {
      host = new URL(projectUrl).host;
    } catch {
      /* keep as given */
    }
    a.append(img, doc.createTextNode(t("chrome.poweredBy", "powered by {host}", { host })));
    p.append(a);
    footer.append(p);
  }
}
