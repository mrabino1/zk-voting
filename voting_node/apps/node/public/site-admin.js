// NOT FOR PROFIT — civic public good, not a commercial product.
// Site admin screen: roles & users, layout/branding, plugins, audit, and
// plugin-provided admin pages. CSP-safe (no inline script, no eval, no
// innerHTML with data). Every action is re-checked server-side.

import { applyLayout, fetchLayout, renderSlot } from '/plugin-runtime.js';
import { brandName } from '/brand.js';
import { identityForm, siteSetupSteps } from '/setup-site.js';
import { renderCustomizeView, renderLandingView } from '/site-admin-landing.js';
import { renderProofsView } from '/site-proofs.js';
import { fileField, renderFilesView, uploadFont, uploadIcon, uploadPicture } from '/site-files.js';
import { todoList } from '/site-overview.js';
import { renderSettingsView } from '/site-settings.js';
import { renderTermsView } from '/site-terms.js';
import { renderMailsView, renderTextsView } from '/site-texts.js';
import { roleWords } from '/audience.js';
import { present } from '/nodes.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#sa-view');
const statusEl = $('#sa-status');
const titleEl = $('#sa-title');
let me = null;

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' && n.localName === 'textarea') n.value = v;
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

function say(msg, isError = false) {
  statusEl.textContent = msg || '';
  statusEl.classList.toggle('is-error', Boolean(isError));
}

async function call(method, url, body, extraHeaders = {}) {
  const headers = { accept: 'application/json', ...extraHeaders };
  let payload;
  if (body instanceof ArrayBuffer || body instanceof Blob) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET' && me?.csrfToken) headers['x-csrf-token'] = me.csrfToken;
  const res = await fetch(url, { method, credentials: 'same-origin', headers, body: payload });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(json?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = json?.code;
    if (Array.isArray(json?.requested)) err.requested = json.requested;
    throw err;
  }
  return json;
}

const can = (cap) => Boolean(me?.capabilities?.includes(cap));

function confirmDialog(title, bodyNodes, okLabel = 'Confirm') {
  const dlg = $('#sa-dialog');
  $('#sa-dialog-title').textContent = title;
  $('#sa-dialog-body').replaceChildren(...bodyNodes);
  $('#sa-dialog-ok').textContent = okLabel;
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.returnValue = 'cancel';
    dlg.showModal();
  });
}

// ------------------------------------------------- overview, settings, steps of /setup
function versionText(v) {
  const day = v?.date ? ` of ${new Date(`${v.date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : '';
  return `Version ${v?.number || 'unknown'}${day}${v?.commit ? ` (${v.commit.slice(0, 7)})` : ''}. To update: ./update.sh on the server, or Redeploy in Coolify.`;
}

async function renderOverview() {
  titleEl.textContent = 'Overview';
  const data = await call('GET', '/api/site-admin/overview');
  const open = data.todo.filter((t) => t.ok === false).length;
  view.replaceChildren(...present(
    h(
      'section',
      { class: 'sa-card' },
      h('h2', { text: open ? 'Still to do' : 'All set' }),
      open ? null : h('p', { text: 'Nothing is missing. You can hold votes and polls.' }),
      todoList(h, data),
      h('div', { class: 'sa-actions' }, h('a', { class: 'btn btn-primary', href: '/office/new', text: 'New vote' }), h('a', { class: 'btn btn-secondary', href: '/office', text: 'All votes and polls' }), h('a', { class: 'btn btn-secondary', href: '/public', text: 'See the site' })),
    ),
    data.alerts
      ? h('section', { class: 'sa-card' }, h('h2', { text: 'Something needs attention' }), h('p', {}, `${data.alerts} open alert${data.alerts === 1 ? '' : 's'}. `, h('a', { href: '/admin', text: 'Look at them' })))
      : null,
    h('p', { class: 'sa-hint', text: versionText(data.version) }),
  ));
}

function renderSettings() {
  titleEl.textContent = 'Settings';
  return renderSettingsView({ h, view, call, say, isOwner: isOwner(), signInAgain });
}

function renderWords(title, render) {
  titleEl.textContent = title;
  return render({ h, view, call, say, confirmDialog, signInAgain, token: () => me?.csrfToken || '' });
}

const isOwner = () => me?.user?.role === 'platform_super_admin';

/** Some changes need a sign-in of the last few minutes. */
function signInAgain() {
  say('For this change, sign in again: whoever finds this browser open should not be able to make it.', true);
  statusEl.append(' ', h('a', { href: `/signin?next=${encodeURIComponent(location.pathname + location.search)}`, text: 'Sign in' }));
}

/** A step of the first-run setup, as a page of its own (setup-site.js, setup-voting.js). */
async function renderStep(title, step) {
  titleEl.textContent = title;
  const root = h('div');
  view.replaceChildren(root);
  const state = { status: await call('GET', '/api/setup'), busy: false, info: '', error: '' };
  const api = (path, { method = 'GET', body } = {}) => call(method, path, body);
  const paint = () => {
    if (!root.isConnected) return;
    const open = [...root.querySelectorAll('details')].map((d) => d.open);
    root.replaceChildren(step(ctx) || '');
    root.querySelectorAll('details').forEach((d, i) => open[i] && (d.open = true));
    say(state.error || state.info, Boolean(state.error));
  };
  const run = async (fn) => {
    if (state.busy) return;
    Object.assign(state, { busy: true, error: '', info: '' });
    paint();
    try {
      await fn();
    } catch (err) {
      state.error = err.message;
    }
    state.busy = false;
    paint();
  };
  const ctx = { h, state, isSuper: isOwner, run, api, paint, refresh: paint, stepBadge: () => null };
  paint();
}

const card = (node) => h('section', { class: 'sa-card' }, node);

// ---------------------------------------------------------------- roles
async function renderRoles() {
  titleEl.textContent = 'Roles & users';
  const { roles, capabilities, superAdmins } = await call('GET', '/api/site-admin/roles');
  const siteRoles = roles.filter((r) => r.site);
  const matrix = h(
    'table',
    { class: 'sa-table' },
    h('caption', { class: 'sa-hint', text: 'Capabilities granted by each site role. Checked on the server for every request.' }),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Capability' }), siteRoles.map((r) => h('th', { scope: 'col', text: r.label })))),
    h(
      'tbody',
      {},
      capabilities.map((c) =>
        h(
          'tr',
          {},
          h('th', { scope: 'row' }, h('span', { class: 'sa-code', text: c.id }), h('br'), h('span', { class: 'sa-hint', text: c.label })),
          siteRoles.map((r) =>
            r.capabilities.includes(c.id)
              ? h('td', { class: 'sa-yes' }, h('span', { 'aria-hidden': 'true', text: '✓' }), h('span', { class: 'visually-hidden', text: 'Yes' }))
              : h('td', { class: 'sa-no' }, h('span', { 'aria-hidden': 'true', text: '—' }), h('span', { class: 'visually-hidden', text: 'No' })),
          ),
        ),
      ),
    ),
  );

  const tbody = h('tbody');
  const q = h('input', { type: 'search', id: 'sa-user-q', placeholder: 'handle', autocomplete: 'off' });
  const roleFilter = h('select', { id: 'sa-user-role' }, h('option', { value: '', text: 'Any role' }), roles.map((r) => h('option', { value: r.id, text: r.label })));
  async function load() {
    if (!can('view_users')) {
      tbody.replaceChildren(h('tr', {}, h('td', { colspan: '3', text: 'You do not have view_users.' })));
      return;
    }
    const params = new URLSearchParams({ q: q.value, role: roleFilter.value, limit: '50' });
    const { users, total } = await call('GET', `/api/site-admin/users?${params}`);
    tbody.replaceChildren(
      ...users.map((u) => {
        const sel = h(
          'select',
          { 'aria-label': `Role for ${u.handle}`, disabled: !can('manage_roles') },
          roles.map((r) => h('option', { value: r.id, text: r.label, selected: r.id === u.role })),
        );
        const save = h('button', {
          type: 'button',
          class: 'btn btn-secondary',
          text: 'Save',
          disabled: !can('manage_roles'),
          'aria-label': `Save role for ${u.handle}`,
          onclick: async () => {
            try {
              const r = await call('PUT', `/api/site-admin/users/${encodeURIComponent(u.id)}/role`, { role: sel.value });
              say(`${u.handle} is now ${r.user.roleLabel || r.user.role}.`);
            } catch (err) {
              say(`Could not change ${u.handle}: ${err.message}`, true);
              sel.value = u.role;
            }
          },
        });
        return h('tr', {}, h('td', { text: u.handle }), h('td', {}, sel), h('td', {}, save));
      }),
    );
    if (!users.length) tbody.append(h('tr', {}, h('td', { colspan: '3', text: 'No users match.' })));
    countEl.textContent = `${users.length} of ${total} shown.`;
  }
  const countEl = h('p', { class: 'sa-hint' });
  const search = h(
    'form',
    { class: 'sa-row', role: 'search', onsubmit: (e) => { e.preventDefault(); load().catch((err) => say(err.message, true)); } },
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-user-q', text: 'Find user' }), q),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-user-role', text: 'Role' }), roleFilter),
    h('div', { class: 'sa-field' }, h('button', { type: 'submit', class: 'btn btn-primary', text: 'Search' })),
  );
  view.replaceChildren(
    h(
      'section',
      { class: 'sa-card', 'aria-labelledby': 'sa-users-h' },
      h('h2', { id: 'sa-users-h', text: 'Users' }),
      h('p', {
        class: 'sa-hint',
        text: `Super admins: ${superAdmins}. The last super admin cannot be demoted. Only super admins can grant or remove admin and super admin. Every change is written to the audit log.`,
      }),
      search,
      h('div', { class: 'sa-table-wrap' }, h('table', { class: 'sa-table' }, h('caption', { class: 'visually-hidden', text: 'Users and roles' }), h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Handle' }), h('th', { scope: 'col', text: 'Role' }), h('th', { scope: 'col', text: 'Action' }))), tbody)),
      countEl,
    ),
    h('section', { class: 'sa-card', 'aria-labelledby': 'sa-matrix-h' }, h('h2', { id: 'sa-matrix-h', text: 'Roles and capabilities' }), h('div', { class: 'sa-table-wrap' }, matrix)),
  );
  await load();
}

// --------------------------------------------------------------- layout
/** The theme's values in plain words; the technical name is shown when somebody points at it. */
const THEME_NAMES = {
  canvas: 'Page background',
  card: 'Background of panels',
  fg: 'Text',
  muted: 'Quiet text',
  border: 'Lines',
  project: 'Main colour (buttons, links)',
  'project-text': 'Text on the main colour',
  org: 'Second colour',
  focus: 'Frame around what the keyboard is on',
  radius: 'Rounding of buttons and fields',
  'radius-card': 'Rounding of panels',
  'font-sans': 'Font by name',
  measure: 'Width of the text',
};

async function renderLayout() {
  titleEl.textContent = 'Name, colours, menu';
  const data = await call('GET', '/api/site-admin/layout');
  const draft = structuredClone(data.saved);
  const { schema } = data;

  const defaults = data.brandingDefaults || { name: 'ZK-Voting', shortName: 'ZK-Voting', tagline: '' };
  const canBrand = can('manage_branding');
  const brandInput = (id, field, max, fallback) =>
    h('input', {
      type: 'text',
      id,
      maxlength: String(max),
      value: draft.branding?.[field] || '',
      placeholder: fallback,
      disabled: !canBrand,
      'aria-describedby': 'sa-product-hint',
    });
  const productName = brandInput('sa-product-name', 'productName', 60, defaults.name);
  const shortName = brandInput('sa-short-name', 'shortName', 24, defaults.shortName);
  const tagline = brandInput('sa-tagline', 'tagline', 160, defaults.tagline);
  const logoUrl = brandInput('sa-logo-url', 'logoUrl', 512, defaults.logoUrl || '/brand-mark.svg');
  // An empty short name follows the product name, so show what it will resolve to.
  const syncShortPlaceholder = () => {
    shortName.placeholder = productName.value.trim() || defaults.shortName;
  };
  productName.addEventListener('input', syncShortPlaceholder);
  syncShortPlaceholder();
  // Uploaded files: shown and used as soon as they are chosen; saved with the rest.
  const assets = (draft.assets ??= { icons: {}, share: '', fonts: {} });
  const urls = new Map((data.files || []).map((f) => [f.sha, f]));
  const pictures = h('div');
  const upEnv = { h, call, say };
  const after = (text) => {
    paintPictures();
    say(`${text} Press \u201cSave\u201d to use it.`);
  };
  function paintPictures() {
    const shown = (sha) => urls.get(sha)?.url || (sha ? `/files/${sha}.png` : null);
    const font = (slot, label, hint) =>
      fileField(upEnv, {
        id: `sa-font-${slot}`,
        label,
        hint,
        accept: '.woff2,.woff,font/woff2,font/woff',
        now: null,
        text: assets.fonts[slot] ? urls.get(assets.fonts[slot])?.name || 'your font' : '',
        onFile: async (file) => {
          const up = await uploadFont(upEnv, file);
          urls.set(up.sha, up);
          assets.fonts = { ...assets.fonts, [slot]: up.sha };
          after('The font is uploaded.');
        },
        onRemove: () => {
          delete assets.fonts[slot];
          after('The font is taken out.');
        },
      });
    pictures.replaceChildren(
      fileField(upEnv, {
        id: 'sa-logo-file',
        label: 'Logo in the header',
        hint: 'It is shown 32 points high. SVG, PNG or JPEG.',
        now: logoUrl.value.trim() || null,
        onFile: async (file) => {
          logoUrl.value = (await uploadPicture(upEnv, file, { max: 512 })).url;
          after('The logo is uploaded.');
        },
        onRemove: () => {
          logoUrl.value = '';
          after('The logo is taken out.');
        },
      }),
      fileField(upEnv, {
        id: 'sa-icon-file',
        label: 'Icon',
        hint: 'For the browser tab and the home screen of a phone. A square picture, best 512 by 512 points.',
        now: shown(assets.icons[192]),
        onFile: async (file) => {
          assets.icons = await uploadIcon(upEnv, file);
          after('The icon is uploaded.');
        },
        onRemove: () => {
          assets.icons = {};
          after('The icon is taken out.');
        },
      }),
      fileField(upEnv, {
        id: 'sa-share-file',
        label: 'Picture for links',
        hint: 'What messengers and social networks show for a link to this site. Best 1200 by 630 points.',
        now: shown(assets.share),
        onFile: async (file) => {
          const up = await uploadPicture(upEnv, file, { max: 1200 });
          urls.set(up.sha, up);
          assets.share = up.sha;
          after('The picture is uploaded.');
        },
        onRemove: () => {
          assets.share = '';
          after('The picture is taken out.');
        },
      }),
      font('text', 'Font for texts', 'A WOFF2 file that you may use on a website. Without it, the built-in font.'),
      font('bold', 'The same font in bold', 'Not needed for a variable font, which has every weight in one file.'),
      font('heading', 'Font for headings', 'Without it, headings use the font for texts.'),
    );
  }
  paintPictures();
  const branding = h(
    'section',
    { class: 'sa-card', 'aria-labelledby': 'sa-brand-h' },
    h('h2', { id: 'sa-brand-h', text: 'Branding' }),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-product-name', text: 'Product name' }), productName),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-short-name', text: 'Short name' }), shortName),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-tagline', text: 'Tagline' }), tagline),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-logo-url', text: 'Address of the logo (filled in when you upload one below)' }), logoUrl),
    h('p', {
      id: 'sa-product-hint',
      class: 'sa-hint',
      text: canBrand
        ? `Leave a field empty to use the default (“${defaults.name}”, logo ${defaults.logoUrl || '/brand-mark.svg'}). The name appears in page titles, headers, emails and PDFs. The logo is a site path (/logo.svg) or an https URL.`
        : `Only a super admin or admin can rename the product (now “${data.effective?.branding?.productName || defaults.name}”).`,
    }),
    canBrand ? pictures : null,
    data.nameFromEnv
      ? h('p', { class: 'sa-warn', role: 'note', text: `Visitors see “${data.nameFromEnv}”: CLIENT_BRAND_NAME is set in this server's environment and wins over the name here. Remove it there to use this one.` })
      : '',
  );

  // Nav items
  const navBody = h('tbody');
  function navRows() {
    navBody.replaceChildren(
      ...draft.nav.items.map((item, i) =>
        h(
          'tr',
          {},
          h('td', {}, h('input', { type: 'text', value: item.label, 'aria-label': `Label for item ${i + 1}`, oninput: (e) => { item.label = e.target.value; } })),
          h('td', {}, h('input', { type: 'text', value: item.href, 'aria-label': `Link for item ${i + 1}`, oninput: (e) => { item.href = e.target.value; } })),
          h('td', {}, h('select', { 'aria-label': `Audience for item ${i + 1}`, onchange: (e) => { item.audience = e.target.value; } }, schema.audiences.map((a) => h('option', { value: a, text: a, selected: a === item.audience })))),
          h('td', {}, h('input', { type: 'checkbox', checked: item.visible !== false, 'aria-label': `Visible: item ${i + 1}`, onchange: (e) => { item.visible = e.target.checked; } })),
          h('td', {},
            h('button', { type: 'button', class: 'btn btn-secondary', text: '↑', 'aria-label': `Move item ${i + 1} up`, disabled: i === 0, onclick: () => { [draft.nav.items[i - 1], draft.nav.items[i]] = [draft.nav.items[i], draft.nav.items[i - 1]]; navRows(); } }),
            ' ',
            h('button', { type: 'button', class: 'btn btn-secondary', text: 'Remove', 'aria-label': `Remove item ${i + 1}`, onclick: () => { draft.nav.items.splice(i, 1); navRows(); } }),
          ),
        ),
      ),
    );
    if (!draft.nav.items.length) navBody.append(h('tr', {}, h('td', { colspan: '5', text: 'No extra items. Built-in navigation is shown.' })));
  }
  navRows();
  const hidden = h('textarea', { id: 'sa-nav-hidden', rows: '3' });
  hidden.value = (draft.nav.hidden || []).join('\n');
  const managed = h('input', { type: 'checkbox', id: 'sa-nav-managed', checked: Boolean(draft.nav.managed) });
  const placement = h(
    'select',
    { id: 'sa-nav-placement' },
    h('option', { value: 'top', text: 'Top bar (default)' }),
    h('option', { value: 'sidebar', text: 'Left sidebar' }),
  );
  placement.value = draft.nav.placement === 'sidebar' ? 'sidebar' : 'top';
  const nav = h(
    'section',
    { class: 'sa-card', 'aria-labelledby': 'sa-nav-h' },
    h('h2', { id: 'sa-nav-h', text: 'Navigation' }),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-nav-placement', text: 'Navigation on wide screens' }), placement),
    h('div', { class: 'sa-field sa-check' }, managed, h('label', { for: 'sa-nav-managed', text: 'Replace the built-in menu with these items' })),
    h('div', { class: 'sa-table-wrap' }, h('table', { class: 'sa-table' }, h('caption', { class: 'visually-hidden', text: 'Extra navigation items' }), h('thead', {}, h('tr', {}, ['Label', 'Link', 'Audience', 'Visible', 'Order'].map((t) => h('th', { scope: 'col', text: t })))), navBody)),
    h('div', { class: 'sa-actions' }, h('button', { type: 'button', class: 'btn btn-secondary', text: 'Add item', onclick: () => { draft.nav.items.push({ id: `item-${Date.now().toString(36)}`, label: 'New link', href: '/', audience: 'all', visible: true }); navRows(); } })),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-nav-hidden', text: 'Hide built-in links (one path per line)' }), hidden),
  );

  // Regions: notice widgets
  const regionList = h('div');
  function regionRows() {
    regionList.replaceChildren(
      ...schema.regions.map((region) =>
        h(
          'div',
          { class: 'sa-region' },
          h('h3', { text: region }),
          h('ul', {}, (draft.regions[region] || []).map((w, i) =>
            h('li', {},
              h('span', { class: 'sa-pill', text: w.type }),
              ` ${w.title || w.id}${w.type === 'plugin' ? ` (${w.plugin}:${w.slot})` : ''} `,
              h('button', { type: 'button', class: 'btn btn-secondary', text: 'Remove', 'aria-label': `Remove ${w.title || w.id} from ${region}`, onclick: () => { draft.regions[region].splice(i, 1); regionRows(); } }),
            ),
          )),
          (draft.regions[region] || []).length ? null : h('p', { class: 'sa-hint', text: 'Empty.' }),
        ),
      ),
    );
  }
  regionRows();
  const nRegion = h('select', { id: 'sa-w-region' }, schema.regions.map((r) => h('option', { value: r, text: r })));
  const nTitle = h('input', { type: 'text', id: 'sa-w-title', maxlength: '80' });
  const nBody = h('textarea', { id: 'sa-w-body', rows: '2', maxlength: '500' });
  const regions = h(
    'section',
    { class: 'sa-card', 'aria-labelledby': 'sa-regions-h' },
    h('h2', { id: 'sa-regions-h', text: 'Regions & widgets' }),
    h('p', { class: 'sa-hint', text: 'Plain-text notices and link lists. Enabled UI plugins also render into their declared slots.' }),
    regionList,
    h('div', { class: 'sa-grid' },
      h('div', { class: 'sa-field' }, h('label', { for: 'sa-w-region', text: 'Region' }), nRegion),
      h('div', { class: 'sa-field' }, h('label', { for: 'sa-w-title', text: 'Notice title' }), nTitle),
      h('div', { class: 'sa-field' }, h('label', { for: 'sa-w-body', text: 'Notice text' }), nBody),
    ),
    h('button', { type: 'button', class: 'btn btn-secondary', text: 'Add notice', onclick: () => {
      const r = nRegion.value;
      draft.regions[r] = draft.regions[r] || [];
      draft.regions[r].push({ id: `notice-${Date.now().toString(36)}`, type: 'notice', title: nTitle.value, body: nBody.value, tone: 'info', audience: 'all', visible: true });
      nTitle.value = '';
      nBody.value = '';
      regionRows();
    } }),
  );

  // Theme tokens
  const themeInputs = [];
  const themeGrid = (mode) =>
    h('fieldset', { class: 'sa-card' },
      h('legend', { text: mode === 'light' ? 'Colours and shapes' : 'Other colours at night (for visitors whose device is set to dark)' }),
      h('div', { class: 'sa-grid' }, schema.themeTokens.map((t) => {
        const idAttr = `sa-theme-${mode}-${t.id}`;
        const input = h('input', { type: 'text', id: idAttr, value: draft.theme?.[mode]?.[t.id] || '', placeholder: t.kind === 'color' ? '#1d4ed8' : t.kind === 'length' ? '0.5rem' : 'system-ui, sans-serif' });
        themeInputs.push([mode, t.id, input]);
        const name = THEME_NAMES[t.id] || t.id;
        // Empty means: as the site comes. The picker writes into the text field.
        const pick = t.kind === 'color' ? h('input', { type: 'color', 'aria-label': `${name}, pick a colour`, value: /^#[0-9a-f]{6}$/i.test(input.value) ? input.value : '#888888', oninput: () => { input.value = pick.value; } }) : null;
        if (pick) input.addEventListener('change', () => { if (/^#[0-9a-f]{6}$/i.test(input.value)) pick.value = input.value; });
        return h('div', { class: 'sa-field' }, h('label', { for: idAttr, title: `--${t.id}` }, name), pick ? h('div', { class: 'sa-row' }, pick, input) : input);
      })),
    );
  const warnings = (data.warnings || []).length
    ? h('div', { class: 'sa-warn', role: 'note' }, h('p', { text: 'Contrast warnings:' }), h('ul', {}, data.warnings.map((w) => h('li', { text: w.message || String(w) }))))
    : null;
  const theme = h('section', { class: 'sa-card', 'aria-labelledby': 'sa-theme-h' }, h('h2', { id: 'sa-theme-h', text: 'Theme' }), warnings, themeGrid('light'), themeGrid('dark'));

  const sources = h('p', {
    class: 'sa-hint',
    text: `Effective layout = defaults → saved settings${data.fileOverride ? ' → layout.json file (active)' : ''}${data.codeOverride ? ' → layout.override.mjs code (active)' : ''} → plugin filters. File and code overrides win over these settings.`,
  });

  function collect() {
    const out = structuredClone(draft);
    out.nav.managed = managed.checked;
    out.nav.placement = placement.value;
    out.nav.hidden = hidden.value.split('\n').map((s) => s.trim()).filter(Boolean);
    out.nav.items = out.nav.items.map((it, i) => ({ ...it, order: i + 1 }));
    out.theme = { light: {}, dark: {} };
    for (const [mode, id, input] of themeInputs) if (input.value.trim()) out.theme[mode][id] = input.value.trim();
    out.assets = assets;
    out.branding = {
      productName: productName.value.trim(),
      shortName: shortName.value.trim(),
      tagline: tagline.value.trim(),
      logoUrl: logoUrl.value.trim(),
    };
    return out;
  }
  const actions = h(
    'div',
    { class: 'sa-actions' },
    h('button', { type: 'button', class: 'btn btn-primary', text: 'Save', onclick: async () => {
      try {
        await call('PUT', '/api/site-admin/layout', { layout: collect() });
        say('Layout saved.');
        await renderLayout();
      } catch (err) {
        say(`Could not save layout: ${err.message}`, true);
      }
    } }),
    h('button', { type: 'button', class: 'btn btn-secondary', text: 'Reset to defaults', onclick: async () => {
      if (!(await confirmDialog('Reset layout?', [h('p', { text: `Saved navigation, widgets, theme and branding go back to defaults (product name “${defaults.name}”).` })], 'Reset'))) return;
      try {
        await call('POST', '/api/site-admin/layout/reset', {});
        say('Layout reset.');
        await renderLayout();
      } catch (err) {
        say(`Could not reset: ${err.message}`, true);
      }
    } }),
  );
  view.replaceChildren(sources, branding, nav, regions, theme, actions);
}

// -------------------------------------------------------------- plugins
async function sha256Hex(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function renderPlugins() {
  titleEl.textContent = 'Plugins';
  const data = await call('GET', '/api/site-admin/plugins');
  const file = h('input', { type: 'file', id: 'sa-zip', accept: '.zip,application/zip', disabled: !data.uploadsEnabled });
  const digest = h('p', { class: 'sa-hint sa-code', id: 'sa-zip-sha' });
  let zipBuf = null;
  file.addEventListener('change', async () => {
    zipBuf = file.files[0] ? await file.files[0].arrayBuffer() : null;
    digest.textContent = zipBuf ? `sha256 ${await sha256Hex(zipBuf)}` : '';
  });
  const upload = h(
    'form',
    { onsubmit: async (e) => {
      e.preventDefault();
      if (!zipBuf) return say('Choose a .zip first.', true);
      try {
        const sum = await sha256Hex(zipBuf);
        const r = await call('POST', '/api/site-admin/plugins/upload', zipBuf, { 'content-type': 'application/zip', 'x-plugin-sha256': sum });
        say(`Installed ${r.plugin.name} ${r.plugin.version}. It is disabled until you review and enable it.`);
        await renderPlugins();
      } catch (err) {
        say(err.code === 'REAUTH_REQUIRED' ? 'Sign in again to install plugins (recent sign-in required).' : `Upload rejected: ${err.message}`, true);
      }
    } },
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-zip', text: 'Plugin .zip' }), file),
    digest,
    h('button', { type: 'submit', class: 'btn btn-primary', text: 'Upload plugin', disabled: !data.uploadsEnabled }),
  );
  const uploadCard = h(
    'section',
    { class: 'sa-card', 'aria-labelledby': 'sa-upload-h' },
    h('h2', { id: 'sa-upload-h', text: 'Install from .zip' }),
    data.uploadsEnabled
      ? h('p', { class: 'sa-hint', text: `Max ${Math.round(data.maxZipBytes / 1024)} KiB. Requires a sign-in within the last ${Math.round(data.reauthWindowSeconds / 60)} minutes. Uploaded plugins start disabled.` })
      : h('p', { class: 'sa-warn', text: 'Uploads are off. The host must set PLUGINS_ALLOW_UPLOAD=1. Plugins in the repo plugins/ folder still load (disabled until enabled here).' }),
    h('p', { class: 'sa-hint', text: 'Server plugins run inside the app with full trust. Install only code you have reviewed.' }),
    upload,
  );

  const rows = data.plugins.map((p) => {
    if (p.invalid) {
      return h('tr', {}, h('td', { text: p.name }), h('td', { colspan: '4', text: `Invalid: ${p.error}` }), h('td'));
    }
    const actions = [];
    if (p.enabled) {
      actions.push(h('button', { type: 'button', class: 'btn btn-secondary', text: 'Disable', 'aria-label': `Disable ${p.displayName}`, onclick: () => act(p, 'disable') }));
    } else {
      actions.push(h('button', { type: 'button', class: 'btn btn-primary', text: 'Enable…', 'aria-label': `Enable ${p.displayName}`, onclick: () => enable(p) }));
    }
    if (p.canUpdate && p.updateAvailable?.compatible) {
      actions.push(' ', h('button', { type: 'button', class: 'btn btn-primary', text: 'Update now', 'aria-label': `Update ${p.displayName}`, onclick: () => updateNow(p) }));
    }
    if (p.canUninstall) {
      actions.push(' ', h('button', { type: 'button', class: 'btn btn-secondary', text: 'Uninstall', 'aria-label': `Uninstall ${p.displayName}`, onclick: () => uninstall(p) }));
    }
    const avail = p.updateAvailable;
    const versionBits = [
      h('strong', { text: p.displayName }),
      h('br'),
      h('span', { class: 'sa-code', text: `${p.name}@${p.version}` }),
    ];
    if (avail) {
      versionBits.push(
        ' ',
        h('span', {
          class: 'sa-pill is-update',
          text: avail.compatible ? 'Update available' : 'Update incompatible',
        }),
        h('p', { class: 'sa-hint', text: avail.compatible ? `Version ${avail.version} is available.` : `Version ${avail.version} needs app ${avail.minAppVersion} or newer.` }),
      );
      if (avail.changelog) versionBits.push(h('p', { class: 'sa-hint sa-changelog', text: avail.changelog }));
      if (avail.needsReview) versionBits.push(h('p', { class: 'sa-hint', text: 'This update changes permissions. Review them with Update now. Automatic update is waiting.' }));
    }
    if (p.updateMode === 'notice') {
      versionBits.push(h('p', { class: 'sa-hint', text: 'Bundled with the app. No update source is set, so this screen only lists it.' }));
    }
    if (p.updateCheckError) versionBits.push(h('p', { class: 'sa-hint', text: p.updateCheckError }));
    versionBits.push(h('p', { class: 'sa-hint', text: p.description }));
    const statusCell = [
      h('span', { class: `sa-pill${p.enabled ? ' is-on' : ''}`, text: p.enabled ? (p.running ? 'Enabled' : 'Enabled (error)') : 'Disabled' }),
    ];
    if (p.canUpdate) {
      statusCell.push(h('label', { class: 'sa-field sa-check' },
        h('input', {
          type: 'checkbox',
          checked: Boolean(p.autoUpdate),
          'aria-label': `Automatic updates for ${p.displayName}`,
          onchange: (e) => setAuto(p, e.target),
        }),
        h('span', { text: 'Automatic updates' }),
      ));
    }
    if (p.error) statusCell.push(h('p', { class: 'sa-hint', text: p.error }));
    if (p.disabledReason === 'files_changed') {
      statusCell.push(h('p', { class: 'sa-hint', text: 'Turned off because its files changed. Check what is new, then enable it again.' }));
    }
    return h(
      'tr',
      {},
      h('td', {}, versionBits),
      h('td', { text: p.type }),
      h('td', { text: p.source === 'repo' ? 'Repo (plugins/)' : 'Uploaded' }),
      h('td', {}, p.permissions.map((perm) => h('span', { class: 'sa-pill', text: perm }))),
      h('td', {}, statusCell),
      h('td', {}, actions),
    );
  });

  async function act(p, verb) {
    try {
      await call('POST', `/api/site-admin/plugins/${encodeURIComponent(p.name)}/${verb}`, {});
      say(`${p.displayName} ${verb}d.`);
      await refreshMe();
      await renderPlugins();
    } catch (err) {
      say(`Could not ${verb} ${p.displayName}: ${err.message}`, true);
    }
  }
  async function enable(p) {
    const ok = await confirmDialog(
      `Enable ${p.displayName}?`,
      [
        h('p', {}, `${p.name}@${p.version} by ${p.author} (${p.license}). `, p.entrypoints.server ? h('strong', { text: 'Includes server code that runs with full trust.' }) : 'Browser code only.'),
        h('p', { text: 'It requests these permissions:' }),
        h('ul', { class: 'sa-perms' }, p.permissionDetails.map((d) => h('li', {}, h('span', { class: 'sa-code', text: d.id }), ` — ${d.description}`))),
        h('p', { class: 'sa-hint sa-code', text: `checksum ${p.checksum}` }),
      ],
      'Grant and enable',
    );
    if (!ok) return;
    try {
      await call('POST', `/api/site-admin/plugins/${encodeURIComponent(p.name)}/enable`, { acceptPermissions: p.permissions });
      say(`${p.displayName} enabled.`);
      await refreshMe();
      await renderPlugins();
    } catch (err) {
      say(`Could not enable ${p.displayName}: ${err.message}`, true);
    }
  }
  async function uninstall(p) {
    if (!(await confirmDialog(`Uninstall ${p.displayName}?`, [h('p', { text: 'Its files and stored settings are deleted.' })], 'Uninstall'))) return;
    try {
      await call('DELETE', `/api/site-admin/plugins/${encodeURIComponent(p.name)}`);
      say(`${p.displayName} uninstalled.`);
      await renderPlugins();
    } catch (err) {
      say(`Could not uninstall: ${err.message}`, true);
    }
  }
  async function setAuto(p, input) {
    const enabled = input.checked;
    try {
      const r = await call('POST', `/api/site-admin/plugins/${encodeURIComponent(p.name)}/auto-update`, { enabled });
      if (r.applyError) say(`Automatic updates ${enabled ? 'on' : 'off'} for ${p.displayName}, but the update did not apply: ${r.applyError.message}`, true);
      else if (r.needsReview) say(`Automatic updates are on for ${p.displayName}. This update changes permissions; use Update now to review them.`);
      else if (r.applied) say(`${p.displayName} updated to ${r.plugin.version}.`);
      else say(`Automatic updates ${enabled ? 'on' : 'off'} for ${p.displayName}. They stay off until you turn them on.`);
      await refreshMe();
      await renderPlugins();
    } catch (err) {
      input.checked = !enabled;
      say(err.code === 'REAUTH_REQUIRED' ? 'Sign in again to change automatic updates (recent sign-in required).' : `Could not change automatic updates: ${err.message}`, true);
    }
  }
  async function updateNow(p) {
    const avail = p.updateAvailable;
    if (!avail) return;
    const ok = await confirmDialog(
      `Update ${p.displayName}?`,
      [
        h('p', {}, `${p.name} ${p.version} → ${avail.version}. `, p.entrypoints?.server ? h('strong', { text: 'Includes server code that runs with full trust.' }) : 'The package is checked before it replaces the installed copy.'),
        avail.changelog ? h('p', { class: 'sa-changelog', text: avail.changelog }) : null,
        h('p', { class: 'sa-hint sa-code', text: `sha256 ${avail.sha256}` }),
        h('p', { class: 'sa-hint', text: 'A failed start restores the previous version.' }),
      ],
      'Update now',
    );
    if (!ok) return;
    await sendUpdate(p, avail.version, null);
  }
  async function sendUpdate(p, version, acceptPermissions) {
    try {
      const body = { version };
      if (acceptPermissions) body.acceptPermissions = acceptPermissions;
      const r = await call('POST', `/api/site-admin/plugins/${encodeURIComponent(p.name)}/update`, body);
      say(`${p.displayName} updated to ${r.plugin.version}.`);
      await refreshMe();
      await renderPlugins();
    } catch (err) {
      if (err.code === 'PERMISSIONS_NOT_ACCEPTED') {
        const requested = err.requested || p.permissions;
        const details = new Map((p.permissionDetails || []).map((d) => [d.id, d.description]));
        const lines = requested.map((id) => ({ id, description: details.get(id) || 'Requested by the new version' }));
        const accepted = await confirmDialog(
          `Review permissions for ${p.displayName}`,
          [
            h('p', { text: 'The new version asks for a different set of permissions. It will not run until you accept them.' }),
            h('ul', { class: 'sa-perms' }, lines.map((d) => h('li', {}, h('span', { class: 'sa-code', text: d.id }), ` — ${d.description}`))),
          ],
          'Accept and update',
        );
        if (accepted) await sendUpdate(p, version, requested);
        return;
      }
      say(err.code === 'REAUTH_REQUIRED' ? 'Sign in again to update plugins (recent sign-in required).' : `Update failed: ${err.message}`, true);
      await renderPlugins();
    }
  }

  const available = data.plugins.filter((p) => p.updateAvailable);
  const notice = available.length
    ? h(
      'div',
      { class: 'sa-warn', role: 'status' },
      h('p', {}, h('strong', { text: 'Update available. ' }), `${available.length} plugin${available.length === 1 ? '' : 's'} can be updated.`),
      ...available.map((p) => h('p', {}, h('strong', { text: `${p.displayName} ${p.updateAvailable.version}` }), p.updateAvailable.changelog ? h('span', { class: 'sa-changelog', text: ` — ${p.updateAvailable.changelog}` }) : null)),
    )
    : null;
  const intervalHint = !data.updateCheckIntervalMs
    ? 'Automatic checks are off (PLUGIN_UPDATE_INTERVAL_MS=0). Use Check for updates.'
    : data.updateCheckActive
      ? `Automatic checks run about every ${formatUpdateInterval(data.updateCheckIntervalMs)} when a plugin has an update source. Automatic installation stays off until you turn it on for that plugin.`
      : 'No plugin has an update source, so automatic checks stay idle.';

  view.replaceChildren(
    h(
      'section',
      { class: 'sa-card', 'aria-labelledby': 'sa-installed-h' },
      h('h2', { id: 'sa-installed-h', text: 'Installed plugins' }),
      notice,
      h('p', { class: 'sa-hint', text: intervalHint }),
      h('p', {}, h('button', {
        type: 'button',
        class: 'btn btn-secondary',
        text: 'Check for updates',
        onclick: async () => {
          try {
            const r = await call('POST', '/api/site-admin/plugins/check-updates', {});
            const n = r.pluginUpdateCount ?? r.updates?.filter((u) => u.available).length ?? 0;
            say(n ? `Update available for ${n} plugin${n === 1 ? '' : 's'}.` : 'No updates found.');
            await refreshMe();
            await renderPlugins();
          } catch (err) {
            say(`Could not check for updates: ${err.message}`, true);
          }
        },
      })),
      h('div', { class: 'sa-table-wrap' }, h('table', { class: 'sa-table' },
        h('caption', { class: 'visually-hidden', text: 'Installed plugins' }),
        h('thead', {}, h('tr', {}, ['Plugin', 'Type', 'Source', 'Permissions', 'Status', 'Actions'].map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: '6', text: 'No plugins found.' }))),
      )),
    ),
    uploadCard,
  );
}

// ---------------------------------------------------------------- audit
async function renderAudit() {
  titleEl.textContent = 'Audit log';
  const data = await call('GET', '/api/site-admin/audit?limit=100');
  view.replaceChildren(
    h('p', { class: data.verify?.ok ? 'sa-hint' : 'sa-warn', text: data.verify?.ok ? `Hash chain verified (${data.total ?? data.entries.length} entries).` : 'Hash chain verification FAILED.' }),
    h('div', { class: 'sa-table-wrap' }, h('table', { class: 'sa-table' },
      h('caption', { class: 'visually-hidden', text: 'Site admin audit log' }),
      h('thead', {}, h('tr', {}, ['When', 'Who', 'Area', 'Action', 'Result', 'Change'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, data.entries.length
        ? data.entries.map((e) => h('tr', {},
          h('td', { text: new Date(e.timestamp).toLocaleString() }),
          h('td', { text: e.sessionUser || '' }),
          h('td', { text: e.scope }),
          h('td', { class: 'sa-code', text: e.reason }),
          h('td', { text: String(e.result) }),
          h('td', { class: 'sa-code', text: `${e.before ? JSON.stringify(e.before) : ''}${e.before && e.after ? ' → ' : ''}${e.after ? JSON.stringify(e.after) : ''}`.slice(0, 300) }),
        ))
        : h('tr', {}, h('td', { colspan: '6', text: 'No entries yet.' }))),
    )),
  );
}

// --------------------------------------------------------------- backup
async function renderBackup() {
  titleEl.textContent = 'Backup';
  const info = await call('GET', '/api/site-admin/backup');
  const pass = h('input', { type: 'password', id: 'sa-backup-pass', autocomplete: 'new-password', minlength: '12', required: true });
  const again = h('input', { type: 'password', id: 'sa-backup-pass2', autocomplete: 'new-password', minlength: '12', required: true });
  const keys = h('input', { type: 'checkbox', id: 'sa-backup-keys' });
  const ack = h('input', { type: 'checkbox', id: 'sa-backup-ack' });
  const ackField = h('div', { class: 'sa-field sa-check sa-warn', hidden: true },
    ack,
    h('label', { for: 'sa-backup-ack', text: 'I understand: anyone with this file and its passphrase can act as this node and its operator on the blockchain. I will store it offline.' }),
  );
  keys.addEventListener('change', () => {
    ackField.hidden = !keys.checked;
    if (!keys.checked) ack.checked = false;
  });
  const button = h('button', { type: 'submit', class: 'btn btn-primary', text: 'Download encrypted backup' });
  const form = h('form', { class: 'sa-form', novalidate: true },
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-backup-pass', text: 'Passphrase (at least 12 characters)' }), pass),
    h('div', { class: 'sa-field' }, h('label', { for: 'sa-backup-pass2', text: 'Passphrase again' }), again),
    info.installDir
      ? h('div', { class: 'sa-field sa-check' }, keys, h('label', { for: 'sa-backup-keys', text: `Also include the install keys${info.installKeys.length ? ` (${info.installKeys.join(', ')})` : ''}` }))
      : null,
    ackField,
    h('div', { class: 'sa-actions' }, button),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pass.value.length < 12) return say('The passphrase must be at least 12 characters.', true);
    if (pass.value !== again.value) return say('The two passphrases are different.', true);
    if (keys.checked && !ack.checked) return say('Tick the box to confirm you understand what the install keys allow.', true);
    button.disabled = true;
    say('Making the backup. Large ceremony files can take a few minutes…');
    try {
      const res = await fetch('/api/site-admin/backup', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken },
        body: JSON.stringify({ passphrase: pass.value, includeKeys: keys.checked, acknowledgeKeys: ack.checked }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.code === 'REAUTH_REQUIRED') throw new Error('For safety, sign out and sign in again, then download the backup.');
        throw new Error(json?.error || `HTTP ${res.status}`);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'zk-voting-backup.zkvbackup';
      const url = URL.createObjectURL(await res.blob());
      const a = h('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      pass.value = '';
      again.value = '';
      say(`Saved ${name}. Keep it off this server, and keep the passphrase somewhere else: without it the file cannot be opened.`);
    } catch (err) {
      say(`Backup failed: ${err.message}`, true);
    } finally {
      button.disabled = false;
    }
  });
  view.replaceChildren(...present(
    h('p', { text: 'Download one encrypted file with everything this node needs to start again: its database, the ceremony files and uploads in its data folder, and the voting settings chosen on /setup.' }),
    h('p', { class: 'sa-hint', text: `Database: ${info.backend === 'postgres' ? 'Postgres' : 'JSON file in the data folder'}. The file is encrypted with your passphrase (AES-256-GCM); nobody can recover it if the passphrase is lost. At most ${info.limit.count} backups per hour. Every download is written to the audit log.` }),
    h('p', { class: 'sa-hint', text: 'Not included: the L2 operator state (it can be rebuilt from the blockchain) and settings kept only in environment variables. To restore, see the Backups guide at /docs/backups.' }),
    info.installDir
      ? h('p', { class: 'sa-warn', text: 'The install keys are the private keys of this node’s and its operator’s blockchain accounts and the L2 ballot token. Leave them out unless you have no other copy.' })
      : null,
    form,
  ));
}

// ---------------------------------------------------------- plugin page
async function renderPluginPage(name, page) {
  const data = await fetchLayout();
  const plugin = (data?.plugins || []).find((p) => p.name === name);
  const meta = plugin?.adminPages?.find((p) => p.id === page);
  if (!plugin || !meta) {
    titleEl.textContent = 'Plugin page';
    view.replaceChildren(h('p', { text: 'This plugin page is not available (plugin disabled, or you lack its capability).' }));
    return;
  }
  titleEl.textContent = meta.title;
  const host = h('div', { class: 'sa-plugin-page', 'data-plugin': name });
  view.replaceChildren(h('p', { class: 'sa-hint', text: `Provided by plugin ${name}@${plugin.version}.` }), host);
  const ok = await renderSlot(plugin, 'site-admin.page', host, data.layout, { page, user: me.user.handle });
  if (!ok) host.append(h('p', { text: 'The plugin did not render this page.' }));
}

/** Plugins with a `site-admin.dashboard` slot, on the first screen of Site admin. */
async function renderDashboardPlugins() {
  const data = await fetchLayout();
  for (const plugin of data?.plugins || []) {
    if (!(plugin.slots || []).includes('site-admin.dashboard')) continue;
    const host = h('section', { class: 'sa-card', 'data-plugin': plugin.name });
    if (await renderSlot(plugin, 'site-admin.dashboard', host, data.layout, { user: me.user.handle })) view.prepend(host);
  }
}

// --------------------------------------------------------------- landing page builder
/** What the landing editors (site-admin-landing.js) get from this page. */
function landingEnv() {
  return { h, call, say, confirmDialog, titleEl, view, can };
}

// --------------------------------------------------------------- router
const VIEWS = {
  overview: { cap: 'manage_settings', render: renderOverview },
  settings: { cap: 'manage_settings', render: renderSettings },
  // For the super admin alone, like /setup.
  identity: { cap: 'manage_settings', owner: true, render: () => renderStep('Who runs this site', (ctx) => card(identityForm(ctx.h, ctx))) },
  network: { cap: 'manage_settings', owner: true, render: () => renderStep('Civic votes', siteSetupSteps.votes) },
  proofs: { cap: 'manage_settings', owner: true, render: () => renderWords('Civic votes: proofs', renderProofsView) },
  token: { cap: 'manage_settings', owner: true, render: () => renderStep('Token polls', siteSetupSteps.tokens) },
  email: { cap: 'manage_settings', owner: true, render: () => renderStep('Mail service', siteSetupSteps.mail) },
  texts: { cap: 'edit_texts', render: () => renderWords('Texts', renderTextsView) },
  mails: { cap: 'edit_texts', render: () => renderWords('Emails', renderMailsView) },
  terms: { cap: 'edit_terms', render: () => renderWords('Terms of Use', renderTermsView) },
  files: { cap: 'edit_layout', render: () => renderWords('Pictures and files', renderFilesView) },
  roles: { cap: 'access_site_admin', render: renderRoles },
  layout: { cap: 'edit_layout', render: renderLayout },
  landing: { cap: 'edit_layout', render: () => renderLandingView(landingEnv()) },
  customize: { cap: 'edit_layout', render: () => renderCustomizeView(landingEnv()) },
  plugins: { cap: 'manage_plugins', render: renderPlugins },
  audit: { cap: 'view_audit', render: renderAudit },
  backup: { cap: 'export_backup', render: renderBackup },
};

const allowed = (v) => can(v.cap) && (!v.owner || isOwner());

function formatUpdateInterval(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function paintPluginBadge(count) {
  const link = document.querySelector('#sa-nav a[data-view="plugins"]');
  if (!link) return;
  let badge = link.querySelector('.sa-update-badge');
  const n = Number(count) || 0;
  if (!n) {
    badge?.remove();
    if (link.getAttribute('aria-label')?.startsWith('Plugins,')) link.removeAttribute('aria-label');
    return;
  }
  if (!badge) badge = link.appendChild(h('span', { class: 'sa-pill is-update sa-update-badge' }));
  badge.textContent = String(n);
  badge.title = `${n} plugin update${n === 1 ? '' : 's'} available`;
  link.setAttribute('aria-label', `Plugins, ${n} update${n === 1 ? '' : 's'} available`);
}

async function refreshMe() {
  me = await call('GET', '/api/site-admin/me');
  paintPluginBadge(can('manage_plugins') ? me.pluginUpdateCount : 0);
  const nav = $('#sa-nav');
  for (const li of [...nav.querySelectorAll('li[data-plugin-menu]')]) li.remove();
  for (const a of nav.querySelectorAll('a[data-view]')) {
    a.closest('li').hidden = !allowed(VIEWS[a.dataset.view]);
  }
  for (const ul of nav.querySelectorAll('ul')) {
    const none = [...ul.children].every((li) => li.hidden);
    ul.hidden = none;
    if (ul.previousElementSibling?.localName === 'h2') ul.previousElementSibling.hidden = none;
  }
  for (const m of me.menu || []) {
    $('#sa-nav-system').append(h('li', { 'data-plugin-menu': m.plugin }, h('a', { href: `/site-admin/plugin/${m.plugin}/${m.page}`, text: m.label })));
  }
  $('#sa-session').textContent = [me.user.handle, roleWords(me.user.role)].filter(Boolean).join(' · ');
}

async function route() {
  say('');
  const parts = location.pathname.replace(/\/+$/, '').split('/').slice(2);
  for (const a of document.querySelectorAll('#sa-nav a')) {
    if (a.getAttribute('href') === location.pathname) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  try {
    if (parts[0] === 'plugin' && parts[1] && parts[2]) return await renderPluginPage(parts[1], parts[2]);
    let name = parts[0] || 'overview';
    if (!VIEWS[name]) name = 'overview';
    if (!allowed(VIEWS[name])) {
      const first = Object.entries(VIEWS).find(([, v]) => allowed(v));
      if (!first) throw new Error('no access');
      name = first[0];
      history.replaceState(null, '', `/site-admin/${name}`);
      return route();
    }
    await VIEWS[name].render();
    if (!parts.length) await renderDashboardPlugins();
  } catch (err) {
    say(err.message, true);
  }
  document.title = `${titleEl.textContent} · Site admin · ${document.querySelector('[data-product-name]')?.textContent || brandName()}`;
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/site-admin"]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  history.pushState(null, '', a.getAttribute('href'));
  route().then(() => $('#main').focus());
});
window.addEventListener('popstate', () => route());

(async function init() {
  try {
    await refreshMe();
  } catch (err) {
    if (err.status === 401) {
      location.replace(`/signin?next=${encodeURIComponent(location.pathname)}`);
      return;
    }
    say(err.message, true);
    return;
  }
  applyLayout({ nav: false, regions: false }).catch(() => {});
  if (!can('access_site_admin')) {
    titleEl.textContent = 'Site admin';
    $('#sa-nav').hidden = true;
    view.replaceChildren(h('p', { text: `Signed in as ${me.user.handle}. Site admin needs a role with site-admin access. Ask a super admin.` }));
    return;
  }
  await route();
})();
