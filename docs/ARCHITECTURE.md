# TDTU Schedule Exporter — Architecture & Internals (v2.1.0 / Schema v6)

This document describes the internal architecture, module dependency layers, Schema v6 data model, custom template engine, silent background auto-recheck, analytics & PNG rendering pipeline, two-phase sync engine, MV3 background protocol, AES-GCM-256 portal vault security design, and build/ZIP/test pipeline of **TDTU Schedule Exporter (`v2.1.0`)**.

> **Design constraints:** Pure vanilla ES modules (`*.mjs` / `*.js`), zero bundler, zero runtime npm dependencies, strict MV3 Content Security Policy (`default-src 'none'; script-src 'self'`), cross-browser compatibility for Chrome/Edge 105+ and Firefox 140+.

---

## 1. Repository Layout & Module Dependency Layers

```text
TDTU-Schedule-Exporter/
├── manifest.json                 # MV3 manifest v2.1.0 (Chrome base; transformed by build.js for Firefox)
├── package.json                  # Zero-dep npm scripts (build, build:zip, test, test:e2e, previews)
├── build.js                      # Zero-dep packager + HTML/CSS/ESM ref, CSP & version badge verifier
├── background.js                 # MV3 ES-module service worker / event page (Jobs, Alarms, Commands)
├── popup.html / popup.js         # 320px toolbar popup (Up Next, Auto/Manual toggle, single-week/exam workflow)
├── collection.html / .js         # Dedicated full-tab 1-20 week & exam workspace (Agenda/Grid, Inspector)
├── options.html / .js            # 6-section Settings page (Schema v6, Vault, Purge, History, JSON backup)
├── lib/
│   ├── dates.mjs                 # Leaf: pure ISO YYYY-MM-DD & Asia/Ho_Chi_Minh date/time helpers
│   ├── config.mjs                # Leaf: Schema v6 defaults, PERIOD_TIMES (1-16), GOOGLE_COLORS, PALETTE_PRESETS, bounds
│   ├── icons.mjs                 # Leaf: local 1.7px stroke SVG icon factory & mascot hydration (createElementNS)
│   ├── locales/
│   │   ├── en.mjs                # Leaf: English dictionary (100% key + {placeholder} symmetry with vi.mjs)
│   │   └── vi.mjs                # Leaf: Vietnamese dictionary
│   ├── i18n.mjs                  # Semantic-key translator with cached DOM updates & {placeholder} interpolation
│   ├── settings.mjs              # Schema v6 migration, sanitization, subject registry, skips, auto-palette, backup
│   ├── scrapers.mjs              # Self-contained TDTU DOM scrapers, controls, login and schedule validation
│   ├── shared.mjs                # Cross-browser ext Proxy, filters, overlaps, DOM helper h(), template wiring
│   ├── templates.mjs             # Pure single-pass event title/description template renderer & TDTU room parser
│   ├── schedule-cache.mjs        # Serialized storage.local.cachedSchedule write queue (classes & exams)
│   ├── portal-vault.mjs          # Web Crypto AES-GCM-256 vault (PBKDF2 PIN mode & IndexedDB non-extractable key)
│   ├── analytics.mjs             # Up Next, weekly workload, free-slot finder, D-N countdown, diffs, clashes
│   ├── export.mjs                # Unified CalendarItem model -> RFC 5545 ICS (+VTIMEZONE/+VALARM), CSV, Google
│   ├── timetable-png.mjs         # Pure overlap sub-column grid solver & 2x HiDPI Canvas 2D Dark/Light PNG export
│   ├── sync-engine.mjs           # Two-phase sync engine (prepare -> plan -> apply) + field diffs & safe purge
│   ├── sync-runner.mjs           # Google Calendar sync job execution, preview, purge & history persistence
│   ├── google-auth.mjs           # Session-cached OAuth tokens, 401 retry, calendar list, create & connection test
│   ├── collector.mjs             # Event-driven TDTU portal/semester/week automation + silent mode & auto-login
│   ├── bg-recheck.mjs            # Silent background auto-recheck runner, cooldown/mutex guards & change alerts
│   ├── color-popover.mjs         # Reusable 11-color inline subject swatch popover (popup & collection)
│   ├── schedule-ui.mjs           # Shared formatters, export binder, appearance/theme helper, dialogs
│   ├── vault-unlock-dialog.mjs   # Accessible modal PIN unlock prompt (Tab focus trap, AbortSignal cleanup)
│   ├── popup-cards.mjs           # Popup Up Next, Today's Remaining Classes, stale/D-1/changes alerts, cards
│   ├── popup-sync.mjs            # Popup sync job hydration & start/cancel controller
│   ├── collection-scope.mjs      # Collection rail semester, start-week & week-count scope controller
│   ├── collection-grid.mjs       # Collection timetable Grid view renderer and floating Grid Inspect popover
│   ├── collection-views.mjs      # Agenda/exam preview factories, search/filter, summaries, skipped bar & rail index
│   ├── collection-runner.mjs     # Collection lifecycle orchestrator (collect, switchMode, cancel, survey/steps)
│   ├── collection-sync.mjs       # Collection diff preview, re-entry guarded sync, 1h RAM snapshot persistence
│   ├── options-appearance.mjs    # Settings UI theme (Dark/Light/System), Minimal mode & template editor/preview
│   ├── options-subjects.mjs      # Settings subject palette, live search, cached-schedule import, notes/reminders
│   ├── options-filters.mjs       # Settings schedule filters, skipped-session list/restore, blacklist composer
│   ├── options-portal.mjs        # Settings collection weeks (1-20), freshness, silent auto-recheck & portal vault UI
│   └── options-calendar.mjs      # Settings OAuth wizard, connection test, calendar pickers, purge & sync history UI
├── styles/
│   ├── tokens.css                # Unified WCAG AA semantic tokens (dark & [data-theme="light"]), mascot, notes, dialogs, motion
│   ├── popup.css                 # 320px toolbar popup, Up Next, Today's Remaining, Auto/Manual toggle styles
│   ├── collection.css            # Full-tab rail + stage, Agenda, Grid view, Inspect Popover, summary chips
│   └── options.css               # 6-section Settings IA, sticky nav, vault panel, purge & sync history styles
├── assets/                       # Packaged local SVG mascot assets
├── icons/                        # Extension toolbar & store icons (16/48/128)
├── scripts/
│   └── capture-previews.cjs      # Playwright screenshot generator for docs/images
└── tests/
    ├── run-e2e.cjs                 # E2E orchestrator (schedule-parser-browser.cjs + 4 isolated E2E suites)
    ├── ui-locale.test.cjs          # Locale key symmetry, {placeholder} parity, HTML/JS key & CSP/asset audit
    ├── schedule-parser-browser.cjs # Chromium DOM parser, control injection & exam tab tests
    ├── helpers/
    │   ├── chrome-mock.cjs         # Shared in-memory chrome.* mock for Node unit tests
    │   └── browser-harness.cjs     # Shared Playwright/Chromium launcher, extension context & overflow assertions
    ├── unit/
    │   ├── analytics-cache.test.cjs    # Schedule cache serialization, analytics, countdown, diff & clashes
    │   ├── collector-recheck.test.cjs  # Collector state machine & silent background auto-recheck guards
    │   ├── export-scrapers.test.cjs    # RFC 5545 ICS, BOM CSV, PNG grid solver & DOM scraper extraction
    │   ├── portal-vault.test.cjs       # Web Crypto AES-GCM-256 PIN/device vault & login form pinning
    │   ├── settings-dates.test.cjs     # Pure ISO dates, Schema v6 migration, skips & backup sanitization
    │   ├── sync-engine.test.cjs        # Two-phase sync planning, reschedules, scoped purge & retry logic
    │   └── ui-modules-build.test.cjs   # Icons, schedule-ui, color-popover, collection-scope & build ZIP check
    └── e2e/
        ├── popup.e2e.cjs               # Toolbar popup workflows, day strip, export modal & overflow
        ├── options.e2e.cjs             # Settings sections, vault UI, templates, OAuth wizard & overflow
        ├── collection.e2e.cjs          # Collection Agenda/Grid, inspect popover, search/filter & overflow
        └── theme-contrast.e2e.cjs      # Dark/Light/System WCAG AA contrast, minimal & reduced-motion audit
```

### Dependency Layers (Strict Acyclic DAG)

```text
Layer 0 (Leaf)      : dates.mjs · config.mjs · icons.mjs · locales/{en,vi}.mjs
Layer 1 (Core)      : i18n.mjs · settings.mjs · scrapers.mjs
Layer 2 (Domain)    : shared.mjs · templates.mjs · schedule-cache.mjs · portal-vault.mjs
Layer 3 (Engines)   : analytics.mjs · export.mjs · timetable-png.mjs · sync-engine.mjs
                      google-auth.mjs · collector.mjs · bg-recheck.mjs · sync-runner.mjs
Layer 4 (UI Kit)    : color-popover.mjs · schedule-ui.mjs · vault-unlock-dialog.mjs
Layer 5 (Feature)   : popup-{cards,sync}.mjs · collection-{scope,grid,views,runner,sync}.mjs
                      options-{appearance,subjects,filters,portal,calendar}.mjs
Layer 6 (Entries)   : background.js · popup.js · collection.js · options.js
```

---

## 2. Settings Schema v6 (`lib/config.mjs`, `lib/settings.mjs`)

All user preferences live under `chrome.storage.local.settings` using `SETTINGS_SCHEMA_VERSION = 6` (automatically migrating v1–v5):
- Added in v6: `uiTheme` (`'dark' | 'light' | 'system'`), `minimalMode` (`boolean`), `titleFormat` adds `'custom'`, `titleTemplate` (max 120 chars), `descriptionTemplate` (max 240 chars), `autoRecheckHours` (`0 | 6 | 12 | 24`), `autoRecheckNotify` (`boolean`).

```js
{
  schemaVersion: 6,
  language: 'en' | 'vi',
  uiTheme: 'dark' | 'light' | 'system',
  minimalMode: false,
  animateMascot: true,
  subjects: {
    '501042': {
      color: 'tomato',
      name: 'Phương pháp lập trình',
      reminder?: 'default' | 'none' | '10' | '15' | '30' | '60',
      note?: string              // max 160 chars; synced to descriptions & displayed on cards
    }
  },
  blacklist: [{ match: '000000', name: '...', type?: 'code' | 'name' }],
  skippedSessions: ['2026-11-09|501042|1|3'], // canonical YYYY-MM-DD|CODE|PS|PE, max 200
  ignoreAbsent: true,
  automaticTimetable: true,
  autoPortalLogin: false,        // opt-in; forced false in JSON exports/imports
  weeksToCollect: 2,             // integer 1..20 (MAX_WEEKS_TO_COLLECT = 20)
  upcomingOnly: true,            // Vietnam (Asia/Ho_Chi_Minh) midnight boundary
  freshnessDays: 7,              // 0 (Off) | 3 | 7
  autoRecheckHours: 0,           // 0 (Off) | 6 | 12 | 24
  autoRecheckNotify: false,      // opt-in desktop notifications on background diff
  showRoomHelper: true,          // TDTU building & floor hints (e.g. Bldg F · Fl 3, Online)
  defaultViewMode: 'agenda' | 'grid',
  pngTheme: 'dark' | 'light',
  defaultColor: 'graphite',
  titleFormat: 'vi' | 'en' | 'code-vi' | 'custom',
  titleTemplate: '',             // max 120 chars when titleFormat === 'custom'
  descriptionTemplate: '',       // max 240 chars
  classReminder: 'default' | 'none' | '10' | '15' | '30' | '60',
  examReminder: 'default' | 'none' | '10' | '15' | '30' | '60',
  clientId: '',
  calendarId: 'primary',
  examCalendarId: ''             // optional dedicated exam calendar; falls back to calendarId
}
```

### Key Guarantees & Helpers
- **Deterministic migration (`migrateSettings`):** Legacy v1–v5 records (including parallel `subjectColors` + `subjectNames` maps) upgrade cleanly to `schemaVersion: 6`. `createSettingsStore().load()` silently persists upgraded records when older schema versions are detected.
- **Prototype safety:** Subject and color maps are built with `Object.create(null)` and accessed via `hasOwn()`, rejecting prototype keys (`__proto__`, `constructor`, `toString`).
- **Skipped sessions (`sessionSkipKey`, `toggleSkippedSession`):** Canonical keys `YYYY-MM-DD|CODE|PS|PE` (up to `MAX_SKIPPED_SESSIONS = 200`) are validated on sanitization and automatically pruned when older than 30 days relative to Vietnam's current date.
- **Per-subject overrides & routing:**
  - `reminderForItem(item, isExam, settings)` prefers a subject's custom `reminder` before falling back to `examReminder` or `classReminder`.
  - `resolveCalendarId(kind, settings)` routes `'exam'` items to `examCalendarId` when non-empty, otherwise `calendarId || 'primary'`.
- **Auto-palette assignment (`autoAssignSubjectColors`):** Balances colors across `PALETTE_PRESETS` (`distinct`, `vibrant`, `calm`) using least-used color selection.
- **Safe JSON Backup & Restore:** `buildExportableSettings()` strips `clientId` and forces `autoPortalLogin = false`. `parseImportedSettings()` sanitizes imported payloads (v2–v6), forces `autoPortalLogin = false`, and preserves the browser's existing `clientId`.

---

## 3. Dates, Serialized Cache, Analytics & Exporters

### Pure ISO Dates (`lib/dates.mjs`)
- Leaf module with zero internal dependencies. Provides `isValidIsoDate()`, `offsetCalendarDate()`, `vietnamDate()`, `vietnamNowParts()`, `mondayOfIso()`, and `parseHM()`.
- Scraped class dates are pure `'YYYY-MM-DD'` strings (`exactDate`); `normalizeExactDate()` in `lib/shared.mjs` also normalizes legacy millisecond timestamps in `Asia/Ho_Chi_Minh`.

### Serialized Schedule Cache (`lib/schedule-cache.mjs`)
- Stores `{ updatedAt, classes, exams }` in `chrome.storage.local.cachedSchedule` (capped at `MAX_CACHED_ITEMS = 400` each, retaining dates from 7 days prior onward).
- `saveCachedSchedule()` chains all reads/writes through a single `writeChain` promise queue so concurrent writers (e.g., popup manual scrape + collection workspace) never overwrite each other. `loadCachedSchedule()` awaits `writeChain` before reading.

### Pure Analytics (`lib/analytics.mjs`)
- `findNextUpcomingSession()` — identifies the active (`state: 'now'`) or soonest class/exam within the next 7 days in Vietnam time (prioritizing active exams over overlapping active classes).
- `computeWeekSummary()` — calculates `sessionCount`, `totalPeriods`, `totalMinutes`, `totalHours`, `activeDays`, `busiestDay`, and long breaks (`>= 60` min gaps).
- `computeFreeSlots()` — finds completely free Mon–Sat days and open daytime windows (`06:50–17:55`, gaps `>= 90` min).
- `computeExamCountdown()` — computes Vietnam-calendar `daysUntil` (`D-N`) for upcoming non-blacklisted exams and identifies `nextExam`.
- `findExamClassOverlaps()` — detects minute-level overlaps between eligible exams and classes on the same Vietnam calendar date.
- `diffCachedSchedules()` / `diffCachedExams()` — diffs previous vs newly collected sessions on overlapping dates/examKinds (reporting room changes, period/time moves, additions, removals, `GV báo vắng`, and `GV dạy bù`).

### Unified Export & 2x HiDPI PNG Renderer (`lib/export.mjs`, `lib/timetable-png.mjs`)
- **Unified `CalendarItem` (`lib/export.mjs`):** `toCalendarItem(entry, kind, settings)` normalizes classes (`PERIOD_TIMES` 1–16) and exams, embedding personal subject notes and TDTU room hints (`parseRoomInfo()`) into `description` when `showRoomHelper` is enabled.
  - `generateICS()`: RFC 5545 with embedded `VTIMEZONE` (`Asia/Ho_Chi_Minh`, `+0700`), 75-byte UTF-8 `icsFold`, language-independent FNV-1a UIDs, and `VALARM` triggers when explicit reminder minutes are set.
  - `generateCSV()`: UTF-8 BOM CSV with formula-injection neutralization (`csvCell`) for classes and exams.
- **2x HiDPI PNG Timetable (`lib/timetable-png.mjs`):**
  - `computeGridBlocks()` (zero-DOM pure solver) maps classes onto Mon–Sun columns and `P1–P12` or `P1–P16` rows, partitioning overlapping clusters into side-by-side `subCol` / `subCols` lanes.
  - `renderTimetablePngBlob()` draws a `1440×960` canvas scaled `2x` (`2880×1920` output PNG) with `'dark'` and `'light'` themes, WCAG contrast-selected card text ink, today-column highlight, and zero external font/image requests.

---

## 4. Two-Phase Sync Engine & OAuth (`lib/sync-engine.mjs`, `lib/google-auth.mjs`)

### Two-Phase Sync Pipeline
```text
Input Payload
   │
   ▼  prepareClassSync() / prepareExamSync()        ← validates BEFORE OAuth
   │
   ▼  fetchExistingRange() / fetchExistingExams()
   │
   ▼  computeClassSyncPlan() / computeExamSyncPlan() ← pure diff, zero HTTP writes
   │     ├── create[]      (POST with extendedProperties.private)
   │     ├── patch[]       (PATCH confirmed events; preserves manual reminders)
   │     ├── resurrect[]   (PUT cancelled events -> status: 'confirmed')
   │     ├── remove[]      (DELETE stale own events within cutoff & MAX_DELETE = 60)
   │     └── unchanged[]   (skipped)
   │     └── breakdown + itemDiffs ({ time, room, title, note, color, reminder, metadata })
   │
   ▼  applySyncPlan(plan, apiCall, { signal, onProgress })
```

### Sync Invariants & Purge
- **Ownership tagging:** Every synced event stores `extendedProperties.private`:
  - Classes: `tdtuApp=schedule-exporter`, `tdtuKind=class`, `tdtuKey`, `tdtuSubject`
  - Exams: `tdtuApp=schedule-exporter`, `tdtuKind=exam`, `tdtuKey`, `tdtuTerm`, `tdtuExamKind`
- **Reschedule preservation & legacy migration:** `matchRescheduledEvents()` matches a single unmatched incoming class against a single unmatched existing class sharing `(weekMondayOf(dateTime), subjectKey)` (using Vietnam time for UTC-qualified RFC 3339 strings) and `PATCH`es it in place. Legacy v1 SHA-1 IDs (`tdtu<40hex>` / `tdtue<40hex>`) upgrade in place without duplicates.
- **Safe Scoped Purge (`scanOwnedEvents`, `purgeOwnedEvents`):** Scans across resolved class and/or exam calendars (`resolvePurgeTargets()`), selecting only events passing `isOwnEvent()` within the requested `scope` (`upcoming` vs `all`) and `kind` (`all` / `class` / `exam`), guarded by `MAX_PURGE = 1000`. Personal events and manually imported ICS events are never modified.
- **Resilience:** `SYNC_CONCURRENCY = 5`, `API_TIMEOUT_MS = 15000`, `MAX_RETRIES = 3` (`429`/`5xx` respecting `Retry-After`), `MAX_RANGE_DAYS = 62`, `MAX_EVENTS = 300`, mid-batch `401` retry resuming from `nextUnitIndex`, and end-to-end `AbortSignal` cancellation.

### Google OAuth & Calendar Management (`lib/google-auth.mjs`)
- Access tokens reside exclusively in RAM (`chrome.storage.session.cachedAuth`, `TOKEN_EXPIRY_BUFFER_MS = 60000`) and are never written to `storage.local`.
- Core scope: `https://www.googleapis.com/auth/calendar.events`.
- Opt-in scopes requested only when invoked in Settings:
  - `listWritableCalendars()`: `calendar.calendarlist.readonly`
  - `createDedicatedCalendar(summary)`: `calendar.calendars` (creates a new calendar with `timeZone: 'Asia/Ho_Chi_Minh'`).

---

## 5. MV3 Background Worker, Alarms, Commands & Message Protocol (`background.js`)

### Message Protocol (Sender-Restricted)

| Message Type | Allowed Senders | Behavior |
|---|---|---|
| `calendar:list` | `options.html` | Requests `calendar.calendarlist.readonly` on demand and returns writable calendars. |
| `calendar:create` | `options.html` | Requests `calendar.calendars` on demand, creates a dedicated TDTU calendar (`Asia/Ho_Chi_Minh`), returns `{ calendar: { id, summary } }`. |
| `calendar:test` | `options.html` | Verifies OAuth sign-in & write access (`events.list` under `calendar.events`), returns `{ ok, id, summary, timeZone, accessRole }`. |
| `recheck:now` | `options.html` | Triggers an immediate non-interactive background recheck (`runSilentRecheck({ force: true })`), returning status & change count. |
| `history:clear` | `options.html` | Removes `storage.local.syncHistory` and returns `{ cleared: true }`. |
| `sync:purgePreview` | `options.html` | Runs `scanSyncedEvents({ scope, kind })` under `previewInFlight` lock (zero deletions); returns `{ total, classes, exams, perCalendar }`. |
| `sync:purge` | `options.html` | Rechecks the reviewed `perCalendar` event set under `activeJob` before deleting, then writes `purgeEpoch`, clears `storage.session.lastCollection`, and records `syncHistory`. |
| `sync:preview` | `popup.html`, `collection.html` | Runs Phase 1 diff planning (`previewSync`) under `previewInFlight` mutex (zero writes); returns `{ counts, breakdown, itemDiffs }`. |
| `sync:start` | `popup.html`, `collection.html` | Starts a single `runSyncJob` (`kind: 'classes' \| 'classWeek' \| 'exams'`) under `AbortController`, writes throttled `syncJob` + `syncStatus` (`leaseUntil`), and appends `syncHistory`. |
| `sync:cancel` | `popup.html`, `collection.html` | Aborts the matching `activeJob` immediately via `AbortController.abort()`. |

### `chrome.alarms` Freshness & D-1 Exam Lifecycle
- `manifest.json` declares `"alarms"` so `background.js` can schedule `FRESHNESS_ALARM_NAME = 'tdtu-freshness-check'` (`periodInMinutes: 360` when `freshnessDays > 0`).
- `syncFreshnessAlarm()` and `checkScheduleFreshness()` run on `runtime.onInstalled`, `runtime.onStartup`, `alarms.onAlarm`, and `storage.onChanged` (`settings` or `cachedSchedule`).
- **Priority check:**
  1. **D-1 / D-0 Exam Alert:** Calls `computeExamCountdown(cached.exams, SETTINGS)`. If `nextExam.daysUntil <= 1`, persists `storage.local.scheduleAlert = { kind: 'exam-tomorrow', name, daysUntil, dateIso, ts }` and sets toolbar badge `'!'` (when no sync job is active).
  2. **Stale Cache Alert:** Otherwise, if `freshnessDays > 0` and `cached.updatedAt` age `>= freshnessDays * 86400000`, persists `{ kind: 'stale', daysOld, ts }` and sets toolbar badge `'•'`.
  3. **Clear:** Otherwise removes `scheduleAlert` and clears `'•'` or `'!'` (only if the `'!'` came from a prior `exam-tomorrow` alert, preserving sync error badges).

### Keyboard Commands (`chrome.commands`)
- `open-collection` (suggested key `Alt+Shift+S`): focuses an existing `collection.html` tab in the current window, or opens `collection.html` (`collection.html?mode=exams` if the active tab URL is `/xemlichthi.aspx`).

### Sync History Log (`recordSyncHistory`)
- Persists up to `MAX_SYNC_HISTORY = 10` records in `storage.local.syncHistory` with `{ id, ts, kind, action ('sync' | 'purge'), calendarId, counts, state ('done' | 'cancelled' | 'error'), error }`.

---

## 6. AES-GCM-256 Portal Vault & Collector Security Architecture

### Encrypted Credential Storage (`lib/portal-vault.mjs`)
- **Zero plaintext on disk:** Credentials are encrypted with Web Crypto **AES-GCM-256** and a fresh 96-bit (12-byte) IV before saving to `chrome.storage.local.portalVault` (`{ v: 1, mode, iv, ct, studentIdMask, updatedAt, failed }`).
- **Two key modes:**
  - **`pin` mode:** Derives a 256-bit AES-GCM key via **PBKDF2-SHA256** (`PBKDF2_ITERATIONS = 310000`, 16-byte random salt). The derived raw key bytes are serialized only into RAM (`chrome.storage.session.portalVaultSessionKey`), cleared on browser shutdown or `lockPortalVault()`. Zeroized `Uint8Array` buffers are cleared in `finally` blocks after crypto operations.
  - **`device` mode (no PIN):** Generates a **non-extractable** (`extractable: false`) AES-GCM-256 `CryptoKey` stored in extension IndexedDB (`tdtu-portal-vault`, object store `keys`, key `device-aes-gcm`).
- **Backup isolation:** `settings.mjs` strips `clientId` and forces `autoPortalLogin = false` on export/import; `portalVault` lives outside `settings` and is wiped by **Restore defaults** (`clearPortalCredentials()`).

### Portal Automation & Safety Guards (`lib/scrapers.mjs`, `lib/collector.mjs`, `lib/vault-unlock-dialog.mjs`)
1. **Session-first background probe:** `openTargetTab()` probes `/tkb2.aspx` or `/xemlichthi.aspx` in a background tab before touching login.
2. **PIN prompt when locked:** If `autoPortalLogin` is enabled and `readPortalCredentials()` returns `{ ok: false, reason: 'locked' }`, `collection.js` opens `createVaultUnlockDialog()` (modal `<dialog>` with Tab focus trap, focus restoration, immediate PIN clearing, and `Sign in manually` fallback).
3. **Strict origin & form-action pinning:** Auto-fill runs only if `isExactPortalLoginUrl(tab.url)` matches `https://stdportal.tdtu.edu.vn/login*`. `fillAndSubmitPortalLogin()` executes with `allFrames: false`, re-verifies `location.protocol === 'https:' && location.hostname === 'stdportal.tdtu.edu.vn'`, and resolves `<form>` `action` against `location.href` to enforce `resolved.origin === 'https://stdportal.tdtu.edu.vn'`.
4. **CAPTCHA / OTP bail-out:** Detects visible reCAPTCHA/hCaptcha/Turnstile/image CAPTCHA or OTP (`autocomplete="one-time-code"`, `otp`, `captcha`) inputs and returns `{ status: 'captcha_or_mfa' }` without touching credential fields, focusing the portal tab for manual user verification.
5. **Single-attempt anti-lockout fuse:** Only submits once (`autoLoginState === 'idle' -> 'submitted'`). If `detectPortalLoginError()` detects a visible login error or `AUTO_LOGIN_SILENT_TIMEOUT_MS = 10000` expires without leaving login, `markPortalLoginFailed(true)` sets `portalVault.failed = true`, brings the portal tab forward, and blocks future auto-login attempts until the user clicks **Resume auto sign-in** in Settings or completes sign-in manually.
6. **Threat model boundary:** Protects stored credentials from casual disk/JSON inspection and (with PIN mode) from disk-only extraction while locked. Once unlocked (or in device auto-unlock mode), code with full access to the active OS user session or browser profile could access session RAM or browser context.

---

## 7. UI Controllers, Hydration & Localization

- **Strict CSP DOM construction & hydration:** Every UI module uses `document.createElement` / `h()` and `lib/icons.mjs` (`createElementNS` SVG factories) with zero `innerHTML`. `hydrateIcons()`, `hydrateMascot()`, and `hydrateVersionBadges()` run on load across extension pages.
- **Unified WCAG AA Semantic CSS Tokens (`styles/tokens.css`):** Centralizes `--bg-*`, `--ink*`, `--accent*`, `--danger-*`, `--ok-*`, `--warn-*`, and `--info-*` tokens across `:root` (Dark) and `html[data-theme="light"]`, shared across `popup.css`, `collection.css`, and `options.css`.
- **Popup (`popup.js`, `lib/popup-cards.mjs`, `lib/popup-sync.mjs`):** Hosts the **Auto / Manual** toggle (`#popupModeSwitch`), **Up Next** + **Today's Remaining Classes** + `D-N` exam line, **D-1 / Stale** notice banner, single-week day filter strip, inline color popover, ICS/CSV/PNG export modal, and active `syncJob` hydration/cancellation.
- **Collection Workspace (`collection.js`, `lib/collection-scope.mjs`, `lib/collection-grid.mjs`, `lib/collection-views.mjs`, `lib/collection-runner.mjs`, `lib/collection-sync.mjs`):** Provides a collapsible rail + main stage with **Classes** (`1–20` weeks) and **Exam schedule** modes, semester/start-week/week-count scope controls, **Agenda** and **Grid** views, **Click-to-Inspect Grid Popover**, **Quick Search / Conflicts only / Today** filter bar, **Week Summary & Free-Slot chips**, **Exam–Class clash banner**, **Skipped sessions bar**, keyboard shortcuts (`[`, `]`, `G`), field-level diff preview chips, and 1-hour RAM session restore (`storage.session.lastCollection`, invalidated on `purgeEpoch`).
- **Settings (`options.js`, `lib/options-*.mjs`):** Implements a 6-section IA (`Appearance`, `Subject colors`, `Collection & Portal`, `Filters`, `Google Calendar`, `Backup & reset`) with serialized `saveChain` + `lastSavedSnapshot` diffing (preventing active-input focus loss on `storage.onChanged`), cached-schedule subject import, secret reveal controls, portal vault controls, purge preview/execute, and sync history viewer.
- **Localization (`lib/i18n.mjs`, `lib/locales/{en,vi}.mjs`):** 100% key and `{placeholder}` parity enforced by `tests/ui-locale.test.cjs`.

---

## 8. Build, Verification & Local Testing

### Build Packages & Store ZIPs
```powershell
npm run build             # builds dist/chrome and dist/firefox (node build.js)
npm run build:zip         # builds dist/chrome, dist/firefox + dist/tdtu-schedule-exporter-v<version>-{chrome,firefox}.zip
node build.js chrome      # Chrome/Edge only
node build.js firefox     # Firefox 140+ only
```
To set a custom Firefox add-on ID (which determines the Firefox OAuth Redirect URI):
```powershell
$env:TDTU_GECKO_ID = "your-id@example.com"; node build.js firefox
```
`build.js` statically verifies every `.html`, `.css`, `.js`, and `.mjs` file inside `dist/<target>` and fails the build if:
- Any manifest entry, relative HTML `src`/`href`, CSS `url(...)`, or ES module relative `import`/`export` is missing.
- Any external `http(s)://` script, image, stylesheet, or CSS URL leaks into CSP-protected extension pages.
- Any `.html` file contains an inline `<script>` without `src=` or an inline `on*=` event handler attribute.
- Any static `<span class="version">` badge in `.html` drifts from `'v' + manifest.version`.

### Verification Matrix
```powershell
# 1. Build & verify Chrome/Firefox packages + store-ready ZIPs
npm run build:zip

# 2. Unit & locale suite (tests/unit/*.test.cjs + tests/ui-locale.test.cjs)
npm test

# 3. Full browser E2E suite (schedule-parser-browser.cjs + tests/e2e/*.e2e.cjs via tests/run-e2e.cjs)
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:UI_ARTIFACT_DIR = "$env:TEMP\tdtu-v8-audit"
npm run test:e2e

# 4. Regenerate documentation preview screenshots (docs/images/)
npm run previews

# 5. Impeccable static UI/a11y/antipattern detector
impeccable detect --json popup.html collection.html options.html
```

---

## 9. Standalone ESP32-S3 E-Ink Firmware (`firmware/`, v2.1.0)

The companion firmware under `firmware/` is a standalone ESP32-S3 Arduino/PlatformIO application (`v2.1.0`) that fetches classes and exams directly from `https://mobile-api.tdtu.edu.vn/TDT/` over verified HTTPS, caches schedules locally on LittleFS, and renders `400×300` 1-bit **Agenda** and **Weekly** views onto a 4.2" SPI E-Paper panel — no Docker or companion server is required.

### 9.1 File Layout (`firmware/`)

```text
firmware/
├── platformio.ini                # ESP32-S3 N16R8 build config (qio_opi, 16MB, lib_deps)
├── README.md                     # English setup, wiring, Web UI & testing guide
├── README.vn.md                  # Vietnamese setup, wiring, Web UI & testing guide
├── src/
│   ├── config.example.h          # Template configuration (32 #define macros; copy to config.h)
│   └── main.cpp                  # PlatformIO entry point
├── tdtu_eink/
│   ├── tdtu_eink.ino             # Arduino IDE sketch (includes config.h & app.h)
│   ├── app.h                     # Boot flow, Wi-Fi/NTP, SPI display loop, BOOT ISR, sleep
│   ├── error_info.h              # Error kinds, overlay copy, retry delay mapping
│   ├── frame_cache.h             # 1-bit framebuffer FNV-1a fingerprint & partial-streak tracking
│   ├── menu_input.h              # BOOT gesture classifier & 12-item menu state machine
│   ├── runtime_config.h          # NVS StoredConfig struct ("runtime-v2") & defaults
│   ├── schedule_builder.h        # Week expansion, filtering, SleepConfig wakeup calculator
│   ├── schedule_payload.h        # JSON payload validation & schema constants
│   ├── schedule_store.h          # Atomic LittleFS /schedule.json v2 read/write & pruning
│   ├── schedule_view.h           # 400x300 Agenda/Weekly renderer & centered error pill overlay
│   ├── settings.h                # Setup SoftAP, captive portal, LAN Web UI, NVS persistence
│   ├── settings_menu.h           # On-device 12-item Settings Menu screen renderer
│   ├── tdtu_api_client.h         # HTTPS-only POST client, TLS/CA policy, 512 KB BoundedBuffer
│   ├── tdtu_dates.h              # Pure ISO date & Asia/Ho_Chi_Minh helpers
│   ├── tdtu_parser.h             # cJSON parsers for terms, timetable, exams, student info
│   └── tdtu_sync.h               # Multi-step Mobile API sync, dual-major & anti-lockout fuse
└── tests/
    └── native.cpp                # 16 host-side C++17 unit tests (linked with -lcjson)
```

### 9.2 Build & Flash Configuration

- **PlatformIO (`firmware/platformio.ini`):** `[env:esp32-s3]`, `platform = espressif32`, `board = esp32-s3-devkitc-1`, `framework = arduino`, `monitor_speed = 115200`, `board_upload.flash_size = 16MB`, `board_build.partitions = default_16MB.csv`, `board_build.arduino.memory_type = qio_opi`, `build_flags = -DBOARD_HAS_PSRAM -DCORE_DEBUG_LEVEL=1`.
- **Libraries (`lib_deps`):** `zinggjm/GxEPD2@^1.6.2`, `adafruit/Adafruit GFX Library@^1.11.11`, `olikraus/U8g2_for_Adafruit_GFX@^1.8.0`.
- **Config files:** Copy `firmware/src/config.example.h` to `firmware/src/config.h` for PlatformIO (`pio run -d firmware -t upload`), or `firmware/tdtu_eink/config.h` for Arduino IDE (QIO flash, 16 MB flash, OPI PSRAM, 16 MB partition scheme with SPIFFS/LittleFS). Note that macros without `#ifndef` guards (`FW_VERSION`, `WIFI_SSID`, `WIFI_PASS`, `WIFI_TIMEOUT_MS`, `FAIL_SLEEP_SEC`, `DEFAULT_SLEEP_SEC`, `MIN_SLEEP_SEC`, `MAX_SLEEP_SEC`, `EPD_WIDTH`, `EPD_HEIGHT`, `EPD_BUF_SIZE`, `EPD_PIN_*`, `EPD_DRIVER_CLASS`) must remain defined in `config.h`.

### 9.3 Hardware & SPI Display Pipeline

| Pin / Function | Macro | Default GPIO | Notes |
| --- | --- | --- | --- |
| `SCK` / `CLK` | `EPD_PIN_SCK` | `12` | Hardware SPI clock |
| `MOSI` / `DIN` | `EPD_PIN_MOSI` | `11` | Hardware SPI MOSI (MISO unused, `-1`) |
| `CS` | `EPD_PIN_CS` | `10` | SPI chip select |
| `DC` | `EPD_PIN_DC` | `9` | Data / Command |
| `RST` | `EPD_PIN_RST` | `8` | Panel reset |
| `BUSY` | `EPD_PIN_BUSY` | `7` | Panel busy input |
| `VCC` / `GND` | — | `3.3V` / `GND` | Standard E-Paper power |
| Onboard `BOOT` | `BOOT_BUTTON_PIN` | `0` | `INPUT_PULLUP`, `CHANGE` ISR |
| Onboard WS2812 RGB LED | `RGB_LED_PIN` | `48` | `38` on some ESP32-S3-DevKitC-1 v1.1 boards |

- **Panel & framebuffer:** `GxEPD2_BW<EPD_DRIVER_CLASS, EPD_DRIVER_CLASS::HEIGHT>` driving `400×300` monochrome (`EPD_BUF_SIZE = 15,000 B`). Default driver is `GxEPD2_420_GDEY042T81` (Waveshare 4.2" Rev2.2 / Good Display `GDEY042T81`, SSD1683); older Rev2.1 (UC8176 / IL0398) panels select `GxEPD2_420`.
- **SPI lifecycle:** Every draw site calls `SPI.begin(EPD_PIN_SCK, -1, EPD_PIN_MOSI, EPD_PIN_CS);`, initializes with `display.init(115200, !usePartial, 2, false);` (or `true` for forced full draws/setup screen), and tears down with `display.hibernate(); SPI.end();`.
- **Refresh strategy & power-cut safety:** Skips drawing completely when the rendered framebuffer matches RAM (`panelFrame.frame`) or NVS FNV-1a 64-bit fingerprint (`panel-frame-v1`). Allows up to `MaxPartialStreak = 8` consecutive partial refreshes before forcing a full refresh. Clears the NVS fingerprint before each panel write so a mid-refresh brownout triggers a clean redraw on next boot. After hibernate wake, writes the previous image to controller RAM `0x26` (`writeImageToPrevious`) before issuing partial updates.

### 9.4 Direct TDTU Mobile API Client & TLS/CA Strategy

- **Transport (`tdtu_api_client.h`):** HTTPS-only (`-100` if base URL is not `https://`), `POST`, `application/x-www-form-urlencoded`, `Accept: application/json`, `Accept-Encoding: identity`, `setReuse(false)`, redirects disabled, timeout `API_TIMEOUT_MS` (`15000 ms`, TLS handshake `+2 s`). Responses flow into a PSRAM-preferred `BoundedBuffer` capped at `MaxResponseBytes = 512 KB`.
- **TLS / CA precedence:**
  1. `TDTU_API_ROOT_CA` (if non-empty PEM) → `client.setCACert(customCa)`.
  2. `API_TLS_INSECURE != 0` (explicit opt-in) → `client.setInsecure()` with serial warning.
  3. Arduino-ESP32 Core `>= 3.1.0` → `client.useBuiltinCACertBundle()` (Mozilla CA bundle).
  4. Earlier cores (e.g., PlatformIO `espressif32` 6.x) → embedded `kDigiCertGlobalRootG2` (valid until `2038-01-15`, SHA-1 `DF3C24F9BFD666761B268073FE06D1CC8D4F82A4`).
- **Endpoints (`https://mobile-api.tdtu.edu.vn/TDT/`):**
  1. `login/checklogin` — sends `username`, `password`, `deviceid`, `model=TDTU-EInk-ESP32`, `systemversion=14`, `devicetype=Android`, `deviceName=TDTU E-Ink ESP32-S3` (no Bearer; request body cleared via `wipeString()`).
  2. `StudentInfo/GetInfo` — Bearer; best-effort profile & dual-major detection.
  3. `ThoiKhoaBieu/GetListTerm` — Bearer; returns `terms` and `lstTuanHoc`.
  4. `ThoiKhoaBieu/GetThoiKhoaBieuV2` — Bearer; `termID`, `year`, `cn` (`"1"` required, `"2"` tolerated on non-401 error). Merges color legend & override weeks, dedupes classes, promotes forward up to `3` regular terms if the active term has no class `>= todayMonday`, and continues forward to fill `weeksToCollect` (`1–12`).
  5. `LichThi/GetListTerm` — Bearer; best-effort (retains cached exams and flags `partialWarning` on non-401 failure).
  6. `LichThi/GetLichThi` — Bearer; scans up to `3` forward then `2` backward non-audit terms on fallback.
  7. `Login/Logout` — Bearer; invoked on `clearCreds` save when Wi-Fi is connected.
- **401 retry & anti-lockout fuse (`tdtu_sync.h`):** Performs a single re-login on HTTP `401`. Persists `cfgLoginFailed = 1` in NVS when `login/checklogin` returns HTTP `401`, `login: false`, or no `id_token` without `login: true`. If re-login returns a fresh token that still fails with `401` on retry, the firmware clears `apiToken` and returns `AuthFailed` **without** tripping `cfgLoginFailed`. The fuse clears when credentials change in the Web UI or when a forced refresh succeeds.

### 9.5 Storage: NVS (`"eink"`) & LittleFS Cache

**NVS namespace `"eink"`:**

| Key | Type | Purpose |
| --- | --- | --- |
| `runtime-v2` | Blob (`StoredConfig`) | `DisplaySettings` (`intervalSec`, `view`, `deepSleep`, `invert`, `rotation`, 8 B), `ssid[33]`, `wifiPass[65]`, `tdtuUser[33]`, `tdtuPass[97]`, `weekOffset` (`0–2`), `fullOnSwitch` (`0–1`), `clockFormat` (`24`/`12`), `ignoreAbsent` (`0–1`), `weeksToCollect` (`1–12`), `loginFailed` (`0–1`), `reserved[2]` |
| `panel-frame-v1` | `uint64_t` | FNV-1a 64-bit fingerprint of the last drawn panel frame |
| `apiToken` | `String` | Cached Bearer token |
| `deviceId` | `String` | RFC 4122 UUID v4 generated via `esp_random()` |
| `webPassword` | `String` | 32-hex-char random LAN Digest Auth password |
| `setupAp` | `bool` | Forces Setup AP on next boot when `true` |
| `fwVer` | `String` | Last synced `FW_VERSION`; triggers a forced refresh on mismatch when `!cfgLoginFailed` |

**LittleFS `/schedule.json` (schema `"v": 2`):**
- Written atomically via `/schedule.tmp` → `rename`, capped at `256 KB` on read.
- Prunes weeks, classes, and exams older than `mondayOfIso(now) - 7 days`.
- Bounds: `MaxStoredClasses = 600`, `MaxExams = 150`, `MaxWeeksTable = 500`, `MaxExpandedClasses = 1500`, `MaxRawItems = 1000`, `MaxTerms = 200`, `MaxTuanLen = 120`, `MaxTokenLen = 8192`.

### 9.6 Control Plane: `BOOT` Button, RGB LED, Menu & Web UI

- **`BOOT` ISR queue (`menu_input.h`, `app.h`):** `25 ms` edge lockout, ignores pulses `< 20 ms`, ISR queue depth `20`.
  - **Outside menu:** Tap (`20–799 ms`) toggles `Agenda` / `Weekly` and resets `weekOffset = 0` (`partial = !cfgFullOnSwitch`); hold `>= 800 ms` opens Settings Menu on release (LED blue); hold `>= 5000 ms` (`SetupMs`) immediately launches Setup AP.
  - **Inside menu (`TimeoutMs = 30000 ms` inactivity):** Tap (`20–699 ms`) advances selection (green `35 ms` ack, debounced partial redraw after `180 ms`); hold `>= 700 ms` activates/cycles item; hold `>= 5000 ms` launches Setup AP.
- **RGB LED (`setRgbLed`, `rgbLedWrite` on Core `>= 3.0.0` else `neopixelWrite`):**
  - Off `(0,0,0)`: idle, boot, deep sleep, button release
  - Amber `(24,16,0)`: E-Ink redraw (outside menu) and `Clean screen`
  - Green `(0,24,0)`: forced API sync (`refreshFrame(true, ...)`)
  - Blue `(0,0,20)`: `BOOT` held past `holdMs` (`800 ms` / `700 ms`)
  - Green `(0,16,0)` `35 ms`: menu tap acknowledgement
  - Red `(24,0,0)`: solid while Setup AP is active; 3 blinks (`150 ms` on / `150 ms` off) after fetch error
- **12-item Settings Menu (`settings_menu.h`, `menu_input.h`):**
  1. `Display view` (`Agenda` / `Weekly`) · 2. `Calendar week` (`This week` / `Next week` / `+2 weeks`) · 3. `Sync interval` (`Auto` / `30m` / `1h` / `2h` / `4h` — Web UI accepts `0` or `15–720` min) · 4. `Switch refresh` (`Partial` / `Full`) · 5. `Clock format` (`24h` / `12h`) · 6. `Theme` (`Light` / `Dark`) · 7. `Orientation` (`0 deg` / `180 deg`) · 8. `Deep sleep` (`Off` / `On`) · 9. `Refresh schedule` (`>`) · 10. `Clean screen` (`>`) · 11. `Setup Wi-Fi AP` (`>`) · 12. `Save & Exit` (`Save >` / `>`).
- **Setup AP vs LAN Web UI (`settings.h`):**
  - **Setup AP:** Triggered on empty SSID, NVS `setupAp`, `BOOT` hold `>= 5 s`, menu `Setup Wi-Fi AP`, or `POST /ap`. Runs `WIFI_AP` SSID `TDTU-EInk-Setup` with an 8-hex-char random WPA2 `setupPassword` shown on screen, IP/gateway `192.168.1.1/24`, UDP `53` wildcard DNS captive portal (`302 → http://192.168.1.1/`), `SETUP_AP_TIMEOUT_MS = 300000 ms`, and **`BASIC_AUTH`** (realm `"TDTU E-Ink Setup"`, user `admin` / same 8-char `setupPassword`).
  - **LAN Web UI:** Started on port `80` after Wi-Fi connects; keeps device awake `60 s` on non-timer boot or request activity and prints `[web] http://<ip>/ login=admin password=<settingsPassword>` to Serial. Uses **`DIGEST_AUTH`** (realm `"TDTU E-Ink"`, user `admin` / 32-hex NVS `webPassword`), headers `Cache-Control: no-store` and `X-Frame-Options: DENY`, and 32-hex CSRF `token` validation. Routes: `GET /`, `POST /settings` (`save` / `refresh`), `POST /ap`, `GET /favicon.ico` (`204`).

### 9.7 Smart Wakeups, NTP, Deep Sleep & Error Overlays

- **NTP time (`app.h`):** `VietnamTzOffsetSec = 7 * 3600` (UTC+7, no DST), servers `time.nist.gov`, `pool.ntp.org`, `time.google.com`, `20 s` timeout, `MinValidEpoch = 1700000000`.
- **Smart wakeup (`schedule_builder.h`):** `SleepConfig` defaults: `dayRefreshSec = 1800`, `examDayRefreshSec = 900`, `nightStartHour = 23`, `nightEndHour = 6`, `minSec = 60`, `maxSec = 28800`. Wakes at the earliest of: next class start/end, session boundary (`06:50, 09:30, 12:45, 15:25, 18:05`), exam start/end (interrupts night quiet window), midnight `+ 5 s`, or `lastSyncEpoch + effectiveApiSyncIntervalSec()`, clamped to `[MIN_SLEEP_SEC, MAX_SLEEP_SEC]` (`60..28800 s`).
- **Deep sleep:** Disabled by default (`deepSleep = 0`). When enabled (`1`), enters `esp_deep_sleep_start()` after disconnecting Wi-Fi once `!menuState.active`, `!fetchErrorBlink`, `bootLowSince == 0`, `menuPresses.empty()`, and `millis() >= settingsUntil`. On timer wake with `deepSleep == 1`, valid RTC time, fresh cache, and `!fwUpgraded`, Wi-Fi is skipped entirely.
- **Error overlay pills (`error_info.h`, `schedule_view.h`):** Renders a centered dark pill (`184–336 px` wide) over the cached schedule (or blank paper) and deduplicates redraws across timer wakes via `RTC_DATA_ATTR uint32_t lastErrorSig`. Default retry is `300 s` (`FAIL_SLEEP_SEC`, clamped `[15, 28800]`), except `AuthFailed` (`28800 s`). Covers `WifiOffline`, `NoCredentials`, `AuthFailed`, `TlsRequired`, `ClockSyncFailed`, `HttpTransport` (`-11`, `-1`, other), `HttpStatus` (`>= 500` vs 4xx), `ApiTooLarge`, `ApiError`, `InvalidSchedule`, and `DisplayStorage` (transport-internal codes: `-100` non-HTTPS, `-101` `http.begin` failed, `-102` OOM, `0` incomplete response).

### 9.8 Native Host Tests & Third-Party Licensing

Run the 16 host-side C++17 unit tests in `firmware/tests/native.cpp`:

```sh
g++ -std=c++17 -Wall -Wextra -Ifirmware/tdtu_eink -I/usr/include/cjson firmware/tests/native.cpp -lcjson -o /tmp/native
/tmp/native
```

#### Third-Party Licensing

First-party source files under `firmware/` are licensed under **MIT** (`LICENSE`). Compiled ESP32 firmware binaries link `GxEPD2` (GNU GPL v3), so distributed binaries are subject to **GPL-3.0**.

| Component | `platformio.ini` spec | Author / Source | License |
| --- | --- | --- | --- |
| `GxEPD2` | `zinggjm/GxEPD2@^1.6.2` | Jean-Marc Zingg | GNU GPL v3 |
| `Adafruit GFX Library` | `adafruit/Adafruit GFX Library@^1.11.11` | Adafruit | BSD 3-Clause |
| `Adafruit BusIO` | transitive via Adafruit GFX | Adafruit | MIT |
| `U8g2_for_Adafruit_GFX` | `olikraus/U8g2_for_Adafruit_GFX@^1.8.0` | olikraus | BSD 2-Clause (+ U8g2 font notices) |
| `cJSON` | ESP-IDF / host `-lcjson` | Dave Gamble | MIT |
| `Arduino-ESP32` / `ESP-IDF` | `espressif32` / `framework = arduino` | Espressif Systems | LGPL-2.1 / Apache-2.0 |
