# Miku Helper interface (`v2.1.7`)

This browser extension reads TDTU weekly timetables and exam schedules, lets students review sessions and conflicts, recolor subjects inline, preview Google Calendar diffs, and sync or export `.ics`/`.csv`/`.png` files (`OffscreenCanvas` 2x HiDPI). Built for Chrome/Edge `123+` and Firefox `140+` (`142+` Android) with vanilla HTML, modern CSS (`light-dark()`, `@layer`, `@container`, nesting, `content-visibility: auto`), and native ES modules (`lib/*.mjs`, `styles/*.css`), local assets only, and strict MV3 CSP. English is the default; Vietnamese (`vi`) shares the exact same component tree, layout, and semantic i18n key set. Event identities remain independent of UI language.

## Direction

A unified WCAG AA working surface across all three extension surfaces (`popup.html`, `collection.html`, and `options.html`), supporting **Dark (Miku)**, **Light**, and **Follow system** (`uiTheme`) plus **Minimal mode** (`minimalMode`). Keep hierarchy in spacing, alignment, and typography rather than nested decorative cards. Real schedule dates, times, rooms, and conflict states lead; the animated Miku head mascot stays compact alongside live status feedback and is hidden cleanly in Minimal mode.

## Semantic Tokens & Modern CSS (`styles/tokens.css`)

- **Cascade & Layout Architecture:** All stylesheets use explicit `@layer reset, tokens, base, components, utilities;` cascade ordering, native CSS nesting, `@container` component queries, and `content-visibility: auto` on long schedule/settings lists.
- **Unified `light-dark()` Tokens (`:root` + `html[data-theme="light"]`):** `:root` sets `color-scheme: dark` and `html[data-theme="light"]` switches `color-scheme: light`, resolving every semantic token via CSS `light-dark(light, dark)` without duplicated override blocks:
  - **Dark values:** canvas `#0d2228`, surface `#102b32`, elevated `#163941`, subtle `#0c232a`, input `#14363e`, border subtle `#234a53`, border strong `#39737c`; ink `#e8faf6`, muted `#9ec8c3`; accent `#71d9cf` (hover `#88e5dc`, ink `#04211f`, soft bg `#1b454e`, soft ink `#bff4ec`); focus ring `#b5ffeb`; semantic states: ok (`#143a34` / `#358374` / `#a5f3dd`), danger (`#3a2030` / `#9e4b77` / `#ffc7df`), warn (`#2f2618` / `#8a6430` / `#fbe0a8`), info (`#183e4f` / `#3a758c` / `#bdeeff`).
  - **Light values:** canvas `#f2f7f7`, surface `#ffffff`, elevated `#e7f4f3`, subtle `#f5faf9`, input `#ffffff`, border subtle `#c4dadb`, border strong `#7cb2b6`; ink `#0f2b30`, muted `#355960`; accent `#0b7a75` (hover `#096561`, ink `#ffffff`, soft bg `#dff2f0`, soft ink `#084c49`); focus ring `#0b7a75`; semantic states: ok (`#e7f7ef` / `#4ba883` / `#166534`), danger (`#fff1f7` / `#c93d80` / `#9d174d`), warn (`#fef8e7` / `#c6922c` / `#6d4508`), info (`#e3f2fb` / `#5ba5c5` / `#0c537a`).
- **Typography & floor:** `'Segoe UI', system-ui, sans-serif`. Minimum functional UI text floor is `11px` across all surfaces (`11px` badges/captions, `12px–13px` labels/controls, `14px+` primary actions and agenda items). Monospace only for file format badges and tabular times/dates.
- **Shared primitives (`tokens.css`):** ambient music notes, mascot blink/sweat state, feedback micro-animations (`data-feedback`), modal `<dialog>` (`#exportDialog`, `#vaultUnlockDialog`, shared `#confirmDialog` with `closedby="any"` replacing `window.confirm()`), native top-layer Popover API surfaces (`#colorPopover`, `#gridInspectPopover`, `#saved`), `.minimal-mode`, and `.motion-off` / `prefers-reduced-motion: reduce` overrides.

## Surfaces & Components

### 1. Toolbar Popup (`popup.html`, `styles/popup.css`, 320px)
- **Header & Mode Toggle:** Miku Helper title, compact subtitle, pink version capsule (`v2.1.7`), settings icon button, and **Auto / Manual** segmented toggle (`#popupModeSwitch`, `Alt+Shift+S` shortcut for Collection).
- **Quick Insights & Alerts:** **Up Next** card with expandable **Today's remaining classes**, next exam `D-N` countdown line, and D-1 exam (`!`) / stale cache (`•`) / background changes (`is-changes-alert`) banners.
- **Workflow & Week Strip:** contextual instruction before fetch; selected date range and quiet refresh control once loaded. Seven native date buttons with active-day dots, `aria-pressed`, and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation.
- **Class & Exam Review:** collapsible `<details>` list with bounded scroll area, clickable inline subject color dot opening the shared native `#colorPopover` (`popover="auto"`), personal subject note badges, exam–class clash badges, and visible overlap/filter notices.
- **Actions:** full-width Google Calendar sync button (with **Cancel sync** while running) plus **Download schedule…** / **Download exam schedule…** modal offering `.ics`, `.csv`, and Dark/Light 2x HiDPI `.png` (classes).

### 2. Automatic Collection Workspace (`collection.html`, `styles/collection.css`)
- **Layout:** full-tab Workspace Rail (`300px` sticky left rail) + Schedule stage on desktop; collapses cleanly into a single column under `920px` and wraps the top Classes / Exam schedule switcher full-width under `540px` (verified down to `320px`).
- **Rail:** compact Miku status card (with contextual **Return to survey**, **Open Student Portal**, **Cancel**, **Cancel sync**, or **Try again** actions), semester / start-week / `1–20` weeks scope picker (`#scopeControls`), **Sync all weeks** / **Sync exam schedule**, **Preview changes** (dry-run calendar diff), **Download all weeks…** / **Download exams…**, **Auto-assign colors**, **Re-collect**, and clickable collected-weeks / exam-tabs index with status pills (`Synced`, conflict count, session count).
- **Stage:** 3-step live collection progress indicator (`Sign in` -> `Read weeks` -> `Review & sync`) with native `<progress id="collectProgressBar">` + skeleton rows while collecting; `<search>` landmark toolbar with **Quick Search**, **Conflicts only**, **Today**, and **Agenda / Grid** view switch (`G`, `[`/`]` shortcuts); weekly workload summary & free-slot chips; chronological **Agenda** and visual **Grid** views with click-to-inspect native `#gridInspectPopover` (`popover="auto"`), inline 11-color `#colorPopover` dots, **Skip this session** / restore bar, and field-level diff chips.
- **PIN Unlock Dialog (`lib/vault-unlock-dialog.mjs`):** accessible modal `<dialog closedby="any">` with native modal focus containment, `AbortController` listener cleanup, and **Sign in manually** fallback when PIN-mode Portal Vault is locked.

### 3. Settings (`options.html`, `styles/options.css`)
- Six sticky-nav sections (**Appearance**, **Subject colors**, **Collection & Portal**, **Filters**, **Google Calendar**, **Backup & reset**) tracked via `IntersectionObserver` scrollspy, using Schema v6 (`SETTINGS_SCHEMA_VERSION = 6`), native `#saved` (`popover="manual"`) toast status, and shared native `<dialog id="confirmDialog">` (replacing `window.confirm()` for destructive actions).
- **Appearance:** interface language (`en`/`vi`), **Interface theme** (`dark`/`light`/`system`), **Event title format** (`vi`, `en`, `code-vi`, `custom` with live-preview title/description template editor and token chips), global **Class reminder** & **Exam reminder** selectors (`default`, `none`, `10`/`15`/`30`/`60` min), **Default collection view** (`agenda`/`grid`), **PNG export theme** (`dark`/`light`), TDTU building/floor hints, **Minimal mode** switch, and **Animations** toggle.
- **Subject colors:** normalized Schema v6 subject registry with live search (when >4 subjects), **Import from schedule**, **Auto-assign colors** & **Palette presets** (`Distinct`, `Vibrant`, `Calm`), case-insensitive duplicate code warnings, inline 11-color palette, per-subject reminders, personal notes (max 160 chars), and non-destructive **Hide subject** / **Restore** actions.
- **Collection & Portal:** automatic collection toggle, **Show past semesters** switch, **Weeks to collect** stepper (`1–20`), **Student Portal auto sign-in** (AES-GCM-256 PIN or Device auto-unlock vault, lock/resume/delete controls), **Schedule freshness alert** (`Off` / `3` / `7` days), and **Silent background auto-recheck** (`Off` / `6` / `12` / `24` hours, desktop notifications opt-in, **Check now**).
- **Filters:** cancelled-class (`GV báo vắng`) switch, **Only include today and later** switch, **Skipped sessions** expandable restore list, and typed code/keyword hide rules.
- **Google Calendar & Backup:** masked OAuth Client ID with visibility toggle, main **Calendar ID** (`Browse calendars` & **Create TDTU calendar**), optional **Exam Calendar ID**, Redirect URI copy row, 4-step **OAuth setup wizard** with live **Test connection**, two-step **Manage synced events** (scan & purge), **Sync history** (last 10 runs), `.json` Export/Import (stripping `clientId` and forcing `autoPortalLogin: false`), **Download diagnostic log**, and **Reset settings**.

## Interaction Feedback & Motion

- Secondary buttons depress on press; dialogs and status/notice updates replay subtle 150–200ms transitions (`data-feedback`).
- Mascot blink and subtle falling music notes are disabled completely when **Animations** is off (`.motion-off`), when **Minimal mode** is on (`.minimal-mode`), or when the OS requests `prefers-reduced-motion: reduce`.

## Validation

- Run `npm run build:zip` (`node build.js all --zip`) to package `dist/chrome`, `dist/firefox`, and store-ready ZIPs, and run the static HTML/CSS/ESM import, CSP & version badge verifier.
- Run `npm test` (`node --test "tests/unit/*.test.cjs" tests/ui-locale.test.cjs`) for Schema v6, sync planning, Job Protocol, exam/class export, Portal Vault, build/ZIP CRC checks, and EN/VI locale symmetry.
- Run `npm run test:e2e` (`node tests/run-e2e.cjs`, orchestrating `tests/schedule-parser-browser.cjs` and `tests/e2e/*.e2e.cjs`) with Playwright (`CHROMIUM_PATH`) to verify DOM scrapers, inline color picking, dry-run diff preview, cancellation, session restore, exam downloads, keyboard navigation, reduced motion, WCAG AA contrast, and zero overflow across `320px`–`1100px` EN/VI.
- Run `node tests/extension-stress.cjs 5` to stress-test the unpacked Chromium MV3 service worker, tab tracking, alarms, exam/semester boundaries, and quota recovery.
- Run `npm run previews` (`node scripts/capture-previews.cjs`) to regenerate sample screenshots under `docs/images/`.
