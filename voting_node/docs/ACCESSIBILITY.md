# Accessibility audit (WCAG 2.2 AA)

**NOT FOR PROFIT** — civic public good. Not a commercial product. See `/NOT_FOR_PROFIT.md`.

This note covers the pages of a site in `apps/node/public/`: for voters, for the office, and for whoever runs it. It is the project's own check, not one by somebody outside.

Last run: 2026-12-23, 97 checks, no violation. Standard: **WCAG 2.2 Level AA**. Automated engine: **axe-core 4.10.3** (tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) in headless Chrome via `puppeteer-core`.

## Scope

| Audience | Pages |
| --- | --- |
| Public | `/`, `/public`, `/about`, `/faq`, `/signin`, `/register`, `/terms`, `/feedback`, `/receipt`, `/outcomes` |
| Registered voter | `/me`, `/register`, `/vote/:id` (a poll with a ranked question), `/elections/:id/results` |
| Office | `/office`, `/office/new`, `/office/votes/:id` and its form, `/back-office`, `/explorer` |
| Whoever runs the site | Site admin, every page of it; `/admin` |
| Everybody else | `/docs` (three pages), the ceremony (list, detail, transcript, coordinator) |

Each page is checked twice, with the device set to light and to dark. The site has one dark scheme; colours of your own come from Site admin. One more check picks two light colours there and looks at the ballot, the desk and Site admin again. Separate passes check keyboard order, the language list, Arabic from right to left, and the names of the buttons on a ranked ballot.

**Not in these checks:** the guardian's page (`/guardian/:id`), `/setup`, token polls (`/polls`, `/delegates`), the steps of a civic vote that needs a chain, and pages with your own CSS or HTML.

## What was fixed

**Contrast (1.4.3).** Voter pages (`voter-theme.css`) use a navy canvas (`hsl(210 60% 8%)`) and indigo tiles (`hsl(237 35% 12%)`). Buttons are white on the violet primary (`hsl(252 98% 61%)`, about 6:1). Links, kickers, current-tab text and focus rings use the light violet `--project-text` (`hsl(252 98% 78%)`), and muted text is `hsl(215 16% 68%)`; both clear 4.5:1 on the canvas and on tiles. Office pages keep the neutral palette in `styles.css`: kickers use the project yellow (`#e0ed34`) on `#0e0f11` / `#16171a`, muted text `#a3a4aa`. Card accent colors (icon tiles, title underlines) are decorative; the text beside them uses `--ink` or `--muted`. Status text sits on its tinted background only when that pair clears 4.5:1. Chrome (top bar, sidebar, footer, buttons) uses `--ink` on the surface color. `prefers-contrast: more` resets the tokens at the end of `styles.css`, including status backgrounds and card accents, so it wins over the dark theme; the voter theme's look sits inside `@media not (prefers-contrast: more)` for the same reason.

**Colours of your own.** Everything that a site does not pick is worked out from what it picks (`src/palette.mjs`), so that text reaches 4.5:1. Colours that were picked are never changed; Site admin warns when two of them are too close.

**Names (1.3.1, 4.1.2).** Back-office aspect and ballot fields are tied to their labels with `for` / `id`. Remove controls name the thing they remove. Ranked-choice Up, Down, Add, and Remove buttons, and the “About this choice” link, include the candidate name. The sign-in email field uses `autocomplete="email"` (axe rejects `username email`).

**Definition lists (1.3.1).** Platform host stats were `dt` / `dd` inside a `div`. The grid is now a `dl`.

**Languages (3.1.1, 3.1.2).** All pages for voters, guardians and the office (`/office`), the messages and the emails are in ten languages: `en`, `es`, `zh`, `fil`, `vi`, `ar`, `fr`, `ko`, `pt`, `hi`. Every catalog has the same keys, which `test/i18n.test.mjs` checks. The document carries the language that the page is in. Pages for whoever runs the site are in English only: `/setup`, Site admin, `/admin`, the back office, the explorer, the ceremony, the documentation, and Office > Pages. Their `#main` is marked `lang="en"`, so that a screen reader reads it as English while the frame around it is in the reader's language.

**Right to left (1.3.2) and keyboard (2.1.1).** Choosing Arabic sets `html[lang=ar]` and `dir=rtl`. Spacing and table alignment use logical properties (`inset-inline-start`, `text-align: start`, `border-inline-start`, `margin-inline-end`), so Arabic does not overflow the viewport. The language control is a listbox: arrows, Home, End, and Escape.

**Focus (2.4.1, 2.4.3, 2.4.7).** A skip link is the first control when tabbing from the top of the document. Route changes move focus to `#main` (`tabindex="-1"`). `:focus-visible` draws a 3px outline. Rank buttons are at least 2.75rem; the default control size token (`--target`) is 2.5rem.

## What remains

- **No screen reader (NVDA, VoiceOver, TalkBack) has been used, and nobody who depends on one has been asked.** The checks are axe plus keyboard and right-to-left passes in headless Chrome.
- **The pages that are not in the checks**, listed above.
- **The PDFs are in English**: receipts of polls, and official results.
- **The translations.** Nothing here says that somebody who speaks the language has read them. Let somebody do that before you rely on one. Site admin > Texts changes any wording.
- **The back office is English with parts in the reader's language**, such as the guardians' panel. These parts are not marked with their own language, so a screen reader may read them with an English voice (3.1.2).
- **What people write stays as they wrote it.** Titles, questions, answers and pages of your own are shown in the language of whoever wrote them, without a mark that says which.
- **PIN pad blocks digit, Backspace, Delete, and paste** while the pad is on screen, so a watcher cannot read a typed pattern. The on-screen keys remain keyboard operable (Tab and Enter). This is a coercion tradeoff, not a missing name or contrast failure. Civic votes ask for no PIN.
- **Ranked choice can be dragged.** Up, Down, Add, and Remove buttons are the keyboard path, so dragging is not the only way to rank (WCAG 2.5.7).
- **axe `target-size` is off by default** in axe-core 4.10 even under the `wcag22aa` tag. Rank buttons and the language control were sized by hand. Inline footer links were not remeasured against 24×24 CSS pixels.
- **Focus not obscured (2.4.11)** was not given a sticky-header scroll pass beyond what axe reports on these routes.

## Run the checks

```bash
npm run test:a11y -w apps/node
```

They need Chrome. Set `CHROME_PATH` if it is not on `PATH` as `google-chrome-stable`, `google-chrome`, `chromium`, or `chromium-browser`. `npm run test:node` includes them, and so does the CI workflow, which has to be started by hand at present.
