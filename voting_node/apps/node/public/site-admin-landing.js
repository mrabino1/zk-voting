// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin > Landing page and Custom CSS & HTML. CSP-safe (no inline script,
// no innerHTML). This editor uses the same public JSON API a bot uses
// (/api/landing/…, docs/self-hosting/customizing.md): every change is a draft
// until Publish, and every write sends the revision it was based on, so an
// edit made meanwhile by someone else (or a bot) is never overwritten.

import { t } from '/i18n.js';
import { uploadPicture } from '/site-files.js';
import { present } from '/nodes.js';

const API = '/api/landing';

// The nav labels follow the reader's language like the rest of this editor.
if (typeof document !== 'undefined') {
  for (const [viewName, key] of [['landing', 'landing.admin.navLanding'], ['customize', 'landing.admin.navCss']]) {
    const a = document.querySelector(`#sa-nav a[data-view="${viewName}"]`);
    if (a) a.textContent = t(key);
  }
}
let env = null;
let st = null; // { draft, meta, revision, warnings, schema, limits, published, fork }

const DEFAULT_PROPS = {
  hero: { heading: '', buttons: [] },
  rich_text: { markdown: '' },
  image: { url: '', alt: '' },
  features: { columns: 3, items: [{ title: '' }, { title: '' }, { title: '' }] },
  cta: { label: '', href: '' },
  faq: { items: [{ q: '', a: '' }] },
  elections: { filter: 'open', limit: 6 },
  stats: { items: ['open_elections', 'upcoming_elections', 'finished_elections'] },
  html: { html: '' },
  spacer: { size: 'medium' },
  divider: {},
  plugin: { plugin: '', slot: 'landing' },
};

/** Generated form fields per section type. */
const FIELDS = {
  intro: [['kicker', 'text', 80], ['heading', 'text', 160], ['lede', 'textarea', 400]],
  how_it_works: [['heading', 'text', 120]],
  calendar: [['heading', 'text', 120], ['text', 'textarea', 400]],
  hero: [
    ['heading', 'text', 160, true], ['subheading', 'textarea', 400], ['imageUrl', 'url'], ['imageAlt', 'text', 300],
    ['imageDecorative', 'check'], ['background', 'color'], ['textColor', 'color'], ['backgroundImage', 'url'],
    ['align', 'select', ['left', 'center']], ['buttons', 'list', 3, [['label', 'text', 60, true], ['href', 'url', 0, true], ['style', 'select', ['primary', 'secondary']]]],
  ],
  rich_text: [['markdown', 'markdown', 20000, true]],
  image: [['url', 'url', 0, true], ['alt', 'text', 300], ['decorative', 'check'], ['caption', 'text', 300], ['href', 'url']],
  features: [
    ['heading', 'text', 120], ['columns', 'select', [2, 3, 4]],
    ['items', 'list', 6, [['icon', 'text', 8], ['title', 'text', 100, true], ['text', 'textarea', 600], ['href', 'url'], ['imageUrl', 'url'], ['imageAlt', 'text', 300], ['imageDecorative', 'check']]],
  ],
  cta: [['heading', 'text', 120], ['text', 'textarea', 600], ['label', 'text', 60, true], ['href', 'url', 0, true], ['style', 'select', ['primary', 'secondary']]],
  faq: [['heading', 'text', 120], ['items', 'list', 40, [['q', 'text', 400, true], ['a', 'textarea', 4000, true]]]],
  elections: [['heading', 'text', 120], ['filter', 'select', ['open', 'upcoming', 'finished', 'all']], ['limit', 'number', [1, 50]]],
  stats: [['heading', 'text', 120], ['items', 'checks', ['open_elections', 'upcoming_elections', 'finished_elections', 'total_elections']]],
  html: [['html', 'code', 50000]],
  spacer: [['size', 'select', ['small', 'medium', 'large']]],
  plugin: [['plugin', 'plugin'], ['slot', 'text', 64, true]],
};

const typeLabel = (type) => t(`landing.type.${type}`);
const optionLabel = (name, value) =>
  typeof value === 'number' ? String(value) : t(name === 'audience' ? `landing.audience.${value}` : `landing.option.${value}`);
const fieldLabel = (name) => t(`landing.field.${name}`);

function h(...args) {
  return env.h(...args);
}

function apply(res) {
  if (!res) return;
  for (const k of ['draft', 'meta', 'revision', 'warnings', 'schema', 'limits', 'published', 'fork']) {
    if (res[k] !== undefined) st[k] = res[k];
  }
}

/** One write: sends If-Match, refreshes state, explains a conflict in plain words. */
async function write(method, path, body = {}, okMessage = '') {
  try {
    const res = await env.call(method, `${API}${path}`, { ...body, baseRevision: st.revision });
    apply(res);
    if (okMessage) env.say(okMessage);
    return res;
  } catch (err) {
    if (err.status === 409) {
      env.say(t('landing.admin.conflict'), true);
      apply(await env.call('GET', `${API}/draft`));
    } else {
      env.say(err.message, true);
    }
    return null;
  }
}

async function load() {
  st = {};
  apply(await env.call('GET', `${API}/draft`));
}

// ------------------------------------------------------------ shared bar
function statusLine() {
  const m = st.meta || {};
  const parts = [];
  parts.push(m.hasDraft ? t('landing.admin.hasDraft') : t('landing.admin.noDraft'));
  if (m.publishedVersion && m.source === 'published') parts.push(t('landing.admin.liveVersion', { version: m.publishedVersion }));
  else parts.push(t(m.source === 'fork-files' ? 'landing.admin.liveFork' : 'landing.admin.liveBuiltin'));
  return parts.join(' ');
}

function warningsBox() {
  const items = [...(st.warnings || []).map((w) => w.message)];
  for (const e of st.meta?.forkErrors || []) items.push(t('landing.admin.forkError', { file: e.file, error: e.error }));
  if (!items.length) return null;
  return h('div', { class: 'sa-card sa-warn', role: 'note' }, h('h2', { text: t('landing.admin.warnings') }), h('ul', {}, items.map((m) => h('li', { text: m }))));
}

/** `saveFirst` saves what is typed but not saved yet; publishing makes the draft live, not the form. */
function draftBar(rerender, saveFirst = async () => true) {
  const preview = h('a', { class: 'btn btn-secondary', href: '/?landingPreview=1', target: '_blank', rel: 'noopener', text: t('landing.admin.preview') });
  const publish = h('button', {
    type: 'button',
    class: 'btn btn-primary',
    text: t('landing.admin.publish'),
    'data-publish': '',
    disabled: !st.meta?.hasDraft,
    onclick: async () => {
      if (!(await env.confirmDialog(t('landing.admin.publish'), [h('p', { text: t('landing.admin.publishConfirm') })], t('landing.admin.publish')))) return;
      if (!(await saveFirst())) return;
      const res = await write('POST', '/publish', {}, '');
      if (res) env.say(t('landing.admin.published', { version: res.version }));
      rerender();
    },
  });
  const discard = h('button', {
    type: 'button',
    class: 'btn btn-secondary',
    text: t('landing.admin.discard'),
    disabled: !st.meta?.hasDraft,
    onclick: async () => {
      if (!(await env.confirmDialog(t('landing.admin.discard'), [h('p', { text: t('landing.admin.discardConfirm') })], t('landing.admin.discard')))) return;
      await write('POST', '/discard', {}, t('landing.admin.discarded'));
      rerender();
    },
  });
  const reset = h('button', {
    type: 'button',
    class: 'btn btn-secondary',
    text: t('landing.admin.reset'),
    onclick: async () => {
      if (!(await env.confirmDialog(t('landing.admin.reset'), [h('p', { text: t('landing.admin.resetConfirm') })], t('landing.admin.reset')))) return;
      await write('POST', '/reset', {}, t('landing.admin.resetDone'));
      rerender();
    },
  });
  const exportLink = h('a', { class: 'btn btn-secondary', href: `${API}/export?source=draft`, download: 'theme.json', text: t('landing.admin.export') });
  const file = h('input', { type: 'file', id: 'sa-landing-import', accept: 'application/json,.json', hidden: true, 'aria-label': t('landing.admin.import') });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    let json;
    try {
      json = JSON.parse(await f.text());
    } catch {
      env.say(t('landing.admin.importBadJson'), true);
      return;
    }
    if (!(await env.confirmDialog(t('landing.admin.import'), [h('p', { text: t('landing.admin.importConfirm', { name: f.name }) })], t('landing.admin.import')))) return;
    await write('POST', '/import', { file: json }, t('landing.admin.imported'));
    rerender();
  });
  const importLabel = h('button', { type: 'button', class: 'btn btn-secondary', text: t('landing.admin.import'), onclick: () => file.click() });
  return h(
    'section',
    { class: 'sa-card sa-landing-bar', 'aria-labelledby': 'sa-landing-bar-h' },
    h('h2', { id: 'sa-landing-bar-h', text: t('landing.admin.draftTitle') }),
    h('p', { class: 'sa-hint', text: statusLine() }),
    h('div', { class: 'sa-actions' }, preview, publish, discard, reset, exportLink, importLabel, file),
  );
}

async function historyCard(rerender) {
  const { history } = await env.call('GET', `${API}/history`);
  const body = history.length
    ? h(
        'ol',
        { class: 'sa-history' },
        history.map((v) =>
          h(
            'li',
            {},
            h('span', { text: t('landing.admin.historyItem', { version: v.version, when: new Date(v.publishedAt).toLocaleString(), by: v.by || '—' }) }),
            ' ',
            h('button', {
              type: 'button',
              class: 'btn btn-secondary',
              text: t('landing.admin.restore'),
              'aria-label': t('landing.admin.restoreLabel', { version: v.version }),
              onclick: async () => {
                if (!(await env.confirmDialog(t('landing.admin.restore'), [h('p', { text: t('landing.admin.restoreConfirm', { version: v.version }) })], t('landing.admin.restore')))) return;
                await write('POST', `/history/${v.version}/restore`, {}, t('landing.admin.restored', { version: v.version }));
                rerender();
              },
            }),
          ),
        ),
      )
    : h('p', { class: 'sa-hint', text: t('landing.admin.historyEmpty') });
  return h('section', { class: 'sa-card', 'aria-labelledby': 'sa-landing-hist-h' }, h('h2', { id: 'sa-landing-hist-h', text: t('landing.admin.history') }), body);
}

// ------------------------------------------------------------ form fields
let uid = 0;
const nextId = (stem) => `sa-lf-${stem}-${++uid}`;

function contrast(a, b) {
  const lum = (hex) => {
    let x = String(hex || '').replace('#', '');
    if (x.length === 3) x = x.split('').map((c) => c + c).join('');
    if (!/^[0-9a-f]{6}$/i.test(x)) return null;
    const ch = [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const la = lum(a);
  const lb = lum(b);
  if (la == null || lb == null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Build one field; returns { node, read() }. */
/** Address fields that want a picture: one can be uploaded right there. */
const PICTURES = new Set(['imageUrl', 'backgroundImage', 'url']);
function pictureButton(input) {
  const file = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true' });
  file.addEventListener('change', async () => {
    if (!file.files[0]) return;
    say(t('landing.admin.uploading', 'Uploading\u2026'));
    try {
      input.value = (await uploadPicture({ h, call, say }, file.files[0], { max: 2000 })).url;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      say(t('landing.admin.uploaded', 'The picture is uploaded.'));
    } catch (err) {
      say(err.message, true);
    }
    file.value = '';
  });
  return h('span', {}, file, h('button', { type: 'button', class: 'btn btn-secondary', text: t('landing.admin.upload', 'Upload a picture'), onclick: () => file.click() }));
}
/** The browser's own colour picker next to the text field. */
function colourButton(input, label) {
  const pick = h('input', { type: 'color', 'aria-label': label.textContent, value: /^#[0-9a-f]{6}$/i.test(input.value) ? input.value : '#ffffff' });
  pick.addEventListener('input', () => {
    input.value = pick.value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  input.addEventListener('change', () => {
    if (/^#[0-9a-f]{6}$/i.test(input.value)) pick.value = input.value;
  });
  return pick;
}

function field(name, kind, opt, required, value) {
  const id = nextId(name);
  const label = h('label', { for: id, text: `${fieldLabel(name)}${required ? ` (${t('landing.admin.required')})` : ''}` });
  let input;
  if (kind === 'textarea' || kind === 'markdown' || kind === 'code') {
    input = h('textarea', { id, rows: kind === 'textarea' ? '3' : '10', maxlength: opt ? String(opt) : null, class: kind === 'code' ? 'sa-json' : null, spellcheck: kind === 'code' ? 'false' : null });
    input.value = value ?? '';
  } else if (kind === 'check') {
    input = h('input', { type: 'checkbox', id, checked: Boolean(value) });
    return { node: h('div', { class: 'sa-field sa-check' }, input, label), read: () => input.checked };
  } else if (kind === 'select') {
    input = h('select', { id }, opt.map((o) => h('option', { value: String(o), text: optionLabel(name, o), selected: String(o) === String(value ?? opt[0]) })));
    return { node: h('div', { class: 'sa-field' }, label, input), read: () => (typeof opt[0] === 'number' ? Number(input.value) : input.value) };
  } else if (kind === 'number') {
    input = h('input', { type: 'number', id, min: String(opt[0]), max: String(opt[1]), value: String(value ?? '') });
    return { node: h('div', { class: 'sa-field' }, label, input), read: () => (input.value === '' ? null : Number(input.value)) };
  } else if (kind === 'checks') {
    const boxes = opt.map((o) => {
      const cid = nextId(o);
      const cb = h('input', { type: 'checkbox', id: cid, value: o, checked: (value || []).includes(o) });
      return { cb, node: h('div', { class: 'sa-field sa-check' }, cb, h('label', { for: cid, text: t(`landing.stat.${o}`) })) };
    });
    return {
      node: h('fieldset', { class: 'sa-fieldset' }, h('legend', { text: fieldLabel(name) }), boxes.map((b) => b.node)),
      read: () => boxes.filter((b) => b.cb.checked).map((b) => b.cb.value),
    };
  } else if (kind === 'plugin') {
    const plugins = st.schema?.plugins || [];
    input = h('select', { id }, h('option', { value: '', text: plugins.length ? t('landing.admin.pickPlugin') : t('landing.admin.noPlugins') }), plugins.map((p) => h('option', { value: p.name, text: `${p.name} (${p.slots.join(', ')})`, selected: p.name === value })));
    if (value && !plugins.some((p) => p.name === value)) input.append(h('option', { value, text: value, selected: true }));
    return { node: h('div', { class: 'sa-field' }, label, input), read: () => input.value };
  } else {
    input = h('input', {
      type: kind === 'color' ? 'text' : 'text',
      id,
      maxlength: opt && kind === 'text' ? String(opt) : null,
      inputmode: kind === 'url' ? 'url' : null,
      placeholder: kind === 'url' ? '/path or https://…' : kind === 'color' ? '#1a2b3c' : null,
      value: value ?? '',
    });
  }
  const hintKey = { url: 'landing.admin.urlHint', markdown: 'landing.admin.markdownHint', code: 'landing.admin.htmlHint' }[kind];
  const hint = hintKey ? h('p', { class: 'sa-hint', id: `${id}-hint`, text: t(hintKey) }) : null;
  if (hint) input.setAttribute('aria-describedby', `${id}-hint`);
  const picker = kind === 'url' && PICTURES.has(name) ? pictureButton(input) : kind === 'color' ? colourButton(input, label) : null;
  return { node: h('div', { class: 'sa-field' }, label, picker ? h('div', { class: 'sa-row' }, input, picker) : input, hint), read: () => input.value, input };
}

/** A repeatable group (hero buttons, feature cards, FAQ entries). */
function listField(name, max, sub, value) {
  const rows = [];
  const box = h('div', { class: 'sa-list-rows' });
  const add = h('button', { type: 'button', class: 'btn btn-secondary', text: t('landing.admin.addRow') });
  const legend = h('legend', { text: fieldLabel(name) });
  function addRow(v = {}) {
    const fields = sub.map(([n, k, o, req]) => [n, field(n, k, o, req, v[n])]);
    const row = h('fieldset', { class: 'sa-fieldset' }, h('legend', { text: t('landing.admin.rowN', { n: rows.length + 1 }) }), fields.map(([, f]) => f.node));
    const entry = { row, fields };
    const remove = h('button', {
      type: 'button',
      class: 'btn btn-secondary',
      text: t('landing.admin.removeRow'),
      onclick: () => {
        rows.splice(rows.indexOf(entry), 1);
        row.remove();
        add.disabled = rows.length >= max;
      },
    });
    row.append(remove);
    rows.push(entry);
    box.append(row);
    add.disabled = rows.length >= max;
  }
  for (const v of value || []) addRow(v);
  add.addEventListener('click', () => addRow());
  return {
    node: h('fieldset', { class: 'sa-fieldset' }, legend, box, add),
    read: () => rows.map(({ fields }) => Object.fromEntries(fields.map(([n, f]) => [n, f.read()]))),
  };
}

/** The editor for one section (new or existing). Save calls onSave(section). */
function sectionForm(section, onSave, onCancel) {
  const fields = [];
  for (const [name, kind, opt, sub] of FIELDS[section.type] || []) {
    if (kind === 'list') fields.push([name, listField(name, opt, sub, section.props?.[name])]);
    else fields.push([name, field(name, kind, opt, sub === true, section.props?.[name])]);
  }
  const visible = field('visible', 'check', null, false, section.visible !== false);
  const audience = field('audience', 'select', st.schema?.audiences || ['all'], false, section.audience || 'all');
  const langs = (() => {
    const all = st.schema?.langs || [];
    const boxes = all.map((l) => {
      const cid = nextId(`lang-${l}`);
      const cb = h('input', { type: 'checkbox', id: cid, value: l, checked: (section.langs || []).includes(l) });
      return { cb, node: h('span', { class: 'sa-field sa-check sa-inline' }, cb, h('label', { for: cid, text: t(`lang.${{ en: 'english', es: 'spanish', zh: 'chinese', fil: 'tagalog', vi: 'vietnamese', ar: 'arabic', fr: 'french', ko: 'korean', pt: 'portuguese', hi: 'hindi' }[l]}`) })) };
    });
    return {
      node: h('fieldset', { class: 'sa-fieldset' }, h('legend', { text: fieldLabel('langs') }), h('p', { class: 'sa-hint', text: t('landing.admin.langsHint') }), h('div', { class: 'sa-grid' }, boxes.map((b) => b.node))),
      read: () => boxes.filter((b) => b.cb.checked).map((b) => b.cb.value),
    };
  })();
  const cssClass = field('cssClass', 'text', 120, false, section.cssClass);
  const anchor = field('anchor', 'text', 48, false, section.anchor);

  const contrastNote = h('p', { class: 'sa-hint', role: 'status', 'aria-live': 'polite' });
  if (section.type === 'hero') {
    const bg = fields.find(([n]) => n === 'background')?.[1];
    const fg = fields.find(([n]) => n === 'textColor')?.[1];
    const check = () => {
      const ratio = contrast(fg.read(), bg.read());
      contrastNote.textContent = ratio != null && ratio < 4.5 ? t('landing.admin.lowContrast', { ratio: ratio.toFixed(2) }) : '';
      contrastNote.classList.toggle('sa-warn', Boolean(contrastNote.textContent));
    };
    bg.input?.addEventListener('input', check);
    fg.input?.addEventListener('input', check);
    check();
  }
  const form = h(
    'form',
    {
      class: 'sa-card sa-section-form',
      'aria-labelledby': 'sa-section-form-h',
      onsubmit: async (e) => {
        e.preventDefault();
        const props = Object.fromEntries(fields.map(([n, f]) => [n, f.read()]));
        await onSave({
          ...(section.id ? { id: section.id } : {}),
          type: section.type,
          visible: visible.read(),
          audience: audience.read(),
          langs: langs.read(),
          cssClass: cssClass.read(),
          anchor: anchor.read(),
          props,
        });
      },
    },
    h('h2', { id: 'sa-section-form-h', tabindex: '-1', text: section.id ? t('landing.admin.editSection', { type: typeLabel(section.type), id: section.id }) : t('landing.admin.newSection', { type: typeLabel(section.type) }) }),
    h('p', { class: 'sa-hint', text: t(`landing.help.${section.type}`) }),
    fields.map(([, f]) => f.node),
    contrastNote,
    h('details', {}, h('summary', { text: t('landing.admin.advanced') }), visible.node, audience.node, langs.node, cssClass.node, anchor.node),
    h('div', { class: 'sa-actions' }, h('button', { type: 'submit', class: 'btn btn-primary', text: t('landing.admin.saveDraft') }), h('button', { type: 'button', class: 'btn btn-secondary', text: t('landing.admin.cancel'), onclick: onCancel })),
  );
  return form;
}

// ------------------------------------------------------------ landing view
function sectionSummary(s) {
  const p = s.props || {};
  return p.heading || p.label || p.caption || (p.markdown || '').split('\n')[0].replace(/^#+\s*/, '') || p.plugin || '';
}

export async function renderLandingView(context) {
  env = context;
  env.titleEl.textContent = t('landing.admin.title');
  await load();
  const editorHost = h('div', { id: 'sa-section-editor' });

  const rerender = () => paint().catch((err) => env.say(err.message, true));

  function openEditor(section) {
    editorHost.replaceChildren(
      sectionForm(
        section,
        async (next) => {
          const res = section.id
            ? await write('PATCH', `/draft/sections/${encodeURIComponent(section.id)}`, { section: next }, t('landing.admin.savedDraft'))
            : await write('POST', '/draft/sections', { section: next }, t('landing.admin.savedDraft'));
          if (res) {
            editorHost.replaceChildren();
            await paint();
          }
        },
        () => editorHost.replaceChildren(),
      ),
    );
    editorHost.querySelector('h2')?.focus();
  }

  async function paint() {
    const sections = st.draft?.landing?.sections || [];
    const list = h(
      'ol',
      { class: 'sa-section-list' },
      sections.map((s, i) => {
        const name = `${typeLabel(s.type)} · ${s.id}`;
        const op = (label, aria, fn, disabled = false) => h('button', { type: 'button', class: 'btn btn-secondary', text: label, 'aria-label': `${aria}: ${name}`, disabled, onclick: fn });
        return h(
          'li',
          { class: `sa-section-row${s.visible ? '' : ' is-hidden'}` },
          h(
            'div',
            { class: 'sa-section-name' },
            h('strong', { text: typeLabel(s.type) }),
            ' ',
            h('span', { class: 'sa-code', text: s.id }),
            sectionSummary(s) ? h('span', { class: 'sa-hint', text: ` — ${sectionSummary(s).slice(0, 80)}` }) : null,
            h('br'),
            s.visible ? null : h('span', { class: 'sa-pill', text: t('landing.admin.hidden') }),
            s.audience !== 'all' ? h('span', { class: 'sa-pill', text: optionLabel('audience', s.audience) }) : null,
            s.langs?.length ? h('span', { class: 'sa-pill', text: s.langs.join(', ') }) : null,
          ),
          h(
            'div',
            { class: 'sa-actions' },
            op(t('landing.admin.edit'), t('landing.admin.edit'), () => openEditor(s)),
            op(t('landing.admin.moveUp'), t('landing.admin.moveUp'), async () => {
              if (await write('POST', `/draft/sections/${encodeURIComponent(s.id)}/move`, { direction: 'up' }, t('landing.admin.moved'))) await paint();
            }, i === 0),
            op(t('landing.admin.moveDown'), t('landing.admin.moveDown'), async () => {
              if (await write('POST', `/draft/sections/${encodeURIComponent(s.id)}/move`, { direction: 'down' }, t('landing.admin.moved'))) await paint();
            }, i === sections.length - 1),
            op(t('landing.admin.duplicate'), t('landing.admin.duplicate'), async () => {
              if (await write('POST', `/draft/sections/${encodeURIComponent(s.id)}/duplicate`, {}, t('landing.admin.savedDraft'))) await paint();
            }),
            op(s.visible ? t('landing.admin.hide') : t('landing.admin.show'), s.visible ? t('landing.admin.hide') : t('landing.admin.show'), async () => {
              if (await write('PATCH', `/draft/sections/${encodeURIComponent(s.id)}`, { visible: !s.visible }, t('landing.admin.savedDraft'))) await paint();
            }),
            op(t('landing.admin.delete'), t('landing.admin.delete'), async () => {
              if (!(await env.confirmDialog(t('landing.admin.delete'), [h('p', { text: t('landing.admin.deleteConfirm', { name }) })], t('landing.admin.delete')))) return;
              if (await write('DELETE', `/draft/sections/${encodeURIComponent(s.id)}`, undefined, t('landing.admin.deleted'))) await paint();
            }),
          ),
        );
      }),
    );
    const types = [...(st.schema?.contentTypes || []), ...(st.schema?.builtinTypes || [])];
    const picker = h('select', { id: 'sa-add-type' }, types.map((ty) => h('option', { value: ty, text: typeLabel(ty) })));
    const add = h(
      'form',
      {
        class: 'sa-row',
        onsubmit: (e) => {
          e.preventDefault();
          openEditor({ type: picker.value, visible: true, audience: 'all', langs: [], cssClass: '', anchor: '', props: structuredClone(DEFAULT_PROPS[picker.value] || {}) });
        },
      },
      h('div', { class: 'sa-field' }, h('label', { for: 'sa-add-type', text: t('landing.admin.addType') }), picker),
      h('div', { class: 'sa-field' }, h('button', { type: 'submit', class: 'btn btn-primary', text: t('landing.admin.addSection') })),
    );
    env.view.replaceChildren(...present(
      h('p', { class: 'sa-hint', text: t('landing.admin.intro') }),
      draftBar(rerender),
      warningsBox(),
      h(
        'section',
        { class: 'sa-card', 'aria-labelledby': 'sa-sections-h' },
        h('h2', { id: 'sa-sections-h', text: t('landing.admin.sections') }),
        h('p', { class: 'sa-hint', text: t('landing.admin.sectionsHint') }),
        sections.length ? list : h('p', { text: t('landing.admin.empty') }),
        add,
      ),
      editorHost,
      await historyCard(rerender),
    ));
  }
  await paint();
}

// ------------------------------------------------------------ CSS & HTML view
function codeEditor(id, value, rows = 18) {
  const area = h('textarea', { id, rows: String(rows), class: 'sa-json sa-code-area', spellcheck: 'false', wrap: 'off' });
  area.value = value || '';
  const gutter = h('pre', { class: 'sa-gutter', 'aria-hidden': 'true' });
  const sync = () => {
    const n = Math.max(1, area.value.split('\n').length);
    gutter.textContent = Array.from({ length: n }, (_, i) => String(i + 1)).join('\n');
    gutter.scrollTop = area.scrollTop;
  };
  area.addEventListener('input', sync);
  area.addEventListener('scroll', () => {
    gutter.scrollTop = area.scrollTop;
  });
  sync();
  return { area, node: h('div', { class: 'sa-code-wrap' }, gutter, area) };
}

export async function renderCustomizeView(context) {
  env = context;
  env.titleEl.textContent = t('landing.admin.cssTitle');
  await load();
  const rerender = () => paint().catch((err) => env.say(err.message, true));

  async function paint() {
    const d = st.draft || {};
    const css = codeEditor('sa-custom-css', d.css, 20);
    const header = codeEditor('sa-custom-header', d.headerHtml, 8);
    const footer = codeEditor('sa-custom-footer', d.footerHtml, 8);
    const kb = (n) => Math.round(n / 1024);
    const trimmed = (s) => String(s || '').trim();
    const typed = () => ({ css: css.area.value, headerHtml: header.area.value, footerHtml: footer.area.value });
    const unsaved = () => Object.entries(typed()).some(([k, v]) => trimmed(v) !== trimmed(d[k]));
    async function save() {
      const sent = typed();
      const res = await write('PUT', '/draft', sent, t('landing.admin.savedDraft'));
      if (!res) return false;
      // Compare without white space: the sanitizer writes the same HTML a little differently.
      const same = (a, b) => String(a || '').replace(/\s+/g, '') === String(b || '').replace(/\s+/g, '');
      if (!same(res.draft.headerHtml, sent.headerHtml) || !same(res.draft.footerHtml, sent.footerHtml)) env.say(t('landing.admin.htmlCleaned'));
      return true;
    }
    window.onbeforeunload = (e) => {
      if (form.isConnected && unsaved()) e.preventDefault();
    };
    // A stylesheet may not load files (src/cssPolicy.mjs), so an image or font goes in as text.
    const embed = h('input', {
      type: 'file',
      id: 'sa-css-embed',
      accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,.woff2,.woff',
      onchange: () => {
        const file = embed.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const type = /\.woff2?$/i.test(file.name) ? `font/${file.name.split('.').pop().toLowerCase()}` : file.type;
          const url = `url("${String(reader.result).replace(/^data:[^,;]*/, `data:${type}`)}")`;
          const at = css.area.selectionStart ?? css.area.value.length;
          css.area.setRangeText(url, at, css.area.selectionEnd ?? at, 'end');
          css.area.dispatchEvent(new Event('input', { bubbles: true }));
          css.area.focus();
          embed.value = '';
        };
        reader.readAsDataURL(file);
      },
    });
    const form = h(
      'form',
      {
        class: 'sa-card',
        'aria-labelledby': 'sa-css-h',
        oninput: () => {
          const publish = document.querySelector('[data-publish]');
          if (publish) publish.disabled = !st.meta?.hasDraft && !unsaved();
        },
        onsubmit: async (e) => {
          e.preventDefault();
          if (await save()) await paint();
        },
      },
      h('h2', { id: 'sa-css-h', text: t('landing.admin.cssHeading') }),
      h('p', { class: 'sa-hint', text: t('landing.admin.cssHint', { kb: kb(st.limits?.cssBytes || 524288) }) }),
      h('p', { class: 'sa-warn', role: 'note', text: t('landing.admin.cssBallotWarning') }),
      h('div', { class: 'sa-field sa-field-wide' }, h('label', { for: 'sa-custom-css', text: t('landing.admin.cssLabel') }), css.node),
      h('div', { class: 'sa-field' }, h('label', { for: 'sa-css-embed', text: t('landing.admin.cssEmbed') }), embed),
      h('h2', { text: t('landing.admin.htmlHeading') }),
      h('p', { class: 'sa-hint', text: t('landing.admin.htmlHint') }),
      h('p', { class: 'sa-warn', role: 'note', text: t('landing.admin.noScript') }),
      h('div', { class: 'sa-field sa-field-wide' }, h('label', { for: 'sa-custom-header', text: t('landing.admin.headerLabel') }), header.node),
      h('div', { class: 'sa-field sa-field-wide' }, h('label', { for: 'sa-custom-footer', text: t('landing.admin.footerLabel') }), footer.node),
      h('div', { class: 'sa-actions' }, h('button', { type: 'submit', class: 'btn btn-primary', text: t('landing.admin.saveDraft') })),
      h('p', { class: 'sa-hint', text: t('landing.admin.safeModeHint') }),
    );
    env.view.replaceChildren(h('p', { class: 'sa-hint', text: t('landing.admin.cssIntro') }), draftBar(rerender, async () => !unsaved() || save()), ...[warningsBox()].filter(Boolean), form);
  }
  await paint();
}
