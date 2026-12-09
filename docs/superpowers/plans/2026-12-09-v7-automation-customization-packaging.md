# TDTU Schedule Exporter v2.1.0 (Buckets 2, 3 & 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `v2.1.0` (Schema v6) adding silent background auto-recheck with change alerts, semester & start-week selection, a guided Google OAuth setup wizard with live connection test, custom event title/description templates with live preview, extension Light/System theme & Minimal mode, zero-dependency store `.zip` packaging, refreshed docs, and updated EN/VI preview screenshots.

**Architecture:** Preserve the strict acyclic ES-module DAG and zero-bundler/zero-runtime-dependency architecture. Add three small focused modules (`lib/templates.mjs`, `lib/options-appearance.mjs`, `lib/bg-recheck.mjs`), extend Schema v6 cleanly with backward-compatible v1–v5 migration, keep `"notifications"` strictly in `optional_permissions` so existing users get zero install-time warning prompts, and layer Light/Minimal themes via `html[data-theme="light"]` and `html.minimal-mode` CSS overrides across all three surfaces.

**Tech Stack:** Vanilla HTML5, CSS3 custom properties, native ES modules (`*.mjs`/`*.js`), MV3 WebExtensions API (`chrome.*`/`browser.*`), Web Crypto AES-GCM-256 vault, Node.js `zlib` + `node:test`, Playwright + Chromium.

**Spec:** Derived directly from user request `/writing-plans plan 2. 3. 4.` following the `v2.0.0` brainstorming buckets:
- **Bucket 2 (Automation & Portal Scope):** Silent Background Auto-Recheck + Change Notifications; Semester & Start-Week Picker.
- **Bucket 3 (Frictionless Sync & Customization):** Guided Google OAuth Wizard + Live Connection Test; Custom Event Title & Description Templates with Live Preview; Extension Light/System Theme & Minimal Mode.
- **Bucket 4 (Packaging & Repo Hygiene):** Zero-dep Chrome/Firefox `.zip` store packaging in `build.js`, refreshed `PRODUCT.md`/`README.md`/`README.vn.md`/`docs/ARCHITECTURE.md`, and regenerated `v2.1.0` screenshots via `scripts/capture-previews.cjs`.

## Global Constraints

- Zero bundler, zero runtime npm dependencies, pure vanilla ES modules (`lib/*.mjs`), Chrome/Edge 105+ and Firefox 140+ MV3 parity.
- Strict CSP (`default-src 'none'; script-src 'self'`; zero `innerHTML`, zero inline `<script>`, zero `on*=` attributes, zero inline `style=` in `options.html`, zero external `http(s)://` resources).
- 100% EN (`lib/locales/en.mjs`) and VI (`lib/locales/vi.mjs`) key and `{placeholder}` parity, verified by `tests/ui-locale.test.cjs` (HTML English defaults must match `en.mjs` verbatim).
- WCAG AA contrast (`>= 4.5:1` body text, `>= 3:1` UI controls), `>= 11px` functional font floor, zero horizontal overflow from `320px` to `1100px`, full keyboard & `aria-live` accessibility.
- Never leak `clientId` or portal credentials into JSON backups; never activate browser tabs or prompt for Vault PIN during unattended background auto-recheck.
- Never touch untracked repo-root folders (`.dockerignore`, `eink/`, `firmware/`).

## Review Focus

1. **Template injection & blank-title safety:** Subject names containing literal `{room}` must never be double-interpolated, and a custom template whose tokens all evaluate empty (e.g. `({room}) - {group}`) must collapse empty punctuation and fall back to `item.name` (never producing blank or `"() - "` titles). → Pinned in Task 1.
2. **Light/Minimal theme live-sync & layout safety:** Switching `uiTheme` (`dark`/`light`/`system`) and `minimalMode` (`true`/`false`) must update `popup.html`, `collection.html`, and `options.html` live via `storage.onChanged` with zero horizontal overflow at `320px` and `1100px` and legible contrast on popovers/dialogs. → Pinned in Task 2.
3. **Past/future semester week navigation:** Selecting a non-current semester via `#termSelect` with no explicit `startIso` must read from that semester's landed week instead of clicking 60 times toward today's Vietnam Monday and throwing `collection.readFailed`. → Pinned in Task 5.
4. **Silent background auto-recheck isolation:** When `autoRecheckHours > 0` runs in background and encounters a locked PIN vault, CAPTCHA/OTP, or survey redirect, `runSilentRecheck()` must abort quietly without activating any tab, without tripping `portalVault.failed`, and must close every created background tab in `finally`. → Pinned in Task 6.
5. **Cross-platform store ZIP validity:** `node build.js all --zip` must emit valid ZIP archives with forward-slash relative paths (no Windows `\`), valid CRC-32 checksums, and target-specific `manifest.json` inside each archive. → Pinned in Task 7.

---

## File Structure

| File | Responsibility |
|---|---|
| `lib/templates.mjs` (new) | Pure single-pass token renderer for custom class/exam title & description templates + punctuation/whitespace collapsing. |
| `lib/options-appearance.mjs` (new) | Settings `#appearance` section controller: UI theme, Minimal mode, custom title/description template inputs, token insert chips, and live preview card. |
| `lib/bg-recheck.mjs` (new) | Silent background re-collection runner (`runSilentRecheck`), cooldown/mutex guards, cache diffing, `scheduleAlert` (`kind: 'changes'`), optional `chrome.notifications` dispatch. |
| `lib/config.mjs` & `lib/settings.mjs` | Schema v6 constants & sanitization (`uiTheme`, `minimalMode`, `titleTemplate`, `descriptionTemplate`, `autoRecheckHours`, `autoRecheckNotify`). |
| `lib/shared.mjs` & `lib/schedule-ui.mjs` | Wire `formatEventTitle()` / `buildDescription()` to `lib/templates.mjs`; add shared `applyAppearancePrefs()` helper. |
| `styles/{tokens,popup,collection,options}.css` | Add `html[data-theme="light"]` palette overrides, `html.minimal-mode` rules, and styles for template preview, OAuth wizard, scope controls, and auto-recheck status. |
| `lib/google-auth.mjs`, `background.js`, `lib/options-calendar.mjs` | Add `testCalendarConnection()` + `calendar:test` handler + 4-step interactive `#oauthWizard` checklist in Settings. |
| `lib/scrapers.mjs`, `lib/collector.mjs`, `collection.{html,js}` | Add `scrapePortalOptions()`, `useTimetableControl('selectTerm'|'selectWeekValue')`, `useExamTermControl()`, `silent` mode in `openTargetTab()`, and `#scopeControls` rail bar. |
| `build.js`, `scripts/capture-previews.cjs`, `PRODUCT.md`, `README*.md`, `docs/ARCHITECTURE.md` | Zero-dep ZIP builder (`--zip`), `v2.1.0` bump, optional `"notifications"` permission, refreshed docs and EN/VI screenshots. |

---

### Task 1: Schema v6, Custom Template Engine (`lib/templates.mjs`) & Appearance Helper

**Files:**
- Create: `lib/templates.mjs`
- Modify: `lib/config.mjs:1-102`
- Modify: `lib/settings.mjs:1-260`
- Modify: `lib/shared.mjs:75-118`
- Modify: `lib/schedule-ui.mjs:1-267`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/core-regression.test.cjs`

**Interfaces:**
- Produces in `lib/config.mjs`:
  - `SETTINGS_SCHEMA_VERSION = 6`
  - `TITLE_FORMATS = ['vi', 'en', 'code-vi', 'custom']`
  - `UI_THEMES = ['dark', 'light', 'system']`
  - `AUTO_RECHECK_HOURS_OPTIONS = [0, 6, 12, 24]`
  - `DEFAULTS` additions: `uiTheme: 'dark'`, `minimalMode: false`, `titleTemplate: ''`, `descriptionTemplate: ''`, `autoRecheckHours: 0`, `autoRecheckNotify: true`
- Produces in `lib/templates.mjs`:
  - `TITLE_TOKENS = ['{code}', '{name}', '{engName}', '{room}', '{group}', '{building}', '{floor}']`
  - `DESCRIPTION_TOKENS = ['{code}', '{name}', '{engName}', '{room}', '{group}', '{note}', '{personalNote}', '{roomHelper}', '{periods}', '{time}']`
  - `buildTemplateVars(item, settings) -> Record<string, string>`
  - `renderTemplate(template, vars, { maxLen = 180, multiline = false } = {}) -> string`
- Produces in `lib/schedule-ui.mjs`:
  - `applyAppearancePrefs(settings, root = document.documentElement) -> { resolvedTheme: 'dark' | 'light', minimal: boolean }`
  - `bindSystemThemeListener(getSettings, root = document.documentElement) -> () => void`

- [ ] **Step 1: Write failing unit tests in `tests/core-regression.test.cjs`**

Add tests asserting:
1. `sanitizeSettings()` migrates v5 objects cleanly to `schemaVersion: 6`, defaults `uiTheme: 'dark'`, `minimalMode: false`, `titleTemplate: ''`, `descriptionTemplate: ''`, `autoRecheckHours: 0`, `autoRecheckNotify: true`, rejects invalid `uiTheme` / `autoRecheckHours` values, and clamps `titleTemplate` to `120` chars and `descriptionTemplate` to `240` chars.
2. `renderTemplate('{code} - {name} ({room})', vars)` renders `'501042 - Phương pháp lập trình (F307)'`; single-pass replacement prevents nested injection when `vars.name` contains `'{room}'` (`vars.name = 'Intro {room}'` stays `'Intro {room}'`, NOT `'Intro F307'`).
3. `formatEventTitle(item, { titleFormat: 'custom', titleTemplate: '({room}) - {group}' }, false)` on an item with empty `room` and `group` collapses empty wrappers and falls back to `item.name`; for `isExam = true`, prefixes `'Thi: '` unless the rendered title already starts with `/^(?:Thi|Exam)\b/i`.
4. `buildDescription(cls, { descriptionTemplate: '{roomHelper} | {personalNote} | {periods}', showRoomHelper: true, subjects: { '501042': { color: 'tomato', note: 'Bring laptop' } } })` renders `'Bldg F · Fl 3 | Bring laptop | P1–P3'`, and empty `descriptionTemplate` preserves exact legacy `buildDescription()` output.
5. `applyAppearancePrefs({ uiTheme: 'light', minimalMode: true }, fakeRoot)` sets `fakeRoot.dataset.theme = 'light'` and toggles `'minimal-mode'` on `fakeRoot.classList`.

- [ ] **Step 2: Run unit suite to verify failure**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL (`lib/templates.mjs` missing / Schema v6 assertions fail).

- [ ] **Step 3: Implement Schema v6 in `lib/config.mjs` and `lib/settings.mjs`**

Update `SETTINGS_SCHEMA_VERSION = 6`, add `UI_THEMES`, `AUTO_RECHECK_HOURS_OPTIONS`, `'custom'` to `TITLE_FORMATS`, and the 6 new fields in `DEFAULTS`, `sanitizeSettings()`, `toStorageSettings()`, and `buildExportableSettings()` (all 6 are non-secret preferences; keep `clientId` stripped and `autoPortalLogin: false` on export/import).

- [ ] **Step 4: Create `lib/templates.mjs` and wire `lib/shared.mjs`**

Implement `TITLE_TOKENS`, `DESCRIPTION_TOKENS`, `buildTemplateVars(item, settings)`, and `renderTemplate(template, vars, opts)` in `lib/templates.mjs` using a single `template.replace(/\{([a-zA-Z]+)\}/g, ...)` pass (zero nested expansion). Collapse empty `()`, `[]`, repeated inline delimiters (` - `, ` · `, ` | `), trim stray leading/trailing separators, and clamp to `maxLen`. Wire `formatEventTitle()` and `buildDescription()` in `lib/shared.mjs` to use `lib/templates.mjs` when `titleFormat === 'custom'` / `descriptionTemplate` is set.

- [ ] **Step 5: Implement `applyAppearancePrefs()` and `bindSystemThemeListener()` in `lib/schedule-ui.mjs`**

Resolve `'system'` via `globalThis.matchMedia?.('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark'`, set `root.dataset.theme`, toggle `root.classList.toggle('minimal-mode', Boolean(settings?.minimalMode))`, and register a clean unsubscribeable `matchMedia` change listener.

- [ ] **Step 6: Run tests and commit**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: All tests PASS.

```powershell
git add lib/templates.mjs lib/config.mjs lib/settings.mjs lib/shared.mjs lib/schedule-ui.mjs tests/core-regression.test.cjs
git commit -m "feat(core): add Schema v6, custom event template engine, and appearance helpers"
```

---

### Task 2: Extension Light Theme & Minimal Mode (All 3 Surfaces + Settings Controls)

**Files:**
- Create: `lib/options-appearance.mjs`
- Modify: `styles/tokens.css`
- Modify: `styles/popup.css`
- Modify: `styles/collection.css`
- Modify: `styles/options.css`
- Modify: `options.html:22-77`
- Modify: `options.js`
- Modify: `popup.js`
- Modify: `collection.js`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Consumes: `applyAppearancePrefs`, `bindSystemThemeListener` from `lib/schedule-ui.mjs`; `UI_THEMES` from `lib/config.mjs`.
- Produces in `lib/options-appearance.mjs`:
  - `createAppearanceSectionController({ scheduleSave, flushSave }) -> { render(), readValues() }`
- Produces DOM controls in `options.html` (`#appearance`):
  - `<select id="uiTheme">` (`dark`, `light`, `system`)
  - `<input type="checkbox" id="minimalMode" role="switch">`

- [ ] **Step 1: Add failing Playwright E2E assertions in `tests/design-browser.cjs`**

Add E2E checks verifying:
1. Setting `#uiTheme` to `'light'` and `#minimalMode` to `true` in `options.html` persists to `settings`, sets `document.documentElement.dataset.theme === 'light'`, adds `minimal-mode` class, hides `.mascot-head` and `.ambient-notes` (`getComputedStyle(...).display === 'none'`), and keeps zero horizontal overflow at `320px` and `1100px`.
2. Opening `popup.html` and `collection.html` with `{ uiTheme: 'light', minimalMode: true }` applies `data-theme="light"` and `.minimal-mode` cleanly with zero page errors and zero horizontal overflow at `320px` and `1100px`.
3. Live `storage.onChanged` update on `popup.html` switches `data-theme` from `'dark'` to `'light'` without reload.

- [ ] **Step 2: Run browser test to verify failure**

Run: `node tests/design-browser.cjs` (with `CHROMIUM_PATH` set)
Expected: FAIL (`#uiTheme` / `#minimalMode` not found).

- [ ] **Step 3: Add `html[data-theme="light"]` and `html.minimal-mode` styles across `styles/{tokens,popup,collection,options}.css`**

Define high-contrast WCAG AA daylight tokens (`color-scheme: light`, `--bg: #f3f8f8`, `--surface: #ffffff`, `--surface2: #e7f2f2`, `--border: #c1d7d9`, `--accent: #0b7a75`, `--accent2: #085f5b`, `--text: #0f2c32`, `--text-dim: #3d6067`, `--success: #166534`, `--error: #b31d6b`) and targeted `html[data-theme="light"]` overrides for hardcoded dark surfaces in `tokens.css` (dialogs, color popover, focus rings), `popup.css`, `collection.css` (header, rail, grid cells, inspect popover, chips), and `options.css` (nav, inputs, panels, pills). Add `html.minimal-mode` rules hiding `.mascot-head`, `.ambient-notes`, `body:before`, `.timetable-panel:after`, and `.app-brand h1` text-shadow.

- [ ] **Step 4: Create `lib/options-appearance.mjs` and wire `options.html`, `options.js`, `popup.js`, `collection.js`, and locales**

Add `#uiTheme` and `#minimalMode` controls in `options.html` (`#appearance`) with matching EN/VI keys (`settings.uiThemeLabel`, `settings.uiThemeDark`, `settings.uiThemeLight`, `settings.uiThemeSystem`, `settings.minimalModeLabel`, `settings.minimalModeHint`). Call `applyAppearancePrefs(SETTINGS)` + `bindSystemThemeListener(() => SETTINGS)` on startup and inside `storage.onChanged` across `popup.js`, `collection.js`, and `options.js`.

- [ ] **Step 5: Run full verification and commit**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS across build, unit, locale, and Playwright E2E (zero overflow in dark & light modes at `320px`/`1100px`).

```powershell
git add styles/tokens.css styles/popup.css styles/collection.css styles/options.css lib/options-appearance.mjs options.html options.js popup.js collection.js lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "feat(theme): add Light/System theme and Minimal mode across all extension pages"
```

---

### Task 3: Custom Event Title & Description Template Editor with Live Preview

**Files:**
- Modify: `options.html:27-35`
- Modify: `lib/options-appearance.mjs`
- Modify: `options.js`
- Modify: `styles/options.css`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/design-browser.cjs`, `tests/ui-locale.test.cjs`

**Interfaces:**
- Consumes: `TITLE_TOKENS`, `DESCRIPTION_TOKENS` from `lib/templates.mjs`; `formatEventTitle`, `buildDescription` from `lib/shared.mjs`.
- Produces DOM controls in `options.html` (`#appearance`):
  - `<option value="custom">` in `#titleFormat`
  - `#customTemplatePanel` (shown whenever `#titleFormat` is `'custom'` OR `#descriptionTemplate` is non-empty, plus a collapsible trigger so description template is always reachable!)
  - `#titleTemplate` (`maxlength="120"`), `#titleTokenBar` (clickable token buttons inserting at cursor)
  - `#descriptionTemplate` (`maxlength="240"`), `#descTokenBar` (clickable token buttons inserting at cursor)
  - `#templateLivePreview` (`aria-live="polite"`) displaying live rendered sample Class title + description and sample Exam title.

- [ ] **Step 1: Add failing Playwright E2E assertions in `tests/design-browser.cjs`**

Assert:
1. Choosing `'custom'` in `#titleFormat` reveals `#titleTemplateWrap` and updates `#templatePreviewTitle` immediately when typing `'{code} · {name} ({room})'` or clicking a token chip in `#titleTokenBar`.
2. Entering `'{roomHelper} · {periods}'` in `#descriptionTemplate` updates `#templatePreviewDesc` with `'Bldg F · Fl 3 · P1–P3'` and persists both `titleTemplate` and `descriptionTemplate` on save.
3. Clearing `#titleTemplate` while `'custom'` is active falls back cleanly to `'Phương pháp lập trình'` in `#templatePreviewTitle`.

- [ ] **Step 2: Run browser test to verify failure**

Run: `node tests/design-browser.cjs`
Expected: FAIL (`#titleTemplate` / `#templateLivePreview` missing).

- [ ] **Step 3: Add template controls to `options.html`, `styles/options.css`, `lib/options-appearance.mjs`, `options.js`, and locales**

Wire `#titleFormat` (`'custom'` option), `#titleTemplate`, `#descriptionTemplate`, token chip insertion at `selectionStart`/`selectionEnd` (triggering `scheduleSave()` + live preview update), and sample preview rendering using `formatEventTitle()` and `buildDescription()` against a fixed TDTU sample class (`501042`, `Phương pháp lập trình`, `Programming Methodology`, `F307`, `Nhóm 5`, `P1–P3`) and sample exam. Include full dark + light CSS styling for `.template-panel`, `.token-chip`, and `.template-preview-card`. Keep example `{token}` placeholders identical across `en.mjs` and `vi.mjs` so `tests/ui-locale.test.cjs` placeholder-parity checks pass.

- [ ] **Step 4: Run verification and commit**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS.

```powershell
git add options.html lib/options-appearance.mjs options.js styles/options.css lib/locales/en.mjs lib/locales/vi.mjs tests/design-browser.cjs
git commit -m "feat(options): add custom event title and description template editor with live preview"
```

---

### Task 4: Guided Google OAuth Setup Wizard & Live Connection Test

**Files:**
- Modify: `lib/google-auth.mjs`
- Modify: `background.js:200-235`
- Modify: `options.html:215-255`
- Modify: `lib/options-calendar.mjs`
- Modify: `styles/options.css`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/core-regression.test.cjs`, `tests/design-browser.cjs`

**Interfaces:**
- Produces in `lib/google-auth.mjs`:
  - `testCalendarConnection(calendarId = SETTINGS.calendarId || 'primary') -> Promise<{ ok: true, id: string, summary: string, timeZone: string, accessRole: string }>` (uses `withAuthRetry` + `GET /calendar/v3/calendars/{encoded}?fields=id,summary,timeZone,accessRole` with `API_TIMEOUT_MS`; throws actionable error if `clientId` invalid, OAuth cancelled, or calendar not writable/found).
- Produces in `background.js`:
  - Message handler `calendar:test` (strictly restricted to `options.html` via `isAllowedSender(sender, ['options.html'])`).
- Produces DOM controls in `options.html` (`#calendar`):
  - `<details id="oauthWizard" class="oauth-wizard">` with 4 live-status steps (`#wizardStep1`..`#wizardStep4`), `#wizardCopyRedirectBtn`, `#testCalendarConnBtn`, and `#calendarConnStatus` (`role="status" aria-live="polite"`).

- [ ] **Step 1: Write failing unit & E2E tests**

In `tests/core-regression.test.cjs`:
- Test `testCalendarConnection('primary')` calls `GET /calendar/v3/calendars/primary?fields=id,summary,timeZone,accessRole` and returns `{ ok: true, id, summary, timeZone, accessRole }`.
- Test `calendar:test` rejects senders other than `options.html` and rejects invalid `clientId` before calling `identity.launchWebAuthFlow`.
In `tests/design-browser.cjs`:
- Test `#oauthWizard` marks Step 3 done when valid `#clientId` is entered, and clicking `#testCalendarConnBtn` sends `calendar:test`, displays verified summary/timezone in `#calendarConnStatus`, and marks Step 4 done.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL (`testCalendarConnection` not exported).

- [ ] **Step 3: Implement `testCalendarConnection()` in `lib/google-auth.mjs` and `calendar:test` in `background.js`**

Validate `CLIENT_ID_RE` and `CALENDAR_ID_RE` before requesting OAuth, call `GET /calendar/v3/calendars/${encodeURIComponent(calId)}?fields=id,summary,timeZone,accessRole` via `withAuthRetry(..., { interactive: true })`, verify `accessRole` is `'owner'` or `'writer'`, and return `{ ok: true, id, summary, timeZone, accessRole }`. Export `testCalendarConnection` from `lib/google-auth.mjs` and re-export from `background.js`.

- [ ] **Step 4: Build `#oauthWizard` UI in `options.html`, `lib/options-calendar.mjs`, `styles/options.css`, and locales**

Replace the static `<details class="setup-help">` list with the 4-step interactive `#oauthWizard` (default open when `clientId` is empty, collapsed when already configured; preserves `#redirect`, `#copyRedirect`, `#clientId`, `#calendarId`, `#examCalendarId` selectors intact). Wire `#wizardCopyRedirectBtn` and `#testCalendarConnBtn` with disabled loading state, clear error hints, and light/dark CSS styles.

- [ ] **Step 5: Run verification and commit**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS.

```powershell
git add lib/google-auth.mjs background.js options.html lib/options-calendar.mjs styles/options.css lib/locales/en.mjs lib/locales/vi.mjs tests/core-regression.test.cjs tests/design-browser.cjs
git commit -m "feat(calendar): add guided Google OAuth setup wizard and live connection test"
```

---

### Task 5: Semester & Arbitrary Start-Week Picker (Scrapers, Collector & Collection Rail)

**Files:**
- Modify: `lib/scrapers.mjs:360-423`
- Modify: `lib/collector.mjs:304-424`
- Modify: `collection.html:48-65`
- Modify: `collection.js`
- Modify: `styles/collection.css`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/core-regression.test.cjs`, `tests/schedule-parser-browser.cjs`, `tests/design-browser.cjs`

**Interfaces:**
- Produces in `lib/scrapers.mjs`:
  - `scrapePortalOptions(kind = 'schedule') -> { terms: Array<{ value: string, label: string, selected: boolean }>, weeks: Array<{ value: string, label: string, fromIso: string, selected: boolean }> }` (self-contained injectable function reading `#ThoiKhoaBieu1_cboHocKy` / `#LichThi1_cboHocKy` / `select[id*="HocKy" i]` and `select[id*="Tuan" i]`).
  - `useTimetableControl('selectTerm', termValue) -> 'active' | 'changed' | false`
  - `useTimetableControl('selectWeekValue', weekValue) -> 'active' | 'changed' | false`
  - `useExamTermControl(termValue) -> 'active' | 'changed' | false`
- Produces in `lib/collector.mjs`:
  - `collectWeeks({ count, startIso = null, termId = null, onPortalOptions = null, ... })` (when `termId` is given and `startIso` is null, starts from the semester's landed week instead of walking toward today's Monday; if `startIso` is given, jumps/steps to `mondayOfIso(startIso)`).
  - `collectAllExamTabs({ termId = null, onPortalOptions = null, ... })` (switches semester when `termId` differs from `firstRaw.termId`).
- Produces DOM controls in `collection.html` (`.review-rail`):
  - `#scopeControls` (`hidden` until portal options arrive or ready): `#termSelect`, `#startWeekSelect` (hidden in exams mode), `#scopeWeeksInput` (1–20 override, hidden in exams mode), `#applyScopeBtn`.

- [ ] **Step 1: Write failing tests in `tests/schedule-parser-browser.cjs`, `tests/core-regression.test.cjs`, and `tests/design-browser.cjs`**

1. In `tests/schedule-parser-browser.cjs`: verify `scrapePortalOptions('schedule')` extracts semesters + week options with `fromIso` (`dd/MM/yyyy` -> `YYYY-MM-DD`), `useTimetableControl('selectTerm', ...)` switches semester `<select>`, and `useExamTermControl(...)` switches `#LichThi1_cboHocKy`.
2. In `tests/core-regression.test.cjs`: verify `collectWeeks({ count: 2, termId: '20262', startIso: null, ... })` switches to term `20262` and reads 2 consecutive weeks starting from that semester's landed week (`2027-01-11`) WITHOUT trying to walk back to today's Monday; verify `collectWeeks({ count: 2, startIso: '2026-11-16', ... })` jumps directly to `2026-11-16`; verify `collectAllExamTabs({ termId: '20262', ... })` selects `20262` before scraping tabs.
3. In `tests/design-browser.cjs`: verify `#scopeControls` renders `#termSelect` / `#startWeekSelect` / `#scopeWeeksInput` cleanly at `320px` and `1100px` and persists selected scope in `lastCollection` snapshot.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test tests/core-regression.test.cjs; node tests/schedule-parser-browser.cjs`
Expected: FAIL (`scrapePortalOptions` / `useExamTermControl` not exported).

- [ ] **Step 3: Implement scraper controls in `lib/scrapers.mjs` and scope support in `lib/collector.mjs`**

Keep `scrapePortalOptions`, `useTimetableControl`, and `useExamTermControl` 100% self-contained (zero outer closure references). In `collectWeeks()`, after ensuring weekly view, if `termId` is passed and differs from the selected term option, invoke `useTimetableControl('selectTerm', termId)` and wait for `scrapePortalOptions('schedule')` to show that term selected and `read()` to return a valid week; then invoke `onPortalOptions?.(opts)`. Compute target Monday as: `startIso ? mondayOfIso(startIso) : (termChanged ? week.from : mondayOfIso(vietnamDate()))`. In `collectAllExamTabs()`, switch semester via `useExamTermControl(termId)` if needed and invoke `onPortalOptions?.(opts)`.

- [ ] **Step 4: Wire `#scopeControls` in `collection.html`, `collection.js`, `styles/collection.css`, and locales**

Render discovered semesters in `#termSelect` and weeks in `#startWeekSelect`, sync `#scopeWeeksInput` to `SETTINGS.weeksToCollect` (clamped `1..20`), pass `{ termId, startIso, count }` to `collectWeeks` / `collectAllExamTabs` when clicking `#applyScopeBtn` or `#recollectBtn`, and store `portalOptions` / `selectedScope` in `storage.session.lastCollection` so reload restores the picker seamlessly.

- [ ] **Step 5: Run verification and commit**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/schedule-parser-browser.cjs; node tests/design-browser.cjs`
Expected: PASS.

```powershell
git add lib/scrapers.mjs lib/collector.mjs collection.html collection.js styles/collection.css lib/locales/en.mjs lib/locales/vi.mjs tests/core-regression.test.cjs tests/schedule-parser-browser.cjs tests/design-browser.cjs
git commit -m "feat(collector): add semester and arbitrary start-week picker"
```

---

### Task 6: Silent Background Auto-Recheck & Change Notifications (`lib/bg-recheck.mjs`)

**Files:**
- Create: `lib/bg-recheck.mjs`
- Modify: `manifest.json` (add `"optional_permissions": ["notifications"]`)
- Modify: `lib/collector.mjs:96-303` (add `silent: false` option to `openTargetTab`, `collectWeeks`)
- Modify: `background.js`
- Modify: `options.html:150-165`
- Modify: `lib/options-portal.mjs`
- Modify: `options.js`
- Modify: `lib/popup-cards.mjs`, `popup.js`
- Modify: `styles/options.css`, `styles/popup.css`
- Modify: `lib/locales/en.mjs`, `lib/locales/vi.mjs`
- Test: `tests/core-regression.test.cjs`, `tests/design-browser.cjs`

**Interfaces:**
- Consumes: `collectWeeks` from `lib/collector.mjs`; `diffCachedSchedules`, `loadCachedSchedule`, `saveCachedSchedule` from `lib/analytics.mjs`; `readPortalCredentials` from `lib/portal-vault.mjs`.
- Produces in `lib/collector.mjs`:
  - `openTargetTab({ ..., silent = false })`: when `silent === true`, NEVER calls `ext.tabs.update(id, { active: true })`, NEVER prompts `requestVaultUnlock`, and throws a structured error (`err.code = 'SILENT_AUTH_REQUIRED' | 'SILENT_VAULT_LOCKED' | 'SILENT_INTERACTION_REQUIRED'`) immediately if login is required with no unlocked credentials, or if CAPTCHA/OTP/survey is encountered — without tripping `portalVault.failed` on locked/CAPTCHA/survey!
- Produces in `lib/bg-recheck.mjs`:
  - `AUTO_RECHECK_ALARM_NAME = 'tdtu-auto-recheck'`
  - `MIN_RECHECK_GAP_MS = 30 * 60 * 1000`
  - `syncAutoRecheckAlarm() -> Promise<{ scheduled: boolean, periodInMinutes?: number }>`
  - `runSilentRecheck({ force = false, isBusy = () => false, now = Date.now(), timeoutMs = 60000 } = {}) -> Promise<{ status: 'ok' | 'skipped' | 'error', reason?: string, changesCount?: number, summary?: string }>`
- Produces in `background.js`:
  - Wires `AUTO_RECHECK_ALARM_NAME` in `alarms.onAlarm`, `onInstalled`, `onStartup`, and `storage.onChanged`.
  - Message handler `recheck:now` (strictly restricted to `options.html`).
  - `ext.notifications?.onClicked` listener opening/focusing `collection.html`.
- Produces DOM controls in `options.html` (`#portal`):
  - `#autoRecheckHours` (`0`, `6`, `12`, `24`), `#autoRecheckNotify` switch (requests optional `"notifications"` permission on user click when enabling), `#recheckNowBtn`, `#autoRecheckStatus` (`aria-live="polite"`).

- [ ] **Step 1: Write failing unit & E2E tests**

In `tests/core-regression.test.cjs`:
1. `openTargetTab({ ..., silent: true })` with locked PIN vault aborts immediately with `SILENT_VAULT_LOCKED`, never calls `tabs.update(..., { active: true })`, never sets `portalVault.failed = true`, and removes created probe tabs.
2. `openTargetTab({ ..., silent: true })` encountering CAPTCHA or survey aborts with `SILENT_INTERACTION_REQUIRED`, never activates any tab, never sets `portalVault.failed = true`.
3. `runSilentRecheck({ force: true })` when scraped weeks contain a room change (`F307 -> C201`) updates `cachedSchedule`, writes `storage.local.lastAutoRecheck`, writes `storage.local.scheduleAlert = { kind: 'changes', total: 1, ... }`, sets toolbar badge `'!'`, calls `ext.notifications.create` when available and `autoRecheckNotify` is true, and removes every created tab in `finally`.
4. `runSilentRecheck({ force: false })` skips with `reason: 'cooldown'` when last run was `< 30m` ago or when `isBusy()` returns `true`.
5. `recheck:now` rejects senders other than `options.html`.
In `tests/design-browser.cjs`:
6. Popup renders `#staleCacheNotice` with `.is-changes-alert` when `storage.local.scheduleAlert.kind === 'changes'`, and clicking the notice action opens `collection.html`.
7. Settings `#autoRecheckHours`, `#autoRecheckNotify`, and `#recheckNowBtn` render cleanly at `320px`/`1100px` and display last-checked status in `#autoRecheckStatus`.

- [ ] **Step 2: Run unit tests to verify failure**

Run: `node --test tests/core-regression.test.cjs`
Expected: FAIL (`lib/bg-recheck.mjs` missing).

- [ ] **Step 3: Add `silent` mode to `lib/collector.mjs` and create `lib/bg-recheck.mjs`**

Implement strict non-interactive `silent` guards in `openTargetTab()` (creating all probe/portal tabs with `active: false`, aborting immediately on `locked`, `failed`, `no_creds`, `captcha_or_mfa`, or `survey` without activating tabs or mutating `portalVault.failed`). Implement `syncAutoRecheckAlarm()` and `runSilentRecheck()` in `lib/bg-recheck.mjs` (capped at `Math.min(SETTINGS.weeksToCollect, 4)` weeks, `AbortController` timeout, guaranteed `finally` tab cleanup via `createdTabIds`, `diffCachedSchedules`, `saveCachedSchedule`, `scheduleAlert`, `lastAutoRecheck`, and guarded `ext.notifications.create`).

- [ ] **Step 4: Wire `manifest.json`, `background.js`, `options.html`, `lib/options-portal.mjs`, `options.js`, `lib/popup-cards.mjs`, `popup.js`, CSS, and locales**

Add `"optional_permissions": ["notifications"]` to `manifest.json`. Preserve `scheduleAlert.kind === 'changes'` in `checkScheduleFreshness()` until cleared or superseded by a fresh user collection or D-1 exam alert. In `lib/options-portal.mjs`, request `ext.permissions.request({ permissions: ['notifications'] })` when the user enables `#autoRecheckNotify` (gracefully unchecking or noting badge-only fallback if denied). Render `kind: 'changes'` alert in `lib/popup-cards.mjs` with a button to open `collection.html` and clear the alert on visit.

- [ ] **Step 5: Run verification and commit**

Run: `node build.js; node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs; node tests/design-browser.cjs`
Expected: PASS.

```powershell
git add manifest.json lib/collector.mjs lib/bg-recheck.mjs background.js options.html lib/options-portal.mjs options.js lib/popup-cards.mjs popup.js styles/options.css styles/popup.css lib/locales/en.mjs lib/locales/vi.mjs tests/core-regression.test.cjs tests/design-browser.cjs
git commit -m "feat(recheck): add silent background auto-recheck and change notifications"
```

---

### Task 7: Release `v2.1.0`, Zero-Dep Store `.zip` Packager, Docs & Screenshot Refresh

**Files:**
- Modify: `manifest.json` (`"version": "2.1.0"`)
- Modify: `popup.html`, `collection.html` (`.version` fallback badge `v2.1.0`)
- Modify: `build.js` (zero-dep pure Node ZIP archiver on `--zip` / `zip` target)
- Modify: `scripts/capture-previews.cjs` (Schema v6 sample data + auto-detect Chromium path on Windows/macOS/Linux)
- Modify: `tests/ui-locale.test.cjs` (register `lib/templates.mjs`, `lib/options-appearance.mjs`, `lib/bg-recheck.mjs`)
- Modify: `tests/core-regression.test.cjs` (ZIP archive integrity test)
- Modify: `PRODUCT.md`, `README.md`, `README.vn.md`, `docs/ARCHITECTURE.md`
- Regenerate: `docs/images/{popup,collection,settings,calendar-setup}-{en,vi}.png`

**Interfaces:**
- Produces CLI in `build.js`:
  - `node build.js [chrome|firefox|all] [--zip]`
  - Emits `dist/tdtu-schedule-exporter-chrome-v<version>.zip` and `dist/tdtu-schedule-exporter-firefox-v<version>.zip` when `--zip` is passed, verifying every ZIP local header (`0x04034b50`), central directory (`0x02014b50`), end-of-central-directory (`0x06054b50`), forward-slash entry paths, and CRC-32 checksum.

- [ ] **Step 1: Add failing tests for ZIP packager & new modules**

1. Update `tests/ui-locale.test.cjs` `jsFiles` list to include `lib/templates.mjs`, `lib/options-appearance.mjs`, and `lib/bg-recheck.mjs`.
2. Add a test in `tests/core-regression.test.cjs` that runs `node build.js all --zip` (or imports/invokes the ZIP helper) and verifies both `dist/tdtu-schedule-exporter-chrome-v2.1.0.zip` and `dist/tdtu-schedule-exporter-firefox-v2.1.0.zip` exist, start with `PK\x03\x04`, end with EOCD `PK\x05\x06`, contain `manifest.json` and `lib/templates.mjs` with forward slashes only (zero `\` in entry names), and inflate `manifest.json` cleanly via `zlib.inflateRawSync` matching each target's expected manifest (`service_worker` vs `browser_specific_settings.gecko`).

- [ ] **Step 2: Run test to verify failure**

Run: `node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs`
Expected: FAIL (`--zip` output missing / version mismatch).

- [ ] **Step 3: Bump to `v2.1.0` and implement zero-dep ZIP builder in `build.js`**

Update `manifest.json` version to `2.1.0` and `.version` badges in `popup.html` / `collection.html` to `v2.1.0`. Parse `process.argv.slice(2)` in `build.js` so `node build.js [chrome|firefox|all] [--zip]` and `node build.js --zip` both work. Implement a ~75-line pure Node CRC-32 + `zlib.deflateRawSync` ZIP writer in `build.js` (sorted relative paths with `/` separators, deterministic DOS timestamps, zero external tools or npm packages).

- [ ] **Step 4: Refresh `PRODUCT.md`, `README.md`, `README.vn.md`, `docs/ARCHITECTURE.md`, and `scripts/capture-previews.cjs`**

1. Update `PRODUCT.md` from Schema v3 to `v2.1.0` / Schema v6 (documenting Light/System theme, Minimal mode, custom templates, OAuth wizard, semester/start-week picker, encrypted portal vault, silent auto-recheck, and store ZIP packaging).
2. Update `README.md`, `README.vn.md`, and `docs/ARCHITECTURE.md` to document all `v2.1.0` modules, Schema v6 fields, `calendar:test`, `recheck:now`, `optional_permissions: ["notifications"]`, and `node build.js all --zip`.
3. Update `scripts/capture-previews.cjs` to auto-resolve Chrome/Edge/Chromium when `CHROMIUM_PATH` is unset, include Schema v6 settings + realistic `v2.1.0` mocks, and run `node scripts/capture-previews.cjs` to regenerate `docs/images/*.png`.

- [ ] **Step 5: Run full verification matrix and commit**

Run:
```powershell
node build.js all --zip
node --test tests/core-regression.test.cjs tests/ui-locale.test.cjs
node tests/schedule-parser-browser.cjs
node tests/design-browser.cjs
impeccable detect --json popup.html collection.html options.html
```
Expected: All builds & ZIPs pass, 100% unit/locale/parser/E2E checks pass (0 page errors, 0 overflow), 0 new Impeccable findings.

```powershell
git add manifest.json popup.html collection.html build.js scripts/capture-previews.cjs PRODUCT.md README.md README.vn.md docs/ARCHITECTURE.md docs/images tests/core-regression.test.cjs tests/ui-locale.test.cjs
git commit -m "chore(release): bump v2.1.0, add store zip packager, refresh docs and preview screenshots"
```
