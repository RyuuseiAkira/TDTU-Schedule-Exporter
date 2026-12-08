# TDTU Schedule Exporter v6 — Redesign, Bugfixes, Settings Expansion & New Features Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate 25+ verified core/UI/Settings bugs, decompose overgrown monolithic scripts (`collection.js`, `options.js`, `popup.js`, `background.js`) into focused ES modules with shared leaf utilities, redesign Settings into a clean 6-section architecture, and ship high-value student features (Today's Remaining Classes, Click-to-Inspect Grid Popover, Quick Search/Filter, Dynamic/Printable PNG, One-Click TDTU Calendar Creation, Cached-Subject Import, and D-1 Exam Alerts).

**Architecture:** Extract pure zero-DOM leaf modules (`lib/dates.mjs`, `lib/google-auth.mjs`, `lib/schedule-cache.mjs`) and cohesive UI controllers (`lib/popup-*.mjs`, `lib/collection-*.mjs`, `lib/options-*.mjs`, `lib/vault-unlock-dialog.mjs`) while keeping strict vanilla ES modules, zero bundler, zero runtime npm dependencies, and 100% Chrome/Edge + Firefox MV3 parity. Settings Schema remains backward-compatible at v5 (additive optional keys `defaultViewMode` and `pngTheme` default cleanly without breaking v1–v5 backups).

**Tech Stack:** Vanilla ES2022 Modules (`.mjs`/`.js`), Web Crypto API (AES-GCM-256 / PBKDF2-SHA256), HTML5 Canvas 2D, Chrome/Firefox MV3 APIs (`storage`, `scripting`, `identity`, `alarms`, `commands`), Node `node:test`, Playwright Chromium E2E, `impeccable detect`.

**Spec:** Holistic codebase audit findings recorded on swarm board `#42`, `#43`, `#44` (2026-12-08) across all extension modules, UI pages, styles, build script, and documentation.

## Global Constraints

- Zero bundler, zero runtime npm dependencies, vanilla ES modules only (`"type": "module"`).
- Strict MV3 CSP: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://www.googleapis.com; object-src 'none'; base-uri 'none'; form-action 'none'` — no external fonts/CDNs, no inline `<script>`, no `on*=` attributes, no new inline `style=` attributes in `.html`.
- Identical source builds cleanly to both `dist/chrome` and `dist/firefox` (`node build.js`).
- 100% EN/VI key and `{placeholder}` symmetry enforced by `node --test tests/ui-locale.test.cjs`, with every `data-i18n` English HTML default matching `lib/locales/en.mjs` verbatim.
- All functional UI text `>= 11px`, zero horizontal page overflow at `320px` and `1100px`, zero new `impeccable detect` findings.
- Portal credentials never enter `SETTINGS`, Settings JSON backups, `storage.sync`, `syncHistory`, or console logs; auto-login never bypasses CAPTCHA/OTP and never retries past 1 failed attempt.

## Review Focus

1. **ASP.NET postback / root `/` redirect during auto-login:** `useTimetableControl('signIn')` encountering `readyState !== 'complete'` or `https://stdportal.tdtu.edu.vn/` must wait for navigation rather than falsely reporting signed-in or aborting auto-login on the first tick (pinned in Task 1).
2. **Reverting a custom reminder back to `Calendar default`:** Changing a subject or global reminder from `15` min back to `'default'` must produce a Google Calendar PATCH with `{ useDefault: true }` instead of being skipped as `unchanged` (pinned in Task 2).
3. **Concurrent `saveCachedSchedule` writes (Popup + Collection + Storage events):** Two rapid cache writes must serialize so neither clobbers the other's classes or exams (pinned in Task 3).
4. **Popup reopened while a background sync is still running:** Reopening `popup.html` mid-sync must hydrate `activeJobId` from `storage.local.syncJob` so clicking **Cancel sync** aborts the live job instead of sending `jobId: null` (pinned in Task 5).
5. **Typing into Settings `#subjects` while autosave or PBKDF2 vault save fires:** `storage.onChanged` must never trigger `loadIntoUI()` and wipe input focus mid-keystroke, and PBKDF2 save must cancel/flush pending autosave timers first (pinned in Task 7).

---

## File Structure Map

| File | Responsibility | Action |
|---|---|---|
| `lib/dates.mjs` | Zero-dep ISO date, Vietnam timezone, Monday-of-week, and `HH:MM` helpers | **Create** |
| `lib/schedule-cache.mjs` | Serialized `loadCachedSchedule` / `saveCachedSchedule` storage queue | **Create** |
| `lib/google-auth.mjs` | OAuth token cache, `withAuthRetry`, `listWritableCalendars`, `createDedicatedCalendar` | **Create** |
| `lib/popup-cards.mjs` | Popup Up Next + Today's Remaining Classes, Next Exam, Stale/D-1 alerts, class/exam cards | **Create** |
| `lib/popup-sync.mjs` | Popup sync status hydration (`syncJob`), start/cancel dispatch | **Create** |
| `lib/collection-views.mjs` | Agenda, Grid (+ click-to-inspect popover), Exam views, summary strip, skipped bar, search filter | **Create** |
| `lib/collection-sync.mjs` | Collection pending request builder, preview diff, start/cancel sync, session snapshot | **Create** |
| `lib/vault-unlock-dialog.mjs` | Accessible PIN unlock modal with Tab trap, focus restore, AbortSignal | **Create** |
| `lib/options-subjects.mjs` | Subject rows, palette dots, duplicate guard, cached-subject import, search, presets | **Create** |
| `lib/options-filters.mjs` | Blacklist composer/list, individual skipped-session restore, weeks stepper | **Create** |
| `lib/options-portal.mjs` | Portal vault status, save/lock/resume/delete handlers, shared `bindSecretReveal` | **Create** |
| `lib/options-calendar.mjs` | Client/Calendar ID validation, picker, one-click calendar creation, purge, sync history | **Create** |
| `lib/config.mjs`, `lib/settings.mjs`, `lib/shared.mjs`, `lib/export.mjs`, `lib/analytics.mjs`, `lib/sync-engine.mjs`, `lib/scrapers.mjs`, `lib/portal-vault.mjs`, `lib/collector.mjs`, `lib/timetable-png.mjs`, `lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `lib/icons.mjs`, `lib/locales/{en,vi}.mjs` | Core bugfixes, deduplication, dynamic/printable PNG, shared UI helpers, symmetric locales | **Modify** |
| `background.js`, `popup.{html,js}`, `collection.{html,js}`, `options.{html,js}`, `styles/*.css`, `manifest.json`, `build.js` | Thin entrypoints, 6-section Settings IA, dynamic manifest version, CSP build guard | **Modify** |
| `README.md`, `README.vn.md`, `docs/ARCHITECTURE.md` | Full v6 architecture, settings, security model, and feature documentation | **Modify** |

---

### Task 1: Leaf Date Module (`lib/dates.mjs`) & Critical Core/Security Bugfixes

**Files:**
- Create: `lib/dates.mjs`
- Modify: `lib/config.mjs`, `lib/settings.mjs`, `lib/shared.mjs`, `lib/portal-vault.mjs`, `lib/scrapers.mjs`, `lib/collector.mjs`, `lib/analytics.mjs`
- Test: `tests/core-regression.test.cjs`

**Interfaces:**
- Produces (`lib/dates.mjs`):
  - `ISO_DATE_RE: RegExp`
  - `isValidIsoDate(value: string) -> boolean`
  - `offsetCalendarDate(iso: string, days: number) -> string`
  - `vietnamDate(now?: Date) -> string`
  - `vietnamNowParts(now?: Date) -> { dateIso: string, hm: string, ms: number }`
  - `mondayOfIso(iso: string) -> string`
  - `parseHM(hhmm: string) -> number`
- Produces (`lib/config.mjs` / `lib/settings.mjs`):
  - `DEFAULTS.defaultViewMode = 'agenda'` (`'agenda' | 'grid'`), `DEFAULTS.pngTheme = 'dark'` (`'dark' | 'light'`)
  - Removed unused `SUBJECT_REMINDER_MODES`
- Consumes: none (zero-dep leaf).

- [ ] **Step 1: Write failing unit tests in `tests/core-regression.test.cjs`**

```js
test('v6 task 1: dates leaf, scraper readyState null, collector root/manual-fuse, PBKDF2 cap, import autoPortalLogin strip, lunch break threshold', async () => {
  const dates = await import('../lib/dates.mjs');
  assert.equal(dates.mondayOfIso('2026-11-15'), '2026-11-09');
  assert.equal(dates.parseHM('12:45'), 765);

  const { scrapers, vault, settings, analytics } = await modPromise;
  // 1) readyState !== 'complete' returns null (not false) for 'signIn'
  const prevDoc = globalThis.document;
  globalThis.document = { readyState: 'loading', querySelectorAll: () => [] };
  try {
    assert.equal(scrapers.useTimetableControl('signIn'), null);
  } finally { globalThis.document = prevDoc; }

  // 2) PBKDF2 iterations > 2_000_000 rejected cleanly
  mockChrome.storage.local.get = async () => ({
    portalVault: { v: 1, mode: 'pin', kdf: 'PBKDF2-SHA256', iterations: 9_999_999, salt: 'AAAA', iv: 'AAAA', ct: 'AAAA', studentIdMask: '522•••23', updatedAt: 1, failed: false }
  });
  assert.equal((await vault.getPortalVaultStatus()).configured, false);

  // 3) parseImportedSettings forces autoPortalLogin = false even if tampered
  const imported = settings.parseImportedSettings(JSON.stringify({ settings: { autoPortalLogin: true, defaultViewMode: 'grid', pngTheme: 'light' } }));
  assert.equal(imported.autoPortalLogin, false);
  assert.equal(imported.defaultViewMode, 'grid');
  assert.equal(imported.pngTheme, 'light');

  // 4) Standard 45m lunch (P6 12:00 -> P7 12:45) is NOT counted as a long break (threshold > 45, i.e. >= 60m)
  const lunchDay = [
    { name: 'AM', code: 'A', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09' },
    { name: 'PM', code: 'B', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09' }
  ];
  assert.equal(analytics.computeWeekSummary(lunchDay).breakCount, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL (`Cannot find module '../lib/dates.mjs'`).

- [ ] **Step 3: Create `lib/dates.mjs` and wire consumers**

Create `lib/dates.mjs` exporting `ISO_DATE_RE`, `isValidIsoDate`, `offsetCalendarDate`, `vietnamDate`, `vietnamNowParts`, `mondayOfIso`, `parseHM`. Re-export date helpers from `lib/shared.mjs` for backward compatibility. Replace inline date/Monday helpers in `lib/settings.mjs`, `lib/shared.mjs`, `lib/export.mjs`, `lib/sync-engine.mjs`, `lib/collector.mjs`, `lib/timetable-png.mjs`, and `lib/analytics.mjs` with imports from `./dates.mjs`.

- [ ] **Step 4: Apply core & security fixes**

- `lib/config.mjs`: remove unused `SUBJECT_REMINDER_MODES`; add `VIEW_MODES = ['agenda', 'grid']`, `PNG_THEMES = ['dark', 'light']`, `DEFAULTS.defaultViewMode = 'agenda'`, `DEFAULTS.pngTheme = 'dark'`.
- `lib/settings.mjs`: sanitize `defaultViewMode` and `pngTheme`; force `next.autoPortalLogin = false` inside `parseImportedSettings()`.
- `lib/portal-vault.mjs`: add `MAX_PBKDF2_ITERATIONS = 2000000` and enforce `iterations >= 100000 && iterations <= MAX_PBKDF2_ITERATIONS` in `isValidVaultRecord`.
- `lib/scrapers.mjs:362`: in `useTimetableControl(action, targetIso)`, return `null` (not `false`) when `action === 'signIn' && document.readyState !== 'complete'`.
- `lib/collector.mjs`:
  - Treat `signIn === false` strictly (already ignores `null`).
  - Do NOT abort auto-login when `portalPage.url` is `https://stdportal.tdtu.edu.vn/` waiting for redirect to `/Login`; wait while on portal origin until `/Login` loads or `signIn === false`.
  - When `signIn === false` and `autoLoginPaused === true`, call `await markPortalLoginFailed(false)` so manual sign-in clears the paused fuse as promised by `collection.autoLoginPaused`.
  - When `credResult.reason === 'key_missing'`, surface `onStatus('error', tr('collection.autoLoginFailed'))` before falling back to manual sign-in.
- `lib/analytics.mjs:238`: raise `computeWeekSummary` long-break threshold from `>= 45` to `>= 60` minutes so normal 45-minute TDTU lunch (`12:00–12:45`) is never miscounted as a long break.

- [ ] **Step 5: Run tests to verify pass**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: PASS (all tests including new Task 1 assertions).

- [ ] **Step 6: Commit**

```powershell
git add lib/dates.mjs lib/config.mjs lib/settings.mjs lib/shared.mjs lib/export.mjs lib/sync-engine.mjs lib/collector.mjs lib/timetable-png.mjs lib/analytics.mjs lib/portal-vault.mjs lib/scrapers.mjs tests/core-regression.test.cjs
git commit -m "refactor(core): extract lib/dates.mjs and fix auto-login, vault, import, and lunch-break bugs"
```

---

### Task 2: Sync Engine Hardening, `lib/google-auth.mjs` Split, Dedicated Calendar Creation & D-1 Exam Alarm

**Files:**
- Create: `lib/google-auth.mjs`
- Modify: `lib/sync-engine.mjs`, `lib/export.mjs`, `background.js`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/core-regression.test.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Produces (`lib/google-auth.mjs`):
  - `readCachedAuth(clientId, requiredScopes?) -> Promise<string | null>`
  - `writeCachedAuth(entry) -> Promise<void>`
  - `clearCachedToken() -> Promise<void>`
  - `getToken(forceInteractive?, requiredScopes?) -> Promise<string>`
  - `withAuthRetry(work, opts?) -> Promise<any>`
  - `listWritableCalendars() -> Promise<Array<{ id, summary, primary, backgroundColor }>>`
  - `createDedicatedCalendar(summary?: string) -> Promise<{ id: string, summary: string }>`
- Produces (`background.js`):
  - Message `{ type: 'calendar:create', summary?: string }` (restricted to `options.html`) -> `{ calendar: { id, summary } }` or `{ error }`
  - `checkScheduleFreshness(now?)` writes `scheduleAlert` for either `{ kind: 'exam-tomorrow', name, dateIso, ts }` (takes priority when an eligible exam is `D-1` or `D-0`) or `{ kind: 'stale', daysOld, ts }`.
- Consumes: `lib/dates.mjs`, `lib/analytics.mjs` (`computeExamCountdown`).

- [ ] **Step 1: Write failing unit tests in `tests/core-regression.test.cjs`**

Add tests asserting:
1. `buildGoogleReminders('default')` returns `{ useDefault: true }`, and `computeClassSyncPlan` generates a `patch` with `diff.changes` containing `'reminder'` when an existing Google event had `{ useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }` and new settings use `'default'`.
2. `computeClassSyncPlan` does NOT delete an existing event returned by `events.list` whose Vietnam start date lies outside `[range.from, range.to)` (e.g., an overlapping Sunday-night event from the prior week).
3. `readCachedAuth()` returns `null` when `storage.session.get('cachedAuth')` returns `{}` even if `memoryAuth` previously held a token.
4. `executePurgeSyncedEvents()` records an `'error'` entry with partial `deleted` count in `syncHistory` if Calendar 2 fails after Calendar 1 deleted 1 event.
5. `createDedicatedCalendar('TDTU Schedule')` calls `POST https://www.googleapis.com/calendar/v3/calendars` with `{ summary: 'TDTU Schedule', timeZone: 'Asia/Ho_Chi_Minh' }` and returns `{ id, summary }`, and `calendar:create` rejects non-`options.html` senders.
6. `checkScheduleFreshness()` sets `scheduleAlert: { kind: 'exam-tomorrow', ... }` when a cached exam is tomorrow.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL on reminder revert, range-bound delete, `memoryAuth` stale return, and missing `calendar:create`.

- [ ] **Step 3: Fix `lib/export.mjs` & `lib/sync-engine.mjs`**

- `lib/export.mjs:57-65`: `buildGoogleReminders('default')` returns `{ useDefault: true }`.
- `lib/sync-engine.mjs`:
  - `sameReminders(exRem, wantRem)`: when `wantRem?.useDefault === true`, treat missing `exRem` OR `exRem.useDefault === true` (with no overrides) as equal, and `{ useDefault: false, overrides: [...] }` as changed!
  - Extract shared `finalizeSyncPlan({ items, matchForItem, existingMap, allowDelete, cutoff, range })` removing ~80 lines of duplication between `computeClassSyncPlan` and `computeExamSyncPlan`, and enforce `range.from <= startIso && startIso < range.to` before queueing a class deletion.
  - Export `emptyBreakdown()` so `background.js` imports it instead of duplicating it.

- [ ] **Step 4: Extract `lib/google-auth.mjs` and slim `background.js`**

- Create `lib/google-auth.mjs` moving OAuth state/token caching (`readCachedAuth`, `writeCachedAuth`, `clearCachedToken`, `getToken`, `withAuthRetry`, `listWritableCalendars`) and adding `createDedicatedCalendar(summary = 'TDTU Schedule')` (`POST /calendar/v3/calendars` using `[SCOPE, CALENDAR_LIST_SCOPE]` or `calendar` scope—note: `POST /calendars` requires `https://www.googleapis.com/auth/calendar.calendars` or `https://www.googleapis.com/auth/calendar`; use minimal `https://www.googleapis.com/auth/calendar.calendars` opt-in ONLY when user clicks "Create TDTU Calendar"!).
- Fix `readCachedAuth()`: when `ext.storage?.session?.get` succeeds and returns no `cachedAuth`, clear `memoryAuth = null` and return `null`.
- In `background.js`:
  - Re-export `readCachedAuth`, `writeCachedAuth`, `clearCachedToken`, `getToken`, `listWritableCalendars`, `createDedicatedCalendar` from `./lib/google-auth.mjs` for full test backward compatibility.
  - Wire `calendar:create` handler restricted to `isAllowedSender(sender, ['options.html'])`.
  - Generate collision-free IDs via `crypto.randomUUID?.() || (Date.now() + '-' + Math.random().toString(36).slice(2, 8))`.
  - Persist `staleBadgeActive` state cleanly via `scheduleAlert` in `storage.local` (surviving MV3 worker sleep).
  - Wrap `executePurgeSyncedEvents` in `try/catch` so partial deletes + errors are always recorded in `syncHistory`.
  - Enhance `checkScheduleFreshness(now)` to check `computeExamCountdown(cache.exams, SETTINGS, new Date(now))`: if `nextExam && nextExam.daysUntil <= 1`, set `scheduleAlert: { kind: 'exam-tomorrow', name: nextExam.name, daysUntil: nextExam.daysUntil, dateIso: nextExam.dateIso, ts: now }` and badge `'!'`; otherwise run existing staleness check.
- Add matching EN/VI keys for `settings.createCalendarBtn`, `settings.creatingCalendar`, `settings.calendarCreated`, `popup.examTomorrowBanner`, `popup.examTodayBanner`.

- [ ] **Step 5: Run tests to verify pass**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add lib/google-auth.mjs lib/sync-engine.mjs lib/export.mjs background.js lib/locales/en.mjs lib/locales/vi.mjs tests/core-regression.test.cjs
git commit -m "feat(sync): extract google-auth, fix reminder revert & range deletes, add calendar:create and D-1 exam alarm"
```

---

### Task 3: Serialized Cache Queue, Richer Schedule/Exam Diffs & Dynamic Light/Dark PNG

**Files:**
- Create: `lib/schedule-cache.mjs`
- Modify: `lib/analytics.mjs`, `lib/timetable-png.mjs`, `lib/export.mjs`
- Test: `tests/core-regression.test.cjs`

**Interfaces:**
- Produces (`lib/schedule-cache.mjs`):
  - `loadCachedSchedule() -> Promise<{ updatedAt, classes, exams }>`
  - `saveCachedSchedule(opts) -> Promise<void>` (serialized via module promise chain; re-exported from `lib/analytics.mjs` for zero breaking imports)
- Produces (`lib/analytics.mjs`):
  - `diffCachedSchedules(prevClasses, nextClasses)` -> `{ roomChanges, periodChanges, added, removed, newlyAbsent, newlyMakeup, totalChanges }`
  - `diffCachedExams(prevExams, nextExams)` -> `{ roomChanges, timeChanges, added, removed, totalChanges }`
- Produces (`lib/timetable-png.mjs`):
  - `renderTimetablePngBlob({ classes, range, title, subtitle, dayLabels, settings, theme = settings?.pngTheme || 'dark' })` using dynamic `maxPeriod` (P1–P12 when no evening classes, expanding to P16 when needed) and optional `parseRoomInfo` hint.
  - Reuses `downloadBlob` / `downloadFile` from `lib/export.mjs` (zero duplicate anchor teardown).

- [ ] **Step 1: Write failing unit tests in `tests/core-regression.test.cjs`**

Add tests asserting:
1. Two concurrent `Promise.all([saveCachedSchedule({ classes: [...] }), saveCachedSchedule({ exams: [...] })])` calls preserve BOTH classes and exams in `storage.local.cachedSchedule`.
2. `diffCachedSchedules` detects a rescheduled period (`periodChanges.length === 1`), an added session (`added.length === 1`), and a removed session (`removed.length === 1`) on overlapping dates; `diffCachedExams` detects exam room & time shifts.
3. `renderTimetablePngBlob` with daytime-only classes (`P1–P9`) renders footer `'P1–P12 · 06:50–17:55'` (not `'P1–P16'`), expands to `'P1–P16 · 06:50–21:25'` when an evening class (`P13–P15`) is present, and accepts `theme: 'light'` with light background fill.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL.

- [ ] **Step 3: Implement `lib/schedule-cache.mjs`, richer diffs, and dynamic/themed PNG**

- Move `loadCachedSchedule`/`saveCachedSchedule` into `lib/schedule-cache.mjs` wrapped in a sequential `writeChain = writeChain.then(...)` queue; re-export from `lib/analytics.mjs`.
- Update `diffCachedSchedules` and add `diffCachedExams` in `lib/analytics.mjs` (comparing within overlapping dates/examKinds so new weeks don't false-positive as "added").
- Update `lib/timetable-png.mjs`: compute `totalPeriods = layout.maxPeriod` dynamically (12 or 16), pick palette from `theme === 'light'` (clean crisp white/slate print palette) vs `'dark'` (existing Miku dark-teal), optionally display `parseRoomInfo(cls.room).label` when `settings.showRoomHelper` is true and space allows, and delegate `downloadBlob` to a unified `downloadBlob(name, blob)` exported from `lib/export.mjs` (`downloadFile` calls `downloadBlob`).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add lib/schedule-cache.mjs lib/analytics.mjs lib/timetable-png.mjs lib/export.mjs tests/core-regression.test.cjs
git commit -m "feat(analytics,png): serialize cache writes, add full class/exam diffs, dynamic P1-P12/P16 and light/dark PNG"
```

---

### Task 4: Shared UI Kit Consolidation, Color Popover / Dialog A11y Fixes & Dynamic Version Badge

**Files:**
- Modify: `lib/icons.mjs`, `lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `styles/tokens.css`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/ui-locale.test.cjs`, `tests/core-regression.test.cjs`

**Interfaces:**
- Produces (`lib/icons.mjs`): adds `settings`, `eye`, `eyeOff`, `search`, `sun`, `moon`, `lock`, `shield` SVG icons + `hydrateMascot(root?)` injecting the single canonical Miku SVG markup (so `popup.html`, `collection.html`, `options.html` stop copy-pasting 28 lines of SVG while keeping inline SVG `.sweat` CSS animations working!).
- Produces (`lib/schedule-ui.mjs`):
  - `formatAge(ts: number) -> string` (localized via `common.ageJustNow`, `common.ageMinutes`, `common.ageHours`, `common.ageDays` — zero inline `'vi'` ternaries!)
  - `formatCountdown(daysUntil: number) -> string`
  - `formatRoomText(room: string, showHelper: boolean) -> { text: string, hint: string }` (suppressing duplicate `"Online"` hint cleanly)
  - `createColorDotButton(item, { className, dotClassName, onPick }) -> HTMLButtonElement`
  - `bindExportActions({ dialog, icsBtn, csvBtn, pngBtn, getContext, onStatus }) -> void`
  - `hydrateVersionBadges(root?) -> void` (reads `ext.runtime?.getManifest?.()?.version`)
  - `wireSegmentedKeys(buttons: HTMLButtonElement[]) -> void` (ArrowLeft/ArrowRight focus movement)
- Produces (`lib/color-popover.mjs`): preserves keyboard focus via `onSaved(item, colorKey, restoreFocus)` callback, closes automatically on window resize or ancestor scroll, and supports ArrowLeft/Right/Up/Down navigation across swatches.

- [ ] **Step 1: Write failing unit tests in `tests/ui-locale.test.cjs` and `tests/core-regression.test.cjs`**

Add tests asserting:
1. `formatAge(Date.now())` returns localized EN (`'just now'`) and VI (`'vừa xong'`) via `tr()`.
2. `formatRoomText('Zoom Online', true)` returns `{ text: 'Zoom Online', hint: '' }` (no duplicate Online), while `formatRoomText('F307', true)` returns `{ text: 'F307', hint: 'Bldg F · Fl 3' }`.
3. `wireExportDialog` Tab trap skips `hidden` buttons (`button:not(:disabled):not([hidden])`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: FAIL.

- [ ] **Step 3: Implement shared UI helpers & fixes**

- Add new icons (`settings`, `eye`, `eyeOff`, `search`, `sun`, `moon`, `lock`, `shield`) and `hydrateMascot()` in `lib/icons.mjs`.
- Add `formatAge`, `formatCountdown`, `formatRoomText`, `createColorDotButton`, `bindExportActions`, `hydrateVersionBadges`, `wireSegmentedKeys`, and `:not([hidden])` Tab-trap fix in `lib/schedule-ui.mjs`.
- Harden `lib/color-popover.mjs` (scroll/resize close listeners, arrow-key grid navigation, focus restoration callback).
- Move `.format-badge.png` into `styles/tokens.css`.
- Add symmetric EN/VI keys in `lib/locales/{en,vi}.mjs` for `common.ageJustNow`, `common.ageMinutes`, `common.ageHours`, `common.ageDays`, `collection.modeGroupLabel`, `dialog.pngThemeLight`, `dialog.pngThemeDark`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add lib/icons.mjs lib/schedule-ui.mjs lib/color-popover.mjs styles/tokens.css lib/locales/en.mjs lib/locales/vi.mjs tests/core-regression.test.cjs tests/ui-locale.test.cjs
git commit -m "refactor(ui-kit): consolidate shared formatters, export binder, mascot hydration, and popover/dialog a11y"
```

---

### Task 5: Popup Decomposition, Bugfixes & "Today's Remaining Classes" Strip

**Files:**
- Create: `lib/popup-cards.mjs`, `lib/popup-sync.mjs`
- Modify: `popup.html`, `popup.js`, `styles/popup.css`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Consumes: `lib/schedule-ui.mjs` (Task 4), `lib/analytics.mjs` (Task 3), `lib/icons.mjs` (Task 4).
- Produces:
  - `lib/popup-cards.mjs`: `renderUpNextCard(...)` (with expandable **Today's remaining classes** list + `D-1` exam alert), `renderStaleNotice(...)`, `renderClassCard(...)` (showing personal `subjects[code].note` pill + `uiIcon` instead of raw emojis/inline styles), `renderExamCard(...)`.
  - `lib/popup-sync.mjs`: `createPopupSyncController(...)` hydrating `activeJobId` from `storage.local.syncJob` on reopen so Cancel works reliably across popup close/reopen.

- [ ] **Step 1: Add failing E2E assertions in `tests/design-browser.cjs`**

Add Popup E2E checks asserting:
1. Reopening `popup.html` while `storage.local.syncJob = { jobId: 'bg-99', state: 'running', ... }` hydrates Cancel sync and sends `{ type: 'sync:cancel', jobId: 'bg-99' }`.
2. Opening `popup.html` with `scheduleAlert: { kind: 'stale', daysOld: 9 }` does NOT prematurely wipe the badge before refresh.
3. `#upNextCard` displays expandable **Today's remaining classes** (`#todayRemainingToggle` / `#todayRemainingList`) when multiple classes remain today, and `#scheduleLabel` retains its `data-i18n` span across EN ↔ VI switching after clearing data.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs`
Expected: FAIL.

- [ ] **Step 3: Decompose `popup.js` and fix all Popup bugs**

- Extract `lib/popup-cards.mjs` and `lib/popup-sync.mjs`; keep `popup.js` as a clean ~250-line coordinator.
- Replace inline mascot SVG & gear SVG in `popup.html` with `data-mascot` / `data-icon="settings"` and hydrate version badge via `hydrateVersionBadges()`.
- Fix `#scheduleLabel` by updating a dedicated `<span id="scheduleLabelText" data-i18n="popup.scheduleLabel">` child instead of wiping `labelEl.textContent`.
- Fix `popup.js` init: only clear `'✓'`/`'!'` done/error sync badge on open, never wiping `'•'` stale-cache badge.
- Replace `addMissingToSettings` with shared `autoAssignSubjectColors()` + double-click guard + `type="button"` CSS class (zero `style.cssText`, zero raw `⚠️`/`⛔` emoji).
- Display `findSubjectEntry(cls.code, SETTINGS)?.note` as a subtle note badge on class/exam cards.
- Add compact `<details id="todayRemainingWrap">` inside `#upNextCard` listing remaining sessions today from `cachedSchedule.classes`, plus `D-1`/`Today` exam alert banner.
- Wire `#exportICS`, `#exportExcel`, `#exportPNG` via `bindExportActions()`.

- [ ] **Step 4: Run E2E + locale + detector checks**

Run: `node --test tests/ui-locale.test.cjs; $env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs; & 'C:\Users\akira\.gemini\config\skills\impeccable\scripts\impeccable.cmd' detect --json popup.html`
Expected: PASS, 0 new detector findings, 0px overflow at 320px.

- [ ] **Step 5: Commit**

```powershell
git add lib/popup-cards.mjs lib/popup-sync.mjs popup.html popup.js styles/popup.css lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "refactor(popup): split popup modules, fix syncJob cancel & i18n bugs, add Today's Remaining Classes"
```

---

### Task 6: Collection Decomposition, Bugfixes, Quick Search/Filter, Grid Inspect Popover & Jump to Today

**Files:**
- Create: `lib/collection-views.mjs`, `lib/collection-sync.mjs`, `lib/vault-unlock-dialog.mjs`
- Modify: `collection.html`, `collection.js`, `styles/collection.css`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Consumes: `lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `lib/timetable-png.mjs`, `lib/analytics.mjs`, `lib/portal-vault.mjs`.
- Produces:
  - `lib/collection-views.mjs`: Agenda/Grid/Exam preview factories with explicit `ctx` object (eliminating module-level mutable globals), `#gridInspectPopover` (click any grid block -> full title, code, time, room + building hint, personal subject note, conflict details, recolor & skip actions), quick search/filter (`all | conflicts | changes` + text query across subject/code/room), and **Jump to Today** helper.
  - `lib/collection-sync.mjs`: `createCollectionSync(...)` with `syncing || previewing` re-entry guard and session snapshot persistence.
  - `lib/vault-unlock-dialog.mjs`: `createVaultUnlockDialog(...)` with Tab trap + focus restoration + AbortSignal.

- [ ] **Step 1: Add failing E2E assertions in `tests/design-browser.cjs`**

Add Collection E2E checks asserting:
1. Disabled `#prevWeekBtn` / `#nextWeekBtn` have dimmed opacity (`opacity < 0.6` via `:disabled` CSS fix).
2. `viewMode` initializes from `SETTINGS.defaultViewMode` (`'grid'` opens directly in Grid view!) and clicking a `.grid-block` opens `#gridInspectPopover` showing full title + personal note + Recolor/Skip buttons.
3. Typing in `#scheduleFilterInput` filters displayed class cards live; toggling **Conflicts only** (`#filterConflictsBtn`) shows only clashing sessions.
4. Keyboard shortcuts (`[` / `]` switch weeks, `g` toggles Agenda/Grid, ArrowLeft/Right moves across `.mode-switch` and `#viewSwitch`).
5. PNG export dialog offers Light/Dark toggle (`#pngThemeToggle`) matching `SETTINGS.pngTheme`.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs`
Expected: FAIL.

- [ ] **Step 3: Decompose `collection.js` and fix all Collection bugs**

- Extract `lib/collection-views.mjs`, `lib/collection-sync.mjs`, and `lib/vault-unlock-dialog.mjs`; slim `collection.js` from 1,587 lines down to ~320 lines.
- Fix `.review-arrow:disabled` selector in `styles/collection.css` (replacing `[aria-disabled=true]`).
- Fix `#vaultUnlockDialog` Tab focus trap & focus restoration.
- Fix `syncBtn` click guard (`if (syncing || previewing) return;`), exam card `!exam.code` guard, redundant `"Online"` pill via `formatRoomText()`, and `aria-label` i18n on `.mode-switch` (`data-i18n-aria-label="collection.modeGroupLabel"`).
- Increase compact Grid button hit areas (`>= 24×24px`) and unify `.mode-switch`/`.view-switch` CSS + ArrowLeft/Right keyboard nav via `wireSegmentedKeys()`.
- Wire `defaultViewMode` hydration, `#scheduleFilterBar` (search input + Conflicts-only chip + Jump to Today button), `#gridInspectPopover`, personal subject note badge on Agenda cards, and `#pngThemeToggle` inside `#exportDialog`.
- Replace inline mascot/gear SVGs with `data-mascot` / `data-icon="settings"` and hydrate version badge via `hydrateVersionBadges()`.

- [ ] **Step 4: Run E2E + locale + detector checks**

Run: `node --test tests/ui-locale.test.cjs; $env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs; & 'C:\Users\akira\.gemini\config\skills\impeccable\scripts\impeccable.cmd' detect --json collection.html`
Expected: PASS, `[]` detector output, 0px overflow at 320px & 1100px.

- [ ] **Step 5: Commit**

```powershell
git add lib/collection-views.mjs lib/collection-sync.mjs lib/vault-unlock-dialog.mjs collection.html collection.js styles/collection.css lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "refactor(collection): decompose workspace, fix grid/dialog bugs, add quick search, grid inspector & today jump"
```

---

### Task 7: Settings (`options.js`) Decomposition & Critical Autosave / A11y / CSP Fixes

**Files:**
- Create: `lib/options-subjects.mjs`, `lib/options-filters.mjs`, `lib/options-portal.mjs`, `lib/options-calendar.mjs`
- Modify: `options.html`, `options.js`, `styles/options.css`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Produces:
  - `lib/options-portal.mjs`: exports reusable `bindSecretReveal({ input, button, showKey, hideKey })` (used by both `#clientId` and `#portalPassword` with full EN/VI `aria-label`/`title` sync + `visibilitychange` masking) and `createPortalSectionController(...)`.
  - `lib/options-subjects.mjs`, `lib/options-filters.mjs`, `lib/options-calendar.mjs`: cohesive section controllers wired by a ~180-line `options.js` shell.

- [ ] **Step 1: Add failing E2E assertions in `tests/design-browser.cjs`**

Add Settings E2E checks asserting:
1. Typing into `#subjects input.name` triggers autosave WITHOUT losing focus (`document.activeElement` stays on that exact input after 500ms!).
2. Toggling `#togglePortalPassword` switches `aria-label` & `title` cleanly in both EN and VI, and clicking **Restore defaults** masks a revealed `#clientId` back to `type="password"`.
3. Saving duplicate subject codes does NOT silently overwrite an earlier row while duplicate warning is active (autosave pauses subject collapse until duplicate is resolved).
4. Zero inline `style=` attributes exist in `options.html`.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs`
Expected: FAIL.

- [ ] **Step 3: Decompose `options.js` and fix all Settings bugs**

- Seed `lastSavedSnapshot` in `init()` and update `lastSavedSnapshot` **before** `await saveSettings(current)` so `storage.onChanged` never reloads DOM mid-typing.
- Support `flushSave({ silent: true })` and flush discrete toggle/select `change` events immediately (eliminating lost saves on quick tab close); cancel pending autosave timer before PBKDF2 portal vault save.
- Pause persisting `#subjects` mutation while `hasDuplicateSubjectCodes()` is true (preventing silent overwrite of earlier rows).
- Replace inline `style=` on `#clientIdHint` with `hidden` + `.field-error`, remove `inp.style.borderColor` in `markDuplicates()`, add `type="button"` on `#copyRedirect` and `#reset`, add `aria-live="polite"` on `#portalVaultStatus`, raise sub-11px legacy CSS (`.rule-kind`, `.autosave`, `.filter-or`) to `>= 11px`.
- Extract `lib/options-subjects.mjs`, `lib/options-filters.mjs`, `lib/options-portal.mjs`, and `lib/options-calendar.mjs`.

- [ ] **Step 4: Run E2E + locale + detector checks**

Run: `node --test tests/ui-locale.test.cjs; $env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs; & 'C:\Users\akira\.gemini\config\skills\impeccable\scripts\impeccable.cmd' detect --json options.html`
Expected: PASS, `[]` detector findings.

- [ ] **Step 5: Commit**

```powershell
git add lib/options-subjects.mjs lib/options-filters.mjs lib/options-portal.mjs lib/options-calendar.mjs options.html options.js styles/options.css lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "refactor(options): split settings modules and fix autosave focus-loss, vault race, a11y, and CSP inline styles"
```

---

### Task 8: Settings 6-Section IA Redesign & High-Value Settings Expansion

**Files:**
- Modify: `options.html`, `styles/options.css`, `lib/options-subjects.mjs`, `lib/options-filters.mjs`, `lib/options-portal.mjs`, `lib/options-calendar.mjs`, `options.js`, `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Consumes: `calendar:create` (Task 2), `DEFAULTS.defaultViewMode` / `DEFAULTS.pngTheme` (Task 1), `markPortalLoginFailed(false)` (`lib/portal-vault.mjs`), `loadCachedSchedule()` (`lib/schedule-cache.mjs`).
- Produces: 6 clean sticky-nav Settings sections with full scroll-spy coverage:
  1. `#appearance`: Language, Title format, Reminders, **Default collection view (`Agenda`/`Grid`)**, **PNG export theme (`Dark`/`Light`)**, **Show TDTU building & floor hints** (moved from `#classes`), Animations.
  2. `#colors`: Subject list + **Search subjects** input (shown when `> 4` subjects) + **"Import from cached schedule"** button + Auto-assign & Palette presets + Default color.
  3. `#portal` (NEW dedicated section): Automatic timetable collection toggle, Weeks to collect (`1–20`), Student Portal auto sign-in vault (+ **"Resume auto sign-in"** button when `status.failed === true`), Schedule freshness & D-1 exam alert cadence.
  4. `#classes` (Filters): Hide cancelled classes, Only include today and later, **Expandable Skipped Sessions list** (restore individual sessions OR restore all), Subjects to hide blacklist.
  5. `#calendar`: Client ID, Class Calendar ID + Browse + **"Create TDTU Calendar"** (`calendar:create`), Exam Calendar ID + Browse, Redirect URI, Setup guide, Manage synced events (Purge), Sync history.
  6. `#backup-section`: Backup & restore (updated honest hint noting Client ID & Portal login are excluded; toast shows imported subject/rule counts) + Reset settings.

- [ ] **Step 1: Add failing E2E assertions in `tests/design-browser.cjs`**

Add Settings E2E checks asserting:
1. `.settings-nav a` has all 6 sections (`#appearance`, `#colors`, `#portal`, `#classes`, `#calendar`, `#backup-section`) and scrolling to bottom activates `#backup-section`.
2. `#defaultViewMode` (`grid`) and `#pngTheme` (`light`) persist cleanly in `localStorage.settings`.
3. Clicking `#importCachedSubjectsBtn` imports unconfigured subject codes/names from `cachedSchedule` into `#subjects` and auto-assigns distinct colors.
4. When `portalVault.failed === true`, `#resumePortalLoginBtn` is visible and clicking it clears `failed: false` without forcing password re-entry.
5. `#skippedSessionsBlock` lists individual skipped sessions with single-session Restore buttons.
6. Clicking `#createCalendarBtn` sends `{ type: 'calendar:create' }` and populates `#calendarId` with the created calendar ID.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs`
Expected: FAIL.

- [ ] **Step 3: Implement 6-section IA & expanded Settings controls**

- Reorganize `options.html` and `.settings-nav` into the 6 sections above (removing hardcoded `grid-row: 2/9` in `styles/options.css` in favor of `grid-row: 2 / span 8`).
- Wire `#defaultViewMode`, `#pngTheme`, `#importCachedSubjectsBtn`, `#subjectSearchInput`, `#resumePortalLoginBtn`, per-item skipped-session restore rows, and `#createCalendarBtn` across the modular `lib/options-*.mjs` controllers.
- Update backup hint copy (`settings.backupHint`) in `en.mjs` and `vi.mjs` to explicitly state both Client ID and Portal credentials are excluded, and update `options.html` English defaults verbatim.

- [ ] **Step 4: Run full E2E + locale + detector checks**

Run: `node --test tests/ui-locale.test.cjs; $env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/design-browser.cjs; & 'C:\Users\akira\.gemini\config\skills\impeccable\scripts\impeccable.cmd' detect --json options.html`
Expected: PASS, `[]` detector findings, 0px overflow at 320px & 1100px.

- [ ] **Step 5: Commit**

```powershell
git add options.html options.js styles/options.css lib/options-subjects.mjs lib/options-filters.mjs lib/options-portal.mjs lib/options-calendar.mjs lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "feat(options): redesign 6-section Settings IA and add cached-subject import, calendar create, resume vault, and view/PNG prefs"
```

---

### Task 9: Release Bump, Build CSP Verification, Documentation Refresh & Full Visual Audit

**Files:**
- Modify: `manifest.json`, `build.js`, `tests/ui-locale.test.cjs`, `README.md`, `README.vn.md`, `docs/ARCHITECTURE.md`
- Test: full verification matrix

**Interfaces:**
- `manifest.json`: bump `"version": "2.0.0"` (read dynamically by `hydrateVersionBadges()` in `popup.js` and `collection.js`).
- `build.js`: add static verification asserting zero inline `<script>` blocks and zero `on*=` event handler attributes in packaged `.html` files.

- [ ] **Step 1: Add build CSP inline-script/handler check & update `tests/ui-locale.test.cjs` `jsFiles`**

- Add every new `lib/*.mjs` file created in Tasks 1–8 to `jsFiles` in `tests/ui-locale.test.cjs`.
- Add HTML inline-script (`<script\b(?![^>]*\bsrc=)`) and inline-handler (`\bon[a-z]+\s*=`) checks inside `verify()` in `build.js`.
- Bump `manifest.json` `"version"` to `"2.0.0"`.

- [ ] **Step 2: Refresh `README.md`, `README.vn.md`, and `docs/ARCHITECTURE.md`**

- Update `README.md` & `README.vn.md`: update `1–20` weeks, Schema v5, all v4/v5/v6 features (Grid view + inspector, 2x dark/light PNG export, free slots, Exam `D-N` & `D-1` alerts, Room helper, Personal subject notes, Per-session skip, Auto-color presets, Cached-subject import, Dedicated Exam/TDTU Calendar creation, Sync history, Purge synced events, and Encrypted TDTU Portal Auto Sign-In security architecture).
- Update `docs/ARCHITECTURE.md`: update module dependency diagram, file table (including all new `lib/*.mjs` modules), Schema v5 reference, message protocol (`calendar:create`, `sync:purgePreview`, `sync:purge`, `history:clear`), alarms lifecycle, and AES-GCM-256 / PBKDF2 vault threat model.

- [ ] **Step 3: Run complete verification matrix**

```powershell
node build.js
node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests/schedule-parser-browser.cjs
$env:CHROMIUM_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"; $env:UI_ARTIFACT_DIR = "C:\Users\akira\.gemini\antigravity\brain\52eb0d9e-4335-471b-b3f0-2f282a67dcc4\scratch\v6-audit"; node tests/design-browser.cjs
& 'C:\Users\akira\.gemini\config\skills\impeccable\scripts\impeccable.cmd' detect --json popup.html collection.html options.html
```
Expected:
- `dist/chrome` & `dist/firefox` build & verify clean (0 CSP/import/asset errors).
- 100% unit + locale tests PASS.
- 3/3 parser suites PASS.
- 100% Playwright E2E checks PASS (0 page errors, 0 horizontal overflow at 320px & 1100px).
- 0 new `impeccable detect` warnings across all 3 pages.
- Visually inspect rendered screenshots (`popup`, `collection` Agenda & Grid + inspect popover, `options` 6-section layout at 320px & 1100px, and dark/light PNGs).

- [ ] **Step 4: Commit**

```powershell
git add manifest.json build.js tests/ui-locale.test.cjs README.md README.vn.md docs/ARCHITECTURE.md
git commit -m "chore(release): bump v2.0.0, harden build CSP checks, and refresh EN/VI/architecture docs"
```
