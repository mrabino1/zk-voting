// NOT FOR PROFIT — civic public good, not a commercial product.
// Site layout: navigation, regions/widgets, order, visibility and theme tokens.
//
// Effective layout = defaults
//   <- database layout (edited on the Layout screen, `edit_layout`)
//   <- optional JSON file override (LAYOUT_FILE, default apps/node/site/layout.json)
//   <- optional handwritten code override (LAYOUT_OVERRIDE_MODULE, default
//      apps/node/site/layout.override.mjs) exporting `default (layout) => layout`.
// Every layer is validated with the same rules, so no layer can inject script,
// `javascript:` links or CSS outside the theme-token allow-list.

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

import {
  BRAND_NAME_MAX,
  BRAND_SHORT_NAME_MAX,
  BRAND_TAGLINE_MAX,
  DEFAULT_BRAND_NAME,
  LEGACY_DEFAULT_NAMES,
  brandDefaults,
  cleanPublicUrl,
  isSafeBrandText,
} from './branding.mjs';
import { HttpError } from './http.mjs';
import { completePalette, contrast, derivedTokens, parseColor } from './palette.mjs';

export const LAYOUT_VERSION = 1;
/**
 * Product name until a super admin or admin renames it (Appearance > Branding).
 * BRAND_NAME in the environment replaces this default; see branding.mjs.
 */
export const DEFAULT_PRODUCT_NAME = DEFAULT_BRAND_NAME;
/** Branding fields a layout may set. Empty string = inherit (env / built-in default). */
export const BRANDING_FIELDS = Object.freeze({
  productName: BRAND_NAME_MAX,
  shortName: BRAND_SHORT_NAME_MAX,
  tagline: BRAND_TAGLINE_MAX,
});
export const REGIONS = Object.freeze(['banner', 'header', 'sidebar', 'home', 'footer']);
export const AUDIENCES = Object.freeze(['all', 'signed_in', 'signed_out', 'officer', 'admin']);
export const NAV_PLACEMENTS = Object.freeze(['top', 'sidebar']);
export const WIDGET_TYPES = Object.freeze(['notice', 'links', 'plugin']);

/** Theme tokens a layout may set. Keys map to existing CSS custom properties in styles.css. */
export const THEME_TOKENS = Object.freeze({
  canvas: 'color',
  card: 'color',
  fg: 'color',
  muted: 'color',
  border: 'color',
  project: 'color',
  'project-text': 'color',
  org: 'color',
  focus: 'color',
  radius: 'length',
  'radius-card': 'length',
  'font-sans': 'font',
  measure: 'length',
});

const ID_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const COLOR_RE = /^(#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
const LENGTH_RE = /^(0|\d{1,3}(\.\d{1,3})?(rem|em|px|ch|%))$/;
const FONT_RE = /^[A-Za-z0-9 ,"'-]{1,160}$/;
const MAX_NAV = 24;
const MAX_WIDGETS_PER_REGION = 12;

export function defaultLayout() {
  return {
    version: LAYOUT_VERSION,
    nav: {
      // When `managed` is false the page keeps its built-in navigation and the
      // runtime only appends `items` marked `extra` and hides `hidden` hrefs.
      managed: false,
      items: [],
      hidden: [],
      // Where the navigation sits on wide screens: a top bar (the default) or a left sidebar.
      placement: 'top',
    },
    regions: Object.fromEntries(REGIONS.map((r) => [r, []])),
    theme: { light: {}, dark: {} },
    // Empty strings mean "not renamed": the env / built-in default applies.
    branding: { productName: '', shortName: '', tagline: '', logoUrl: '' },
    // Uploaded files (files.mjs), by their SHA-256.
    assets: { icons: {}, share: '', fonts: {} },
  };
}

/** Header mark until Branding sets a logo. Not stored; an empty logoUrl means this. */
export const DEFAULT_LOGO_URL = '/brand-mark.svg';

export function brandingLayer(input) {
  const out = { productName: '', shortName: '', tagline: '', logoUrl: '' };
  for (const [field, max] of Object.entries(BRANDING_FIELDS)) {
    const value = text(input?.[field], max, field === 'productName' ? 'product name' : field);
    if (!isSafeBrandText(value, max)) {
      throw new HttpError(400, `${field === 'productName' ? 'product name' : field} has unsupported characters`, {
        code: 'LAYOUT_INVALID',
        field,
      });
    }
    out[field] = value;
  }
  // Earlier releases always saved the built-in default; treat it as "not renamed".
  if (LEGACY_DEFAULT_NAMES.includes(out.productName)) out.productName = '';
  const logoRaw = String(input?.logoUrl ?? '').trim();
  if (logoRaw && logoRaw !== DEFAULT_LOGO_URL) {
    const logo = cleanPublicUrl(logoRaw);
    if (!logo) {
      throw new HttpError(400, 'logo URL must be a site path or an https URL', { code: 'LAYOUT_INVALID', field: 'logoUrl' });
    }
    out.logoUrl = logo;
  }
  return out;
}

/** The site's icon in the sizes that browsers and phones ask for. All of them, or none. */
export const ICON_SIZES = Object.freeze([32, 180, 192, 512]);
export const FONT_SLOTS = Object.freeze(['text', 'bold', 'heading']);

function assetsLayer(input) {
  const sha = (value, field) => {
    const s = String(value ?? '').trim();
    if (s && !/^[0-9a-f]{64}$/.test(s)) throw new HttpError(400, `${field} is not an uploaded file`, { code: 'LAYOUT_INVALID', field });
    return s;
  };
  const icons = Object.fromEntries(ICON_SIZES.map((n) => [n, sha(input?.icons?.[n], 'icon')]).filter(([, s]) => s));
  if (Object.keys(icons).length && Object.keys(icons).length !== ICON_SIZES.length) throw new HttpError(400, 'an icon is needed in every size', { code: 'LAYOUT_INVALID', field: 'icon' });
  return { icons, share: sha(input?.share, 'share picture'), fonts: Object.fromEntries(FONT_SLOTS.map((k) => [k, sha(input?.fonts?.[k], 'font')]).filter(([, s]) => s)) };
}

/** Fill empty branding fields from the env / built-in defaults. */
export function resolveBranding(branding, defaults = brandDefaults()) {
  const productName = branding?.productName || defaults.name;
  return {
    productName,
    shortName: branding?.shortName || (branding?.productName ? productName : defaults.shortName),
    tagline: branding?.tagline || defaults.tagline,
    logoUrl: branding?.logoUrl || defaults.logoUrl || '',
  };
}

function text(value, max, field) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (s.length > max) throw new HttpError(400, `${field} is too long`, { code: 'LAYOUT_INVALID', field });
  return s;
}

/** Same-origin path or https URL. Never javascript:, data:, protocol-relative. */
export function safeHref(value, field = 'href') {
  const s = String(value ?? '').trim();
  if (/^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@%/?#]*$/.test(s) && s.length <= 512) return s;
  if (/^https:\/\/[^\s<>"']+$/i.test(s) && s.length <= 512) {
    try {
      const url = new URL(s);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.toString();
    } catch {
      /* fallthrough */
    }
  }
  throw new HttpError(400, `${field} must be a site path or https URL`, { code: 'LAYOUT_INVALID', field });
}

function id(value, field) {
  const s = String(value ?? '').trim();
  if (!ID_RE.test(s)) throw new HttpError(400, `${field} must be a short id`, { code: 'LAYOUT_INVALID', field });
  return s;
}

function audience(value) {
  const s = String(value || 'all');
  if (!AUDIENCES.includes(s)) throw new HttpError(400, 'invalid audience', { code: 'LAYOUT_INVALID' });
  return s;
}

function order(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(-1000, Math.min(1000, Math.round(n))) : fallback;
}

export function validateThemeValue(token, value) {
  const kind = THEME_TOKENS[token];
  if (!kind) throw new HttpError(400, `unknown theme token ${String(token).slice(0, 40)}`, { code: 'LAYOUT_INVALID' });
  const s = String(value ?? '').trim();
  const ok =
    (kind === 'color' && COLOR_RE.test(s)) ||
    (kind === 'length' && LENGTH_RE.test(s)) ||
    (kind === 'font' && FONT_RE.test(s));
  if (!ok) throw new HttpError(400, `invalid value for --${token}`, { code: 'LAYOUT_INVALID', token });
  return s;
}

function theme(input) {
  const out = { light: {}, dark: {} };
  for (const mode of ['light', 'dark']) {
    const tokens = input?.[mode];
    if (tokens == null) continue;
    if (typeof tokens !== 'object' || Array.isArray(tokens)) {
      throw new HttpError(400, 'theme tokens must be an object', { code: 'LAYOUT_INVALID' });
    }
    for (const [key, value] of Object.entries(tokens)) {
      if (value === '' || value == null) continue;
      out[mode][key] = validateThemeValue(key, value);
    }
  }
  return out;
}

function widget(input, index, region) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'widget must be an object', { code: 'LAYOUT_INVALID' });
  const type = String(input.type || '');
  if (!WIDGET_TYPES.includes(type)) throw new HttpError(400, 'invalid widget type', { code: 'LAYOUT_INVALID' });
  const out = {
    id: id(input.id || `${region}-${index + 1}`, 'widget id'),
    type,
    title: text(input.title, 120, 'widget title'),
    visible: input.visible !== false,
    order: order(input.order, index * 10),
    audience: audience(input.audience),
  };
  if (type === 'notice') {
    out.body = text(input.body, 600, 'notice body');
    out.tone = ['info', 'ok', 'warn'].includes(input.tone) ? input.tone : 'info';
  } else if (type === 'links') {
    const links = Array.isArray(input.links) ? input.links.slice(0, 12) : [];
    out.links = links.map((l, i) => ({
      label: text(l?.label, 80, `link ${i + 1} label`) || `Link ${i + 1}`,
      href: safeHref(l?.href, `link ${i + 1} href`),
    }));
  } else if (type === 'plugin') {
    out.plugin = id(input.plugin, 'widget plugin');
    out.slot = id(input.slot, 'widget slot');
  }
  return out;
}

/**
 * Validate and normalise a full or partial layout document.
 * @param {unknown} input
 * @returns {ReturnType<typeof defaultLayout>}
 */
export function validateLayout(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'layout must be an object', { code: 'LAYOUT_INVALID' });
  }
  const base = defaultLayout();
  const nav = input.nav || {};
  const items = Array.isArray(nav.items) ? nav.items : [];
  if (items.length > MAX_NAV) throw new HttpError(400, 'too many nav items', { code: 'LAYOUT_INVALID' });
  base.nav.managed = Boolean(nav.managed);
  if (nav.placement != null && !NAV_PLACEMENTS.includes(nav.placement)) {
    throw new HttpError(400, `nav placement must be ${NAV_PLACEMENTS.join(' or ')}`, { code: 'LAYOUT_INVALID' });
  }
  // Unset means "inherit" from the layer below (defaults: top); see mergeLayout.
  if (nav.placement) base.nav.placement = nav.placement;
  else delete base.nav.placement;
  base.nav.items = items.map((item, i) => ({
    id: id(item?.id || `nav-${i + 1}`, 'nav id'),
    label: text(item?.label, 60, 'nav label') || `Item ${i + 1}`,
    href: safeHref(item?.href, 'nav href'),
    order: order(item?.order, i * 10),
    visible: item?.visible !== false,
    audience: audience(item?.audience),
  }));
  base.nav.hidden = (Array.isArray(nav.hidden) ? nav.hidden : []).slice(0, MAX_NAV).map((h) => safeHref(h, 'hidden href'));
  const regions = input.regions || {};
  for (const region of REGIONS) {
    const list = Array.isArray(regions[region]) ? regions[region] : [];
    if (list.length > MAX_WIDGETS_PER_REGION) {
      throw new HttpError(400, `too many widgets in ${region}`, { code: 'LAYOUT_INVALID' });
    }
    base.regions[region] = list.map((w, i) => widget(w, i, region));
  }
  for (const key of Object.keys(regions)) {
    if (!REGIONS.includes(key)) throw new HttpError(400, `unknown region ${key.slice(0, 40)}`, { code: 'LAYOUT_INVALID' });
  }
  base.theme = theme(input.theme || {});
  base.branding = brandingLayer(input.branding || {});
  base.assets = assetsLayer(input.assets || {});
  return base;
}

/** Shallow merge of layers: later layers replace whole nav / regions / theme modes they define. */
export function mergeLayout(base, layer) {
  if (!layer) return base;
  const out = structuredClone(base);
  if (layer.nav) {
    const placement = layer.nav.placement || out.nav.placement;
    out.nav = structuredClone(layer.nav);
    out.nav.placement = placement;
  }
  if (layer.regions) {
    for (const region of REGIONS) {
      if (Array.isArray(layer.regions[region]) && layer.regions[region].length) {
        out.regions[region] = structuredClone(layer.regions[region]);
      }
    }
  }
  if (layer.branding) {
    const next = { ...(out.branding || {}) };
    for (const field of [...Object.keys(BRANDING_FIELDS), 'logoUrl']) {
      const v = layer.branding[field];
      if (v && !(field === 'productName' && LEGACY_DEFAULT_NAMES.includes(v))) next[field] = v;
    }
    out.branding = next;
  }
  if (layer.assets) {
    const { icons = {}, share = '', fonts = {} } = layer.assets;
    out.assets = { icons: Object.keys(icons).length ? icons : out.assets?.icons || {}, share: share || out.assets?.share || '', fonts: { ...out.assets?.fonts, ...fonts } };
  }
  if (layer.theme) {
    out.theme = {
      light: { ...out.theme.light, ...(layer.theme.light || {}) },
      dark: { ...out.theme.dark, ...(layer.theme.dark || {}) },
    };
  }
  return out;
}

function readFileLayer(file) {
  if (!file) return null;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const written = JSON.parse(raw);
    const layer = validateLayout(written);
    // What the file does not mention is left to the database (validateLayout fills it in).
    if (!written.nav) delete layer.nav;
    else if (!written.nav.placement) delete layer.nav.placement;
    return layer;
  } catch (err) {
    console.warn(`[layout] ignoring invalid layout file: ${err.message}`);
    return null;
  }
}

async function loadCodeOverride(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const mod = await import(pathToFileURL(file).href);
    return typeof mod.default === 'function' ? mod.default : null;
  } catch (err) {
    console.warn(`[layout] ignoring layout override module: ${err.message}`);
    return null;
  }
}

/**
 * Layout service. `filters` are synchronous functions from enabled plugins or
 * repo code; each must return a layout and the result is re-validated.
 */
/** @param {{ store: object, config: object, files?: object }} deps `files`: files.mjs */
export async function createLayoutService({ store, config, files = null }) {
  const codeOverride = await loadCodeOverride(config.layoutOverrideModule);
  const filters = new Map();

  function dbLayer() {
    const saved = store.data.layout;
    if (!saved) return null;
    try {
      return validateLayout(saved);
    } catch {
      return null;
    }
  }

  function effective() {
    const sources = ['defaults'];
    let layout = defaultLayout();
    const db = dbLayer();
    if (db) {
      layout = mergeLayout(layout, db);
      sources.push('database');
    }
    const file = readFileLayer(config.layoutFile);
    if (file) {
      layout = mergeLayout(layout, file);
      sources.push('file');
    }
    const fns = [];
    if (codeOverride) fns.push(['code', codeOverride]);
    for (const [name, fn] of filters) fns.push([`plugin:${name}`, fn]);
    for (const [label, fn] of fns) {
      try {
        const next = fn(structuredClone(layout));
        if (next) {
          layout = validateLayout(next);
          sources.push(label);
        }
      } catch (err) {
        console.warn(`[layout] ${label} filter rejected: ${err.message}`);
      }
    }
    layout.branding = resolveBranding(layout.branding, {
      ...brandDefaults(),
      logoUrl: config.clientBrand?.logoUrl || '',
    });
    return { layout, sources };
  }

  // The site's own fonts are in its stylesheet, not at an address of their own: custom CSS could
  // ask for a font only where an answer is marked, and the request would tell which one it is.
  let fonts = '';
  async function loadFonts() {
    const chosen = effective().layout.assets?.fonts || {};
    const face = async (slot, family, weight) => {
      const bytes = chosen[slot] && (await files?.read(chosen[slot]));
      const info = bytes && files.info(chosen[slot]);
      return info ? `@font-face { font-family: "${family}"; font-weight: ${weight}; font-display: swap; src: url(data:${info.type};base64,${bytes.toString('base64')}) format("${info.ext}"); }\n` : '';
    };
    const [text, bold, heading] = await Promise.all([
      face('text', 'site-text', chosen.bold ? '100 500' : '100 900'),
      face('bold', 'site-text', '600 900'),
      face('heading', 'site-heading', '100 900'),
    ]);
    const rest = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
    fonts =
      text + bold + heading +
      (text || bold ? `:root { --font-sans: "site-text", ${rest}; }\n` : '') +
      (heading ? `h1, h2, h3, .brand-name { font-family: "site-heading", var(--font-sans); }\n` : '');
  }
  await loadFonts();

  return {
    effective,
    /** The stylesheet that every page links: the picked colours, and the site's own fonts. */
    css: () => themeCss(effective().layout) + fonts,
    loadFonts,
    saved: () => dbLayer() || defaultLayout(),
    hasFileOverride: () => Boolean(readFileLayer(config.layoutFile)),
    hasCodeOverride: () => Boolean(codeOverride),
    addFilter(name, fn) {
      filters.set(name, fn);
    },
    removeFilter(name) {
      filters.delete(name);
    },
    async save(input) {
      const layout = validateLayout(input);
      const { icons, share, fonts: chosen } = layout.assets;
      for (const sha of [...Object.values(icons), share, ...Object.values(chosen)]) {
        if (sha && files && !files.info(sha)) throw new HttpError(400, 'one of the files is not there any more; upload it again', { code: 'LAYOUT_INVALID' });
      }
      store.data.layout = layout;
      await store.persist();
      await loadFonts();
      return layout;
    },
    async reset() {
      store.data.layout = null;
      await store.persist();
      await loadFonts();
    },
  };
}

/** Theme tokens as an external stylesheet (CSP-safe: no inline styles). */
export function themeCss(layout) {
  const valid = (tokens) =>
    Object.fromEntries(
      Object.entries(tokens || {}).filter(([k, v]) => {
        if (!THEME_TOKENS[k]) return false;
        try {
          validateThemeValue(k, v);
          return true;
        } catch {
          return false;
        }
      }),
    );
  const block = (tokens, indent) => {
    const { light, entries } = derivedTokens(tokens);
    const lines = [...Object.entries(tokens), ...entries].map(([k, v]) => `--${k}: ${v};`);
    if (light != null) lines.unshift(`color-scheme: ${light ? 'light' : 'dark'};`);
    return `${indent}:root {\n${lines.map((l) => `${indent}  ${l}`).join('\n')}\n${indent}}\n`;
  };
  const light = valid(layout.theme?.light);
  const dark = valid(layout.theme?.dark);
  let css = '';
  // A visitor who asks for more contrast keeps the high-contrast palette of styles.css.
  if (Object.keys(light).length) css += `@media not (prefers-contrast: more) {\n${block(light, '  ')}}\n`;
  if (Object.keys(dark).length) {
    css += `@media (prefers-color-scheme: dark) and (not (prefers-contrast: more)) {\n${block({ ...light, ...dark }, '  ')}}\n`;
  }
  return css && `/* Theme tokens (generated from the site layout; src/palette.mjs adds what was not picked). */\n${css}`;
}

/** Strip widgets/items the viewer's audience should not see. */
export function layoutForAudience(layout, viewer) {
  const allowed = new Set(['all', viewer ? 'signed_in' : 'signed_out']);
  if (viewer?.officer) allowed.add('officer');
  if (viewer?.admin) allowed.add('admin');
  const out = structuredClone(layout);
  out.nav.items = out.nav.items.filter((i) => i.visible && allowed.has(i.audience)).sort((a, b) => a.order - b.order);
  for (const region of REGIONS) {
    out.regions[region] = out.regions[region]
      .filter((w) => w.visible && allowed.has(w.audience))
      .sort((a, b) => a.order - b.order);
  }
  return out;
}

/** WCAG contrast of two CSS colours (hex or rgb()); null when not comparable. */
export function contrastRatio(a, b) {
  const [x, y] = [parseColor(a), parseColor(b)];
  return x && y ? contrast(x, y) : null;
}

/** Warn (not block) when picked colours leave text below WCAG AA. */
export function themeWarnings(layout) {
  const warnings = [];
  const light = layout.theme?.light || {};
  const dark = layout.theme?.dark || {};
  for (const [mode, tokens] of [['light', light], ['dark', Object.keys(dark).length ? { ...light, ...dark } : {}]]) {
    const palette = completePalette(tokens);
    if (!palette) continue;
    const { colors, picked } = palette;
    for (const [fg, bg] of [
      ['fg', 'canvas'],
      ['fg', 'card'],
      ['muted', 'canvas'],
      ['muted', 'card'],
      ['project-text', 'canvas'],
      ['project-text', 'card'],
      ['org', 'card'],
    ]) {
      if (!colors[fg] || !colors[bg] || !(picked.has(fg) || picked.has(bg))) continue;
      const ratio = contrast(colors[fg], colors[bg]);
      if (ratio < 4.5) warnings.push(`${mode}: --${fg} on --${bg} contrast ${ratio.toFixed(2)}:1 is below 4.5:1`);
    }
  }
  return warnings;
}
