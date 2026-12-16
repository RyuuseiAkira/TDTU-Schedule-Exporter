# Modern Web Platform Modernization (`v2.1.7` / Chrome 123+ Baseline) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modernize TDTU Schedule Exporter onto Chrome/Edge 123+ and Firefox 140+ native web platform APIs (`light-dark()`, `@layer`, `@container`, Popover API, native `<progress>` & `<dialog>`, `AbortSignal.any`/`timeout`, `Map.groupBy`, `IntersectionObserver`, strict OAuth URL checks, and WCAG/Forced-Colors fixes) while deleting legacy shims and boilerplate.

**Architecture:** Raise `manifest.json`'s `minimum_chrome_version` from `"105"` to `"123"` (matching ~2024 Baseline alongside Firefox `140.0+`) so zero-dependency native features replace custom overlay, theme-token, callback-compat, and array/abort boilerplate cleanly without polyfills. Apply lightweight feature detection (`closedby`, `::details-content`, `scheduler.yield`) for post-Chrome-123 progressive enhancements and keep the 20-line JS popover positioning helper for Firefox until CSS Anchor Positioning ships.

**Tech Stack:** Vanilla ES modules (`*.mjs`/`*.js`), MV3 (`Chrome/Edge >= 123`, `Firefox >= 140.0`, `Firefox Android >= 142.0`), zero bundler, zero runtime npm dependencies, Node 24+ `node:test`, Playwright Chromium E2E & unpacked extension stress harness.

**Spec:** [modern_web_audit.md](file:///C:/Users/akira/.gemini/antigravity/brain/52eb0d9e-4335-471b-b3f0-2f282a67dcc4/modern_web_audit.md) (based on **Modern Web Guidance** `legacy-scan` + HTML/CSS + JS/platform catalog audits on `v2.1.6` @ `7aa614a`).

## Global Constraints

- **Browser Support Floor:** Chrome/Edge `>= 123` (`manifest.json:minimum_chrome_version = "123"`), Firefox `>= 140.0` (`build.js`), Firefox Android `>= 142.0`. Zero runtime npm dependencies, zero bundler, zero external CDN polyfills.
- **Strict MV3 CSP:** `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://www.googleapis.com; object-src 'none'; base-uri 'none'; form-action 'none'`. Zero `innerHTML`, `outerHTML`, `eval`, inline `<script>`, or `on*=` attributes (verified by `build.js`).
- **Locale Symmetry:** 100% key and `{placeholder}` parity between `lib/locales/en.mjs` and `lib/locales/vi.mjs`, and English HTML defaults must match `en.mjs` (`tests/ui-locale.test.cjs`).
- **Accessibility & Contrast:** WCAG AA text (`>= 4.5:1`) and non-text UI (`>= 3.0:1`) contrast in Dark and Light modes, `>= 24×24px` interactive targets (WCAG 2.5.8), Windows Forced Colors legibility, and `prefers-reduced-motion` support.
- **Version Policy (`AGENTS.md`):** Bump patch version ONCE (`2.1.6` → `2.1.7`) in Task 5 across `manifest.json`, `package.json`, `popup.html`, `collection.html`, `README.md`, `README.vn.md`, `PRODUCT.md`, `DESIGN.md`, and `docs/ARCHITECTURE.md`.
- **Untracked Paths:** Never stage, edit, or delete `.codex-attachments/`, `docs/eink-design/`, `firmware/`, or `eink/`.

## Review Focus

1. **OAuth redirect prefix spoofing (`lib/google-auth.mjs`):** A malicious redirect URL like `https://ext-id.chromiumapp.org.evil.example/#access_token=...` passes `.startsWith('https://ext-id.chromiumapp.org')` when trailing slash is omitted; `getToken()` must reject any URL whose parsed `origin` or `pathname` differs from `getRedirectURL()`. (Pinned in Task 1 Step 1.)
2. **Drag-to-backdrop accidental modal dismiss (`lib/schedule-ui.mjs`, `lib/vault-unlock-dialog.mjs`):** Selecting text inside `#vaultUnlockPin` or `#exportDialog` and releasing the pointer on the backdrop triggers `click` on the `<dialog>` element; on fallback browsers (`!('closedBy' in HTMLDialogElement.prototype)`), `pointerdown` inside the dialog rect followed by `pointerup` outside must NOT close the dialog. (Pinned in Task 2 Step 1.)
3. **Mutually exclusive top-layer popovers & scroll/Escape focus return (`lib/schedule-ui.mjs`, `lib/color-popover.mjs`, `lib/collection-grid.mjs`):** Opening `#colorPopover` from inside `#gridInspectPopover` via `popover="auto"` must close `#gridInspectPopover` without losing the swatch focus or leaving stale listeners, and pressing `Escape` must return focus to the originating trigger. (Pinned in Task 2 Step 1 & Step 6.)
4. **Destructive confirm dialog Cancel-by-default & Escape safety (`lib/schedule-ui.mjs`, `options.js`):** Pressing `Enter` or `Escape` immediately after clicking Reset, Purge, or Delete Portal Login must resolve `false` (because `autofocus` lands on Cancel) and leave stored settings/vault untouched. (Pinned in Task 2 Step 1 & Step 6.)
5. **Dark/Light `light-dark()` contrast & `content-visibility: auto` overflow/scroll-anchor regression (`styles/tokens.css`, `styles/collection.css`, `styles/options.css`):** Replacing 31 duplicated dark/light tokens with `light-dark()` and applying `content-visibility: auto` + `@container` must preserve `>= 4.5:1` text and `>= 7.0:1` dark-mode danger-icon/dot contrast with 0 horizontal overflow at `320px` and `1100px`. (Pinned in Task 4 Step 5.)

---

## File Structure

- **Task 1 (Core Floor & JS Platform):** `manifest.json`, `AGENTS.md`, `build.js`, `background.js`, `lib/bg-recheck.mjs`, `lib/google-auth.mjs`, `lib/sync-engine.mjs`, `lib/schedule-cache.mjs`, `lib/settings.mjs`, `lib/shared.mjs`, `lib/analytics.mjs`, `lib/i18n.mjs`, `lib/scrapers.mjs`, `lib/portal-vault.mjs`, `lib/options-filters.mjs`, `lib/timetable-png.mjs`, `lib/schedule-ui.mjs` (only `bindSystemThemeListener` & `groupClassesByDate`), `tests/unit/{sync-engine,collector-recheck,export-scrapers,settings-dates}.test.cjs`.
- **Task 2 (Dialogs, Confirm Modal & Native Popover API):** `popup.html`, `collection.html`, `options.html`, `options.js`, `popup.js`, `collection.js`, `lib/schedule-ui.mjs`, `lib/vault-unlock-dialog.mjs`, `lib/color-popover.mjs`, `lib/collection-grid.mjs`, `lib/options-calendar.mjs` (confirm only), `lib/options-portal.mjs` (confirm only), `lib/locales/{en,vi}.mjs`, `styles/{tokens,collection,options}.css` (minimal popover/confirm rules), `tests/unit/{ui-modules-build,portal-vault}.test.cjs`, `tests/e2e/{popup,collection,options}.e2e.cjs`.
- **Task 3 (Semantic HTML, `<progress>`, `IntersectionObserver`, Copy-Button & Yield):** `popup.html`, `collection.html`, `collection.js`, `options.html`, `options.js`, `lib/options-calendar.mjs`, `lib/options-subjects.mjs`, `lib/locales/{en,vi}.mjs` (if skip-link label added), `styles/{collection,options}.css` (`<progress>` & skip link), `tests/e2e/{collection,options}.e2e.cjs`.
- **Task 4 (Modern CSS Architecture & A11y):** `styles/tokens.css`, `styles/popup.css`, `styles/collection.css`, `styles/options.css`, `tests/e2e/theme-contrast.e2e.cjs`.
- **Task 5 (v2.1.7 Release Bump, Docs & Final Verification):** `manifest.json`, `package.json`, `popup.html`, `collection.html`, `README.md`, `README.vn.md`, `PRODUCT.md`, `DESIGN.md`, `docs/ARCHITECTURE.md`.

---

### Task 1: Chrome 123+ Floor, OAuth URL Hardening & Core JS Platform Modernization

**Files:**
- Modify: `manifest.json:54`, `AGENTS.md`, `build.js:42`
- Modify: `lib/google-auth.mjs:66-125`, `lib/bg-recheck.mjs:130-235,315-325`, `background.js:12-15,90-105`
- Modify: `lib/sync-engine.mjs:200-220,484-575`, `lib/schedule-cache.mjs:85-100`, `lib/settings.mjs:16,265-280`, `lib/shared.mjs:165-180`, `lib/analytics.mjs:158-172,218-232`, `lib/i18n.mjs:35-50`, `lib/options-filters.mjs:98-110,155-166,220-232`, `lib/portal-vault.mjs:515-530`, `lib/scrapers.mjs:8-225`, `lib/timetable-png.mjs:255-378,660-678`, `lib/schedule-ui.mjs:163-172,289-305`
- Test: `tests/unit/sync-engine.test.cjs`, `tests/unit/collector-recheck.test.cjs`, `tests/unit/export-scrapers.test.cjs`, `tests/unit/settings-dates.test.cjs`

**Interfaces:**
- Consumes: Chrome 123+ & Firefox 140+ built-ins (`AbortSignal.timeout`, `AbortSignal.any`, `Map.groupBy`, `Array.prototype.toSorted`/`toSpliced`, `Object.hasOwn`, `structuredClone`, `ctx.roundRect`, `OffscreenCanvas`, Promise-returning `chrome.alarms.get` and `chrome.identity.launchWebAuthFlow`).
- Produces:
  - `manifest.json`: `"minimum_chrome_version": "123"`.
  - `AGENTS.md`: `## Browser Support` policy section (`Chrome/Edge >= 123, Firefox >= 140.0, Firefox Android >= 142.0`; adopt Baseline <= Chrome 123 natively; allow post-123 features only with `<= 20`-line zero-dep fallback or graceful degradation).
  - `lib/bg-recheck.mjs`: removes `getAlarmCompat` export (`background.js` and `lib/bg-recheck.mjs` call `await ext.alarms.get(name)` directly).
  - `lib/google-auth.mjs`: removes `launchWebAuthFlowCompat` export (`getToken` calls `await ext.identity.launchWebAuthFlow({ url, interactive: true })` directly and validates `isMatchingRedirectUrl(res, redirect)` via `new URL()`).
  - `lib/sync-engine.mjs`: `calendarRequest` uses `AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)])` (or `AbortSignal.timeout(API_TIMEOUT_MS)` when `signal` is null) and distinguishes `err.name === 'TimeoutError'` vs `'AbortError'`.

- [ ] **Step 1: Write failing unit tests for OAuth redirect origin spoofing, `TimeoutError` handling, and Chrome 123+ manifest floor**

Add assertions in `tests/unit/sync-engine.test.cjs`:
```js
test('v9 Task 1: getToken rejects OAuth redirect prefix spoofing and manifest targets Chrome 123+', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.minimum_chrome_version, '123');
  assert.equal(typeof googleAuth.launchWebAuthFlowCompat, 'undefined');
  // Mock getRedirectURL() returning 'https://ext-id.chromiumapp.org' (no trailing slash)
  // and launchWebAuthFlow returning 'https://ext-id.chromiumapp.org.evil.example/#access_token=abc&state=...'
  // Assert getToken(true) rejects with /invalid/i (tr('sync.errInvalidAuth')).
});
```
Also update the two obsolete Chrome 105 callback tests in `tests/unit/sync-engine.test.cjs` (`:1421` `getAlarmCompat` and `:2106` `launchWebAuthFlowCompat`) to assert direct Promise `ext.alarms.get` / `ext.identity.launchWebAuthFlow` behavior + `calendarRequest` `TimeoutError` retry + `{ cause }` preservation. Add a `runSilentRecheck` `AbortSignal.timeout` test in `tests/unit/collector-recheck.test.cjs` confirming timeout aborts cleanly with `'TimeoutError'` / `'AbortError'`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test --test-name-pattern="v9 Task 1" tests/unit/sync-engine.test.cjs`
Expected: FAIL (`'105' !== '123'` and spoofed prefix URL accepted).

- [ ] **Step 3: Bump Chrome floor to `"123"`, document policy in `AGENTS.md`, and modernize `build.js` + Core JS modules**

1. `manifest.json:54`: set `"minimum_chrome_version": "123"`.
2. `AGENTS.md`: add `## Browser Support` policy (Chrome/Edge 123+, Firefox 140+, Firefox Android 142+, zero deps/polyfills, post-123 features require `<= 20`-line fallback or graceful degradation).
3. `build.js:42`: replace `JSON.parse(JSON.stringify(m))` with `structuredClone(m)`.
4. `lib/google-auth.mjs`: delete `launchWebAuthFlowCompat`; call `await ext.identity.launchWebAuthFlow({ url, interactive: true })`; replace `!res || !res.startsWith(redirect)` at `:113` with strict `new URL(res)` vs `new URL(redirect)` check (`parsed.origin !== 'null' && parsed.origin === expected.origin && parsed.pathname === expected.pathname`); preserve `{ cause: err }` on wrapped errors.
5. `lib/bg-recheck.mjs` & `background.js`: delete `getAlarmCompat` and call `await ext.alarms.get(name)` directly; replace manual `AbortController` + `setTimeout`/`clearTimeout` in `runSilentRecheck` (`lib/bg-recheck.mjs:211-320`) with `AbortSignal.timeout(Math.max(0, Number(timeoutMs) || 60000))` and treat both `err?.name === 'AbortError'` and `err?.name === 'TimeoutError'` as aborts/timeouts.
6. `lib/sync-engine.mjs`: use `AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)])` (or `AbortSignal.timeout(API_TIMEOUT_MS)` when `!signal`) in `calendarRequest` and simplify `runPool` signal forwarding; replace manual Map bucketing in `matchRescheduledEvents` (`:201-213`) with `Map.groupBy(...)`; attach `{ cause: err }` on wrapped errors (`:562`).
7. Replace remaining manual Map bucket loops with `Map.groupBy(...)` in `lib/schedule-ui.mjs:163-172` (`groupClassesByDate`), `lib/shared.mjs:169-176` (`findOverlaps`), and `lib/analytics.mjs:161-168,221-227`.
8. Replace copy-then-mutate arrays with `.toSorted()` / `.toSpliced()` in `lib/schedule-cache.mjs:90`, `lib/settings.mjs:271-275`, and `lib/options-filters.mjs:103,160,226`; replace `Object.prototype.hasOwnProperty.call(...)` with `Object.hasOwn(...)` in `lib/settings.mjs:16` and `lib/i18n.mjs:39-44`; drop deprecated `mq.addListener` fallback in `lib/schedule-ui.mjs:300-303`; attach `{ cause: err }` in `lib/portal-vault.mjs:522-524`; modernize ES5 `var`/`Array.prototype.slice.call` to `const`/`let`/`Array.from` in `lib/scrapers.mjs:8-224`.
9. `lib/timetable-png.mjs`: use native `ctx.beginPath(); ctx.roundRect(x, y, w, h, r)` when `typeof ctx.roundRect === 'function'` (deleting 14-line `roundedRectPath`), and prefer `new OffscreenCanvas(WIDTH * SCALE, HEIGHT * SCALE)` + `await canvas.convertToBlob({ type: 'image/png' })` when `typeof OffscreenCanvas === 'function'`, falling back to `document.createElement('canvas')` for Node unit-test DOM mocks.

- [ ] **Step 4: Run unit tests and build check**

Run: `npm run build; npm test`
Expected: PASS (0 failed, 0 skipped, 0 warnings).

- [ ] **Step 5: Commit Task 1**

```powershell
git add manifest.json AGENTS.md build.js background.js lib/bg-recheck.mjs lib/google-auth.mjs lib/sync-engine.mjs lib/schedule-cache.mjs lib/settings.mjs lib/shared.mjs lib/analytics.mjs lib/i18n.mjs lib/options-filters.mjs lib/portal-vault.mjs lib/scrapers.mjs lib/timetable-png.mjs lib/schedule-ui.mjs tests/unit/sync-engine.test.cjs tests/unit/collector-recheck.test.cjs tests/unit/export-scrapers.test.cjs tests/unit/settings-dates.test.cjs
git commit -m "refactor(core): target Chrome 123+, harden OAuth URL check, and modernize platform JS"
```

---

### Task 2: Native `<dialog>` Polish, Shared Confirm Modal & Native Popover API (`popover="auto"` / `"manual"`)

**Files:**
- Modify: `popup.html:93-110`, `collection.html:140-194`, `options.html:388-396`
- Modify: `lib/schedule-ui.mjs:237-270,356-469`, `lib/vault-unlock-dialog.mjs:1-120`, `lib/color-popover.mjs:1-129`, `lib/collection-grid.mjs:13-150`
- Modify: `options.js:170-210,390-432`, `popup.js`, `collection.js`, `lib/options-calendar.mjs:340-360`, `lib/options-portal.mjs:350-375`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs` (confirm button label key if not already present — check `common.cancel` / `common.confirm`)
- Modify: `styles/tokens.css:120-152`, `styles/collection.css:288-295`, `styles/options.css:278-285` (only `[popover]` inset/margin reset & `--swatch-color` & `.confirm-dialog`)
- Test: `tests/unit/ui-modules-build.test.cjs`, `tests/unit/portal-vault.test.cjs`, `tests/ui-locale.test.cjs`, `tests/e2e/popup.e2e.cjs`, `tests/e2e/collection.e2e.cjs`, `tests/e2e/options.e2e.cjs`

**Interfaces:**
- Consumes: Task 1's Chrome `123+` & Firefox `140+` guarantee (`HTMLElement.prototype.showPopover`, `hidePopover`, `toggle` event, `EventTarget.addEventListener(..., { signal })`, native `<dialog>.showModal()`).
- Produces:
  - `lib/schedule-ui.mjs`:
    - `wireExportDialog({ dialog, trigger, primaryBtn, shouldRestoreFocus })`: uses native `showModal()`, `closedby="any"` with `if (!('closedBy' in HTMLDialogElement.prototype))` `pointerdown`+`pointerup` outside-rect fallback, no manual `Tab` focus trap.
    - `createConfirmDialog({ dialog, titleEl, messageEl, confirmBtn, cancelBtn })` → `{ confirm({ title, message, confirmLabel, danger = true }) => Promise<boolean> }`: opens `<dialog id="confirmDialog">` via `showModal()`, focuses Cancel (`autofocus`), resets `dialog.returnValue = ''` on close, resolves `true` only when `dialog.returnValue === 'confirm'`.
    - `attachFloatingPopover({ popover, onClose, defaultWidth, defaultHeight, margin, gap })` → `{ open(anchor, opts), close(), position(anchor, opts), isOpen(), arm(), disarm(), destroy() }`: drives `popover.showPopover()`/`hidePopover()` when available (falling back to `popover.hidden` in mock-DOM unit tests), uses `toggle` event (`event.newState === 'closed'`) for light-dismiss/Escape/mutual-exclusion synchronization, and uses a single `AbortController` `{ signal }` for `scroll` (capture) & `resize` teardown (no manual document `click`/`Escape` listeners in browser!).
  - HTML elements:
    - `#colorPopover` (`popup.html`, `collection.html`) and `#gridInspectPopover` (`collection.html`): `<dialog id="..." class="..." popover="auto" aria-labelledby="...">` (no `hidden` attribute; styled with `inset: auto; margin: 0` when `:popover-open`).
    - `#saved` (`options.html`): `<div id="saved" class="saved" popover="manual" role="status" aria-live="polite"></div>`.
    - `#confirmDialog` (`options.html`): `<dialog id="confirmDialog" class="format-dialog confirm-dialog" closedby="any" aria-labelledby="confirmDialogTitle" aria-describedby="confirmDialogMsg">` with `<form method="dialog">` (`button[value="cancel" autofocus]` + `button#confirmDialogConfirmBtn[value="confirm"]`).
    - `#exportDialog` (`popup.html`, `collection.html`) & `#vaultUnlockDialog` (`collection.html`): `closedby="any"`, `autofocus` on `#exportICS` / `#vaultUnlockPin`, `<h2 id="vaultUnlockTitle">` replacing `<div role="heading" aria-level="2">`.

- [ ] **Step 1: Write failing unit tests for drag-safe dialog fallback, `createConfirmDialog`, and Popover API / `{ signal }` teardown**

In `tests/unit/ui-modules-build.test.cjs`:
- Test `wireExportDialog` with a drag-out (`pointerdown` inside dialog rect → `pointerup` outside rect → `click` on dialog) asserting `dialog.close()` is NOT called, whereas `pointerdown` + `pointerup` both outside rect DOES call `dialog.close()`.
- Test `createConfirmDialog` resolves `false` on `Escape`/Cancel (`returnValue = 'cancel'` or `''`) and `true` only on Confirm (`returnValue = 'confirm'`), resetting `returnValue = ''` between calls.
- Test `attachFloatingPopover` calls `showPopover()`/`hidePopover()`, triggers `onClose` on native `toggle` (`newState: 'closed'`), and cleans up `scroll`/`resize` listeners via `AbortController.abort()` on `destroy()`.
In `tests/unit/portal-vault.test.cjs`:
- Verify `createVaultUnlockDialog` cleans up all listeners via `AbortController` on close/abort and does NOT dismiss on `pointerdown` inside → `pointerup` outside.

- [ ] **Step 2: Run targeted unit tests to verify they fail**

Run: `node --test tests/unit/ui-modules-build.test.cjs tests/unit/portal-vault.test.cjs`
Expected: FAIL (`createConfirmDialog` undefined / drag-out dismisses / `showPopover` not called).

- [ ] **Step 3: Implement native `<dialog>` cleanup, `createConfirmDialog`, and native Popover API across HTML/JS/CSS**

1. `lib/schedule-ui.mjs`:
   - Add `bindLightDismissFallback(dialog, onDismiss)` guarded by `if ('closedBy' in HTMLDialogElement.prototype) return` using `pointerdown`+`pointerup` outside `getBoundingClientRect()` and `{ signal }`.
   - Update `wireExportDialog` to delete manual `Tab` focus trap, rely on `showModal()` + `autofocus` (still calling `primaryBtn?.focus()` only if no `autofocus` match or in mock tests), and use `bindLightDismissFallback`.
   - Export `createConfirmDialog(...)`.
   - Refactor `attachFloatingPopover` to support native `popover="auto"` (`showPopover()`/`hidePopover()` + `toggle` event) with single `AbortController` `{ signal }` for `scroll` + `resize` listeners (retaining `position()` for Firefox).
2. `lib/vault-unlock-dialog.mjs`: delete `FOCUSABLE_SELECTOR`, `getFocusables()`, `onKeydown` Tab-trap, and manual focus restore (`showModal()` handles it); replace 6 `removeEventListener` calls with one `AbortController` `{ signal }`; use `bindLightDismissFallback`.
3. `lib/color-popover.mjs` & `lib/collection-grid.mjs`: use `floating.open(trigger)` / `floating.close()` / `floating.isOpen()`, replace paired `addEventListener`/`removeEventListener` with one `AbortController` `{ signal }`, and set `swatch.style.setProperty('--swatch-color', info.hex)` (using `background: var(--swatch-color)` in `styles/tokens.css:149`).
4. `popup.html`, `collection.html`, `options.html`, `styles/tokens.css`, `styles/collection.css`, `styles/options.css`:
   - Convert `#colorPopover` & `#gridInspectPopover` to `<dialog popover="auto">` (remove `hidden`, add `.color-popover:popover-open` / `inset: auto; margin: 0` styling, remove `z-index: 29/30`).
   - Convert `#saved` (`options.html`) to `popover="manual"`, showing/hiding via `showPopover()`/`hidePopover()` in `options.js` `showSettingsNotice()`.
   - Add `#confirmDialog` in `options.html`, wire `createConfirmDialog` in `options.js`, and pass `confirmAction` into `options-calendar.mjs` (`:348`) & `options-portal.mjs` (`:360`) replacing all 3 `window.confirm()` calls.
   - Add `common.confirm` (EN `"Confirm"`, VI `"Xác nhận"`) to `lib/locales/{en,vi}.mjs` if needed; verify 100% key symmetry.
   - Fix `collection.html:183` `<h2 id="vaultUnlockTitle">`, add `closedby="any"` and `autofocus` on `#exportICS` / `#vaultUnlockPin`.

- [ ] **Step 4: Update E2E suites for `#confirmDialog` and native Popover API**

In `tests/e2e/options.e2e.cjs`: replace the 4 `page.once('dialog', d => d.accept())` hooks (`:225,305,341,563`) with awaiting `#confirmDialog` visible, asserting Cancel has focus (`autofocus`), testing Escape cancel once without mutating state, and clicking `#confirmDialogConfirmBtn`. Verify `tests/e2e/popup.e2e.cjs` and `tests/e2e/collection.e2e.cjs` `#colorPopover`/`#gridInspectPopover` mutual exclusion, Escape focus return, and `#exportDialog` light-dismiss.

- [ ] **Step 5: Run unit & E2E tests**

Run: `npm run build; npm test; npm run test:e2e`
Expected: PASS (0 failed, 0 page errors, 0 overflow).

- [ ] **Step 6: Commit Task 2**

```powershell
git add popup.html collection.html options.html options.js popup.js collection.js lib/schedule-ui.mjs lib/vault-unlock-dialog.mjs lib/color-popover.mjs lib/collection-grid.mjs lib/options-calendar.mjs lib/options-portal.mjs lib/locales/en.mjs lib/locales/vi.mjs styles/tokens.css styles/collection.css styles/options.css tests/unit/ui-modules-build.test.cjs tests/unit/portal-vault.test.cjs tests/e2e/popup.e2e.cjs tests/e2e/collection.e2e.cjs tests/e2e/options.e2e.cjs
git commit -m "refactor(ui): adopt native Popover API, confirm dialog, closedby, and AbortController cleanup"
```

---

### Task 3: Semantic HTML, Native `<progress>`, `IntersectionObserver` Scrollspy, Copy-Button & Main-Thread Yield

**Files:**
- Modify: `popup.html:3-9`, `collection.html:3-9,101-126`, `options.html:3-25,116-126,167-185,252-285,318-320,377-395`
- Modify: `collection.js:136-146`, `lib/collection-runner.mjs` (set `aria-current="step"` on active `.review-step`), `options.js:445-478`, `lib/options-calendar.mjs:271-285`, `lib/options-subjects.mjs:176-290`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs` (skip-link text `settings.skipToMain`: EN `"Skip to settings"`, VI `"Đi đến phần cài đặt"`)
- Modify: `styles/collection.css:132-136`, `styles/options.css` (`.skip-link` focus visibility)
- Test: `tests/ui-locale.test.cjs`, `tests/e2e/collection.e2e.cjs`, `tests/e2e/options.e2e.cjs`

**Interfaces:**
- Consumes: Task 2's `#saved` `popover="manual"` live region (`showNotice`) in `options.js` / `lib/options-calendar.mjs`.
- Produces:
  - `collection.html`: `<progress id="collectProgressBar" class="collect-progress-track" max="100" value="0" aria-labelledby="collectProgressLabel"></progress>` (no `#collectProgressFill`), `<search id="scheduleFilterBar" class="schedule-filter-bar" role="search" hidden>`.
  - `options.html`: `<meta name="color-scheme" content="dark light">`, `<a href="#settings-main" class="visually-hidden skip-link" data-i18n="settings.skipToMain">Skip to settings</a>`, `<main id="settings-main">` wrapping all 6 `<section tabindex="-1">` blocks, `<search id="subjectSearchWrap" role="search">`.
  - `lib/options-calendar.mjs`: `copyRedirectUri` deduplicates per-button reset timer via `WeakMap` and announces copy success via `showNotice(tr('settings.copied'))` (with `\u00A0` alternating suffix if repeated so `role="status"` re-announces).
  - `lib/options-subjects.mjs`: yields via `scheduler?.yield?.()` (only when row count > 24 and `'scheduler' in globalThis && 'yield' in scheduler`) without breaking synchronous renders for normal `<= 24`-subject lists.

- [ ] **Step 1: Add E2E assertions for `<progress>`, `<main>` + skip link, `<search>`, `aria-current="step"`, scrollspy `IntersectionObserver`, and copy-button status**

In `tests/e2e/collection.e2e.cjs`: assert `#collectProgressBar` tagName is `'PROGRESS'` with `aria-labelledby="collectProgressLabel"`, `#scheduleFilterBar` tagName is `'SEARCH'`, and active `#stepList .review-step.is-current` has `aria-current="step"`.
In `tests/e2e/options.e2e.cjs`: assert `main#settings-main` and `.skip-link` exist, `#subjectSearchWrap` tagName is `'SEARCH'`, scrolling to `#sec-calendar` updates `aria-current="location"` via `IntersectionObserver`, and rapid double-click on `#copyRedirect` announces copy status cleanly without premature label flicker.

- [ ] **Step 2: Run E2E tests to verify new assertions fail**

Run: `node tests/e2e/collection.e2e.cjs; node tests/e2e/options.e2e.cjs`
Expected: FAIL on `PROGRESS`, `SEARCH`, `main#settings-main`, `aria-current="step"`.

- [ ] **Step 3: Implement semantic HTML, native `<progress>`, `IntersectionObserver` scrollspy, copy-button fix, and form/step a11y**

1. Add `<meta name="color-scheme" content="dark light">` to `<head>` in `popup.html`, `collection.html`, and `options.html`.
2. `collection.html`, `collection.js:136-146`, `styles/collection.css:132-136`: swap `<div role="progressbar">` + `#collectProgressFill` for `<progress id="collectProgressBar" class="collect-progress-track" max="100" value="0" aria-labelledby="collectProgressLabel"></progress>` styled with `appearance: none; border: 0; overflow: clip` and separate `::-webkit-progress-bar`, `::-webkit-progress-value`, `::-moz-progress-bar` selectors; set `bar.value = pct` in `collection.js`.
3. `lib/collection-runner.mjs`: toggle `aria-current="step"` alongside `.is-current` on `#stepList` items.
4. `options.html` & `lib/locales/{en,vi}.mjs`: add skip link + `<main id="settings-main">` + `tabindex="-1"` on all 6 `<section>`s; use `<search role="search">` on `#subjectSearchWrap` & `#scheduleFilterBar`; add `for="animateMascot"`, `autocomplete="username"` on `#portalStudentId`, `enterkeyhint="search"`/`"done"`, `<strong>` instead of `<b>` (`options.html:318-320`), `aria-labelledby` on multi-form `<form>`s, and attach error `aria-describedby` dynamically only when error element is visible.
5. `options.js:445-478`: replace scroll-rAF `getBoundingClientRect()` loop with `IntersectionObserver` (`rootMargin: '-15% 0px -75% 0px'`, plus bottom-of-page fallback on `scrollend`/scroll when scrolled to end).
6. `lib/options-calendar.mjs:271-285`: track per-button timer in `const copyTimers = new WeakMap()`, `clearTimeout` before setting new timer, and announce success via `showNotice`.
7. `lib/options-subjects.mjs`: add optional chunked `scheduler.yield()` only when `codes.length > 24` and `typeof globalThis.scheduler?.yield === 'function'`, keeping synchronous render for standard subject counts so E2E/unit DOM reads remain deterministic.

- [ ] **Step 4: Run unit & E2E tests**

Run: `npm run build; npm test; npm run test:e2e`
Expected: PASS (0 failed, 0 page errors, 0 overflow).

- [ ] **Step 5: Commit Task 3**

```powershell
git add popup.html collection.html collection.js options.html options.js lib/collection-runner.mjs lib/options-calendar.mjs lib/options-subjects.mjs lib/locales/en.mjs lib/locales/vi.mjs styles/collection.css styles/options.css tests/e2e/collection.e2e.cjs tests/e2e/options.e2e.cjs
git commit -m "feat(a11y): adopt native progress, semantic landmarks, IntersectionObserver scrollspy, and copy-button live status"
```

---

### Task 4: Modern CSS Architecture (`light-dark()`, `@layer`, CSS Nesting, `@container`, `content-visibility`, Top-Layer Transitions & A11y)

**Files:**
- Modify: `styles/tokens.css`, `styles/popup.css`, `styles/collection.css`, `styles/options.css`
- Test: `tests/e2e/theme-contrast.e2e.cjs`, `tests/e2e/popup.e2e.cjs`, `tests/e2e/collection.e2e.cjs`, `tests/e2e/options.e2e.cjs`

**Interfaces:**
- Consumes: Task 1's Chrome `123+` & Firefox `140+` baseline (`light-dark()`, `@layer`, `@container`, CSS Nesting, unprefixed `mask-image`, `content-visibility: auto`, `:user-invalid`, `@starting-style`, `transition-behavior: allow-discrete`, `overflow: clip`) and Task 2–3's DOM structure (`<dialog popover="auto">`, `<progress>`, `main#settings-main`).
- Produces:
  - `styles/tokens.css`: `@layer reset, tokens, base, components, utilities;` declared at line 1; `:root { color-scheme: dark; ... light-dark(<light>, <dark>) ... }` and `html[data-theme="light"] { color-scheme: light; }` (no 31 duplicated light token assignments!).
  - Preserves exact computed colors for every Dark and Light token (verified by `theme-contrast.e2e.cjs`).

- [ ] **Step 1: Add contrast, target-size, forced-colors, and `content-visibility` assertions in `tests/e2e/theme-contrast.e2e.cjs`**

Add assertions checking:
- `.popup-color-btn` (on `popup.html`) and `.agenda-color-btn` (on `collection.html`) have `width >= 24` and `height >= 24` (`getBoundingClientRect()`).
- `.color-swatch` has `forcedColorAdjust === 'none'`.
- `html` does NOT have `overflow: hidden` when `#exportDialog` is open (no root scrollbar lock).
- `styles/tokens.css` computed `--bg-canvas`, `--ink`, `--danger-ink` match exact Dark & Light values under `light-dark()` with `>= 4.5:1` text and `>= 7.0:1` dark danger-dot/icon contrast.

- [ ] **Step 2: Run `theme-contrast.e2e.cjs` to verify new assertions fail**

Run: `node tests/e2e/theme-contrast.e2e.cjs`
Expected: FAIL (`18 < 24`, `forcedColorAdjust !== 'none'`, `html` `overflow === 'hidden'`).

- [ ] **Step 3: Rewrite `styles/tokens.css` with `@layer`, `light-dark()`, top-layer transitions, and a11y fixes**

1. Declare `@layer reset, tokens, base, components, utilities;` at top of `styles/tokens.css`.
2. Convert all 31 color tokens to `light-dark(<light>, <dark>)` inside `@layer tokens { :root { color-scheme: dark; ... } html[data-theme="light"] { color-scheme: light; } }` (keep exact hex values for 100% WCAG parity!).
3. Remove `html:has(.format-dialog[open]){overflow:hidden}`; add `.format-dialog:modal { overscroll-behavior: contain }` and `.format-dialog::backdrop { overflow: hidden; overscroll-behavior: contain }`.
4. Drop pre-`100dvh` duplicate `100vh` lines; add `@starting-style` + `transition-property: opacity, transform, display, overlay; transition-behavior: allow-discrete;` on `.format-dialog` and `::backdrop` inside `@media (prefers-reduced-motion: no-preference)`.
5. Move ambient `@keyframes` (`note-drift`, `mascot-blink`, `feedback-*`, `format-open`) inside `@media (prefers-reduced-motion: no-preference)` instead of blanket `* { transition: none !important }` (keep `.motion-off` / `reduce` hiding `.ambient-notes` and disabling animations cleanly — verify `theme-contrast.e2e.cjs` reduced-motion assertions stay green!).
6. Remove `scrollbar-width: thin` on `html`; add `forced-color-adjust: none` on `.color-swatch`; update `.visually-hidden` to `:where(:not(:focus-within, :active))` + `border: 0` so `.skip-link:focus-visible` reveals cleanly.

- [ ] **Step 4: Modernize `styles/popup.css`, `styles/collection.css`, and `styles/options.css`**

1. Wrap stylesheet rules inside `@layer components` / `@layer utilities` where appropriate; delete all 5 `!important` specificity hacks in `styles/options.css` (`:38,:50,:56,:57,:214`) and redundant `[hidden]{display:none}` duplicates.
2. Drop `-webkit-mask-image` duplicates (keep unprefixed `mask-image`), drop duplicate `100vh` lines, adopt native CSS nesting cleanly for repeated parent scopes, and convert `styles/popup.css` hardcoded theme hexes to semantic `light-dark()` / tokens.
3. Replace `overflow-x: hidden` on `<body>` with `overflow-x: clip` (`popup.css:2`, `collection.css:2`); replace corner-clip `overflow: hidden` with `overflow: clip`; add `overscroll-behavior: contain` on `#classList`, `.timetable-grid-wrap`, and `.grid-inspect-popover`.
4. Add `container-type: inline-size` on `.review-stage` (`collection.css`) and `#settings-main` (`options.css`), converting component-internal breakpoints (`.agenda-class`, `.review-steps`, `#subjects .row`, `.filter-composer`, `.portal-login-grid`) to `@container` rules.
5. Add `content-visibility: auto; contain-intrinsic-size: auto none auto 160px;` on `.agenda-day:nth-child(n + 3)`, `#subjects .row:nth-child(n + 6)`, `.history-item:nth-child(n + 6)`.
6. Add progressive enhancements: `details::details-content` smooth slide (inside `prefers-reduced-motion: no-preference`), `input:is(:user-invalid, [aria-invalid=true])`, `color-mix(in oklab, ...)`, unprefixed `line-clamp`, `text-wrap: balance`/`pretty`, `flex-wrap: balance`.
7. Apply a11y fixes: `content: '›' / ''` (`popup.css:40,111`), `forced-color-adjust: none` on `.dot` and subject dots, `border-inline-start` on `aria-current="location"` (`options.css:22`), focus ring on `#weeksToCollect:focus-visible` (`options.css:139`), `min-width: 24px; min-height: 24px` on `.popup-color-btn` & `.agenda-color-btn` (+ `@media (pointer: coarse)`), and remove `.mode-switch { order: 3 }` (`collection.css:322`).

- [ ] **Step 5: Run full build + unit + E2E suites**

Run: `npm run build; npm test; npm run test:e2e`
Expected: PASS (0 failed, 0 page errors, 0 overflow across 320px and 1100px in Dark & Light modes).

- [ ] **Step 6: Commit Task 4**

```powershell
git add styles/tokens.css styles/popup.css styles/collection.css styles/options.css tests/e2e/theme-contrast.e2e.cjs
git commit -m "refactor(css): adopt light-dark(), @layer, @container, nesting, content-visibility, and WCAG fixes"
```

---

### Task 5: Release Bump (`v2.1.6` → `v2.1.7`), Docs Sync & Final Verification Gate

**Files:**
- Modify: `manifest.json`, `package.json`, `popup.html`, `collection.html`, `README.md`, `README.vn.md`, `PRODUCT.md`, `DESIGN.md`, `docs/ARCHITECTURE.md`

**Interfaces:**
- Consumes: All verified changes from Tasks 1–4.
- Produces: Synchronized `v2.1.7` metadata, store ZIP packages (`dist/tdtu-schedule-exporter-v2.1.7-{chrome,firefox}.zip`), and accurate Chrome `123+` / Firefox `140+` documentation.

- [ ] **Step 1: Bump version `2.1.6` → `2.1.7` and sync architecture/design/README docs**

Update all 9 files per `AGENTS.md`:
- `manifest.json` (`"version": "2.1.7"`), `package.json` (`"version": "2.1.7"`), `popup.html` (`v2.1.7`), `collection.html` (`v2.1.7`).
- `README.md`, `README.vn.md`, `PRODUCT.md`, `DESIGN.md`, `docs/ARCHITECTURE.md`: update `2.1.6` → `2.1.7`, update Chrome minimum floor mention from `105+` → `123+`, and document `light-dark()` / `@layer` / `@container` CSS architecture, native Popover API (`#colorPopover`, `#gridInspectPopover`, `#saved`), shared `#confirmDialog`, native `<progress>`, and `IntersectionObserver` scrollspy.

- [ ] **Step 2: Run full 4-part release verification gate**

Run sequentially in Windows PowerShell 5.1:
```powershell
npm run build:zip; if ($LASTEXITCODE -ne 0) { exit 1 }
npm test; if ($LASTEXITCODE -ne 0) { exit 1 }
npm run test:e2e; if ($LASTEXITCODE -ne 0) { exit 1 }
$env:OPENSSL_PATH = "C:\Program Files\Git\usr\bin\openssl.exe"; node tests/extension-stress.cjs 5
```
Expected:
- `dist/tdtu-schedule-exporter-v2.1.7-chrome.zip` and `dist/tdtu-schedule-exporter-v2.1.7-firefox.zip` built and CRC-verified.
- `npm test`: 100% PASS, 0 failed, 0 skipped, 0 warnings.
- `npm run test:e2e`: 100% PASS (parser + all 4 E2E suites, 0 page errors, 0 overflow).
- `tests/extension-stress.cjs 5`: 5/5 + 4 unpacked MV3 checks PASS.

- [ ] **Step 3: Verify clean git status and commit**

```powershell
git status -sb
git add manifest.json package.json popup.html collection.html README.md README.vn.md PRODUCT.md DESIGN.md docs/ARCHITECTURE.md
git commit -m "Release v2.1.7 with Chrome 123+ Modern Web Platform modernization"
```
Confirm `.codex-attachments/`, `docs/eink-design/`, and `firmware/` remain untouched.
