# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Ton Duc Thang University (TDTU) students using Chrome, Edge, or Firefox (140+) who want to pull their weekly class timetables and exam schedules out of the TDTU Student Portal and keep Google Calendar up to date without manual entry. Used primarily on desktop browser tabs and narrow split-screen windows (down to 320px).

## Product Purpose

Read TDTU weekly timetables and exam schedules locally from live portal pages, let students review sessions, time conflicts, and subject/date filters, and sync them directly to Google Calendar with per-subject colors (or export ICS/CSV files in manual weekly mode). Success means a student goes from clicking Start to reviewing multiple upcoming weeks and syncing cleanly to Google Calendar with zero duplicates, zero accidental deletion of past/personal events, and clear recovery when TDTU prompts for sign-in or teaching-quality surveys.

## Positioning

A zero-server, strictly local MV3 extension built specifically for TDTU's portal quirks: it automates 1–8 week collection across Student Portal SSO sign-in, teaching-quality survey redirects, rowspan timetable grids, and New Year rollovers, then runs idempotent SHA-1 keyed Google Calendar sync with Vietnam-timezone (`UTC+7`) upcoming cutoffs and safe range-bounded stale cleanup.

## Operating Context

- Three extension surfaces: toolbar popup (`popup.html`, 320px), full-tab automatic collection review (`popup.html?collect=1`), and full-tab settings (`options.html`).
- Target TDTU origins: `stdportal.tdtu.edu.vn`, `teaching-quality-survey.tdtu.edu.vn`, and `lichhoc-lichthi.tdtu.edu.vn`.
- Sync target: Google Calendar API (`www.googleapis.com/calendar/v3`) via `identity.launchWebAuthFlow` OAuth implicit flow using the student's own Client ID.
- Bilingual UI: English (default) and Vietnamese (`vi`) via `i18n.js`; scraped class names, rooms, and event identities remain independent of UI language.

## Capabilities and Constraints

- Vanilla HTML, CSS, and JavaScript with zero runtime dependencies; built into `dist/chrome` and `dist/firefox` by `build.js`.
- Strict MV3 `extension_pages` CSP (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://www.googleapis.com;`) — no external CDNs, remote fonts, or external imagery.
- All settings live in `storage.local`; Google OAuth access tokens stay in service-worker memory only.
- Automatic timetable collection supports 1–8 consecutive weeks from the current Vietnam week, `upcomingOnly` cutoff, `ignoreAbsent` (`GV báo vắng`), typed code/keyword blacklist filters, overlap conflict detection, survey-redirect recovery (`Return to survey` + background fallback tab), and resumable partial-failure batch syncing (`syncWeeks`).
- Automated verification suite (`tests/core-regression.test.cjs`, `tests/ui-locale.test.cjs`, `tests/design-browser.cjs`) verifies data integrity, localization, keyboard interaction, reduced-motion behavior, and no overflow from 320px to 1100px.
- Confirmed scope for Automatic timetable collection (`popup.html?collect=1`): stays inside the extension's Miku Helper dark teal/aqua system (aligned with Settings and Popup) and focuses on multi-week collection, review, conflict inspection, and Google Calendar sync.

## Brand Commitments

- Product name: **TDTU Schedule Exporter**; companion identity: **Miku The Helper** (`ヘルパー`).
- Local inline SVG Miku head mascot (`assets/miku-avatar.svg`) and optional ambient music notes, both controlled by the Animations setting and OS reduced-motion preference.
- Existing dark teal/aqua/pink visual system documented in `DESIGN.md` and implemented across `popup.html`, `options.html`, and `theme.css`.

## Evidence on Hand

- Extension source: `popup.html`, `popup.js`, `collection.js`, `exam.js`, `options.html`, `options.js`, `background.js`, `shared.js`, `i18n.js`, `config.js`, `theme.css`.
- Packaged assets: `assets/miku-avatar.svg`, `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`.
- Reference documentation screenshots: `docs/images/popup-en.png`, `docs/images/settings-en.png`, `docs/images/calendar-setup-en.png` (and `-vi.png` variants).
- No commercial claims, user counts, or testimonials exist; none may be fabricated.

## Product Principles

- **Schedule data leads:** Dates, class times, rooms, conflicts, and sync status carry the hierarchy; chrome stays out of the way.
- **Honest operational states:** Sign-in wait, survey interruption, week-reading progress, empty/filtered weeks, and partial sync errors always state what is happening and the exact next action.
- **Safe idempotent sync:** Users can inspect every collected week before syncing, see overlap and filter effects upfront, and resume cleanly after partial failures.
- **Local-first durability:** Vanilla browser primitives, strict CSP compliance, and consistent behavior across Chrome, Edge, and Firefox.

## Accessibility & Inclusion

- WCAG AA contrast (≥4.5:1 for body text, ≥3:1 for large text/controls) across all semantic states.
- Full keyboard operation (Left/Right/Home/End on day strip, Enter/Space selection, clear focus indicators, `aria-live` status announcements, `aria-pressed`/`aria-disabled`).
- Zero horizontal overflow from 320px to desktop viewports; full `forced-colors` compatibility and complete animation opt-out via `.motion-off` and `prefers-reduced-motion: reduce`.
