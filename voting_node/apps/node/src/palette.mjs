// NOT FOR PROFIT — civic public good, not a commercial product.
// A complete, readable palette from the few colours an operator picks in Appearance.
//
// The pages use about fifty colour variables and Appearance sets nine. The others were chosen
// for the stock dark theme, so picking a light background left white text on white option
// labels and PIN keys. Everything not picked is worked out here from what was: surfaces as
// steps between background and text, text colours moved until they reach WCAG AA (4.5:1).
// What the operator picked is never changed, only warned about (themeWarnings in layout.mjs).

const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const INK = [22, 24, 29];
const AA = 4.5;

/** The stock surfaces (styles.css, voter-theme.css), for when only the brand colour is picked. */
const STOCK = { canvas: [8, 20, 33], card: [20, 21, 41], fg: [250, 250, 250], project: [91, 59, 253] };

/** `#rgb`, `#rrggbb` (alpha ignored) or `rgb()` as [r, g, b]; null for anything else. */
export function parseColor(value) {
  const s = String(value ?? '').trim();
  let h = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s)?.[1];
  if (h) {
    if (h.length < 6) h = [...h].map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\b/i.exec(s);
  return rgb ? rgb.slice(1, 4).map((n) => Math.min(255, Number(n))) : null;
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two [r, g, b] colours. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** White where it reads well enough, else near-black or black. One of them always reaches AA. */
const textOn = (bg) => [WHITE, INK, BLACK].find((c) => contrast(c, bg) >= AA);

/**
 * `color`, moved toward black or white only as far as it needs to read on every background, and
 * on the `tints` too where some colour can.
 */
function readable(color, backgrounds, tints = []) {
  if (tints.length) {
    const c = readable(color, [...backgrounds, ...tints]);
    return [...backgrounds, ...tints].every((bg) => contrast(c, bg) >= AA) ? c : readable(color, backgrounds);
  }
  const worst = (c) => Math.min(...backgrounds.map((bg) => contrast(c, bg)));
  for (let t = 0; t <= 1; t += 0.04) {
    for (const end of [WHITE, BLACK]) {
      const c = mix(color, end, t);
      if (worst(c) >= AA) return c;
    }
  }
  // Two picked surfaces no single colour reads on: the better end, and a warning in the editor.
  return worst(WHITE) > worst(BLACK) ? WHITE : BLACK;
}

/**
 * Every colour that follows from the picked tokens, as [r, g, b], and whether the result is a
 * light theme. Null when no colour was picked.
 * @param {Record<string, string>} tokens Appearance tokens (src/layout.mjs THEME_TOKENS)
 */
export function completePalette(tokens) {
  const picked = {};
  for (const [name, value] of Object.entries(tokens || {})) {
    const rgb = parseColor(value);
    if (rgb) picked[name] = rgb;
  }
  if (!Object.keys(picked).length) return null;

  const base = picked.card || picked.canvas || (picked.fg ? (textOn(picked.fg) === WHITE ? WHITE : STOCK.card) : STOCK.card);
  const light = textOn(base) !== WHITE;
  const card = picked.card || (picked.canvas ? mix(picked.canvas, WHITE, light ? 0.6 : 0.05) : base);
  const canvas = picked.canvas || (picked.card || picked.fg ? mix(card, BLACK, light ? 0.03 : 0.3) : STOCK.canvas);
  const surfaces = [card, canvas];
  const fg = picked.fg || readable(light ? INK : STOCK.fg, surfaces);
  const project = picked.project || STOCK.project;
  // Text also sits on strips and pills tinted with the brand colour.
  const tints = [canvas, card].flatMap((bg) => [mix(bg, project, 0.12), mix(bg, project, 0.24)]);
  const projectText = picked['project-text'] || readable(project, surfaces, tints);
  const out = {
    canvas,
    card,
    fg,
    project,
    'project-text': projectText,
    'on-primary': textOn(project),
    org: picked.org || projectText,
    focus: picked.focus || projectText,
  };

  // Surfaces, lines and status colours only change when the background or the text did.
  if (picked.canvas || picked.card || picked.fg) {
    const on = (rgb) => readable(rgb, surfaces);
    Object.assign(out, {
      muted: picked.muted || readable(mix(fg, card, 0.35), surfaces, tints),
      border: picked.border || mix(card, fg, 0.14),
      'border-strong': mix(card, fg, 0.35),
      input: mix(card, fg, 0.45),
      'card-hover': mix(card, fg, 0.04),
      soft: mix(card, fg, 0.07),
      'soft-hover': mix(card, fg, 0.12),
      sunken: mix(canvas, fg, 0.04),
      sidebar: mix(canvas, fg, 0.05),
      'sidebar-accent': mix(canvas, fg, 0.1),
      magenta: on([233, 91, 233]),
      'brand-accent': on([11, 114, 133]),
    });
    const status = { ok: [52, 211, 105], warn: [237, 173, 60], danger: [248, 113, 133], info: [92, 184, 235] };
    for (const [name, rgb] of Object.entries(status)) {
      // A tinted panel, unless the tint is what makes the text on it hard to read.
      const panel = (t) => {
        const bg = mix(card, rgb, t);
        const text = readable(rgb, [...surfaces, bg]);
        return { bg, text, ok: contrast(text, bg) >= AA && surfaces.every((s) => contrast(text, s) >= AA) };
      };
      const best = [0.14, 0.06, 0].map(panel).find((p) => p.ok) || panel(0);
      out[name] = best.text;
      out[`${name}-bg`] = best.bg;
    }
    Object.assign(out, {
      sent: out.info,
      'sent-bg': out['info-bg'],
      'accent-yellow': projectText,
      'accent-orange': out.warn,
      'accent-green': out.ok,
      'accent-purple': out.magenta,
      'accent-red': out.danger,
      'accent-lime': out.info,
    });
  }
  return { colors: out, light, picked: new Set(Object.keys(picked)) };
}

/** The variables to add to the picked ones: `[name, "#rrggbb"]`. */
export function derivedTokens(tokens) {
  const palette = completePalette(tokens);
  if (!palette) return { light: null, entries: [] };
  const surfaces = ['canvas', 'card', 'fg'].some((k) => palette.picked.has(k));
  const entries = Object.entries(palette.colors)
    .filter(([name]) => !palette.picked.has(name))
    // Without a new background the stock surfaces stay as they are on each kind of page.
    .filter(([name]) => surfaces || (palette.picked.has('project') && ['project-text', 'on-primary'].includes(name)))
    .map(([name, rgb]) => [name, hex(rgb)]);
  return { light: surfaces ? palette.light : null, entries };
}
