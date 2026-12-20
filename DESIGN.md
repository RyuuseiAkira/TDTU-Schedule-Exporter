# Miku Helper interface

This browser extension reads TDTU weekly timetables and exam schedules, lets students review sessions and conflicts, recolor subjects inline, preview Google Calendar diffs, and sync or export `.ics`/`.csv` files. Built with vanilla HTML, CSS, and native ES modules (`lib/*.mjs`, `styles/*.css`), local assets only, and strict MV3 CSP. English is the default; Vietnamese (`vi`) shares the exact same component tree, layout, and semantic i18n key set. Event identities remain independent of UI language.

## Direction

A single continuous dark teal/aqua working surface across all three extension surfaces (`popup.html`, `collection.html`, and `options.html`). Keep hierarchy in spacing, alignment, and typography rather than nested decorative cards. Real schedule dates, times, rooms, and conflict states lead; the animated Miku head mascot stays compact alongside live status feedback.

## Tokens (`styles/tokens.css`)

- Ground `#0d2228`; elevated surface `#142f35`; hover/selection `#20434a`; border `#31565e`.
- Foreground `#e8f8f4`; secondary text `#abcec4`; primary action fill `#71d9cf`, ink `#06282b`.
- Accent: aqua `#71d9cf`, pink `#ef9cc8`, semantic success `#a4e3cc`, error `#f1b2d0`.
- Segoe UI / system sans. Minimum functional UI text floor is `11px` across all surfaces (`11px` badges/captions, `12px–13px` labels/controls, `14px+` primary actions and agenda items). Monospace only for file format badges and tabular times/dates.
- Shared primitives (`tokens.css`): ambient music notes, mascot blink/sweat state, feedback micro-animations, format chooser `<dialog>`, shared 11-color `.color-popover`, and `.motion-off` / `prefers-reduced-motion: reduce` overrides.

## Surfaces & Components

### 1. Toolbar Popup (`popup.html`, `styles/popup.css`, 320px)
- **Header:** Miku Helper title, compact subtitle, pink version capsule, settings icon button.
- **Workflow & Week Strip:** contextual instruction before fetch; selected date range and quiet refresh control once loaded. Seven native date buttons with active-day dots, `aria-pressed`, and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation.
- **Class & Exam Review:** collapsible `<details>` list with bounded scroll area, clickable inline subject color dot opening the shared 11-color popover, and visible overlap/filter notices.
- **Actions:** full-width Google Calendar sync button (with **Cancel sync** while running) plus **Download schedule…** / **Download exam schedule…** modal offering `.ics` and `.csv` for both classes and exams.

### 2. Automatic Collection Workspace (`collection.html`, `styles/collection.css`)
- **Layout:** full-tab Workspace Rail (`300px` sticky left rail) + Chronological Agenda stage on desktop; collapses cleanly into a single column under `920px` and wraps the top Classes / Exam schedule switcher full-width under `540px` (verified down to `320px`).
- **Rail:** compact Miku status card (with contextual **Return to survey**, **Cancel**, **Cancel sync**, or **Try again** actions), **Sync all weeks** / **Sync exam schedule**, **Preview changes** (dry-run calendar diff), **Download all weeks…** / **Download exams…**, **Re-collect**, and clickable collected-weeks / exam-tabs index with status pills (`Synced`, conflict count, session count).
- **Stage:** 3-step live collection progress indicator (`Sign in` -> `Read weeks` -> `Review & sync`) + skeleton rows while collecting; chronological day-grouped agenda once ready, with clickable 11-color subject dots that repaint live and mark only affected weeks for re-sync.

### 3. Settings (`options.html`, `styles/options.css`)
- Four sticky-nav sections (**Appearance**, **Subject colors**, **Filters**, **Google Calendar**) plus **Backup & restore** and **Reset settings**.
- **Appearance:** interface language (`en`/`vi`), **Event title format** (`vi`, `en`, `code-vi`), side-by-side **Class reminder** & **Exam reminder** selectors (`default`, `none`, `10`/`15`/`30`/`60` min), and Animations toggle.
- **Subject colors:** normalized Schema v3 subject registry with case-insensitive duplicate code warnings, inline 11-color palette, and non-destructive **Hide subject** / **Restore** actions.
- **Filters:** cancelled-class (`GV báo vắng`) switch, automatic collection toggle, aligned dark-teal **Weeks to collect** stepper (`1–8`), **Only include today and later** switch, and typed code/keyword hide rules.
- **Google Calendar & Backup:** masked OAuth Client ID with visibility toggle, Calendar ID with opt-in **Browse calendars** picker, Redirect URI copy row, collapsible one-time setup guide, and `.json` Export/Import (excluding `clientId` on export).

### 4. Companion ESP32-S3 E-Ink Display (`firmware/`, v2.1.0)
- Standalone `400×300` 1-bit monochrome E-Paper companion (`15,000 B` framebuffer; preview in [docs/agenda-preview.png](docs/agenda-preview.png), guide in [firmware/README.md](firmware/README.md)) with **Agenda** and **Weekly** views, optional Light/Dark theme inversion, and `0°`/`180°` orientation.
- Controlled with a single onboard `BOOT` button (`GPIO 0`: tap switches view, hold `>= 800 ms` opens the 12-item on-device Settings Menu, hold `>= 700 ms` inside menu selects, hold `>= 5 s` opens Setup AP) plus WS2812 RGB LED status indicators (`GPIO 48`, or `38` on some v1.1 boards).

## Interaction Feedback & Motion

- Secondary buttons depress on press; dialogs and status/notice updates replay subtle 150–200ms transitions (`data-feedback`).
- Mascot blink and subtle falling music notes are disabled completely when **Animations** is off (`.motion-off`) or when the OS requests `prefers-reduced-motion: reduce`.

## Validation

- Run `npm run build:zip` (`node build.js all --zip`) to package `dist/chrome`, `dist/firefox`, and store-ready ZIPs, and run the static HTML/CSS/ESM import & CSP verifier.
- Run `npm test` (`node --test tests/unit tests/ui-locale.test.cjs`, covering `tests/unit/*.test.cjs` and `tests/ui-locale.test.cjs`) for Schema v6, sync planning, Job Protocol, exam/class export, and EN/VI locale symmetry.
- Run `npm run test:e2e` (`node tests/run-e2e.cjs`, orchestrating `tests/schedule-parser-browser.cjs` and `tests/e2e/*.e2e.cjs`) with Playwright (`CHROMIUM_PATH`) to verify DOM scrapers, inline color picking, dry-run diff preview, cancellation, session restore, exam downloads, keyboard navigation, reduced motion, and zero overflow across `320px`–`1100px` EN/VI.
- Run `npm run previews` (`node scripts/capture-previews.cjs`) to regenerate sample screenshots under `docs/images/`.
