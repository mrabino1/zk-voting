// NOT FOR PROFIT — civic public good, not a commercial product.
// Landing page builder, custom CSS and custom header / footer HTML (a "theme").
//
// What "/" shows = the published theme (Site admin > Landing page, or the API)
//   <- else the fork's files: site/landing.json, site/custom.css,
//      site/header.html, site/footer.html (LANDING_FILE, CUSTOM_CSS_FILE,
//      CUSTOM_HEADER_FILE, CUSTOM_FOOTER_FILE)
//   <- else the built-in page (defaultLanding() reproduces it section by section).
//
// Every write — the editor, the JSON API, an imported theme file, the fork's
// files at boot — goes through validateTheme(). Edits land in a draft; publish
// makes the draft live and keeps the last HISTORY_MAX published versions.
// `revision` changes on every write so two editors (a person and a bot) can
// never silently overwrite each other (409 REVISION_CONFLICT).

import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { HttpError } from './http.mjs';
import { AUDIENCES, contrastRatio } from './layout.mjs';
import { CUSTOM_HTML_MAX, repairCustomCss, sanitizeCustomHtml, validateCustomCss } from './themeSanitize.mjs';
import { RESERVED_IDS, safeUrl } from '../public/theme-policy.js';

export const LANDING_VERSION = 1;
export const THEME_FORMAT = 'zk-voting-theme';
export const HISTORY_MAX = 20;
export const MAX_SECTIONS = 60;

/** The parts of today's built-in home, as movable / removable sections. */
export const BUILTIN_SECTION_TYPES = Object.freeze([
  'intro',
  'cta_row',
  'demo_note',
  'open_count',
  'cms_home',
  'how_it_works',
  'calendar',
  'footer_hint',
]);

/** Content sections an operator adds. */
export const CONTENT_SECTION_TYPES = Object.freeze([
  'hero',
  'rich_text',
  'image',
  'features',
  'cta',
  'faq',
  'elections',
  'stats',
  'html',
  'spacer',
  'divider',
  'plugin',
]);

export const SECTION_TYPES = Object.freeze([...BUILTIN_SECTION_TYPES, ...CONTENT_SECTION_TYPES]);

/** Same list as SUPPORTED_LOCALES in public/i18n.js (test/landing-builder.test.mjs keeps them equal). */
export const LANDING_LANGS = Object.freeze(['en', 'es', 'zh', 'fil', 'vi', 'ar', 'fr', 'ko', 'pt', 'hi']);
export const ELECTION_FILTERS = Object.freeze(['open', 'upcoming', 'finished', 'all']);
export const STAT_KEYS = Object.freeze(['open_elections', 'upcoming_elections', 'finished_elections', 'total_elections']);
export const BUTTON_STYLES = Object.freeze(['primary', 'secondary']);

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const ANCHOR_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const CLASS_RE = /^[A-Za-z_-][A-Za-z0-9_-]{0,47}( [A-Za-z_-][A-Za-z0-9_-]{0,47}){0,5}$/;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

const bad = (message, field) => new HttpError(400, message, { code: 'LANDING_INVALID', field });

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function str(value, max, field, { required = false, multiline = false } = {}) {
  if (value != null && typeof value !== 'string' && typeof value !== 'number') throw bad(`${field} must be text`, field);
  let s = String(value ?? '');
  // eslint-disable-next-line no-control-regex
  s = multiline ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') : s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  s = s.trim();
  if (s.length > max) throw bad(`${field} is too long (at most ${max} characters)`, field);
  if (required && !s) throw bad(`${field} is required`, field);
  return s;
}

function url(value, field, { link = false, required = false } = {}) {
  const s = String(value ?? '').trim();
  if (!s) {
    if (required) throw bad(`${field} is required`, field);
    return '';
  }
  const ok = safeUrl(s, { link });
  if (!ok) throw bad(`${field} must be a path on this site (like /faq) or an https URL`, field);
  return ok;
}

function color(value, field) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (!COLOR_RE.test(s)) throw bad(`${field} must be a hex color like #1a2b3c`, field);
  return s.toLowerCase();
}

function oneOf(value, list, fallback, field) {
  if (value == null || value === '') return fallback;
  if (!list.includes(value)) throw bad(`${field} must be one of ${list.join(', ')}`, field);
  return value;
}

function int(value, min, max, fallback, field) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${field} must be a whole number from ${min} to ${max}`, field);
  return n;
}

function list(value, max, field, { min = 0 } = {}) {
  if (value == null) value = [];
  if (!Array.isArray(value)) throw bad(`${field} must be a list`, field);
  if (value.length > max) throw bad(`${field} has more than ${max} entries`, field);
  if (value.length < min) throw bad(`${field} needs at least ${min} entries`, field);
  return value;
}

/** An image needs alt text unless the operator marks it decorative (WCAG 1.1.1). */
function image(props, prefix, field, { required = false } = {}) {
  const src = url(props[`${prefix}Url`] ?? (prefix === 'image' ? props.url : undefined), `${field} address`, { required });
  if (!src) return {};
  const decorative = props[`${prefix}Decorative`] === true || (prefix === 'image' && props.decorative === true);
  const alt = str(props[`${prefix}Alt`] ?? (prefix === 'image' ? props.alt : undefined), 300, `${field} alt text`);
  if (!alt && !decorative) {
    throw bad(`${field} needs alt text (describe the picture), or mark it decorative`, `${field} alt text`);
  }
  return { src, alt: decorative ? '' : alt, decorative };
}

function buttons(value, field) {
  return list(value, 3, field).map((b, i) => {
    if (!isObject(b)) throw bad(`${field} ${i + 1} must be an object`, field);
    return {
      label: str(b.label, 60, `${field} ${i + 1} label`, { required: true }),
      href: url(b.href, `${field} ${i + 1} link`, { link: true, required: true }),
      style: oneOf(b.style, BUTTON_STYLES, i === 0 ? 'primary' : 'secondary', `${field} ${i + 1} style`),
    };
  });
}

/** Per-type props. Unknown props are dropped; known ones are checked. */
function sectionProps(type, raw) {
  const p = isObject(raw) ? raw : {};
  switch (type) {
    case 'intro':
      return {
        kicker: str(p.kicker, 80, 'intro kicker'),
        heading: str(p.heading, 160, 'intro heading'),
        lede: str(p.lede, 400, 'intro lede'),
      };
    case 'how_it_works':
      return { heading: str(p.heading, 120, 'how it works heading') };
    case 'calendar':
      return { heading: str(p.heading, 120, 'calendar heading'), text: str(p.text, 400, 'calendar text') };
    case 'cta_row':
    case 'demo_note':
    case 'open_count':
    case 'cms_home':
    case 'footer_hint':
    case 'divider':
      return {};
    case 'hero': {
      const img = image(p, 'image', 'hero image');
      return {
        heading: str(p.heading, 160, 'hero heading', { required: true }),
        subheading: str(p.subheading, 400, 'hero subheading', { multiline: true }),
        imageUrl: img.src || '',
        imageAlt: img.alt || '',
        imageDecorative: Boolean(img.decorative),
        background: color(p.background, 'hero background color'),
        backgroundImage: url(p.backgroundImage, 'hero background image'),
        textColor: color(p.textColor, 'hero text color'),
        align: oneOf(p.align, ['left', 'center'], 'left', 'hero alignment'),
        buttons: buttons(p.buttons, 'hero button'),
      };
    }
    case 'rich_text':
      return { markdown: str(p.markdown, 20000, 'text', { required: true, multiline: true }) };
    case 'image': {
      const img = image(p, 'image', 'image', { required: true });
      return {
        url: img.src,
        alt: img.alt,
        decorative: Boolean(img.decorative),
        caption: str(p.caption, 300, 'image caption'),
        href: url(p.href, 'image link', { link: true }),
      };
    }
    case 'features': {
      const items = list(p.items, 6, 'feature cards', { min: 2 }).map((it, i) => {
        if (!isObject(it)) throw bad(`feature card ${i + 1} must be an object`, 'feature cards');
        const img = image(it, 'image', `feature card ${i + 1} image`);
        const icon = str(it.icon, 8, `feature card ${i + 1} emoji`);
        return {
          icon,
          imageUrl: img.src || '',
          imageAlt: img.alt || '',
          imageDecorative: Boolean(img.decorative),
          title: str(it.title, 100, `feature card ${i + 1} title`, { required: true }),
          text: str(it.text, 600, `feature card ${i + 1} text`, { multiline: true }),
          href: url(it.href, `feature card ${i + 1} link`, { link: true }),
        };
      });
      return {
        heading: str(p.heading, 120, 'features heading'),
        columns: Number(oneOf(p.columns == null ? null : Number(p.columns), [2, 3, 4], 3, 'features columns')),
        items,
      };
    }
    case 'cta':
      return {
        heading: str(p.heading, 120, 'call to action heading'),
        text: str(p.text, 600, 'call to action text', { multiline: true }),
        label: str(p.label, 60, 'button label', { required: true }),
        href: url(p.href, 'button link', { link: true, required: true }),
        style: oneOf(p.style, BUTTON_STYLES, 'primary', 'button style'),
      };
    case 'faq':
      return {
        heading: str(p.heading, 120, 'FAQ heading'),
        items: list(p.items, 40, 'FAQ entries', { min: 1 }).map((it, i) => {
          if (!isObject(it)) throw bad(`FAQ entry ${i + 1} must be an object`, 'FAQ entries');
          return {
            q: str(it.q ?? it.question, 400, `FAQ entry ${i + 1} question`, { required: true }),
            a: str(it.a ?? it.answer, 4000, `FAQ entry ${i + 1} answer`, { required: true, multiline: true }),
          };
        }),
      };
    case 'elections':
      return {
        heading: str(p.heading, 120, 'elections heading'),
        filter: oneOf(p.filter, ELECTION_FILTERS, 'open', 'elections filter'),
        limit: int(p.limit, 1, 50, 6, 'elections limit'),
      };
    case 'stats': {
      const items = list(p.items == null ? STAT_KEYS.slice(0, 3) : p.items, STAT_KEYS.length, 'stats', { min: 1 });
      for (const k of items) if (!STAT_KEYS.includes(k)) throw bad(`stats must be from ${STAT_KEYS.join(', ')}`, 'stats');
      return { heading: str(p.heading, 120, 'stats heading'), items: [...new Set(items)] };
    }
    case 'html':
      return { html: sanitizeCustomHtml(str(p.html, CUSTOM_HTML_MAX, 'HTML', { multiline: true }), 'HTML') };
    case 'spacer':
      return { size: oneOf(p.size, ['small', 'medium', 'large'], 'medium', 'spacer size') };
    case 'plugin': {
      const plugin = String(p.plugin ?? '').trim();
      const slot = String(p.slot ?? '').trim();
      if (!PLUGIN_ID_RE.test(plugin)) throw bad('plugin must be a plugin name', 'plugin');
      if (!PLUGIN_ID_RE.test(slot)) throw bad('plugin slot must be a slot name', 'plugin slot');
      return { plugin, slot };
    }
    default:
      throw bad('unknown section type', 'type');
  }
}

/**
 * Validate one section. `index` names it in error messages.
 * @param {unknown} input
 * @param {number} index
 */
export function validateSection(input, index = 0) {
  if (!isObject(input)) throw bad(`section ${index + 1} must be an object`, 'sections');
  const type = String(input.type || '');
  if (!SECTION_TYPES.includes(type)) throw bad(`section ${index + 1}: unknown type ${type.slice(0, 30)}`, 'type');
  const id = String(input.id ?? '').trim();
  if (!ID_RE.test(id)) throw bad(`section ${index + 1}: id must be lowercase letters, digits, - or _`, 'id');
  const audience = String(input.audience || 'all');
  if (!AUDIENCES.includes(audience)) throw bad(`section ${index + 1}: audience must be one of ${AUDIENCES.join(', ')}`, 'audience');
  const langs = list(input.langs, LANDING_LANGS.length, 'languages').map((l) => String(l));
  for (const l of langs) if (!LANDING_LANGS.includes(l)) throw bad(`section ${index + 1}: unknown language ${l.slice(0, 10)}`, 'langs');
  const cssClass = String(input.cssClass ?? '').trim().replace(/\s+/g, ' ');
  if (cssClass && !CLASS_RE.test(cssClass)) throw bad(`section ${index + 1}: CSS class must be letters, digits, - or _`, 'cssClass');
  const anchor = String(input.anchor ?? '').trim();
  if (anchor && (!ANCHOR_RE.test(anchor) || RESERVED_IDS.includes(anchor))) {
    throw bad(`section ${index + 1}: anchor must be lowercase letters, digits, - or _ and not a name the page already uses`, 'anchor');
  }
  let props;
  try {
    props = sectionProps(type, input.props);
  } catch (err) {
    if (err instanceof HttpError) err.message = `section ${index + 1} (${type}): ${err.message}`;
    throw err;
  }
  return {
    id,
    type,
    visible: input.visible !== false,
    audience,
    langs: [...new Set(langs)],
    cssClass,
    anchor,
    props,
  };
}

/** Validate a landing document `{ version, sections }`. */
export function validateLanding(input) {
  if (!isObject(input)) throw bad('landing must be an object with a sections list', 'landing');
  const sections = list(input.sections, MAX_SECTIONS, 'sections').map((s, i) => validateSection(s, i));
  const ids = new Set();
  const anchors = new Set();
  for (const s of sections) {
    if (ids.has(s.id)) throw bad(`two sections share the id ${s.id}`, 'id');
    ids.add(s.id);
    if (s.anchor) {
      if (anchors.has(s.anchor)) throw bad(`two sections share the anchor ${s.anchor}`, 'anchor');
      anchors.add(s.anchor);
    }
  }
  return { version: LANDING_VERSION, sections };
}

/**
 * THE validation path for a theme: the editor, the API, imports and fork files.
 * A missing landing part means the built-in sections; missing CSS / HTML means none.
 * @param {unknown} input `{ landing, css, headerHtml, footerHtml }`
 */
export function validateTheme(input) {
  if (!isObject(input)) throw bad('theme must be an object', 'theme');
  return {
    landing: validateLanding(input.landing ?? { sections: defaultSections() }),
    css: validateCustomCss(input.css ?? ''),
    headerHtml: sanitizeCustomHtml(input.headerHtml ?? '', 'header HTML'),
    footerHtml: sanitizeCustomHtml(input.footerHtml ?? '', 'footer HTML'),
  };
}

/**
 * A theme that was valid when it was stored, read by this version (an update, a rollback, or a
 * database edited by hand). What still fits is used; one part that does not never takes the rest
 * of the page down with it. `problems` says what was left out.
 */
export function repairTheme(input) {
  const problems = [];
  const part = (name, read, fallback) => {
    try {
      return read();
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
      return fallback;
    }
  };
  const stored = isObject(input) ? input : {};
  const kept = [];
  const listed = isObject(stored.landing) && Array.isArray(stored.landing.sections) ? stored.landing.sections : defaultSections();
  listed.slice(0, MAX_SECTIONS).forEach((section, i) => {
    const ok = part('home page', () => validateSection(section, i), null);
    // A second section with the same id or anchor would not validate as a whole.
    if (ok && part('home page', () => validateLanding({ sections: [...kept, ok] }), null)) kept.push(ok);
  });
  const css = part('custom CSS', () => repairCustomCss(stored.css ?? ''), { css: '', removed: [] });
  for (const why of new Set(css.removed)) problems.push(`custom CSS: ${why}`);
  return {
    theme: {
      landing: { version: LANDING_VERSION, sections: kept },
      css: css.css,
      headerHtml: part('header HTML', () => sanitizeCustomHtml(stored.headerHtml ?? '', 'header HTML'), ''),
      footerHtml: part('footer HTML', () => sanitizeCustomHtml(stored.footerHtml ?? '', 'footer HTML'), ''),
    },
    problems,
  };
}

/** Today's home page, section by section, in today's order. */
export function defaultSections() {
  const base = (id, type, props = {}) => ({ id, type, visible: true, audience: 'all', langs: [], cssClass: '', anchor: '', props });
  return [
    base('intro', 'intro', { kicker: '', heading: '', lede: '' }),
    base('cta-row', 'cta_row'),
    base('demo-note', 'demo_note'),
    base('open-count', 'open_count'),
    base('cms-home', 'cms_home'),
    base('how-it-works', 'how_it_works', { heading: '' }),
    base('calendar', 'calendar', { heading: '', text: '' }),
    base('footer-hint', 'footer_hint'),
  ];
}

export function defaultLanding() {
  return { version: LANDING_VERSION, sections: defaultSections() };
}

export function builtinTheme() {
  return { landing: defaultLanding(), css: '', headerHtml: '', footerHtml: '' };
}

/** Accessibility and readability warnings (shown in the editor; they never block a save). */
export function themeWarnings(theme) {
  const warnings = [];
  const shown = (theme?.landing?.sections || []).filter((s) => s.visible);
  if (!shown.some((s) => s.type === 'intro' || s.type === 'hero')) {
    warnings.push({ code: 'NO_MAIN_HEADING', message: 'No intro or hero section is shown, so the page uses the site name as a hidden main heading.' });
  }
  for (const s of shown) {
    if (s.type === 'hero' && s.props.background && s.props.textColor) {
      const ratio = contrastRatio(s.props.textColor, s.props.background);
      if (ratio != null && ratio < 4.5) {
        warnings.push({
          code: 'LOW_CONTRAST',
          section: s.id,
          message: `Hero "${s.props.heading}": text on background contrast is ${ratio.toFixed(2)}:1, below the 4.5:1 that WCAG AA asks for.`,
        });
      }
    }
  }
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(theme?.css || '')) {
    warnings.push({
      code: 'CSS_HIDES',
      message: 'The custom CSS hides elements. Check that no ballot option, notice or receipt is hidden: you are responsible for what voters see.',
    });
  }
  return warnings;
}

/** Strip sections the viewer's audience may not see (server side, before the page gets them). */
export function sectionsForViewer(sections, viewer) {
  const allowed = new Set(['all', viewer ? 'signed_in' : 'signed_out']);
  if (viewer?.officer) allowed.add('officer');
  if (viewer?.admin) allowed.add('admin');
  return (sections || []).filter((s) => s.visible && allowed.has(s.audience));
}

/** Accept a theme export file (`format: zk-voting-theme`) or a bare theme object. */
export function themeFromFile(input) {
  if (!isObject(input)) throw bad('theme file must be a JSON object', 'theme');
  if (input.format != null && input.format !== THEME_FORMAT) throw bad(`theme file format must be ${THEME_FORMAT}`, 'format');
  const theme = input.format === THEME_FORMAT ? input.theme : input;
  return validateTheme(theme);
}

export function exportTheme(theme, { name = '', exportedAt = new Date().toISOString() } = {}) {
  return {
    format: THEME_FORMAT,
    formatVersion: 1,
    name: String(name || '').slice(0, 120),
    exportedAt,
    theme,
  };
}

export function cssVersion(css) {
  return createHash('sha256').update(String(css || '')).digest('hex').slice(0, 16);
}

function readText(file) {
  if (!file) return null;
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return null;
    throw err;
  }
}

/**
 * The fork's committed defaults. Each file is checked with the same rules as
 * the editor; a bad file is logged and that part falls back to the built-in
 * page. The node never fails to start because of one of these files.
 */
export function loadForkDefaults(config, log = (msg) => console.error(msg)) {
  const theme = builtinTheme();
  const sources = { landing: 'builtin', css: 'builtin', headerHtml: 'builtin', footerHtml: 'builtin' };
  const errors = [];
  const parts = [
    ['landing', config.landingFile, (raw) => {
      const json = JSON.parse(raw);
      return json?.format === THEME_FORMAT ? validateLanding(json.theme?.landing) : validateLanding(json);
    }],
    ['css', config.customCssFile, (raw) => {
      const { css, removed } = repairCustomCss(raw);
      for (const why of new Set(removed)) {
        errors.push({ part: 'css', file: config.customCssFile, error: `custom CSS ${why}` });
        log(`[landing] ${config.customCssFile}: custom CSS ${why}. That part is left out.`);
      }
      return css;
    }],
    ['headerHtml', config.customHeaderFile, (raw) => sanitizeCustomHtml(raw, 'header HTML')],
    ['footerHtml', config.customFooterFile, (raw) => sanitizeCustomHtml(raw, 'footer HTML')],
  ];
  for (const [part, file, parse] of parts) {
    let raw;
    try {
      raw = readText(file);
    } catch (err) {
      errors.push({ part, file, error: String(err.message || err) });
      log(`[landing] cannot read ${file}: ${err.message}; using the built-in ${part}`);
      continue;
    }
    if (raw == null) continue;
    try {
      theme[part] = parse(raw);
      sources[part] = 'file';
    } catch (err) {
      errors.push({ part, file, error: String(err.message || err) });
      log(`[landing] ignoring invalid ${file}: ${err.message}. Fix the file and restart; until then the built-in ${part} is used.`);
    }
  }
  return { theme, sources, errors };
}

function emptyState() {
  return { revision: 0, draft: null, draftUpdatedAt: null, draftBy: null, published: null, publishedAt: null, publishedBy: null, publishedVersion: 0, history: [] };
}

function nextSectionId(sections, type) {
  const stem = type.replace(/_/g, '-');
  const ids = new Set(sections.map((s) => s.id));
  for (let n = 1; n < 1000; n += 1) {
    const id = `${stem}-${n}`;
    if (!ids.has(id)) return id;
  }
  throw bad('too many sections', 'sections');
}

/**
 * Landing service over store.data.landing (JSON file or Postgres: the store
 * persists every top-level key, and backups dump it with the rest).
 */
export function createLandingService({ store, config, log }) {
  const fork = loadForkDefaults(config, log);

  function state() {
    const cur = store.data.landing;
    if (!isObject(cur)) store.data.landing = emptyState();
    else store.data.landing = { ...emptyState(), ...cur, history: Array.isArray(cur.history) ? cur.history : [] };
    return store.data.landing;
  }

  // Checked once per stored theme: every write stores a new object.
  const readThemes = new WeakMap();
  function read(theme) {
    if (!isObject(theme)) return null;
    if (!readThemes.has(theme)) {
      const result = repairTheme(theme);
      for (const problem of result.problems) console.warn(`[landing] left out of the stored theme: ${problem}`);
      readThemes.set(theme, result);
    }
    return readThemes.get(theme);
  }

  const published = () => structuredClone(read(state().published)?.theme || fork.theme);
  const draft = () => structuredClone(read(state().draft)?.theme || published());

  function checkRevision(baseRevision) {
    if (baseRevision == null || baseRevision === '') return;
    const want = Number(String(baseRevision).replace(/^W\//, '').replace(/"/g, ''));
    const cur = state().revision;
    if (!Number.isInteger(want) || want !== cur) {
      throw new HttpError(409, 'the landing page changed since you loaded it; reload and apply your change again', {
        code: 'REVISION_CONFLICT',
        revision: cur,
      });
    }
  }

  async function commit(mutator) {
    const s = state();
    mutator(s);
    s.revision += 1;
    await store.persist();
    return s;
  }

  async function setDraft(theme, actor, baseRevision) {
    checkRevision(baseRevision);
    const valid = validateTheme(theme);
    await commit((s) => {
      s.draft = valid;
      s.draftUpdatedAt = new Date().toISOString();
      s.draftBy = actor || null;
    });
    return valid;
  }

  async function editSections(fn, actor, baseRevision) {
    checkRevision(baseRevision);
    const cur = draft();
    const sections = structuredClone(cur.landing.sections);
    const result = fn(sections);
    const next = await setDraft({ ...cur, landing: { version: LANDING_VERSION, sections } }, actor, null);
    return { draft: next, result };
  }

  function findIndex(sections, id) {
    const i = sections.findIndex((s) => s.id === id);
    if (i === -1) throw new HttpError(404, 'no section with that id in the draft', { code: 'SECTION_NOT_FOUND' });
    return i;
  }

  return {
    fork: () => ({ theme: structuredClone(fork.theme), sources: { ...fork.sources }, errors: fork.errors.slice() }),
    published,
    draft,
    hasDraft: () => Boolean(state().draft),
    revision: () => state().revision,
    meta() {
      const s = state();
      return {
        revision: s.revision,
        hasDraft: Boolean(s.draft),
        draftUpdatedAt: s.draftUpdatedAt,
        draftBy: s.draftBy,
        publishedVersion: s.publishedVersion,
        publishedAt: s.publishedAt,
        publishedBy: s.publishedBy,
        source: s.published ? 'published' : Object.values(fork.sources).includes('file') ? 'fork-files' : 'builtin',
        forkSources: { ...fork.sources },
        forkErrors: fork.errors.slice(),
        // What this version left out of the live theme and the draft.
        publishedProblems: read(s.published)?.problems || [],
        draftProblems: read(s.draft)?.problems || [],
      };
    },
    checkRevision,
    /** Replace the draft. Parts the input omits keep their current draft value. */
    async saveDraft(input, { actor, baseRevision } = {}) {
      if (!isObject(input)) throw bad('theme must be an object', 'theme');
      const cur = draft();
      const merged = {
        landing: input.landing !== undefined ? input.landing : cur.landing,
        css: input.css !== undefined ? input.css : cur.css,
        headerHtml: input.headerHtml !== undefined ? input.headerHtml : cur.headerHtml,
        footerHtml: input.footerHtml !== undefined ? input.footerHtml : cur.footerHtml,
      };
      return setDraft(merged, actor, baseRevision);
    },
    addSection(section, { position, actor, baseRevision } = {}) {
      return editSections((sections) => {
        if (!isObject(section)) throw bad('section must be an object', 'section');
        const s = { ...section };
        if (!s.id || sections.some((x) => x.id === s.id)) s.id = nextSectionId(sections, String(s.type || 'section'));
        const at = position == null ? sections.length : Math.max(0, Math.min(sections.length, Number(position) || 0));
        sections.splice(at, 0, s);
        return s.id;
      }, actor, baseRevision);
    },
    updateSection(id, patch, { actor, baseRevision } = {}) {
      return editSections((sections) => {
        const i = findIndex(sections, id);
        if (!isObject(patch)) throw bad('patch must be an object', 'section');
        if (patch.type != null && patch.type !== sections[i].type) throw bad('a section cannot change type; add a new one', 'type');
        const next = { ...sections[i] };
        for (const k of ['visible', 'audience', 'langs', 'cssClass', 'anchor']) if (patch[k] !== undefined) next[k] = patch[k];
        if (patch.props !== undefined) next.props = { ...(sections[i].props || {}), ...(isObject(patch.props) ? patch.props : {}) };
        sections[i] = next;
        return id;
      }, actor, baseRevision);
    },
    moveSection(id, { direction, to } = {}, { actor, baseRevision } = {}) {
      return editSections((sections) => {
        const i = findIndex(sections, id);
        let j;
        if (to != null) j = Number(to);
        else if (direction === 'up') j = i - 1;
        else if (direction === 'down') j = i + 1;
        else throw bad('move needs direction "up" or "down", or a "to" position', 'direction');
        if (!Number.isInteger(j)) throw bad('"to" must be a whole number', 'to');
        j = Math.max(0, Math.min(sections.length - 1, j));
        const [s] = sections.splice(i, 1);
        sections.splice(j, 0, s);
        return j;
      }, actor, baseRevision);
    },
    duplicateSection(id, { actor, baseRevision } = {}) {
      return editSections((sections) => {
        const i = findIndex(sections, id);
        const copy = structuredClone(sections[i]);
        copy.id = nextSectionId(sections, copy.type);
        copy.anchor = '';
        sections.splice(i + 1, 0, copy);
        return copy.id;
      }, actor, baseRevision);
    },
    deleteSection(id, { actor, baseRevision } = {}) {
      return editSections((sections) => {
        const i = findIndex(sections, id);
        sections.splice(i, 1);
        return id;
      }, actor, baseRevision);
    },
    async publish({ actor, keyId = null, baseRevision } = {}) {
      checkRevision(baseRevision);
      const theme = draft();
      const s = await commit((st) => {
        st.publishedVersion = Number(st.publishedVersion || 0) + 1;
        st.published = theme;
        st.publishedAt = new Date().toISOString();
        st.publishedBy = actor || null;
        st.draft = null;
        st.draftUpdatedAt = null;
        st.draftBy = null;
        st.history = [
          { version: st.publishedVersion, publishedAt: st.publishedAt, by: actor || null, keyId, theme },
          ...st.history,
        ].slice(0, HISTORY_MAX);
      });
      return { version: s.publishedVersion, theme };
    },
    async discardDraft({ baseRevision } = {}) {
      checkRevision(baseRevision);
      await commit((s) => {
        s.draft = null;
        s.draftUpdatedAt = null;
        s.draftBy = null;
      });
    },
    /** Back to the fork's files (or the built-in page): drops the draft and the published theme. History stays. */
    async reset({ baseRevision } = {}) {
      checkRevision(baseRevision);
      await commit((s) => {
        s.draft = null;
        s.draftUpdatedAt = null;
        s.draftBy = null;
        s.published = null;
        s.publishedAt = null;
        s.publishedBy = null;
      });
    },
    history() {
      return state().history.map((h) => ({
        version: h.version,
        publishedAt: h.publishedAt,
        by: h.by,
        keyId: h.keyId || null,
        sections: h.theme?.landing?.sections?.length || 0,
        cssBytes: (h.theme?.css || '').length,
      }));
    },
    historyEntry(version) {
      const h = state().history.find((x) => String(x.version) === String(version));
      if (!h) throw new HttpError(404, 'no published version with that number in the history', { code: 'VERSION_NOT_FOUND' });
      return h;
    },
    /** Copy a published version into the draft (publish it to make it live). */
    async restore(version, { actor, baseRevision } = {}) {
      const h = this.historyEntry(version);
      return setDraft(repairTheme(h.theme).theme, actor, baseRevision);
    },
    async importTheme(file, { actor, baseRevision } = {}) {
      checkRevision(baseRevision);
      const theme = themeFromFile(file);
      return setDraft(theme, actor, null);
    },
    cssVersion: () => cssVersion((read(state().published)?.theme || fork.theme).css),
  };
}
