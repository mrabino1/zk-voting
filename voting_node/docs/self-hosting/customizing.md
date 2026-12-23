# Customizing the landing page, CSS and HTML

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Most of what a site looks like needs neither CSS nor HTML. **Site admin** has a page for each:

| You want to change | Page |
| --- | --- |
| Name, tagline, logo, icon, colours, fonts, corners, menu, notices | Name, colours, menu |
| Any text on the pages, in every language | Texts |
| The emails | Emails |
| Pictures: upload them, and take their address from there | Pictures and files |

This page is about what goes further. A site's home page (`/`) can be rebuilt without changing code, the way
a Discourse forum gets its own home page, CSS and header. There are three parts:

- **Landing page builder.** The page is a list of sections. Reorder, hide, edit or remove the
  built-in parts, and add your own (hero, text, images, cards, questions, election lists, …).
- **Custom CSS.** One stylesheet loaded on public pages after the built-in styles.
- **Custom header and footer HTML.** A strip under the site header and above the footer.

All three are edited in **Site admin > Landing page** and **Site admin > Custom CSS & HTML**, through
the [JSON API](#json-api), or from files in your fork. Every route validates input with the same
rules, so nothing reaches the page that the editor would refuse.

You need the `edit_layout` capability. Super admins, admins and designers have it (Site admin > Roles & users).

## Drafts, preview, publish

Every change goes to a **draft**. Visitors see the **published** version until you publish.

| Action | What it does |
| --- | --- |
| Preview | Opens `/?landingPreview=1`. Only accounts with `edit_layout` see the draft; everyone else gets the published page. A banner shows that you are previewing. |
| Publish | Makes the draft live. The previous published version goes to history. |
| Discard draft | Throws the draft away and goes back to the published version. |
| Reset to fork default | Drops the draft **and the published page**: visitors see your fork's `site/` files, or the built-in page if there are none, at once. The history stays, so you can restore a version. |
| History | The last 20 published versions. Restore copies one into the draft. |
| Export / Import | Download the draft or published theme as one JSON file, or load one into the draft. |

Every save, publish, restore and import is written to the site audit log (Site admin > Audit log),
with the account and, for API calls, the API key id.

## Sections

Each section has these fields:

| Field | Meaning |
| --- | --- |
| `id` | Unique, lowercase letters, digits, `-` and `_` (up to 48 characters). |
| `type` | One of the types below. |
| `visible` | `false` hides the section without deleting it. Default `true`. |
| `audience` | `all` (default), `signed_in`, `signed_out`, `officer` or `admin`. |
| `langs` | Show only for these interface languages, for example `["es"]`. Empty means all. |
| `cssClass` | Extra class names for your custom CSS. |
| `anchor` | An `id` for links such as `/#hours`. It may not reuse an id the page already has. |
| `props` | The section's content (see below). |

### Built-in sections

The default page is made of these, in this order. Removing all custom sections gives you back
today's page exactly.

| Type | Shows | Props |
| --- | --- | --- |
| `intro` | Kicker, page heading and lede. Empty fields keep the built-in text. | `kicker`, `heading`, `lede` |
| `cta_row` | Register / Sign in / Check a receipt buttons. | none |
| `demo_note` | The demo notice (only on a demo Node). | none |
| `open_count` | "N elections open now". | none |
| `cms_home` | The home page text from the CMS (`/office/site`). | none |
| `how_it_works` | The voting steps. | `heading` |
| `calendar` | The public election calendar. | `heading`, `text` |
| `footer_hint` | The short line before the footer. | none |

### Content sections

| Type | Props |
| --- | --- |
| `hero` | `heading` (required), `subheading`, `imageUrl`, `imageAlt`, `imageDecorative`, `background`, `backgroundImage`, `textColor`, `align` (`left`, `center`), `buttons` (up to 3 of `{label, href, style}`) |
| `rich_text` | `markdown`: headings, **bold**, *italic*, `code`, links, lists, quotes, `---` |
| `image` | `url` (required), `alt` (required unless `decorative: true`), `caption`, `href` |
| `features` | `heading`, `columns` (2, 3 or 4), `items`: 2 to 6 cards of `{icon, title, text, href, imageUrl, imageAlt, imageDecorative}` |
| `cta` | `heading`, `text`, `label`, `href`, `style` (`primary`, `secondary`) |
| `faq` | `heading`, `items` of `{q, a}` (shown as expandable questions) |
| `elections` | `heading`, `filter` (`open`, `upcoming`, `finished`, `all`), `limit` (1–50) |
| `stats` | `heading`, `items` from `open_elections`, `upcoming_elections`, `finished_elections`, `total_elections` |
| `html` | `html`: sanitized HTML, the same rules as the custom header |
| `spacer` | `size` (`small`, `medium`, `large`) |
| `divider` | none |
| `plugin` | `plugin`, `slot`: renders an enabled plugin's client slot (use the `landing` slot) |

Links and image addresses must be a site path (`/faq`) or `https://`. Links may also be `#anchor`
or `mailto:`. Anything else is refused. Upload your own pictures under Site admin > Pictures and files, and
use the address shown there.

### Accessibility checks

- The page always has exactly one `h1`. The first hero or intro gets it; later headings are `h2`.
- An image needs alt text unless you mark it decorative.
- The editor warns when hero text on its background is below 4.5:1 contrast, when no section
  provides a main heading, and when the custom CSS hides elements.

## Custom CSS

The stylesheet is served at `/site/custom.css` (with an `ETag`) and, on pages, as
`/site/custom-<hash>.css`, which can be cached for a year because the name changes when the CSS
changes. Limit: 512 KB.

It is **not** loaded on `/site-admin`, `/admin`, `/back-office`, `/office` or `/setup`, so a broken
stylesheet cannot lock you out of the screens that fix it.

**No addresses.** The stylesheet may not load anything: `url()` takes only an embedded `data:` image
or font (or `#id`), and `@import`, `image-set()`, `cross-fade()`, `src()`, `expression()`,
`-moz-binding` and `behavior:` are refused. The reason is ballot secrecy. A rule such as
`.choice:has(:checked) { background: url(/x.png) }` makes the browser ask for a file at the moment
a voter ticks a box, and that request tells whoever sees it how the person voted. The same trick
reads a PIN. **Insert an image or font at the cursor** in the editor embeds a file for you. The
check reads the CSS as a browser does, so escapes, comments and strings do not get around it.

A stylesheet saved by an older version keeps working: the parts refused now are left out, and the
editor lists them.

**Ballot pages.** The custom CSS also applies to ballot and receipt pages. You are responsible
for what voters see: do not hide or reorder ballot options, notices or receipts. The editor
warns when the CSS uses `display: none` or `visibility: hidden`.

### Colours and shapes to build on

**Site admin > Name, colours, menu** sets the main colours and the fonts without any CSS, on every page. Pick
as few colours as you like: everything you leave open is worked out from what you picked, so a light background
gives dark text, readable buttons and status colours. The editor warns when two colours you picked
are too close to read. Visitors who ask their device for more contrast get the high-contrast
palette instead.

Custom CSS loads after these and has the last word. The rules of the site read these
variables, so setting them restyles whole pages:

| Variables | Used for |
| --- | --- |
| `--canvas`, `--card`, `--card-hover`, `--soft`, `--soft-hover`, `--sunken`, `--sidebar`, `--sidebar-accent` | Backgrounds, from the page to panels and fields |
| `--fg`, `--muted` | Text, and quieter text |
| `--project`, `--on-primary`, `--project-text` | The brand colour on buttons, the text on it, and the brand colour as text and links |
| `--org`, `--focus`, `--magenta`, `--brand-accent` | Links, focus rings, accents |
| `--border`, `--border-strong`, `--input` | Lines and field edges |
| `--ok`, `--warn`, `--danger`, `--info`, `--sent` and the same names with `-bg` | Status text and its panel |
| `--accent-yellow`, `-orange`, `-green`, `-purple`, `-red`, `-lime` | Card icons |
| `--radius`, `--radius-card`, `--radius-option` | Corners |
| `--font-sans`, `--font-serif`, `--font-mono`, `--measure`, `--page` | Type, and the width of text and pages |

```css
:root {
  --canvas: #faf7f0;
  --card: #ffffff;
  --fg: #1c1c1c;
  --project: #0a5c36;
  --radius: 0.25rem;
}
```

## Custom header and footer HTML

Up to 50 KB each. The HTML is sanitized on the server when saved, and the browser checks it again
before inserting it. Allowed: text formatting, headings, lists, links, images, tables, `figure`,
`details`. Removed: `script`, `style`, `iframe`, `object`, forms, SVG and MathML, every `on…`
attribute, inline `style`, and any link or image address that is not a site path, `https://`,
`#anchor` or `mailto:`. Element ids must start with `custom-`.

The header and footer are hidden on the screens for whoever runs the site (`/office`, `/admin`,
`/back-office`, `/site-admin`, `/setup`).

### Why there is no custom JavaScript

A voting site must not run code that the project has not reviewed. Custom script in the page
could read a voter's choice before it is encrypted, change what the ballot shows, or send data
somewhere else. Use a [plugin](../plugins/README.md) for new behaviour: plugins declare where they
render, are scanned at import, and can be disabled from Site admin. No plugin runs on the ballot
page (`/vote/…`), and custom HTML images always load with the page (`loading="lazy"` is dropped),
for the same reason as the CSS rule above.

## Safe mode

Add `?safe_mode=1` to any address to see the site as shipped: no custom sections, CSS or HTML, no
colours, fonts, menu changes or widgets of your own, and no plugins. It stays on for that browser tab;
`?safe_mode=0` turns it off. Use it when a change made the site unusable, then fix or discard it.
It works in Site admin too: open `/site-admin/layout?safe_mode=1`.

`PLUGINS_SAFE_MODE=1` in the environment starts the server without any plugin.

## Files in your fork

A fork can ship its own default page in `apps/node/site/`:

| File | Variable | Contents |
| --- | --- | --- |
| `site/landing.json` | `LANDING_FILE` | `{"version": 1, "sections": [...]}` |
| `site/custom.css` | `CUSTOM_CSS_FILE` | The stylesheet |
| `site/header.html` | `CUSTOM_HEADER_FILE` | Header HTML |
| `site/footer.html` | `CUSTOM_FOOTER_FILE` | Footer HTML |

What `/` shows, in order: the version published from Site admin or the API; otherwise your fork's
files; otherwise the built-in page. Each file is checked with the same rules at boot. A file that
fails is logged and ignored, and the Node uses the built-in default for that part; in
`custom.css` only the refused parts are left out. Site admin shows which files were loaded and any
errors.

The published theme is read the same way after an update or a rollback: a part this version does
not know is left out and listed in the editor, and the rest of the page stays.

The `*.example.*` files in `apps/node/site/` show every section type; copy one without
`.example` to use it. The Docker image includes `apps/node/site/`. These files are yours, so
upstream releases do not conflict with them (see [Forking](./forking.md)).

Published themes are stored with the rest of the Node's state (the JSON store or Postgres) and
are included in [backups](./backups.md).

## JSON API

Everything in the editor is available over HTTP under `/api/landing`. Site admin uses these
same routes.

**Who can call it.** A signed-in session with `edit_layout` (writes need the `X-CSRF-Token`
header), or a personal API key (`Authorization: Bearer rk_…`) whose owner has `edit_layout`:

| Key level | Allowed |
| --- | --- |
| `read` | All `GET` routes |
| `officer` | All routes |
| `voter` | None of the editor routes |

API-key requests need no CSRF token. Writes are limited to 60 a minute per account and key
(`429 RATE_LIMITED`). The full list, with request and response examples, is in the API reference
(`docs/BOT_API.md`) and `/api/openapi.json`.

### Routes

| Method and path | Does |
| --- | --- |
| `GET /api/landing` | The published theme for this visitor (public). `?preview=1` returns the draft to editors. |
| `GET /site/custom.css` | The published custom CSS. |
| `GET /api/landing/draft` | The draft, its `revision`, warnings, the published theme, the schema and limits. |
| `PUT /api/landing/draft` | Replace draft parts: any of `landing`, `css`, `headerHtml`, `footerHtml`. Parts you leave out are kept. |
| `POST /api/landing/draft/sections` | Add a section: `{"section": {...}, "position": 2}`. |
| `PATCH /api/landing/draft/sections/:id` | Change a section; send only the fields to change. Keys in `props` are merged into the current props. |
| `DELETE /api/landing/draft/sections/:id` | Delete a section. |
| `POST /api/landing/draft/sections/:id/move` | `{"direction": "up"}`, `{"direction": "down"}` or `{"to": 0}`. |
| `POST /api/landing/draft/sections/:id/duplicate` | Copy a section below itself. |
| `POST /api/landing/publish` | Publish the draft. |
| `POST /api/landing/discard` | Discard the draft. |
| `POST /api/landing/reset` | Draft back to the fork default. |
| `GET /api/landing/history` | Published versions. |
| `GET /api/landing/history/:version` | One version. |
| `POST /api/landing/history/:version/restore` | Copy it into the draft; `{"publish": true}` also publishes. |
| `GET /api/landing/export` | Download the published theme; `?source=draft` for the draft. |
| `POST /api/landing/import` | Load an exported file into the draft. |

### Revisions and conflicts

Every write changes the draft's `revision`. Editor responses return it in the body and the `ETag`
header. Send it back with `If-Match: "<revision>"` or `"baseRevision"` in the body. If someone else
saved in between, the write is refused with `409 REVISION_CONFLICT` and the current revision:
fetch the draft again and reapply your change. A write with neither is accepted.

Invalid input returns `400 LANDING_INVALID` with `field` naming the problem.

### Examples

```bash
export NODE=https://vote.example.org
export KEY=rk_your_key   # an officer-level key whose owner has edit_layout

# Read the draft and keep its revision
REV=$(curl -s "$NODE/api/landing/draft" -H "Authorization: Bearer $KEY" | jq -r .revision)

# Add a hero at the top
curl -s -X POST "$NODE/api/landing/draft/sections" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -H "If-Match: \"$REV\"" \
  -d '{"position": 0, "section": {"id": "welcome", "type": "hero",
       "props": {"heading": "Springfield votes here", "align": "center",
                 "buttons": [{"label": "Register", "href": "/register", "style": "primary"}]}}}'

# Change its heading
REV=$(curl -s "$NODE/api/landing/draft" -H "Authorization: Bearer $KEY" | jq -r .revision)
curl -s -X PATCH "$NODE/api/landing/draft/sections/welcome" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"baseRevision\": \"$REV\", \"props\": {\"heading\": \"Vote in Springfield\"}}"

# Hide the demo notice, move the calendar up, delete a section
curl -s -X PATCH "$NODE/api/landing/draft/sections/demo-note" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"visible": false}'
curl -s -X POST "$NODE/api/landing/draft/sections/calendar/move" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"direction": "up"}'
curl -s -X DELETE "$NODE/api/landing/draft/sections/footer-hint" -H "Authorization: Bearer $KEY"

# Set the custom CSS and footer
curl -s -X PUT "$NODE/api/landing/draft" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"css": ".landing-hero { border-radius: 0; }",
       "footerHtml": "<p>Office of the City Clerk · <a href=\"mailto:clerk@example.org\">clerk@example.org</a></p>"}'

# Publish, then check what visitors get
curl -s -X POST "$NODE/api/landing/publish" -H "Authorization: Bearer $KEY"
curl -s "$NODE/api/landing" | jq '.landing.sections[].id'

# Back up the theme, and load it on another Node
curl -s "$NODE/api/landing/export" -H "Authorization: Bearer $KEY" -o theme.json
curl -s -X POST "$OTHER_NODE/api/landing/import" \
  -H "Authorization: Bearer $OTHER_KEY" -H "Content-Type: application/json" --data @theme.json

# Undo: restore published version 3 and publish it
curl -s -X POST "$NODE/api/landing/history/3/restore" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"publish": true}'
```

## Related

- [Forking and staying current](./forking.md): where else a fork keeps its changes.
- [Configuration reference](./configuration.md#site-customization): the file variables.
- [Plugins](../plugins/README.md): new behaviour, and the `landing` slot.
