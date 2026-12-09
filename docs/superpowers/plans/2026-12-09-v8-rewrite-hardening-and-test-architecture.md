# TDTU Schedule Exporter — Rewrite, Hardening & Test Architecture Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate architectural, CSS, concurrency, and test-maintenance debt across the `v2.1.0` codebase by decomposing the remaining monoliths (`background.js`, `collection.js`, `lib/collection-views.mjs`), replacing ~1,147 hardcoded CSS hex literals with a WCAG AA semantic token system, fixing 15+ subtle races and deferred minors, splitting the 5,578-line test monoliths into fast parallel unit & isolated E2E suites, and aligning CI/packaging ergonomics.

**Architecture:** Preserve the zero-bundler, zero-runtime-dependency vanilla ES-module DAG and strict MV3 CSP (`Chrome/Edge 105+`, `Firefox 140+`). Split `background.js` into a thin MV3 router + `lib/sync-runner.mjs`; split `collection.js` + `lib/collection-views.mjs` into `lib/collection-scope.mjs`, `lib/collection-runner.mjs`, and `lib/collection-grid.mjs`; consolidate duplicated UI/popover/diff/job helpers in `lib/schedule-ui.mjs`; migrate all 4 stylesheets to a unified semantic token layer in `styles/tokens.css` (deleting ~240 lines of brittle `html[data-theme="light"]` overrides); and split `tests/core-regression.test.cjs` + `tests/design-browser.cjs` into isolated parallelizable modules backed by `tests/helpers/{chrome-mock,browser-harness}.cjs`.

**Tech Stack:** Vanilla HTML5, CSS3 custom properties, native ES modules (`*.mjs`/`*.js`), MV3 WebExtensions API, Node.js `node:test` + `zlib`, Playwright + Chromium.

**Spec:** Derived from full read-only JS/ESM, CSS, Test Suite, and Repo Hygiene audits of `dev` (`6e9d336`) in response to user request `/writing-plans check to see if we can rewrite, improve something?`.

## Global Constraints

- Zero bundler, zero runtime dependencies (optional root `package.json` has scripts only — zero `dependencies` / `devDependencies`), Chrome/Edge 105+ and Firefox 140+ MV3 parity.
- Strict MV3 CSP (`default-src 'none'; script-src 'self'`; zero `innerHTML`, zero inline `<script>`, zero `on*=`, zero inline `style=` in `options.html`, zero external URLs).
- Self-contained injectable functions in `lib/scrapers.mjs` (`scrapeWeeklyCalendar`, `scrapeExamSchedule`, `scrapePortalOptions`, `useTimetableControl`, `useExamTabControl`, `useExamTermControl`, `fillAndSubmitPortalLogin`, `detectPortalLoginError`) MUST remain self-contained (zero outer helper imports).
- 100% EN/VI locale symmetry & `{placeholder}` parity (`tests/ui-locale.test.cjs`).
- WCAG AA contrast (`>= 4.5:1` body text, `>= 3:1` controls) in BOTH Dark and Light themes, `>= 11px` font floor, zero horizontal overflow from `320px` to `1100px`.
- Never touch untracked `.dockerignore`, `eink/`, or `firmware/`.

## Review Focus

1. **Alarm countdown preservation & symmetric concurrency locking:** Editing unrelated settings (theme, subject color) must NOT reset `tdtu-freshness-check` or `tdtu-auto-recheck` alarm timers (`ext.alarms.get()` check), and `sync:start`/`sync:preview`/`sync:purge`/`sync:purgePreview` must reject cleanly when `isRecheckInFlight()` is true (no concurrent `SETTINGS` or badge races). → Pinned in Task 1.
2. **Terminal sync persistence & notification click cleanup:** MV3 service worker suspension after `runSyncJob()` finishes must not drop final `syncStatus`/`syncJob` writes (await terminal `storage.local.set`), and clicking a background change notification must clear BOTH `scheduleAlert` AND `'!'` badge even when `"notifications"` permission was granted mid-session. → Pinned in Task 1.
3. **Zero Dark-in-Light CSS leaks & responsive specificity:** Every surface (`popup.html`, `collection.html`, `options.html`) in Light mode — including `.review-steps`, `.week-summary-strip`, `.badge.*`, `.grid-block`, `.vault-unlock-*`, `.portal-security-note`, `.history-kind.*`, and `.filter-composer` at `320px`–`1100px` — must pass computed `>= 4.5:1` contrast with zero unwanted white boxes on unpadded toggle rows. → Pinned in Task 3.
4. **Zero regression during test monolith split:** Every assertion from the 62 tests in `tests/core-regression.test.cjs` and 62 E2E checks in `tests/design-browser.cjs` must be preserved in `tests/unit/*.test.cjs` and `tests/e2e/*.e2e.cjs` with fresh isolated mocks per file (zero cross-test state leaks) and cross-platform `resolveChromiumPath()`. → Pinned in Tasks 4 & 5.
5. **CI & local ZIP filename parity:** `node build.js all --zip` and `.github/workflows/build-release.yml` must emit the exact same archive naming (`tdtu-schedule-exporter-v<version>-<browser>.zip`) and pass `npm test` + `zip -T`. → Pinned in Task 6.

---

## File Structure

| File | Responsibility |
|---|---|
| `lib/sync-runner.mjs` (new) | Extracted from `background.js`: `preparePayloadUnits`, `previewSync`, `scanSyncedEvents`, `executePurgeSyncedEvents`, `runSyncJob`, `recordSyncHistory`, awaited terminal `setSync`/`writeSyncJob`. |
| `lib/collection-scope.mjs` (new) | Extracted from `collection.js`: semester/start-week/weeks-count `#scopeControls` controller, `#termSelect` reset of `#startWeekSelect`, snapshot hydration. |
| `lib/collection-runner.mjs` (new) | Extracted from `collection.js`: collection run lifecycle (`collect()`, `switchMode()`, progress bar, survey handoff, tab cleanup, smart badge/alert clearing). |
| `lib/collection-grid.mjs` (new) | Extracted from `lib/collection-views.mjs`: `renderWeekGrid`, `renderGridBlock`, `createGridInspectPopover` (using shared `attachFloatingPopover`). |
| `lib/schedule-ui.mjs` | Add shared `attachFloatingPopover()`, unified `formatScheduleDiffDetails()` (all 6 change classes), shared `recoverExpiredSyncJob()`, and shared `newJobId()`. |
| `styles/{tokens,popup,collection,options}.css` | Unified WCAG AA semantic CSS token system; remove ~240 duplicate light overrides, dead aliases, `#filterForm` ID specificity traps, and `[style*="block"] !important`. |
| `tests/helpers/chrome-mock.cjs` (new) | Fresh isolated MV3 `chrome.*` mock factory for parallel unit test files. |
| `tests/unit/*.test.cjs` (7 new files) | Parallelizable replacement for 3,861-line `tests/core-regression.test.cjs`. |
| `tests/helpers/browser-harness.cjs` (new) | Cross-platform `resolveChromiumPath()`, static server route, parameterized Chrome init-script mock, `noOverflow()`, and `assertContrast()`. |
| `tests/e2e/*.e2e.cjs` (4 new files) + `tests/run-e2e.cjs` | Isolated E2E replacement for 1,717-line `tests/design-browser.cjs`. |
| `package.json` (new), `.gitignore`, `.github/workflows/build-release.yml`, `build.js` | Zero-dep npm scripts, `/.superpowers/` ignore rule, unified CI + `build.js --zip` packaging. |

---

### Task 1: Extract `lib/sync-runner.mjs` & Harden Background, Recheck, Collector, Templates & Auth

**Files:**
- Create: `lib/sync-runner.mjs`
- Modify: `background.js` (735 → ~330 lines; re-export `{ runSyncJob, previewSync, scanSyncedEvents, executePurgeSyncedEvents, recordSyncHistory }` for backward compatibility)
- Modify: `lib/bg-recheck.mjs` (export `isRecheckInFlight()`, check `ext.alarms.get()` before recreating, clear stale `changes` alert when `total === 0`, capture `completedAt = Date.now()`, clear `'!'` badge + focus window on notification click)
- Modify: `lib/collector.mjs` (add AJAX DOM-change escape hatch in `collectAllExamTabs`, retry `inspectTab === null` during probe deadline, bound `isPortalRootUrl` post-login stall)
- Modify: `lib/templates.mjs` (safe Unicode code-point truncation via `Array.from(str).slice(0, maxLen).join('')`)
- Modify: `lib/google-auth.mjs` (single `usedCache` read in `withAuthRetry`; reject missing/empty `accessRole` in `testCalendarConnection`)
- Modify: `lib/sync-engine.mjs` (delete dead `executeExamSync`)
- Modify: `tests/ui-locale.test.cjs` (register `lib/sync-runner.mjs`)
- Test: `tests/core-regression.test.cjs`

**Interfaces:**
- Produces in `lib/sync-runner.mjs`:
  - `nextId(prefix) -> string` (uses `crypto.randomUUID()`)
  - `recordSyncHistory(entry) -> Promise<Array>`
  - `previewSync(payload) -> Promise<{ counts, breakdown, itemDiffs }>`
  - `scanSyncedEvents({ scope, kind, signal }) -> Promise<{ total, classes, exams, perCalendar }>`
  - `executePurgeSyncedEvents({ scope, kind, signal }) -> Promise<{ deleted, ... }>`
  - `runSyncJob(jobId, payload, signal) -> Promise<object>` (awaits terminal `setSync` and `writeSyncJob` before returning)
- Produces in `lib/bg-recheck.mjs`:
  - `isRecheckInFlight() -> boolean`

- [ ] **Step 1: Write failing unit tests in `tests/core-regression.test.cjs`**

Add tests asserting:
1. `syncFreshnessAlarm()` and `syncAutoRecheckAlarm()` do NOT call `ext.alarms.create()` when `ext.alarms.get(name)` already exists with the same `periodInMinutes`; they DO recreate when `periodInMinutes` changes.
2. `sync:start`, `sync:preview`, `sync:purge`, and `sync:purgePreview` return busy/error when `isRecheckInFlight()` is true.
3. `runSilentRecheck` clears a prior `scheduleAlert` (`kind: 'changes'`) when a subsequent clean run detects `0` changes, and `bindNotificationClickHandler` clears `'!'` badge even when called with `onClearAlert = null`.
4. `collectAllExamTabs({ termId: '137' })` resolves cleanly on AJAX/UpdatePanel update even if `pendingTerm` remains `'137'` once `exams` signature changes.
5. `renderTemplate('{name}', { name: 'A😀B' }, { maxLen: 2 })` returns `'A😀'` (no broken UTF-16 surrogate half) and `testCalendarConnection()` rejects missing/empty `accessRole`.
6. `runSyncJob` awaits terminal `storage.local.set` (slow mock `set` completes before `runSyncJob` resolves).

- [ ] **Step 2: Run unit tests to verify failure**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL on the 6 new assertions (`isRecheckInFlight` missing, `alarms.create` called redundantly, surrogate split, missing `accessRole` accepted).

- [ ] **Step 3: Extract `lib/sync-runner.mjs` and apply all Task 1 fixes**

Move sync/purge orchestration + `recordSyncHistory` + awaited terminal `setSync`/`writeSyncJob` into `lib/sync-runner.mjs` and re-export from `background.js`. Wire `isRecheckInFlight()` into all 4 sync/purge message handlers in `background.js` (also allow `options.html` to cancel `sync:purge` via `sync:cancel`). Add `ext.alarms.get()` guard in both alarm sync helpers, window focus + badge clear in `lib/bg-recheck.mjs`, AJAX escape hatch & probe retry in `lib/collector.mjs`, code-point slice in `lib/templates.mjs`, strict `accessRole` check + single `usedCache` tracking in `lib/google-auth.mjs`, and remove dead `executeExamSync` from `lib/sync-engine.mjs`. Register `lib/sync-runner.mjs` in `tests/ui-locale.test.cjs`.

- [ ] **Step 4: Run build & unit/locale suite to verify GREEN**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: PASS (all existing + 6 new tests green).

- [ ] **Step 5: Commit**

```powershell
git add lib/sync-runner.mjs background.js lib/bg-recheck.mjs lib/collector.mjs lib/templates.mjs lib/google-auth.mjs lib/sync-engine.mjs tests/core-regression.test.cjs tests/ui-locale.test.cjs
git commit -m "refactor(background): extract sync-runner and fix alarm, mutex, postback, and template edge cases"
```

---

### Task 2: Decompose `collection.js` & `lib/collection-views.mjs`, Deduplicate UI Helpers & Fix UI/Popup/Options Bugs

**Files:**
- Create: `lib/collection-scope.mjs`
- Create: `lib/collection-runner.mjs`
- Create: `lib/collection-grid.mjs`
- Modify: `lib/schedule-ui.mjs` (add `attachFloatingPopover`, unified `formatScheduleDiffDetails`, `recoverExpiredSyncJob`, `newJobId`)
- Modify: `lib/color-popover.mjs` (use `attachFloatingPopover` with bottom viewport clamp)
- Modify: `lib/collection-views.mjs` (875 → ~480 lines; import `renderWeekGrid` from `lib/collection-grid.mjs`, drop `./timetable-png.mjs` import)
- Modify: `lib/collection-sync.mjs`, `lib/popup-sync.mjs` (use shared `recoverExpiredSyncJob`, `newJobId`; add async double-click guard in `popup-sync.mjs`)
- Modify: `lib/bg-recheck.mjs` (import pure, DOM-free `formatScheduleDiffDetails` from `lib/analytics.mjs` and pass `tr`)
- Modify: `collection.js` (947 → ~400 lines; group DOM refs into `els`, wire `collection-scope` + `collection-runner`, live theme updates even while syncing, sync `scopeWeeksInput`, safe `syncBtn` focus, `g`/`G` shortcut fix, preserve `exam-tomorrow` badge)
- Modify: `popup.js` (guard `syncGoogleBtn.disabled` with `syncCtrl.isRunning()`, clear `'•'` badge in `clearStaleAlertIfFresh`, null-guard `weekRange(scheduleData)`, replace hardcoded string with `tr()`)
- Modify: `options.js`, `lib/options-portal.mjs`, `lib/options-calendar.mjs` (fix `Boolean(s.autoRecheckNotify)`, distinct `busy` recheck toast, reset `connectionVerified` on picker/create, preserve `connectionVerified` on unrelated `settings` update, call `applyRawSettings(defaults)` on Reset)
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs` (add `settings.recheckBusyToast` and `popup.switchWeeklyHint`)
- Modify: `tests/ui-locale.test.cjs` (register `lib/collection-scope.mjs`, `lib/collection-runner.mjs`, `lib/collection-grid.mjs`)
- Test: `tests/core-regression.test.cjs`, `tests/design-browser.cjs`

**Interfaces:**
- Produces in `lib/analytics.mjs`:
  - `formatScheduleDiffDetails(diff, trFn) -> string` (formats `roomChanges`, `periodChanges`, `newlyAbsent`, `newlyMakeup`, `added`, `removed`)
- Produces in `lib/schedule-ui.mjs`:
  - `attachFloatingPopover({ popover, onClose }) -> { position(anchor), arm(), disarm(), destroy() }`
  - `recoverExpiredSyncJob(syncJob) -> boolean`
  - `newJobId(prefix) -> string`
- Produces in `lib/collection-scope.mjs`:
  - `createCollectionScopeController({ els, getMode, getSettings, isBusy }) -> { render(), applyPortalOptions(mode, opts), getRequestScope(mode), getSnapshot(), hydrateSnapshot(snap), syncWeeksFromSettings() }`
- Produces in `lib/collection-runner.mjs`:
  - `createCollectionRunner(deps) -> { collect(), switchMode(nextMode), cancel(), isCollecting(), hasError(), getStep(), getSurveyTabId() }`
- Produces in `lib/collection-grid.mjs`:
  - `renderWeekGrid(week, ctx) -> HTMLElement`
  - `createGridInspectPopover(els, callbacks) -> { open(cls, trigger, extras), close(restoreFocus), destroy() }`

- [ ] **Step 1: Write failing unit & E2E tests**

In `tests/core-regression.test.cjs`:
1. `formatScheduleDiffDetails` formats `periodChanges`, `added`, and `removed` (not just rooms/absent/makeup).
2. `attachFloatingPopover` clamps popover within bottom viewport (`top + height <= vh - 10`).
In `tests/design-browser.cjs`:
3. Changing `#termSelect` immediately resets `#startWeekSelect.value` to `''`.
4. Clicking `#calendarPicker` or `#createCalendarBtn` after `#testCalendarConnBtn` resets `#wizardStep4.is-done` to `false`.
5. `options.html` `#autoRecheckNotify` renders unchecked when `autoRecheckNotify` is omitted in stored settings, and `recheck:now` returning `{ status: 'skipped', reason: 'busy' }` shows the busy toast.
6. In `collection.html`, `Shift+G` toggles Grid view cleanly and live `uiTheme` change applies immediately.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL (`formatScheduleDiffDetails` missing from `lib/analytics.mjs` / `attachFloatingPopover` missing).

- [ ] **Step 3: Extract modules & apply all Task 2 fixes**

Create `lib/collection-scope.mjs`, `lib/collection-runner.mjs`, and `lib/collection-grid.mjs`; add `formatScheduleDiffDetails` to `lib/analytics.mjs` and `attachFloatingPopover`/`recoverExpiredSyncJob`/`newJobId` to `lib/schedule-ui.mjs`; update `lib/color-popover.mjs`, `lib/collection-views.mjs`, `lib/collection-sync.mjs`, `lib/popup-sync.mjs`, `lib/bg-recheck.mjs`, `collection.js`, `popup.js`, `options.js`, `lib/options-portal.mjs`, `lib/options-calendar.mjs`, locales, and `tests/ui-locale.test.cjs`.

- [ ] **Step 4: Run full verification**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS (0 page errors, 0 overflow).

- [ ] **Step 5: Commit**

```powershell
git add lib/collection-scope.mjs lib/collection-runner.mjs lib/collection-grid.mjs lib/analytics.mjs lib/schedule-ui.mjs lib/color-popover.mjs lib/collection-views.mjs lib/collection-sync.mjs lib/popup-sync.mjs lib/bg-recheck.mjs collection.js popup.js options.js lib/options-portal.mjs lib/options-calendar.mjs lib/locales/en.mjs lib/locales/vi.mjs tests/ui-locale.test.cjs tests/core-regression.test.cjs tests/design-browser.cjs
git commit -m "refactor(ui): decompose collection workspace, deduplicate popovers/diffs, and fix UI state races"
```

---

### Task 3: Unified Semantic CSS Token System & Full Light-Mode Coverage

**Files:**
- Modify: `styles/tokens.css`
- Modify: `styles/popup.css`
- Modify: `styles/collection.css`
- Modify: `styles/options.css`
- Modify: `lib/schedule-ui.mjs` (`renderScheduleConflicts` toggles `warn.hidden` instead of `warn.style.display`)
- Modify: `popup.html`, `collection.html` (replace `style="display:none"` on `#overlapWarn` with `hidden`, enabling zero inline `style=` across ALL 3 HTML pages!)
- Modify: `build.js` (also enforce zero `style=` attributes? Keep checking `<script>` and `on*=` or tighten cleanly — check `tests/ui-locale.test.cjs`!)
- Test: `tests/design-browser.cjs`

**Interfaces:**
- Produces CSS custom properties in `styles/tokens.css` (`:root` dark defaults + `html[data-theme="light"]` overrides):
  - `--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--bg-subtle`, `--bg-input`, `--border-subtle`, `--border-strong`, `--ink`, `--ink-muted`, `--accent`, `--accent-hover`, `--accent-ink`, `--accent-soft-bg`, `--accent-soft-ink`, `--focus-ring`, `--danger-bg`, `--danger-border`, `--danger-ink`, `--ok-bg`, `--ok-border`, `--ok-ink`, `--warn-bg`, `--warn-border`, `--warn-ink`, `--shadow-popover`, `--backdrop`
  - Removes unused `--dim`, `--success`, `--error` aliases.

- [ ] **Step 1: Expand failing WCAG AA Light-mode contrast & mobile layout checks in `tests/design-browser.cjs`**

Add computed-contrast (`>= 4.5:1`) and layout checks in Light mode for the newly identified coverage gaps:
- `options.html` (`1100px` and `320px`): `.portal-security-note`, `.filter-setting-copy label`, `.history-kind`, `.history-status`, `.filter-toggle` background is transparent (not white box), and at `320px` `.filter-composer .btn` spans full width (`width >= 200px`, proving `#filterForm` ID specificity bug is gone).
- `popup.html` (`320px` Light): `.section-label`, `.day-view-tools>span`, `.week-day-name`, `.class-card .class-name`, `.badge.room`, `.destination-description`.
- `collection.html` (`1100px` & `320px` Light): `.review-step-label`, `.week-summary-chip`, `.badge.room`, `.badge.note`, `.scope-row` wraps cleanly with zero overflow.

- [ ] **Step 2: Run E2E test to verify failure**

Run: `node tests/design-browser.cjs`
Expected: FAIL on dark-in-light contrast gaps and `.filter-composer .btn` mobile width.

- [ ] **Step 3: Implement semantic token layer across `styles/{tokens,popup,collection,options}.css`**

1. Define the verified WCAG AA `:root` (dark) and `html[data-theme="light"]` token palettes in `styles/tokens.css`.
2. Migrate rules in `styles/popup.css`, `styles/collection.css`, and `styles/options.css` to `var(--...)` tokens, deleting redundant `html[data-theme="light"]` selector blocks (~240 lines) and keeping only intentional decorative/gradient overrides.
3. Replace `#filterForm` selectors with `.filter-composer` in `styles/options.css`, remove white box background from `.filter-toggle`/`.filter-setting` in light mode, add `flex-wrap: wrap` to `.scope-row`, and switch `#overlapWarn` from `style="display:none"` / `[style*="block"]` to native `hidden` attribute (`popup.html`, `lib/schedule-ui.mjs`, `styles/collection.css`).

- [ ] **Step 4: Run full verification**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS (all Light & Dark WCAG AA contrast checks `>= 4.5:1`, 0 page errors, 0 overflow at `320px`/`1100px`).

- [ ] **Step 5: Commit**

```powershell
git add styles/tokens.css styles/popup.css styles/collection.css styles/options.css lib/schedule-ui.mjs popup.html collection.html tests/design-browser.cjs
git commit -m "refactor(css): unify WCAG AA semantic tokens across dark and light themes"
```

---

### Task 4: Split `tests/core-regression.test.cjs` into Parallel Unit Test Modules

**Files:**
- Create: `tests/helpers/chrome-mock.cjs`
- Create: `tests/unit/settings-dates.test.cjs`
- Create: `tests/unit/export-scrapers.test.cjs`
- Create: `tests/unit/sync-engine.test.cjs`
- Create: `tests/unit/analytics-cache.test.cjs`
- Create: `tests/unit/portal-vault.test.cjs`
- Create: `tests/unit/collector-recheck.test.cjs`
- Create: `tests/unit/ui-modules-build.test.cjs`
- Delete: `tests/core-regression.test.cjs` (only after verifying exact test count parity!)

**Interfaces:**
- Produces in `tests/helpers/chrome-mock.cjs`:
  - `installChromeMock() -> { mockChrome, getListeners(), getAlarmCalls(), getBadgeText(), setBadgeText(t), reset() }` (each unit test file gets its own process and fresh isolated mock state).

- [ ] **Step 1: Record exact baseline test count before splitting**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Record total count `N` (baseline `>= 75` tests after Task 1–2 additions).

- [ ] **Step 2: Create `tests/helpers/chrome-mock.cjs` and migrate all tests into the 7 `tests/unit/*.test.cjs` files**

Keep every single test title and assertion verbatim; each file calls `installChromeMock()` before dynamic `import(...)` of only the modules it tests.

- [ ] **Step 3: Run the split unit suite and confirm exact count parity & speedup**

Run: `node --test "tests/unit/*.test.cjs" tests/ui-locale.test.cjs`
Expected: Total passed count equals exact baseline `N` (`fail 0`, faster parallel wall-clock time).

- [ ] **Step 4: Remove superseded `tests/core-regression.test.cjs`, re-verify, and commit**

```powershell
Remove-Item tests/core-regression.test.cjs
node --test "tests/unit/*.test.cjs" tests/ui-locale.test.cjs
git add tests/helpers/chrome-mock.cjs tests/unit tests/core-regression.test.cjs
git commit -m "refactor(tests): split core-regression monolith into 7 parallel unit test suites"
```

---

### Task 5: Split `tests/design-browser.cjs` into Isolated E2E Suites + Cross-Platform Chromium Resolver

**Files:**
- Create: `tests/helpers/browser-harness.cjs`
- Create: `tests/e2e/popup.e2e.cjs`
- Create: `tests/e2e/options.e2e.cjs`
- Create: `tests/e2e/collection.e2e.cjs`
- Create: `tests/e2e/theme-contrast.e2e.cjs`
- Create: `tests/run-e2e.cjs`
- Modify: `tests/schedule-parser-browser.cjs` (use `resolveChromiumPath()` from `tests/helpers/browser-harness.cjs` — no more hardcoded `/usr/lib/chromium/chromium`!)
- Delete: `tests/design-browser.cjs` (only after verifying 100% check parity!)

**Interfaces:**
- Produces in `tests/helpers/browser-harness.cjs`:
  - `resolveChromiumPath() -> string | undefined` (env `CHROMIUM_PATH` -> Windows/macOS/Linux Chrome/Edge/Chromium auto-detect)
  - `createExtensionPage(browser, { mode = 'default', viewport = { width: 1100, height: 820 } }) -> Promise<{ page, errors, noOverflow, assertContrast }>`
- Produces in `tests/run-e2e.cjs`:
  - Runs `tests/schedule-parser-browser.cjs` + all 4 `tests/e2e/*.e2e.cjs` suites (each with a fresh Chromium context — zero cross-suite `localStorage`/`sessionStorage` leaks) and exits non-zero on any failure.

- [ ] **Step 1: Create `tests/helpers/browser-harness.cjs` and update `tests/schedule-parser-browser.cjs`**

Verify `node tests/schedule-parser-browser.cjs` passes WITHOUT setting `$env:CHROMIUM_PATH` manually!

- [ ] **Step 2: Split all E2E sections into `tests/e2e/{popup,options,collection,theme-contrast}.e2e.cjs` and add `tests/run-e2e.cjs`**

Ensure every single check from `tests/design-browser.cjs` (`>= 62` checks) is migrated with isolated browser context per file.

- [ ] **Step 3: Run `node tests/run-e2e.cjs`, delete superseded `tests/design-browser.cjs`, re-verify, and commit**

Run: `node tests/run-e2e.cjs`
Expected: PASS across parser + all 4 E2E suites (0 page errors, 0 overflow, all contrast checks green).

```powershell
Remove-Item tests/design-browser.cjs
node tests/run-e2e.cjs
git add tests/helpers/browser-harness.cjs tests/e2e tests/run-e2e.cjs tests/schedule-parser-browser.cjs tests/design-browser.cjs
git commit -m "refactor(e2e): split browser E2E monolith into 4 isolated suites with cross-platform Chromium detection"
```

---

### Task 6: Zero-Dep `package.json`, CI & ZIP Naming Alignment, Repo Hygiene & Docs Sync

**Files:**
- Create: `package.json` (zero `dependencies`/`devDependencies`; scripts: `build`, `build:zip`, `test`, `test:e2e`, `previews`)
- Modify: `.gitignore` (add `/.superpowers/`)
- Modify: `build.js` (align ZIP output name to `dist/tdtu-schedule-exporter-v${manifest.version}-${name}.zip` matching `.github/workflows/build-release.yml` convention)
- Modify: `.github/workflows/build-release.yml` (run `npm test` and `node build.js all --zip` + `cp dist/*.zip packages/` + `zip -T`)
- Modify: `tests/unit/ui-modules-build.test.cjs` (verify aligned ZIP filename `tdtu-schedule-exporter-v2.1.0-{chrome,firefox}.zip`)
- Modify: `docs/ARCHITECTURE.md` (update module tree, dependency layers, and test/build commands to reflect `lib/sync-runner.mjs`, `lib/collection-{scope,runner,grid}.mjs`, `tests/unit/*.test.cjs`, `tests/run-e2e.cjs`, and `npm test` / `npm run build:zip`)

- [ ] **Step 1: Add `package.json`, update `.gitignore`, align `build.js` + `.github/workflows/build-release.yml` + `tests/unit/ui-modules-build.test.cjs` + `docs/ARCHITECTURE.md`**

Ensure `package.json` has zero runtime/dev dependency entries (keeps zero-dep promise intact) and `"version": "2.1.0"` matching `manifest.json`.

- [ ] **Step 2: Run full verification via npm scripts**

Run:
```powershell
npm run build:zip
npm test
npm run test:e2e
```
Expected:
- `npm run build:zip`: emits `dist/chrome`, `dist/firefox`, `dist/tdtu-schedule-exporter-v2.1.0-chrome.zip`, `dist/tdtu-schedule-exporter-v2.1.0-firefox.zip`
- `npm test`: 100% unit + locale tests PASS in parallel
- `npm run test:e2e`: parser + all 4 isolated E2E suites PASS (0 page errors, 0 overflow, WCAG AA contrast green)

- [ ] **Step 3: Commit**

```powershell
git add package.json .gitignore build.js .github/workflows/build-release.yml tests/unit/ui-modules-build.test.cjs docs/ARCHITECTURE.md
git commit -m "chore(dx): add zero-dep package.json scripts, align CI zip packaging, and sync architecture docs"
```
