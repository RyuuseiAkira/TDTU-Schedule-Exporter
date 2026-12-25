# TDTU Schedule Exporter — Architecture & Internals (v2.1.13 / Schema v6)

This document describes the internal architecture, module dependency layers, TDTU Student Mobile API HTTPS transport, outage circuit breaker & JSON parser, Schema v6 data model, custom template engine (`{shift}`/`Ca 1–5`), silent background auto-recheck, analytics, Exam Clock-Time Grid & `OffscreenCanvas` PNG rendering pipeline, two-phase sync engine, MV3 background protocol, AES-GCM-256 credential vault security design, modern CSS (`light-dark()`, `@layer`, `@container`, `content-visibility: auto`) & native Popover/Dialog/Progress UI primitives, and build/ZIP/test pipeline of **TDTU Schedule Exporter (`v2.1.13`)**.

> **Design constraints:** Pure vanilla ES modules (`*.mjs` / `*.js`), zero bundler, zero runtime npm dependencies, strict MV3 Content Security Policy (`default-src 'none'; script-src 'self'; ... connect-src https://www.googleapis.com https://mobile-api.tdtu.edu.vn`), zero webpage DOM injection, cross-browser compatibility for Chrome/Edge 123+ (`manifest.json:minimum_chrome_version = "123"`) and Firefox 140+ (Firefox Android 142+).

---

## 1. Repository Layout & Module Dependency Layers

```text
TDTU-Schedule-Exporter/
├── manifest.json                 # MV3 manifest v2.1.13 (Chrome 123+ base; transformed by build.js for Firefox 140+)
├── package.json                  # Zero-dep npm scripts (build, build:zip, test, test:e2e, previews)
├── build.js                      # Zero-dep packager + HTML/CSS/ESM ref, CSP & version badge verifier
├── background.js                 # MV3 ES-module service worker / event page (tdtu:* API, Sync Jobs, Alarms, Commands)
├── popup.html / popup.js         # 320px toolbar popup (inline sign-in, account bar, Up Next, Classes|Exams quick view)
├── collection.html / .js         # Dedicated full-tab 1-20 week & exam workspace (Agenda/Grid, Inspector, Account pill)
├── options.html / .js            # 6-section Settings page (Schema v6, TDTU Account, Vault, Purge, History, JSON backup)
├── lib/
│   ├── dates.mjs                 # Leaf: pure ISO YYYY-MM-DD, Asia/Ho_Chi_Minh date/time & termSemesterOrder() helpers
│   ├── config.mjs                # Leaf: Schema v6 defaults, MOBILE_API_* constants, PERIOD_TIMES (1-16), GOOGLE_COLORS, bounds
│   ├── icons.mjs                 # Leaf: local 1.7px stroke SVG icon factory & mascot hydration (createElementNS)
│   ├── locales/
│   │   ├── en.mjs                # Leaf: English dictionary (100% key + {placeholder} symmetry with vi.mjs)
│   │   └── vi.mjs                # Leaf: Vietnamese dictionary
│   ├── i18n.mjs                  # Semantic-key translator with cached DOM updates & {placeholder} interpolation
│   ├── settings.mjs              # Schema v6 migration, sanitization, subject registry, skips, auto-palette, backup
│   ├── shared.mjs                # Cross-browser ext Proxy, filters, overlaps, DOM helper h(), template wiring
│   ├── templates.mjs             # Pure single-pass event title/description template renderer & TDTU room parser
│   ├── schedule-cache.mjs        # Serialized storage.local.cachedSchedule write queue (classes & exams)
│   ├── diagnostics.mjs           # Bounded, sanitized diagnostic log queue (storage.local with session fallback)
│   ├── portal-vault.mjs          # Web Crypto AES-GCM-256 vault (PBKDF2 PIN mode & IndexedDB non-extractable key)
│   ├── tdtu-session.mjs          # Leaf: shared public session projection, AUTH_ERROR_CODES, formatAccountLabel & profile normalizer
│   ├── tdtu-parser.mjs           # Pure TDTU Student Mobile API JSON normalizer (terms, weeks, Tuan mask, dual-major, exams, profile)
│   ├── tdtu-api.mjs              # MV3 HTTPS Mobile API client, deviceid, RAM-only id_token session & single-flight 401/vault re-auth
│   ├── analytics.mjs             # Up Next, weekly workload, free-slot finder, D-N countdown, diffs, clashes
│   ├── export.mjs                # Unified CalendarItem model -> RFC 5545 ICS (+VTIMEZONE/+VALARM), CSV, Google
│   ├── timetable-png.mjs         # Pure overlap sub-column grid solver & OffscreenCanvas 2x HiDPI Dark/Light PNG export
│   ├── sync-engine.mjs           # Two-phase sync engine (prepare -> plan -> apply), AbortSignal.any/timeout & safe purge
│   ├── sync-runner.mjs           # Google Calendar sync job execution, preview, purge & history persistence
│   ├── google-auth.mjs           # Session-cached OAuth tokens, strict URL redirect validation, 401 retry & calendar tools
│   ├── collector.mjs             # Multi-week (1-20), dual-major (cn=1/cn=2) & Auto next-semester (HK1→HK2→HK hè→next year HK1) timetable/exam collector
│   ├── bg-recheck.mjs            # Silent background Mobile API auto-recheck runner, cooldown/mutex guards & change alerts
│   ├── color-popover.mjs         # Reusable 11-color native Popover API (#colorPopover) swatch picker (popup & collection)
│   ├── schedule-ui.mjs           # Shared formatters, export binder, theme helper, native Popover & #confirmDialog helpers
│   ├── vault-unlock-dialog.mjs   # Accessible modal PIN unlock prompt (native modal <dialog>, closedby="any", AbortController)
│   ├── tdtu-auth-dialog.mjs      # Accessible modal TDTU MSSV + password sign-in prompt with optional vault save & immediate wipe
│   ├── popup-cards.mjs           # Popup Up Next, Today's Remaining Classes, stale/D-1/changes alerts, cards
│   ├── popup-sync.mjs            # Popup sync job hydration & start/cancel controller
│   ├── term-picker.mjs           # Pure zero-DOM semester filtering, Auto · {term} formatting & preferredTerm helpers (Popup & Collection)
│   ├── collection-scope.mjs      # Collection rail semester (Auto/explicit), start-week & week-count scope controller
│   ├── collection-grid.mjs       # Collection timetable Grid view renderer and floating Grid Inspect popover
│   ├── collection-views.mjs      # Agenda/exam preview factories, search/filter, summaries, skipped bar & rail index
│   ├── collection-runner.mjs     # Collection lifecycle orchestrator via tdtu:* worker messaging, vault/auth retry & cancellation
│   ├── collection-sync.mjs       # Collection diff preview, re-entry guarded sync, 1h RAM snapshot persistence
│   ├── options-appearance.mjs    # Settings UI theme (Dark/Light/System), Minimal mode & template editor/preview
│   ├── options-subjects.mjs      # Settings subject palette, live search, cached-schedule import, notes/reminders
│   ├── options-filters.mjs       # Settings schedule filters, skipped-session list/restore, blacklist composer
│   ├── options-portal.mjs        # Settings TDTU account card, collection weeks (1-20), freshness, silent recheck & vault UI
│   └── options-calendar.mjs      # Settings OAuth wizard, connection test, calendar pickers, purge & sync history UI
├── styles/
│   ├── tokens.css                # @layer + light-dark() WCAG AA tokens, mascot, notes, shared .vault-unlock-*/.auth-* dialogs, popovers, motion
│   ├── popup.css                 # @layer + @container 320px toolbar popup, inline sign-in, account bar, Up Next, Classes|Exams
│   ├── collection.css            # @layer + @container + content-visibility rail/stage, account pill, Agenda, Grid, Inspect Popover
│   └── options.css               # @layer + @container + content-visibility 6-section Settings IA, TDTU account card, vault & history
├── assets/                       # Packaged local SVG mascot assets
├── icons/                        # Extension toolbar & store icons (16/48/128)
├── scripts/
│   └── capture-previews.cjs      # Playwright screenshot generator for docs/images
└── tests/
    ├── run-e2e.cjs                 # E2E orchestrator (4 isolated Playwright E2E suites)
    ├── extension-stress.cjs        # Unpacked Chromium MV3 HTTPS Mobile API stress suite (dual-major, 401 relogin, exams, quota)
    ├── ui-locale.test.cjs          # Locale key symmetry, {placeholder} parity, HTML/JS key & CSP/asset audit
    ├── helpers/
    │   ├── chrome-mock.cjs         # Shared in-memory chrome.* mock for Node unit tests
    │   └── browser-harness.cjs     # Shared Playwright/Chromium launcher, tdtu:* mock harness & overflow/contrast assertions
    ├── unit/
    │   ├── analytics-cache.test.cjs    # Schedule cache serialization, analytics, countdown, diff & clashes
    │   ├── collector-recheck.test.cjs  # Collector multi-week/dual-major/exam orchestration & silent auto-recheck guards
    │   ├── export-scrapers.test.cjs    # RFC 5545 ICS, BOM CSV & PNG grid solver tests
    │   ├── portal-vault.test.cjs       # Web Crypto AES-GCM-256 PIN/device vault & anti-lockout fuse
    │   ├── settings-dates.test.cjs     # Pure ISO dates, Schema v6 migration, skips & backup sanitization
    │   ├── sync-engine.test.cjs        # Two-phase sync planning, reschedules, scoped purge & retry logic
    │   ├── tdtu-api.test.cjs           # Mobile API transport, token hygiene, single-flight 401 & vault fuse tests
    │   ├── tdtu-parser.test.cjs        # Mobile API JSON normalization, Tuan mask expansion, dual-major & exams
    │   └── ui-modules-build.test.cjs   # Icons, schedule-ui, color-popover, collection-scope & build ZIP check
    └── e2e/
        ├── popup.e2e.cjs               # Toolbar popup sign-in, Classes|Exams, day strip, export modal, sign-out & overflow
        ├── options.e2e.cjs             # Settings sections, TDTU account card, vault UI, templates, OAuth wizard & overflow
        ├── collection.e2e.cjs          # Collection auth/vault dialogs, Agenda/Grid, inspect popover, search/filter & overflow
        └── theme-contrast.e2e.cjs      # Dark/Light/System WCAG AA contrast, minimal & reduced-motion audit
```

### Dependency Layers (Strict Acyclic DAG)

```text
Layer 0 (Leaf)      : dates.mjs · config.mjs · icons.mjs · locales/{en,vi}.mjs · tdtu-session.mjs
Layer 1 (Core)      : i18n.mjs · settings.mjs
Layer 2 (Domain)    : shared.mjs · templates.mjs · term-picker.mjs · schedule-cache.mjs · portal-vault.mjs · tdtu-parser.mjs
Layer 3 (Engines)   : tdtu-api.mjs · analytics.mjs · export.mjs · timetable-png.mjs · sync-engine.mjs · diagnostics.mjs
                      google-auth.mjs · collector.mjs · bg-recheck.mjs · sync-runner.mjs
Layer 4 (UI Kit)    : color-popover.mjs · schedule-ui.mjs · vault-unlock-dialog.mjs · tdtu-auth-dialog.mjs
Layer 5 (Feature)   : popup-{cards,sync}.mjs · collection-{scope,grid,views,runner,sync}.mjs
                      options-{appearance,subjects,filters,portal,calendar}.mjs
Layer 6 (Entries)   : background.js · popup.js · collection.js · options.js
```

---

## 2. TDTU Student Mobile API Architecture (`lib/tdtu-api.mjs`, `lib/tdtu-parser.mjs`, `lib/collector.mjs`)

### Host Permissions & Strict MV3 CSP
- `manifest.json` grants `host_permissions` exclusively for `"https://mobile-api.tdtu.edu.vn/*"` and `"https://www.googleapis.com/*"`.
- `content_security_policy.extension_pages` enforces `connect-src https://www.googleapis.com https://mobile-api.tdtu.edu.vn` with `default-src 'none'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`.
- Webpage access permissions (`activeTab`, `scripting`) are not requested; all schedule reads happen over direct HTTPS `POST` requests with `credentials: 'omit'` and `AbortSignal.timeout(15_000)`.

### Transport & Token Isolation (`lib/tdtu-api.mjs`)
- **Device identity:** Generates and persists a random non-secret UUID (`crypto.randomUUID()`) under `chrome.storage.local.tdtuDeviceId` with single-flight initialization.
- **RAM-only session (`chrome.storage.session.tdtuApiSession`):** Stores `{ token, mssv, fullName, email, hasSecondMajor, authenticatedAt }` strictly in session RAM. Extension pages only ever receive `toPublicSession(session)` from `lib/tdtu-session.mjs` (never `token`/`id_token`), which also centralizes `AUTH_ERROR_CODES`, `formatAccountLabel()`, and `normalizeStudentProfile()`.
- **Endpoints (`https://mobile-api.tdtu.edu.vn/TDT/`, verified against `libapp.so`):**
  - `POST login/checklogin` — authenticates with `application/x-www-form-urlencoded` fields (`username`, `password`, `deviceid`, `model`, `systemversion`, `devicetype`, `deviceName`), accepting `id_token` (or `data.access_token` fallback) and stripping accidental `Bearer ` prefixes, followed by best-effort `POST StudentInfo/GetInfo` to enrich `fullName`, `email`, and dual-major flag (`Boolean(sinhVien.LopCN2)`). `rawPost()` also unwraps ASP.NET double-encoded JSON strings.
  - `POST Login/RefeshValidateToken` — validates or rotates an active session token (preserving literal server endpoint spelling and `data.access_token` fallback).
  - `POST Login/Logout` — revokes server session (lenient empty/non-JSON response handling) and always clears `tdtuApiSession` + `lastCollection` even on network errors.
  - `POST ThoiKhoaBieu/GetListTerm` — returns 7-field `Term` objects (`ID`, `Semester`, `Year`, `DisplayName`, `strYear`, `TermID`, `intTermID`) and global week index table (`lstTuanHoc`).
  - `POST ThoiKhoaBieu/GetThoiKhoaBieuV2` — fetches term timetable routing `termID = term.intTermId` and `year = term.strYear || term.year`, calling both `cn = '1'` and `cn = '2'` unconditionally via `Promise.all` (tolerating non-fatal `cn = '2'` failures while still propagating auth/abort errors).
  - `POST LichThi/GetListTerm` & `POST LichThi/GetLichThi` — fetches exam terms and all exam periods (`GK` midterm, `CK` final, `CK2` second-final), routing `termID = term.id` (`Term.ID`, falling back to `term.value`).
- **Single-flight 401, Outage Classification & Host Cooldown Circuit Breaker:** Concurrent `401 Unauthorized` responses coalesce onto one in-flight `reloginPromise` serialized via `reservePortalLogin()` (`navigator.locks` `'tdtu-portal-login'`). On rejected credentials (`INVALID_CREDENTIALS`), `markPortalLoginFailed(true, revision)` immediately trips the anti-lockout fuse. Requests retry at most once after recovery. Transient failures classify timeouts, HTTP `429` rate limits, HTTP `5xx` maintenance/outages, HTML captive-portal responses, and network failures (`TIMEOUT`, `RATE_LIMITED`, `SERVER_DOWN`, `CAPTIVE_PORTAL`, `NETWORK_ERROR`) and trip a short host cooldown circuit breaker to avoid hammering an unreachable Mobile API host.

### Pure JSON Normalization (`lib/tdtu-parser.mjs`)
- **7-Field `Term` & `TuanHoc` Normalization:** `normalizeTerms()` preserves all 7 `Term.fromJson` wire fields (`id`, `semester`, `year`, `label`, `strYear`, `termId`, `intTermId`) alongside canonical `value`. `normalizeWeeksTable()` sorts weeks by `ThuTuTheoNamHoc` ascending (then `fromIso` ascending), and `filterWeeksForTerm()` matches `HocKy === term.intTermId && NamHoc === term.strYear` first (disabling `namHoc`-only fallback via `allowYearFallback: false` during `resolveCurrentTermId()` and cross-semester continuation so unpublished future/summer terms never steal another semester's weeks).
- **`BeginDate` + Left-Trimmed `Tuan` Expansion (`expandTimetableClasses`):** Primary expansion for active `Tuan` strings with a valid non-sentinel `BeginDate`/`BeginDateStr` (rejecting `0001-01-01`) left-trims leading dashes (`rawTuan.replace(/-/g, ' ').trimStart().replace(/ /g, '-')`) and computes `exactDate = offsetCalendarDate(beginDate, (targetWeekday - beginWeekday) + i * 7)` (ISO `1=Mon..7=Sun`); `weeksTable[i]` indexing is used only as a fallback when `BeginDate` is absent or sentinel. Defensive `parseApiDate()` handles ISO (`Z`/offset), ASP.NET `/Date(...)/`, `dd-MM-yyyy`, and `yyyy/MM/dd` formats.
- **Status & Identity Continuity:** Reads literal `ScheduldeType` alongside `ScheduleType`, `ColorCode` legend, and `BaoVang`: exact trimmed `'P'` (`/^[Pp]$/`) classifies as makeup (`'GV dạy bù'`), while `'BaoVang'` or word-bounded absent text classifies as absent (`'GV báo vắng'`) without false-matching compound words or course titles. Normalizes numeric group labels (`formatGroupLabel("01", "02")` -> `"Nhóm 1 - Tổ 2"`, omitting empty/`"0"`/`"00"` sub-groups) and preserves `PERIOD_TIMES` 1–16 verbatim so existing Google Calendar event keys and skip keys remain 100% backwards-compatible.
- **Dual-major, Auto Next-Semester & Exam Alignment (`lib/collector.mjs`):** Unconditionally fetches `cn = '1'` and `cn = '2'` in parallel, unwraps top-level arrays / PascalCase / `{ data }` envelopes, merges and deduplicates via `dedupeClasses()`, and groups requested weeks (`1..20`). In Auto mode (when no explicit `termId` or `startIso` is pinned), `collectWeeks()` scans forward chronologically (`HK1 → HK2 → HK hè → next year HK1` via `termSemesterOrder()`, excluding audit terms and bounded at `<= 3` extra terms / `<= 8` `GetThoiKhoaBieuV2` requests total), promotes the first forward semester with upcoming classes, re-anchors `targetMonday`, and continues across subsequent regular semesters to fulfill the requested week count. `collectAllExamTabs()` aligns Auto exams with `preferredTerm`, scans forward chronological terms first before backward fallbacks, and emits privacy-safe numeric-only `collection.api-parse-summary` counters (`count`, `rawCount`, `parsedCount`, `weekCount`) via `lib/diagnostics.mjs`.

---

## 3. Settings Schema v6 (`lib/config.mjs`, `lib/settings.mjs`)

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
  autoPortalLogin: false,        // opt-in; forced false in JSON exports/imports
  weeksToCollect: 2,             // integer 1..20 (MAX_WEEKS_TO_COLLECT = 20)
  defaultSemester: 'auto',       // 'auto' | 'hk1' | 'hk2' | 'hk3' (year-stripped default semester when Term is Auto)
  showPastSemesters: false,      // include past semesters in Popup and Collection term pickers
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

## 4. Dates, Serialized Cache, Analytics & Exporters

### Pure ISO Dates (`lib/dates.mjs`)
- Leaf module with zero internal dependencies. Provides `isValidIsoDate()`, `offsetCalendarDate()`, `vietnamDate()`, `vietnamNowParts()`, `mondayOfIso()`, `foldDiacritics()` (for diacritic-insensitive search across classes, exams, and subjects), `shiftForPeriod()`, `shiftRangeForClass()`, `formatShiftCanonical()` (TDTU 5-shift `Ca 1–5` / `Shift 1–5` helpers and template tokens), `inferAcademicStartYear()`, `inferExpectedAcademicPart()`, `semesterPeriod()` (matching `HK hè` / `Học kỳ hè` / diacritic-free variants), `regularSemesterOrder()`, `termSemesterOrder()` (strict `HK1 → HK2 → HK hè → next year HK1` ordering across labels and structured API fields), `isAuditTermLabel()`, and `parseHM()`.
- Class dates are pure `'YYYY-MM-DD'` strings (`exactDate`); `normalizeExactDate()` in `lib/shared.mjs` also normalizes legacy millisecond timestamps in `Asia/Ho_Chi_Minh`.

### Serialized Schedule Cache (`lib/schedule-cache.mjs`)
- Stores `{ updatedAt, classesUpdatedAt, classRanges, classes, exams }` in `chrome.storage.local.cachedSchedule` (capped at `MAX_CACHED_ITEMS = 400` each, retaining dates from 7 days prior onward).
- `saveCachedSchedule()` chains all reads/writes through a single `writeChain` promise queue so concurrent writers (e.g., popup load + collection workspace + silent recheck) never overwrite each other. `loadCachedSchedule()` awaits `writeChain` before reading.

### Pure Analytics (`lib/analytics.mjs`)
- `findNextUpcomingSession()` — identifies the active (`state: 'now'`) or soonest class/exam within the next 7 days in Vietnam time (prioritizing active exams over overlapping active classes).
- `computeWeekSummary()` — calculates `sessionCount`, `totalPeriods`, `totalMinutes`, `totalHours`, `activeDays`, `busiestDay`, and long breaks (`>= 60` min gaps).
- `computeFreeSlots()` — finds completely free Mon–Sat days and open daytime windows (`06:50–17:55`, gaps `>= 90` min).
- `computeExamCountdown()` — computes Vietnam-calendar `daysUntil` (`D-N`) for upcoming non-blacklisted exams and identifies `nextExam`.
- `findExamClassOverlaps()` — detects minute-level overlaps between eligible exams and classes on the same Vietnam calendar date.
- `findExamOverlaps()` & `indexExamOverlaps()` — detects minute-level exam-vs-exam overlaps on the same date (strictly excluding adjacent back-to-back exams such as `07:30–09:00` and `09:00–10:30`) while respecting blacklist/cutoff rules; `schedule-cache.mjs` persists `exam.note` (200 chars) and `exam.seat` (24 chars).
- `computeExamGridLayout()` & `groupExamsByWeek()` — groups dated exams chronologically by ISO Monday and computes minute-accurate clock-time grid bounds (clamped `[6, 22]`, min 4h span, default `7..18`) with greedy overlap lane splitting (`entry.startMin < clusterMaxEnd`) keeping adjacent exams at `subCols === 1`.
- `diffCachedSchedules()` compares class sessions across overlapping dates.

### Unified Export & 2x HiDPI PNG Renderer (`lib/export.mjs`, `lib/timetable-png.mjs`)
- **Unified `CalendarItem` (`lib/export.mjs`):** `toCalendarItem(entry, kind, settings)` normalizes classes (`PERIOD_TIMES` 1–16) and exams, embedding personal subject notes and TDTU room hints (`parseRoomInfo()`) into `description` when `showRoomHelper` is enabled.
  - `generateICS()`: RFC 5545 with embedded `VTIMEZONE` (`Asia/Ho_Chi_Minh`, `+0700`), 75-byte UTF-8 `icsFold`, language-independent FNV-1a UIDs, and `VALARM` triggers when explicit reminder minutes are set.
  - `generateCSV()`: UTF-8 BOM CSV with formula-injection neutralization (`csvCell`) for classes and exams.
- **2x HiDPI PNG Timetable (`lib/timetable-png.mjs`):**
  - `computeGridBlocks()` (zero-DOM pure solver) maps classes onto Mon–Sun columns and `P1–P12` or `P1–P16` rows, partitioning overlapping clusters into side-by-side `subCol` / `subCols` lanes.
  - `renderTimetablePngBlob()` renders via `OffscreenCanvas` (with `HTMLCanvasElement` fallback when unavailable) at `1440×960` scaled `2x` (`2880×1920` output PNG via `convertToBlob()`) with `'dark'` and `'light'` themes, WCAG contrast-selected card text ink, today-column highlight, and zero external font/image requests.

---

## 5. Two-Phase Sync Engine & OAuth (`lib/sync-engine.mjs`, `lib/google-auth.mjs`)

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

## 6. MV3 Background Worker, Alarms, Commands & Message Protocol (`background.js`)

### Message Protocol (Sender-Restricted)

| Message Type | Allowed Senders | Behavior |
|---|---|---|
| `tdtu:session` | `popup.html`, `collection.html`, `options.html` | Returns `{ authenticated, session, vault }` with public session summary only (never raw `id_token`). Optionally validates token via `Login/RefeshValidateToken` when `verify: true`. |
| `tdtu:login` | `popup.html`, `collection.html`, `options.html` | Runs `apiLogin({ username, password })`, aborts in-flight `activeApiCollections` and clears both `lastCollection` and `popupTermState` on `mssv` switch (clears `popupTermState` on fresh login), optionally saves encrypted credentials to `portalVault` (`saveToVault: true`, optional `pin`) — rolling back via `apiLogout()` if `savePortalCredentials`/`saveSettings` throws — and returns `{ ok, session, vault }` or `{ ok: false, code, error }`. |
| `tdtu:logout` | `popup.html`, `collection.html`, `options.html` | Aborts all active `tdtu:*` collections, calls `apiLogout()`, and removes `tdtuApiSession`, `lastCollection`, and `popupTermState` from `storage.session`. |
| `tdtu:collect-weeks` | `popup.html`, `collection.html` | Runs `collectWeeks({ count, startIso, termId, signal })` tracked in `activeApiCollections`, returning `{ ok: true, weeks, portalOptions, session }` or structured auth/API error codes (`AUTH_REQUIRED`, `VAULT_LOCKED`, `VAULT_FAILED`, `ABORTED`, `API_ERROR`). |
| `tdtu:collect-exams` | `popup.html`, `collection.html` | Runs `collectAllExamTabs({ termId, preferredTerm, signal })` tracked in `activeApiCollections`, returning `{ ok: true, examTabs, portalOptions, session }`. |
| `tdtu:cancel` | `popup.html`, `collection.html` | Aborts the matching (or all) `AbortController` entries in `activeApiCollections`. |
| `calendar:list` | `options.html` | Requests `calendar.calendarlist.readonly` on demand and returns writable calendars. |
| `calendar:create` | `options.html` | Requests `calendar.calendars` on demand, creates a dedicated TDTU calendar (`Asia/Ho_Chi_Minh`), returns `{ calendar: { id, summary } }`. |
| `calendar:test` | `options.html` | Verifies OAuth sign-in & write access (`events.list` under `calendar.events`), returns `{ ok, id, summary, timeZone, accessRole }`. |
| `recheck:now` | `options.html` | Triggers an immediate non-interactive Mobile API background recheck (`runSilentRecheck({ force: true })`), returning status & change count. |
| `history:clear` | `options.html` | Removes `storage.local.syncHistory` and returns `{ cleared: true }`. |
| `sync:purgePreview` | `options.html` | Runs `scanSyncedEvents({ scope, kind })` under `previewInFlight` lock (zero deletions); returns `{ total, classes, exams, perCalendar }`. |
| `sync:purge` | `options.html` | Runs `executePurgeSyncedEvents({ scope, kind, perCalendar })` under `activeJob`, writes `purgeEpoch`, clears `storage.session.lastCollection`, and records `syncHistory`. |
| `diagnostics:record` | `options.html`, `popup.html`, `collection.html` | Appends a whitelisted diagnostic event (including `collection.api-parse-summary`) with optional non-negative safe integer counters (`count`, `rawCount`, `parsedCount`, `weekCount`) via `recordDiagnostic()` without PII/URLs. |
| `diagnostics:read` | `options.html` | Reads up to 100 sanitized diagnostic entries from `storage.local` / `storage.session` via `readDiagnostics()` for download. |
| `schedule:cache-save` | `popup.html`, `collection.html` | Serializes a `saveCachedSchedule()` update through the background worker and returns `{ saved: true, cache }`. |
| `sync:preview` | `popup.html`, `collection.html` | Runs Phase 1 diff planning (`previewSync`) under `previewInFlight` mutex (zero writes); returns `{ counts, breakdown, itemDiffs }`. |
| `sync:start` | `popup.html`, `collection.html` | Starts a single `runSyncJob` (`kind: 'classes' \| 'classWeek' \| 'exams'`) under `AbortController`, writes throttled `syncJob` + `syncStatus` (`leaseUntil`), and appends `syncHistory`. |
| `sync:cancel` | `popup.html`, `collection.html`, `options.html` | Aborts the matching `activeJob` immediately via `AbortController.abort()`. |

### `chrome.alarms` Freshness, Silent Recheck & D-1 Exam Lifecycle
- `manifest.json` declares `"alarms"` so `background.js` schedules `FRESHNESS_ALARM_NAME = 'tdtu-freshness-check'` (`periodInMinutes: 360` when `freshnessDays > 0`) and `AUTO_RECHECK_ALARM_NAME = 'tdtu-auto-recheck'` (`autoRecheckHours` in `{6, 12, 24}`).
- Scheduled silent rechecks yield cleanly (`reason: 'collection_active'`) if an interactive `tdtu:*` collection is in flight, and run `collectWeeks({ count: Math.min(4, weeksToCollect), silent: true })` purely via HTTPS with zero tabs opened.
- **Priority alert check (`checkScheduleFreshness`):**
  1. **D-1 / D-0 Exam Alert:** Calls `computeExamCountdown(cached.exams, SETTINGS)`. If `nextExam.daysUntil <= 1`, persists `storage.local.scheduleAlert = { kind: 'exam-tomorrow', name, daysUntil, dateIso, ts }` and sets toolbar badge `'!'` (when no sync job is active).
  2. **Background Changes Alert:** Preserves an active `{ kind: 'changes', total, summary, ts }` alert and `'!'` badge until acknowledged or replaced by a fresh read.
  3. **Stale Cache Alert:** Otherwise, if `freshnessDays > 0` and `cached.updatedAt` age `>= freshnessDays * 86400000`, persists `{ kind: 'stale', daysOld, ts }` and sets toolbar badge `'•'`.
  4. **Clear:** Otherwise removes `scheduleAlert` and clears `'•'` or `'!'` (preserving sync error badges).

### Keyboard Commands (`chrome.commands`)
- `open-collection` (suggested key `Alt+Shift+S`): focuses an existing `collection.html` tab in the current window, or opens `collection.html`.

### Sync History Log (`recordSyncHistory`)
- Persists up to `MAX_SYNC_HISTORY = 10` records in `storage.local.syncHistory` with `{ id, ts, kind, action ('sync' | 'purge'), calendarId, counts, state ('done' | 'cancelled' | 'error'), error }`.

---

## 7. AES-GCM-256 Credential Vault Security (`lib/portal-vault.mjs`)

- **Zero plaintext on disk:** Credentials are encrypted with Web Crypto **AES-GCM-256** and a fresh 96-bit (12-byte) IV before saving to `chrome.storage.local.portalVault` (`{ v: 1, mode, iv, ct, studentIdMask, updatedAt, failed, scopedSessionKey? / keyId? }`). Anti-lockout failure state is persisted per record under `chrome.storage.local['portalVaultFailed:<iv>']`.
- **Two key modes:**
  - **`pin` mode:** Derives a 256-bit AES-GCM key via **PBKDF2-SHA256** (`PBKDF2_ITERATIONS = 310000`, 16-byte random salt). The derived raw key bytes are serialized only into RAM (`chrome.storage.session['portalVaultSessionKey:<iv>']` when `scopedSessionKey: true`, falling back to legacy `portalVaultSessionKey`), cleared on browser shutdown or `lockPortalVault()`. Zeroized `Uint8Array` buffers are cleared in `finally` blocks after crypto operations.
  - **`device` mode (no PIN):** Generates a **non-extractable** (`extractable: false`) AES-GCM-256 `CryptoKey` stored in extension IndexedDB (`tdtu-portal-vault`, object store `keys`, per-record key `device-aes-gcm:<iv>`, falling back to legacy `device-aes-gcm`).
- **Backup isolation:** `settings.mjs` strips `clientId` and forces `autoPortalLogin = false` on export/import; `portalVault` lives outside `settings` and is wiped by **Restore defaults** (`clearPortalCredentials()`).
- **Single-attempt anti-lockout fuse & Web Locks:** `reservePortalLogin()` acquires an exclusive `navigator.locks` lease (`tdtu-portal-login`) so concurrent API 401s or background rechecks never fire parallel login attempts. On rejected credentials, `markPortalLoginFailed(true, revision)` pauses auto re-sign-in until resumed in Settings or overwritten by a successful manual sign-in.
- **Threat model boundary:** Protects stored credentials from casual disk/JSON inspection and (with PIN mode) from disk-only extraction while locked. Once unlocked (or in device auto-unlock mode), code with full access to the active OS user session or browser profile could access session RAM or browser context.

---

## 8. UI Controllers, Hydration & Localization

- **Strict CSP DOM construction & hydration:** Every UI module uses `document.createElement` / `h()` and `lib/icons.mjs` (`createElementNS` SVG factories) with zero `innerHTML`. `hydrateIcons()`, `hydrateMascot()`, and `hydrateVersionBadges()` run on load across extension pages.
- **Modern CSS Architecture (`styles/tokens.css`, `popup.css`, `collection.css`, `options.css`):** Uses explicit `@layer reset, tokens, base, components, utilities;` ordering, `light-dark()` semantic tokens controlled via `color-scheme: dark` / `html[data-theme="light"] { color-scheme: light }`, shared `.vault-unlock-*` and `.auth-*` modal styles in `styles/tokens.css` (consumed by popup, collection, and options without duplication), native CSS nesting, `@container` component queries, and `content-visibility: auto` on long schedule and settings lists.
- **Native Popovers, Dialogs & Progress (`lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `lib/collection-grid.mjs`, `lib/tdtu-auth-dialog.mjs`, `lib/vault-unlock-dialog.mjs`):**
  - Native top-layer Popover API (`popover="auto"` for `#colorPopover` and `#gridInspectPopover`, `popover="manual"` for the `#saved` toast in Options) with viewport-clamped positioning and `AbortController` listener cleanup.
  - Shared native modal `<dialog id="confirmDialog" closedby="any">` (`createConfirmDialog()`) replaces blocking `window.confirm()` prompts across Options; `#exportDialog`, `#vaultUnlockDialog`, and `#tdtuAuthDialog` likewise use `closedby="any"` and `AbortController` cleanup.
  - Native `<progress id="collectProgressBar">` reports determinate/indeterminate multi-week collection progress.
- **Popup (`popup.js`, `lib/term-picker.mjs`, `lib/popup-cards.mjs`, `lib/popup-sync.mjs`):** Hosts inline TDTU sign-in (`#popupSignInPanel`), `#popupAccountBar` + Sign Out, **Classes | Exams** switcher (`#popupKindSwitch`), 320px-safe `#popupTermRow` / `#popupTermSelect` semester picker (`Auto` / `Auto · {term}` + `showPastSemesters` live filtering, per-kind session persistence in `storage.session.popupTermState`, cleared on sign-out), **Up Next** + **Today's Remaining Classes** + `D-N` exam line, **D-1 / Stale / Changes** notice banner, single-week day filter strip, exam tab strip, native `#colorPopover`, ICS/CSV/PNG export modal, active `syncJob` hydration/cancellation, and **Open full workspace →**.
- **Collection Workspace (`collection.js`, `lib/term-picker.mjs`, `lib/collection-scope.mjs`, `lib/collection-grid.mjs`, `lib/collection-views.mjs`, `lib/collection-runner.mjs`, `lib/collection-sync.mjs`):** Provides a collapsible rail + main stage with **Classes** (`1–20` weeks) and **Exam schedule** modes, header `#accountPill` + **Sign out** / **Sign in**, `#tdtuAuthDialog` & `#vaultUnlockDialog` retry flow, native `<progress id="collectProgressBar">`, semester (`Auto` / `Auto · {term}` or explicit term) / start-week / week-count scope controls, **Agenda** and **Grid** views for both modes (including the minute-accurate **Exam Clock-Time Grid** `renderExamTimeGrid` with hourly sticky axis and zero Period/Shift rows), native **Click-to-Inspect `#gridInspectPopover`** (omitting `.badge.shift`/period rows and hiding Skip for exams), semantic `<search>` diacritic-insensitive **Quick Search / Conflicts only / Today** filter bar, **Week Summary & Free-Slot chips**, **Exam–Class & Exam–Exam clash banners**, **Skipped sessions bar**, keyboard shortcuts (`[`, `]`, `G`), field-level diff preview chips, and 1-hour RAM session restore (`storage.session.lastCollection`, requiring at least one week with `classes.length > 0` and invalidated on `purgeEpoch` or `tdtu:logout`).
- **Settings (`options.js`, `lib/options-*.mjs`):** Implements a 6-section IA (`Appearance`, `Subject colors`, `Collection & TDTU`, `Filters`, `Google Calendar`, `Backup & reset`) with `IntersectionObserver` scrollspy for the sticky sidebar nav, live `#tdtuAccountCard` (Sign in / Sign out / Dual major badge), native `#saved` (`popover="manual"`) toast and `#confirmDialog` confirmations, copy-button live status announcements, serialized `saveChain` + `lastSavedSnapshot` diffing (preventing active-input focus loss on `storage.onChanged`), cached-schedule subject import, secret reveal controls, vault controls, purge preview/execute, and sync history viewer.
- **Localization (`lib/i18n.mjs`, `lib/locales/{en,vi}.mjs`):** 100% key and `{placeholder}` parity enforced by `tests/ui-locale.test.cjs`.

---

## 9. Build, Verification & Local Testing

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

# 3. Full browser E2E suite (4 isolated suites in tests/e2e/*.e2e.cjs via tests/run-e2e.cjs)
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:UI_ARTIFACT_DIR = "$env:TEMP\tdtu-v8-audit"
npm run test:e2e

# 4. Unpacked Chromium MV3 HTTPS Mobile API stress test (default 3 iterations, or pass count e.g. 5)
node tests/extension-stress.cjs 3

# 5. Regenerate documentation preview screenshots (docs/images/)
npm run previews

# 6. Impeccable static UI/a11y/antipattern detector
impeccable detect --json popup.html collection.html options.html
```
