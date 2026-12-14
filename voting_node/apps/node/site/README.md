# Fork files for this Node

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Files here are your fork's own defaults. Upstream ships only the `*.example.*` templates, so
your copies never conflict with an upstream release. Copy a template without `.example` to use it.

| File | Variable | What it sets |
| --- | --- | --- |
| `landing.json` | `LANDING_FILE` | Home page sections (`landing.example.json` shows every type) |
| `custom.css` | `CUSTOM_CSS_FILE` | Custom CSS for public pages |
| `header.html` | `CUSTOM_HEADER_FILE` | Custom header HTML (sanitized) |
| `footer.html` | `CUSTOM_FOOTER_FILE` | Custom footer HTML (sanitized) |
| `layout.json` | `LAYOUT_FILE` | Navigation and theme tokens |
| `layout.override.mjs` | `LAYOUT_OVERRIDE_MODULE` | Handwritten layout code (full trust) |

The landing, CSS and HTML files are read at boot and checked with the same rules as Site admin.
A file that fails is logged and ignored. A version published from Site admin or the API takes
precedence over these files; "Reset to fork default" in Site admin goes back to them.

See `docs/self-hosting/customizing.md` for the section types, the rules, and the JSON API.
