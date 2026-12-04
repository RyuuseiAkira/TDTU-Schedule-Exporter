# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Ton Duc Thang University (TDTU) students using Chrome, Edge, or Firefox (140+) who want to pull their weekly class timetables and exam schedules out of the TDTU Student Portal and keep Google Calendar up to date without manual entry. Used primarily on desktop browser tabs and narrow split-screen windows (down to 320px).

## Product Purpose

Read TDTU weekly timetables and exam schedules locally from live portal pages, let students review sessions, time conflicts, subject colors, and subject/date filters, preview calendar diffs, and sync directly to Google Calendar with per-subject colors (or export RFC 5545 `.ics` and `.csv` files for both classes and exams). Success means a student goes from clicking Start to reviewing multiple upcoming weeks or exam tabs and syncing cleanly to Google Calendar with zero duplicates, non-destructive updates, zero accidental deletion of past/personal events, and clear recovery when TDTU prompts for sign-in or teaching-quality surveys.

## Positioning

A zero-server, strictly local MV3 extension built specifically for TDTU's portal quirks: it automates 1–8 week class collection and multi-tab exam collection across Student Portal SSO sign-in, teaching-quality survey redirects, rowspan timetable grids, and New Year rollovers, then runs a two-phase (`plan` -> `apply`) non-destructive `PATCH` Google Calendar sync with `extendedProperties.private` ownership, same-week reschedule preservation, Vietnam-timezone (`UTC+7`) upcoming cutoffs, and safe range-/term-bounded stale cleanup.

## Operating Context

- Three dedicated extension surfaces: toolbar popup ([popup.html](popup.html), 320px), full-tab automatic collection workspace ([collection.html](collection.html)), and full-tab settings ([options.html](options.html)).
- Target TDTU origins: `stdportal.tdtu.edu.vn`, `teaching-quality-survey.tdtu.edu.vn`, and `lichhoc-lichthi.tdtu.edu.vn`.
- Sync target: Google Calendar API (`www.googleapis.com/calendar/v3`) via `identity.launchWebAuthFlow` OAuth implicit flow using the student's own Client ID (`calendar.events` required; `calendar.calendarlist.readonly` opt-in on demand when clicking **Browse calendars**).
- Bilingual UI: English (default) and Vietnamese (`vi`) via semantic keys in `lib/locales/en.mjs` and `lib/locales/vi.mjs`; scraped class names, rooms, and event identities remain independent of UI language.

## Capabilities and Constraints

- Vanilla HTML, CSS, and native ES modules (`lib/*.mjs`, `styles/*.css`) with zero bundler and zero runtime dependencies; built and statically verified into `dist/chrome` and `dist/firefox` by `build.js`.
- Strict MV3 `extension_pages` CSP (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://www.googleapis.com;`) — no external CDNs, remote fonts, or external imagery.
- Settings live in `storage.local` (Schema v3 normalized `subjects` registry with automatic v1/v2 migration and JSON backup/restore excluding `clientId`); Google OAuth access tokens and temporary collection session snapshots live only in RAM (`chrome.storage.session`, never written to disk).
- Automatic collection supports 1–8 consecutive weeks from the current Vietnam week and all exam tabs (Midterms, Finals, Second finals), event-driven tab watching (`tabs.onUpdated` / `tabs.onRemoved`), session-first background probing, `AbortController` cancel + helper-tab cleanup, inline 11-color subject dot recoloring, dry-run diff preview (`sync:preview`), cancellable background sync (`sync:cancel`), `upcomingOnly` cutoff, `ignoreAbsent` (`GV báo vắng`), typed code/keyword blacklist filters, overlap conflict detection, survey-redirect recovery, and exam + class ICS/CSV downloads.
- Automated verification suite (`tests/core-regression.test.cjs`, `tests/ui-locale.test.cjs`, `tests/schedule-parser-browser.cjs`, `tests/design-browser.cjs`) verifies data integrity, locale key & placeholder symmetry, keyboard interaction, reduced-motion behavior, and zero overflow from 320px to 1100px.

## Brand Commitments

- Product name: **TDTU Schedule Exporter**; companion identity: **Miku The Helper** (`ヘルパー`).
- Local inline SVG Miku head mascot (`assets/miku-avatar.svg`) and optional ambient music notes, both controlled by the Animations setting and OS reduced-motion preference.
- Dark teal/aqua/pink visual system documented in `DESIGN.md` and split cleanly across `styles/tokens.css`, `styles/popup.css`, `styles/collection.css`, and `styles/options.css`.

## Evidence on Hand

- Extension source: `manifest.json`, `build.js`, `background.js`, `popup.html`/`.js`, `collection.html`/`.js`, `options.html`/`.js`, `lib/*.mjs`, `lib/locales/*.mjs`, `styles/*.css`.
- Technical architecture reference: `docs/ARCHITECTURE.md`.
- Packaged assets: `assets/miku-avatar.svg`, `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`.
- Documentation previews: `docs/images/{popup,collection,settings,calendar-setup}-{en,vi}.png`.
- No commercial claims, user counts, or testimonials exist; none may be fabricated.

## Product Principles

- **Schedule data leads:** Dates, class times, rooms, conflicts, and sync status carry the hierarchy; chrome stays out of the way.
- **Honest operational states:** Sign-in wait, survey interruption, week/exam reading progress, dry-run diff counts, empty/filtered weeks, and partial sync errors always state what is happening and the exact next action.
- **Safe non-destructive sync:** Users can preview calendar diffs and inspect every collected week or exam tab before syncing, cancel in-flight syncs, keep manual calendar reminders intact, and resume cleanly after partial failures.
- **Local-first durability:** Vanilla browser primitives, strict CSP compliance, static bundle verification, and consistent behavior across Chrome, Edge, and Firefox.

## Accessibility & Inclusion

- WCAG AA contrast (≥4.5:1 for body text, ≥3:1 for large text/controls) across all semantic states, with an 11px minimum floor for functional UI text.
- Full keyboard operation (Left/Right/Home/End on day strip, Enter/Space selection, Escape dismiss for popovers/dialogs, clear focus indicators, `aria-live` status announcements, `aria-pressed`/`aria-current`/`aria-disabled`).
- Zero horizontal overflow from 320px to desktop viewports; full `forced-colors` compatibility and complete animation opt-out via `.motion-off` and `prefers-reduced-motion: reduce`.
