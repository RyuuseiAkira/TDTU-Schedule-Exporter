# TDTU Schedule Exporter — Architecture & Internals (v2.1.7 / Schema v6)

This document describes the internal architecture, module dependency layers, Schema v6 data model, custom template engine, silent background auto-recheck, analytics & `OffscreenCanvas` PNG rendering pipeline, two-phase sync engine, MV3 background protocol, AES-GCM-256 portal vault security design, modern CSS (`light-dark()`, `@layer`, `@container`, `content-visibility: auto`) & native Popover/Dialog/Progress UI primitives, and build/ZIP/test pipeline of **TDTU Schedule Exporter (`v2.1.7`)**.

> **Design constraints:** Pure vanilla ES modules (`*.mjs` / `*.js`), zero bundler, zero runtime npm dependencies, strict MV3 Content Security Policy (`default-src 'none'; script-src 'self'`), cross-browser compatibility for Chrome/Edge 123+ (`manifest.json:minimum_chrome_version = "123"`) and Firefox 140+ (Firefox Android 142+).

---

## 1. Repository Layout & Module Dependency Layers

```text
TDTU-Schedule-Exporter/
├── manifest.json                 # MV3 manifest v2.1.7 (Chrome 123+ base; transformed by build.js for Firefox 140+)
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
│   ├── scrapers.mjs              # Self-contained injectable TDTU DOM scrapers/controls/login + parseClassCell
│   ├── shared.mjs                # Cross-browser ext Proxy, filters, overlaps, DOM helper h(), template wiring
│   ├── templates.mjs             # Pure single-pass event title/description template renderer & TDTU room parser
│   ├── schedule-cache.mjs        # Serialized storage.local.cachedSchedule write queue (classes & exams)
│   ├── diagnostics.mjs           # Bounded, sanitized diagnostic log queue (storage.local with session fallback)
│   ├── portal-vault.mjs          # Web Crypto AES-GCM-256 vault (PBKDF2 PIN mode & IndexedDB non-extractable key)
│   ├── analytics.mjs             # Up Next, weekly workload, free-slot finder, D-N countdown, diffs, clashes
│   ├── export.mjs                # Unified CalendarItem model -> RFC 5545 ICS (+VTIMEZONE/+VALARM), CSV, Google
│   ├── timetable-png.mjs         # Pure overlap sub-column grid solver & OffscreenCanvas 2x HiDPI Dark/Light PNG export
│   ├── sync-engine.mjs           # Two-phase sync engine (prepare -> plan -> apply), AbortSignal.any/timeout & safe purge
│   ├── sync-runner.mjs           # Google Calendar sync job execution, preview, purge & history persistence
│   ├── google-auth.mjs           # Session-cached OAuth tokens, strict URL redirect validation, 401 retry & calendar tools
│   ├── collector.mjs             # Event-driven TDTU portal/semester/week automation + silent mode & auto-login
│   ├── bg-recheck.mjs            # Silent background auto-recheck runner, cooldown/mutex guards & change alerts
│   ├── color-popover.mjs         # Reusable 11-color native Popover API (#colorPopover) swatch picker (popup & collection)
│   ├── schedule-ui.mjs           # Shared formatters, export binder, theme helper, native Popover & #confirmDialog helpers
│   ├── vault-unlock-dialog.mjs   # Accessible modal PIN unlock prompt (native modal <dialog>, closedby="any", AbortController)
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
│   ├── tokens.css                # @layer + light-dark() WCAG AA tokens, mascot, notes, dialogs/popovers, motion
│   ├── popup.css                 # @layer + @container 320px toolbar popup, Up Next, Today's Remaining, Auto/Manual toggle
│   ├── collection.css            # @layer + @container + content-visibility rail/stage, Agenda, Grid, Inspect Popover
│   └── options.css               # @layer + @container + content-visibility 6-section Settings IA, sticky nav, vault & history
├── assets/                       # Packaged local SVG mascot assets
├── icons/                        # Extension toolbar & store icons (16/48/128)
├── scripts/
│   └── capture-previews.cjs      # Playwright screenshot generator for docs/images
└── tests/
    ├── run-e2e.cjs                 # E2E orchestrator (schedule-parser-browser.cjs + 4 isolated E2E suites)
    ├── extension-stress.cjs        # Unpacked Chromium MV3 service-worker, tab-tracking, exam & quota stress suite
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
Layer 3 (Engines)   : analytics.mjs · export.mjs · timetable-png.mjs · sync-engine.mjs · diagnostics.mjs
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
  showPastSemesters: false,      // include past semesters in Collection term picker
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
- `diffCachedSchedules()` compares class sessions across overlapping dates.

### Unified Export & 2x HiDPI PNG Renderer (`lib/export.mjs`, `lib/timetable-png.mjs`)
- **Unified `CalendarItem` (`lib/export.mjs`):** `toCalendarItem(entry, kind, settings)` normalizes classes (`PERIOD_TIMES` 1–16) and exams, embedding personal subject notes and TDTU room hints (`parseRoomInfo()`) into `description` when `showRoomHelper` is enabled.
  - `generateICS()`: RFC 5545 with embedded `VTIMEZONE` (`Asia/Ho_Chi_Minh`, `+0700`), 75-byte UTF-8 `icsFold`, language-independent FNV-1a UIDs, and `VALARM` triggers when explicit reminder minutes are set.
  - `generateCSV()`: UTF-8 BOM CSV with formula-injection neutralization (`csvCell`) for classes and exams.
- **2x HiDPI PNG Timetable (`lib/timetable-png.mjs`):**
  - `computeGridBlocks()` (zero-DOM pure solver) maps classes onto Mon–Sun columns and `P1–P12` or `P1–P16` rows, partitioning overlapping clusters into side-by-side `subCol` / `subCols` lanes.
  - `renderTimetablePngBlob()` renders via `OffscreenCanvas` (with `HTMLCanvasElement` fallback when unavailable) at `1440×960` scaled `2x` (`2880×1920` output PNG via `convertToBlob()`) with `'dark'` and `'light'` themes, WCAG contrast-selected card text ink, today-column highlight, and zero external font/image requests.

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
- **Resilience:** `SYNC_CONCURRENCY = 5`, `API_TIMEOUT_MS = 15000`, `MAX_RETRIES = 3` (`429`/`5xx` respecting `Retry-After`), `MAX_RANGE_DAYS = 62`, `MAX_EVENTS = 300`, mid-batch `401` retry resuming from `nextUnitIndex`, and end-to-end cancellation composed via native `AbortSignal.any()` and per-request `AbortSignal.timeout(API_TIMEOUT_MS)`.

### Google OAuth & Calendar Management (`lib/google-auth.mjs`)
- Access tokens reside exclusively in RAM (`chrome.storage.session.cachedAuth`, `TOKEN_EXPIRY_BUFFER_MS = 60000`) and are never written to `storage.local`.
- **Strict OAuth redirect validation (`isMatchingRedirectUrl`):** Parses both the `launchWebAuthFlow` response URL and `identity.getRedirectURL()` via `new URL()`, enforcing exact `origin` and `pathname` parity (preventing prefix-spoofing redirect URLs) before reading the fragment token/state.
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
| `sync:purge` | `options.html` | Runs `executePurgeSyncedEvents({ scope, kind, perCalendar })` under `activeJob`, writes `purgeEpoch`, clears `storage.session.lastCollection`, and records `syncHistory`. |
| `diagnostics:record` | `options.html`, `popup.html`, `collection.html` | Appends a whitelisted diagnostic event (optional non-negative integer `count`) via `recordDiagnostic()` without PII/URLs. |
| `diagnostics:read` | `options.html` | Reads up to 100 sanitized diagnostic entries from `storage.local` / `storage.session` via `readDiagnostics()` for download. |
| `collection:open-tab` | `collection.html` | Opens an allowlisted TDTU background tab (`PORTAL_URL`, `/tkb2.aspx`, `/xemlichthi.aspx`) and records `collectionTab:<tabId> -> ownerTabId` in `storage.session`. |
| `schedule:cache-save` | `popup.html`, `collection.html` | Serializes a `saveCachedSchedule()` update through the background worker and returns `{ saved: true, cache }`. |
| `sync:preview` | `popup.html`, `collection.html` | Runs Phase 1 diff planning (`previewSync`) under `previewInFlight` mutex (zero writes); returns `{ counts, breakdown, itemDiffs }`. |
| `sync:start` | `popup.html`, `collection.html` | Starts a single `runSyncJob` (`kind: 'classes' \| 'classWeek' \| 'exams'`) under `AbortController`, writes throttled `syncJob` + `syncStatus` (`leaseUntil`), and appends `syncHistory`. |
| `sync:cancel` | `popup.html`, `collection.html`, `options.html` | Aborts the matching `activeJob` immediately via `AbortController.abort()`. |

### Collection Tab Tracking & Orphan Cleanup (`tabs.onCreated`, `tabs.onRemoved`)
- `collection:open-tab` calls `trackCollectionTab(tabId, ownerTabId)` to store `collectionTab:<tabId> = ownerTabId` in `storage.session` and verify the owner tab still exists.
- `tabs.onCreated` checks `tab.openerTabId`: if the opener is a tracked `collectionTab:*`, any popup/target-blank descendant tab opened by TDTU portal redirects is also tracked under the same `ownerTabId` (or removed if tracking fails).
- `tabs.onRemoved` finds all `collectionTab:*` entries owned by the closed tab, removes every child tab, and clears their `storage.session` records so closing `collection.html` never leaks background TDTU tabs.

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
2. **PIN prompt when locked:** If `autoPortalLogin` is enabled and `readPortalCredentials()` returns `{ ok: false, reason: 'locked' }`, `collection.js` opens `createVaultUnlockDialog()` (native modal `<dialog closedby="any">` with `AbortController` cleanup, immediate PIN clearing, and `Sign in manually` fallback).
3. **Strict origin & form-action pinning:** Auto-fill runs only if `isExactPortalLoginUrl(tab.url)` matches `https://stdportal.tdtu.edu.vn/login*`. `fillAndSubmitPortalLogin()` executes with `allFrames: false`, re-verifies `location.protocol === 'https:' && location.hostname === 'stdportal.tdtu.edu.vn'`, and resolves `<form>` `action` against `location.href` to enforce `resolved.origin === 'https://stdportal.tdtu.edu.vn'`.
4. **CAPTCHA / OTP bail-out:** Detects visible reCAPTCHA/hCaptcha/Turnstile/image CAPTCHA or OTP inputs and returns `{ status: 'captcha_or_mfa' }`. The workspace offers **Open Student Portal** so the user can complete verification.
5. **Single-attempt anti-lockout fuse:** Only submits once (`autoLoginState === 'idle' -> 'submitted'`). If a visible error appears or sign-in times out (`AUTO_LOGIN_SILENT_TIMEOUT_MS = 10000`), `markPortalLoginFailed(true)` sets `portalVault.failed = true`. The workspace offers **Open Student Portal** for manual sign-in. Auto sign-in stays paused until the user resumes it in Settings or reaches the timetable after signing in manually.
6. **Threat model boundary:** Protects stored credentials from casual disk/JSON inspection and (with PIN mode) from disk-only extraction while locked. Once unlocked (or in device auto-unlock mode), code with full access to the active OS user session or browser profile could access session RAM or browser context.

---

## 7. UI Controllers, Hydration & Localization

- **Strict CSP DOM construction & hydration:** Every UI module uses `document.createElement` / `h()` and `lib/icons.mjs` (`createElementNS` SVG factories) with zero `innerHTML`. `hydrateIcons()`, `hydrateMascot()`, and `hydrateVersionBadges()` run on load across extension pages.
- **Modern CSS Architecture (`styles/tokens.css`, `popup.css`, `collection.css`, `options.css`):** Uses explicit `@layer reset, tokens, base, components, utilities;` ordering, `light-dark()` semantic tokens controlled via `color-scheme: dark` / `html[data-theme="light"] { color-scheme: light }`, native CSS nesting, `@container` component queries, and `content-visibility: auto` on long schedule and settings lists.
- **Native Popovers, Dialogs & Progress (`lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `lib/collection-grid.mjs`):**
  - Native top-layer Popover API (`popover="auto"` for `#colorPopover` and `#gridInspectPopover`, `popover="manual"` for the `#saved` toast in Options) with viewport-clamped positioning and `AbortController` listener cleanup.
  - Shared native modal `<dialog id="confirmDialog" closedby="any">` (`createConfirmDialog()`) replaces blocking `window.confirm()` prompts across Options; `#exportDialog` and `#vaultUnlockDialog` likewise use `closedby="any"` and `AbortController` cleanup.
  - Native `<progress id="collectProgressBar">` reports determinate/indeterminate multi-week collection progress.
- **Popup (`popup.js`, `lib/popup-cards.mjs`, `lib/popup-sync.mjs`):** Hosts the **Auto / Manual** toggle (`#popupModeSwitch`), **Up Next** + **Today's Remaining Classes** + `D-N` exam line, **D-1 / Stale** notice banner, single-week day filter strip, native `#colorPopover`, ICS/CSV/PNG export modal, and active `syncJob` hydration/cancellation.
- **Collection Workspace (`collection.js`, `lib/collection-scope.mjs`, `lib/collection-grid.mjs`, `lib/collection-views.mjs`, `lib/collection-runner.mjs`, `lib/collection-sync.mjs`):** Provides a collapsible rail + main stage with **Classes** (`1–20` weeks) and **Exam schedule** modes, native `<progress id="collectProgressBar">`, semester/start-week/week-count scope controls, **Agenda** and **Grid** views, native **Click-to-Inspect `#gridInspectPopover`**, semantic `<search>` **Quick Search / Conflicts only / Today** filter bar, **Week Summary & Free-Slot chips**, **Exam–Class clash banner**, **Skipped sessions bar**, keyboard shortcuts (`[`, `]`, `G`), field-level diff preview chips, and 1-hour RAM session restore (`storage.session.lastCollection`, invalidated on `purgeEpoch`).
- **Settings (`options.js`, `lib/options-*.mjs`):** Implements a 6-section IA (`Appearance`, `Subject colors`, `Collection & Portal`, `Filters`, `Google Calendar`, `Backup & reset`) with `IntersectionObserver` scrollspy for the sticky sidebar nav, native `#saved` (`popover="manual"`) toast and `#confirmDialog` confirmations, copy-button live status announcements, serialized `saveChain` + `lastSavedSnapshot` diffing (preventing active-input focus loss on `storage.onChanged`), cached-schedule subject import, secret reveal controls, portal vault controls, purge preview/execute, and sync history viewer.
- **Localization (`lib/i18n.mjs`, `lib/locales/{en,vi}.mjs`):** 100% key and `{placeholder}` parity enforced by `tests/ui-locale.test.cjs`.

---

## 8. Build, Verification & Local Testing

### Build Packages & Store ZIPs
```powershell
npm run build             # builds dist/chrome and dist/firefox (node build.js)
npm run build:zip         # builds dist/chrome, dist/firefox + dist/tdtu-schedule-exporter-v<version>-{chrome,firefox}.zip
node build.js chrome      # Chrome/Edge 123+ only
node build.js firefox     # Firefox 140+ (Android 142+) only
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
node --test "tests/unit/*.test.cjs"   # unit suite only
node --test tests/ui-locale.test.cjs  # locale & asset audit only

# 3. Full browser E2E suite (schedule-parser-browser.cjs + tests/e2e/*.e2e.cjs via tests/run-e2e.cjs)
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:UI_ARTIFACT_DIR = "$env:TEMP\tdtu-v8-audit"
npm run test:e2e

# 4. Unpacked Chromium MV3 stress test (24+ runs default, or pass count e.g. 5)
node tests/extension-stress.cjs 5

# 5. Regenerate documentation preview screenshots (docs/images/)
npm run previews

# 6. Impeccable static UI/a11y/antipattern detector
impeccable detect --json popup.html collection.html options.html
```
