# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Ton Duc Thang University (TDTU) students using Chrome/Edge (123+) or Firefox (140+, Android 142+) who want to fetch their weekly class timetables (including dual-major curricula) and exam schedules directly via the TDTU Student Mobile API and keep Google Calendar up to date without manual entry. Used primarily on desktop browser tabs and narrow split-screen windows (down to 320px).

## Product Purpose

Fetch TDTU weekly timetables and exam schedules directly over HTTPS from the TDTU Student Mobile API (`https://mobile-api.tdtu.edu.vn/TDT/`) inside the MV3 background worker—without opening background tabs or injecting scripts into webpages—let students pick any semester or start week, review sessions, time conflicts, subject colors, personal notes, and filters, preview calendar diffs, and sync directly to Google Calendar with per-subject colors and custom templates (or export RFC 5545 `.ics`, `.csv`, and 2x HiDPI Dark/Light `.png` timetables). Success means a student signs in once per browser session, reviews multiple upcoming weeks or exam periods, and syncs cleanly to Google Calendar with zero duplicates, non-destructive updates, zero accidental deletion of past/personal events, optional silent background change monitoring, and smooth single-flight re-authentication via an optional AES-GCM-256 vault.

## Positioning

A zero-server, strictly local MV3 extension (`v2.1.13`, Schema v6) targeting Chrome/Edge `123+` and Firefox `140+` (`142+` Android), built specifically for TDTU's Student Mobile API: it supports 1–20 week class collection (with Auto chronological next-semester scanning `HK1 → HK2 → HK hè → next year HK1`, smart unsorted-term resolution, year-stripped `defaultSemester` preference, semester & arbitrary start-week selection in both Popup and Collection, cross-semester continuation, and unconditional dual-major `cn=1`/`cn=2` merge & deduplication), all-period exam collection (Midterms, Finals, Second finals) with exam-vs-exam & exam-vs-class overlap detection, seat/note persistence, and a minute-accurate Exam Clock-Time Grid, outage/captive-portal classification with host cooldown circuit breaking, diacritic-insensitive search, TDTU Shift 1–5 badges/tokens, RAM-only `id_token` session storage (`chrome.storage.session`), optional local AES-GCM-256 encrypted auto re-sign-in, and a two-phase (`plan` -> `apply`) non-destructive `PATCH` Google Calendar sync with `extendedProperties.private` ownership, same-week reschedule preservation, Vietnam-timezone (`UTC+7`) upcoming cutoffs, and safe range-/term-bounded stale cleanup.

## Operating Context

- Three dedicated extension surfaces: toolbar popup ([popup.html](popup.html), 320px), full-tab collection workspace ([collection.html](collection.html)), and 6-section full-tab settings ([options.html](options.html)).
- Target TDTU API origin: `https://mobile-api.tdtu.edu.vn/*` (direct MV3 worker HTTPS calls with `credentials: 'omit'` and `AbortSignal.timeout(15_000)`—no webpage DOM access or script injection).
- Sync target: Google Calendar API (`www.googleapis.com/calendar/v3`) via `identity.launchWebAuthFlow` OAuth implicit flow using the student's own Client ID (`calendar.events` required for sync & live connection testing; `calendar.calendarlist.readonly` and `calendar.calendars` opt-in on demand in Settings).
- Optional permissions: `notifications` requested only on user opt-in when enabling desktop change alerts for silent background auto-recheck.
- Bilingual UI: English (default) and Vietnamese (`vi`) via semantic keys in `lib/locales/en.mjs` and `lib/locales/vi.mjs`; parsed class names, rooms, and event identities remain independent of UI language.

## Capabilities and Constraints

- Vanilla HTML, CSS, and native ES modules (`lib/*.mjs`, `styles/*.css`) with zero bundler and zero runtime dependencies; adopts Baseline Chrome `123+` web platform primitives natively (`light-dark()`, `@layer`, `@container`, CSS nesting, `content-visibility: auto`, native Popover API `#colorPopover`/`#gridInspectPopover`/`#saved`, shared native `<dialog id="confirmDialog">` replacing `window.confirm()`, accessible `<dialog id="tdtuAuthDialog">` & `<dialog id="vaultUnlockDialog">`, native `<progress id="collectProgressBar">`, `IntersectionObserver` scrollspy, strict `URL` OAuth redirect origin/pathname validation, `AbortSignal.any`/`AbortSignal.timeout`, `crypto.randomUUID`, and `OffscreenCanvas` PNG rendering); built, CSP-verified, and optionally zipped into Chrome and Firefox store packages (`dist/chrome`, `dist/firefox`, `dist/*.zip`) by `build.js`.
- Strict MV3 `extension_pages` CSP (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://www.googleapis.com https://mobile-api.tdtu.edu.vn; object-src 'none'; base-uri 'none'; form-action 'none'`) — no external CDNs, remote fonts, or external imagery.
- Settings live in `storage.local` (Schema v6 normalized `subjects` registry with automatic v1–v5 migration, UI theme, minimal mode, custom title/description templates, silent auto-recheck cadence, skipped sessions, and JSON backup/restore excluding `clientId` and forcing `autoPortalLogin: false`). Non-secret `deviceid` lives in `storage.local`; TDTU `id_token` sessions, Google OAuth access tokens, temporary collection session snapshots, popup semester picker state (`popupTermState`), and unlocked PIN vault keys live strictly in RAM (`chrome.storage.session`).
- Direct Mobile API collection supports inline MSSV + password sign-in (popup, workspace, and settings), signed-in account pills with Dual major badge & Sign Out, 1–20 consecutive weeks, Auto chronological next-semester scanning (`HK1 → HK2 → HK hè → next year HK1`) across Popup, Collection, Exams, and silent background recheck, shared `lib/term-picker.mjs` semester selection (`Auto` / `Auto · {term}` + `showPastSemesters` filtering) in both Popup (`#popupTermSelect`) and Collection, arbitrary start-week selection, dual-major (`cn=1`/`cn=2`) merge & dedup, all exam periods (Midterms, Finals, Second finals), optional AES-GCM-256 auto re-sign-in (PIN or Device non-extractable key + single-flight 401 coalescing + anti-lockout fuse), silent background auto-recheck with room/cancel/makeup diff alerts, Agenda & Visual Grid views with click-to-inspect popover, Quick Search/Conflicts/Today filters, weekly workload & free-slot summaries, D-1 exam alarms, guided 4-step OAuth setup wizard with live connection test, custom event templates with live preview, and Dark/Light/System + Minimal UI themes.
- Automated verification suite (`tests/unit/*.test.cjs`, `tests/ui-locale.test.cjs`, `tests/e2e/*.e2e.cjs` via `tests/run-e2e.cjs`, and `tests/extension-stress.cjs`) verifies Mobile API parsing & transport, data integrity, vault crypto, silent recheck safety, ZIP archive validity, locale symmetry, keyboard interaction, reduced-motion behavior, unpacked MV3 service-worker HTTPS Mobile API resilience, and zero overflow from 320px to 1100px in Dark and Light themes.

## Brand Commitments

- Product name: **TDTU Schedule Exporter**; companion identity: **Miku The Helper** (`ヘルパー`).
- Local inline SVG Miku head mascot (`assets/miku-avatar.svg`) and optional ambient music notes, controllable via Animations, OS reduced-motion preference, and Minimal mode (clean academic layout).
- Dark Miku teal/aqua/pink and WCAG AA Light daylight visual systems powered by `light-dark()` tokens, `@layer`, `@container`, and `content-visibility: auto`, documented in `DESIGN.md` and split cleanly across `styles/tokens.css`, `styles/popup.css`, `styles/collection.css`, and `styles/options.css`.

## Evidence on Hand

- Extension source: `manifest.json`, `build.js`, `background.js`, `popup.html`/`.js`, `collection.html`/`.js`, `options.html`/`.js`, `lib/*.mjs`, `lib/locales/*.mjs`, `styles/*.css`.
- Technical architecture reference: `docs/ARCHITECTURE.md`.
- Packaged assets: `assets/miku-avatar.svg`, `icons/icon16.png`, `icons/icon48.png`, `icons/icon128.png`.
- Documentation previews: `docs/images/{popup,collection,settings,calendar-setup}-{en,vi}.png`.
- No commercial claims, user counts, or testimonials exist; none may be fabricated.

## Product Principles

- **Schedule data leads:** Dates, class times, rooms, conflicts, and sync status carry the hierarchy; chrome stays out of the way.
- **Honest operational states:** Sign-in prompts, API connection progress, dry-run diff counts, empty/filtered weeks, background recheck status, and partial sync errors always state what is happening and the exact next action.
- **Safe non-destructive sync:** Users can preview calendar diffs and inspect every collected week or exam period before syncing, test OAuth connectivity before syncing, cancel in-flight syncs, keep manual calendar reminders intact, and resume cleanly after partial failures.
- **Local-first durability & minimal permissions:** Vanilla browser primitives, strict CSP compliance, zero webpage script injection, static bundle + ZIP verification, and consistent behavior across Chrome, Edge, and Firefox.

## Accessibility & Inclusion

- WCAG AA contrast (≥4.5:1 for body text, ≥3:1 for large text/controls) across Dark and Light themes and all semantic states, with an 11px minimum floor for functional UI text.
- Full keyboard operation (Left/Right/Home/End on day strip, `[`/`]`/`G` in Collection, Enter/Space selection, Escape dismiss for popovers/dialogs, clear focus indicators, `aria-live` status announcements, `aria-pressed`/`aria-current`/`aria-disabled`).
- Zero horizontal overflow from 320px to desktop viewports; full `forced-colors` compatibility and complete animation opt-out via `.motion-off`, `.minimal-mode`, and `prefers-reduced-motion: reduce`.
