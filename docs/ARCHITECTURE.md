# TDTU Schedule Exporter — Architecture & Internals (v3)

This document describes the internal architecture, data models, sync mechanics, messaging contracts, i18n system, and build/test pipeline of **TDTU Schedule Exporter** on the `dev` branch.

> **Design constraints:** Pure vanilla ES modules (`*.mjs` / `*.js`), zero bundler, zero runtime npm dependencies, strict MV3 Content Security Policy (`default-src 'none'; script-src 'self'`), cross-browser compatibility for Chrome/Edge 105+ and Firefox 140+.

---

## 1. Repository Layout

```text
TDTU-Schedule-Exporter/
├── manifest.json             # MV3 manifest (Chrome base; transformed by build.js for Firefox)
├── build.js                  # Zero-dep packager + static HTML/CSS/ESM graph & CSP verifier
├── background.js             # MV3 ES-module service worker / event page (Job Protocol + OAuth)
├── popup.html / popup.js     # 320px toolbar popup (single-week & single-exam-tab workflow)
├── collection.html / .js     # Dedicated full-tab automatic multi-week & exam workspace
├── options.html / .js        # Settings page (Schema v3, Browse calendars, JSON backup/restore)
├── lib/
│   ├── config.mjs            # Schema v3 defaults, PERIOD_TIMES, GOOGLE_COLORS, OAuth scopes, bounds
│   ├── settings.mjs          # Schema v3 migration, sanitization, subject registry, backup/restore
│   ├── shared.mjs            # Cross-browser ext Proxy, pure ISO dates, filters, overlaps, DOM helpers
│   ├── i18n.mjs              # Semantic-key translator with named {placeholder} interpolation
│   ├── locales/
│   │   ├── en.mjs            # English dictionary (100% key + placeholder symmetry with vi.mjs)
│   │   └── vi.mjs            # Vietnamese dictionary
│   ├── icons.mjs             # Local 1.7px stroke SVG icon registry (createElementNS, zero innerHTML)
│   ├── scrapers.mjs          # Injectable TDTU DOM scrapers/controls + pure parseClassCell & sanitizers
│   ├── export.mjs            # Unified CalendarItem model -> RFC 5545 ICS (+VTIMEZONE/+VALARM), CSV, Google
│   ├── sync-engine.mjs       # Pure two-phase sync engine (prepare -> computePlan -> applySyncPlan)
│   ├── collector.mjs         # Event-driven TDTU tab & portal automation (tabs.onUpdated/onRemoved)
│   ├── schedule-ui.mjs       # Shared Intl formatters, 7-day strip, conflict banner, dialog controller
│   └── color-popover.mjs     # Reusable 11-color inline subject swatch popover (popup & collection)
├── styles/
│   ├── tokens.css            # Shared CSS tokens, mascot, ambient notes, dialogs, color popover, motion
│   ├── popup.css             # 320px toolbar popup styles
│   ├── collection.css        # Full-tab workspace rail + chronological agenda styles
│   └── options.css           # Settings page layout & controls
├── assets/                   # Packaged local SVG mascot assets
├── icons/                    # Extension toolbar & store icons (16/48/128)
├── scripts/
│   └── capture-previews.cjs  # Playwright screenshot generator for docs/images
└── tests/
    ├── core-regression.test.cjs      # Node unit suite (Schema v3, sync plan/apply, jobs, ICS/CSV, parser)
    ├── ui-locale.test.cjs            # Locale key symmetry, placeholder parity, HTML/JS key audit
    ├── schedule-parser-browser.cjs   # Chromium DOM parser & control injection tests
    └── design-browser.cjs            # Full Playwright E2E, responsive overflow, & UI workflow audit
```

---

## 2. Settings Schema v3 (`lib/settings.mjs`)

All user preferences live under `chrome.storage.local.settings` using a versioned schema (`SETTINGS_SCHEMA_VERSION = 3`):

```js
{
  schemaVersion: 3,
  language: 'en' | 'vi',
  animateMascot: true,
  subjects: {
    '501042': { color: 'tomato', name: 'Phương pháp lập trình' }
  },
  blacklist: [{ match: '000000', name: '...', type?: 'code' | 'name' }],
  ignoreAbsent: true,
  automaticTimetable: true,
  weeksToCollect: 2,          // integer 1..8
  upcomingOnly: true,         // Vietnam (UTC+7) midnight boundary
  defaultColor: 'graphite',
  titleFormat: 'vi' | 'en' | 'code-vi',
  classReminder: 'default' | 'none' | '10' | '15' | '30' | '60',
  examReminder: 'default' | 'none' | '10' | '15' | '30' | '60',
  clientId: '',
  calendarId: 'primary'
}
```

### Key Guarantees
- **Automatic migration (`migrateSettings`):** Legacy v1/v2 `subjectColors` + `subjectNames` parallel maps are deterministically merged into upper-cased `subjects[CODE]`, eliminating case collisions (`ttsh01` vs `TTSH01`) and orphaned names. `createSettingsStore().load()` silently persists upgraded records when legacy storage is detected.
- **Prototype safety:** Subject and color maps are built with `Object.create(null)` and checked via `Object.prototype.hasOwnProperty`, rejecting keys like `__proto__`, `constructor`, and `toString`.
- **Safe JSON Backup & Restore:** `buildExportableSettings()` strips `clientId` before download (`version: 3`). `parseImportedSettings()` accepts both v2 and v3 backup files and preserves the user's existing `clientId`.

---

## 3. Timezone-Independent Dates & Unified `CalendarItem` Model

### Pure ISO Dates (`lib/shared.mjs`)
- Scraped class dates are represented as pure `'YYYY-MM-DD'` strings (`exactDate`), never local-midnight epoch numbers, preventing off-by-one-day shifts when the browser runs outside `UTC+7`.
- `normalizeExactDate()` still accepts legacy millisecond timestamps for backward compatibility.
- `vietnamDate()` computes today's calendar date strictly in `Asia/Ho_Chi_Minh` (`UTC+7`) for `upcomingOnly` cutoffs.

### Unified Export Adapter (`lib/export.mjs`)
Both weekly classes and exam sessions normalize through `toCalendarItem(entry, kind, settings)` into a single structure containing `kind`, `key`, `subjectKey`, `summary`, `description`, `start`, `end`, `color`, and `reminders`.

This single model powers:
1. **`generateICS(items, settings, kind)`** — RFC 5545 compliant with embedded `BEGIN:VTIMEZONE` (`Asia/Ho_Chi_Minh`, `+0700`, no DST), strict 75-byte UTF-8 `icsFold` (safe for Vietnamese diacritics and 4-byte emoji), language-independent UIDs, and `BEGIN:VALARM` blocks when explicit reminder minutes are configured. Works identically for classes (`tdtu-lichhoc.ics`) and exams (`tdtu-lichthi.ics`).
2. **`generateCSV(items, settings, kind)`** — UTF-8 BOM CSV with spreadsheet formula-injection neutralization (`csvCell`) for both classes and exams.
3. **`buildGoogleEvents` / `buildGoogleExamEvents`** — applies `titleFormat` (`vi`, `en`, `code-vi`), resolved subject color ID (`1`–`11`), and optional `reminders` override (omitted when set to `'default'` so the calendar's own default reminders apply).

---

## 4. Two-Phase Sync Engine (`lib/sync-engine.mjs`)

Sync is strictly separated into **validation**, **pure diff planning**, and **cancellable execution**:

```text
Input Payload
   │
   ▼  prepareClassSync() / prepareExamSync()   ← validates BEFORE OAuth
   │
   ▼  fetchExistingRange() / fetchExistingExams()
   │
   ▼  computeClassSyncPlan() / computeExamSyncPlan()  ← pure, zero HTTP mutations
   │     ├── create[]     (POST new events with extendedProperties.private)
   │     ├── patch[]      (PATCH confirmed events; preserves manual reminders)
   │     ├── resurrect[]  (PUT cancelled events back to status: confirmed)
   │     ├── remove[]     (DELETE stale own events within cutoff & MAX_DELETE guard)
   │     └── unchanged[]  (skipped)
   │
   ▼  applySyncPlan(plan, apiCall, { signal, onProgress })
```

### Sync Semantics & Safety Invariants
- **Ownership tagging:** Every event created or updated carries `extendedProperties.private`:
  - Classes: `tdtuApp=schedule-exporter`, `tdtuKind=class`, `tdtuKey`, `tdtuSubject`
  - Exams: `tdtuApp=schedule-exporter`, `tdtuKind=exam`, `tdtuKey`, `tdtuTerm`, `tdtuExamKind`
- **Zero-duplicate legacy migration:** Existing v1 events with deterministic SHA-1 IDs (`tdtu<40hex>` / `tdtue<40hex>`) are matched and upgraded in place via `PATCH`.
- **Non-destructive `PATCH`:** Confirmed events are never overwritten with `PUT`. If `classReminder` / `examReminder` is `'default'`, the `reminders` field is omitted from the `PATCH` body so user-added reminders on Google Calendar stay untouched.
- **Same-week 1-to-1 reschedule preservation:** `matchRescheduledEvents()` matches a single unmatched incoming class against a single unmatched existing class with the same `(weekMonday, subjectKey)` and `PATCH`es it in place instead of deleting and recreating it.
- **Scoped exam stale cleanup:** `fetchExistingExams()` filters by `privateExtendedProperty` for `(tdtuApp, tdtuKind=exam, tdtuTerm, tdtuExamKind)`, deleting dropped exams without affecting other terms or exam tabs (e.g., syncing Finals never touches Midterms).
- **Contiguous week batching:** `mergeContiguousWeeks()` merges adjacent weeks (e.g., Weeks 1–8 -> 1 ranged `GET` within `MAX_RANGE_DAYS = 62` and `MAX_EVENTS = 300`).
- **Delete safety guard:** Refuses to delete more than `MAX_DELETE = 60` events in a single batch.
- **Rate-limit & timeout resilience:** Bounded concurrency pool (`SYNC_CONCURRENCY = 5`), `API_TIMEOUT_MS = 15000` (enforced on calendar mutations, reads, and `listWritableCalendars`), retries on `429`/`5xx` respecting `Retry-After`, mid-batch `401` retry resuming cleanly from `nextUnitIndex` (never re-running or double-counting prior chunks), and end-to-end `AbortSignal` cancellation.
- **Timezone-accurate reschedule bucketing:** `weekMondayOf()` converts timezone-qualified RFC 3339 timestamps (including UTC `Z`) into Vietnam (`Asia/Ho_Chi_Minh`) calendar dates before computing the Monday bucket, preventing Sunday/Monday UTC boundary mismatches.

---

## 5. MV3 Background Worker & Unified Job Protocol (`background.js`)

All extension pages communicate with `background.js` through four sender-restricted message types:

| Message Type | Allowed Senders | Behavior |
|---|---|---|
| `sync:start` | `popup.html`, `collection.html` | Starts a single active sync job (`kind: 'classes' \| 'classWeek' \| 'exams'`) under an `AbortController` (mutually exclusive with `sync:preview`). Validates all week ranges/events before OAuth, writes throttled progress + `leaseUntil` heartbeat to `storage.local.syncJob` + `syncStatus`. |
| `sync:preview` | `popup.html`, `collection.html` | Runs Phase 1 (`planClassSync` / `planExamSync`) under `previewInFlight` mutex with zero write requests and clean per-attempt totals; returns `{ counts: { created, updated, unchanged, deleted } }`. |
| `sync:cancel` | `popup.html`, `collection.html` | Aborts the active `AbortController` immediately and marks `syncJob.state = 'cancelled'`. |
| `calendar:list` | `options.html` only | Requests opt-in `calendar.calendarlist.readonly` scope on demand and returns writable calendars. |

### OAuth Token Lifecycle
- Access tokens are cached in **`chrome.storage.session`** (RAM-only, never written to disk, survives MV3 service-worker sleep, cleared on browser exit) with a 60-second expiry buffer (`TOKEN_EXPIRY_BUFFER_MS`).
- Any `401` response clears the cached session token and retries interactive OAuth once.
- `storage.local` never stores OAuth tokens.

---

## 6. TDTU Scrapers, Event-Driven Collector & Workspace Caching

- **Self-contained injectable functions (`lib/scrapers.mjs`):** `scrapeWeeklyCalendar`, `scrapeExamSchedule`, `useTimetableControl` (supports `'signIn'`, `'portal'`, `'training'`, `'weekly'`, `'jump'`, `'next'`, `'previous'`), and `useExamTabControl` contain zero module-scope references so `scripting.executeScript({ func })` serializes cleanly across Chrome and Firefox. Pure `parseClassCell()` is exported for direct unit testing, matching 3–16 character course codes.
- **Event-driven collection (`lib/collector.mjs`):** `waitForTabOrDelay()` listens to `tabs.onUpdated` and `tabs.onRemoved` with `AbortSignal` support and a short fallback timer. `openTargetTab()` performs a silent session-first background probe (`/tkb2.aspx` or `/xemlichthi.aspx`) before falling back to interactive Student Portal sign-in, tracks every tab opened by the extension in `createdTabIds`, and closes helper tabs cleanly on finish or cancel (never closing pre-existing user tabs).
- **Session snapshot cache (`collection.js`):** Collected weeks, exam tabs, and sync hashes are cached in RAM-only `storage.session.lastCollection` (1-hour TTL) so reloading `collection.html` restores immediately without re-scraping TDTU.

---

## 7. Localization (`lib/i18n.mjs`, `lib/locales/*.mjs`)

- Every static HTML label (`data-i18n`, `data-i18n-aria-label`, `data-i18n-title`, `data-i18n-placeholder`) and every runtime `tr(key, vars)` call uses dot-separated semantic keys (`collection.weekPos`, `sync.summaryWithUnchanged`, `settings.backupTitle`).
- `tests/ui-locale.test.cjs` enforces:
  1. 100% key symmetry between `lib/locales/en.mjs` and `lib/locales/vi.mjs`.
  2. Identical `{placeholder}` names across EN and VI for every key.
  3. Every HTML `data-i18n*` attribute and JS/MJS `tr('...')` reference resolves in both locales and matches the default English HTML copy.

---

## 8. Build, Verification & Local Testing

### Build Packages
```powershell
node build.js           # builds dist/chrome and dist/firefox
node build.js chrome    # Chrome/Edge only
node build.js firefox   # Firefox 140+ only
```
To set a custom Firefox add-on ID (which determines the Firefox OAuth Redirect URI):
```powershell
$env:TDTU_GECKO_ID = "your-id@example.com"; node build.js firefox
```
`build.js` automatically walks every `.html`, `.css`, `.js`, and `.mjs` file inside each `dist/<target>` directory and fails the build if any relative import, stylesheet, script, or image is missing or if any external `http(s)://` resource leaks into CSP-protected pages.

### Test Suite
```powershell
# 1. Unit, Schema v3, sync diff/job protocol, and locale symmetry tests
node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs

# 2. Chromium DOM scraper & control tests (optional private fixtures via CLI args / env vars)
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
node tests/schedule-parser-browser.cjs

# 3. Full Playwright E2E, responsive layout (320px-1100px EN/VI), and workflow audit
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
node tests/design-browser.cjs
```
