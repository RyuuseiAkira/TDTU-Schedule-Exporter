// tests/e2e/theme-contrast.e2e.cjs — Isolated Theme, Minimal Mode & WCAG AA Contrast E2E suite across Options, Popup, and Collection.
const assert = require('node:assert/strict');
const { launchBrowser, createExtensionPage } = require('../helpers/browser-harness.cjs');

const base = {
  name: 'Phương pháp lập trình',
  engName: 'Programming Methodology',
  code: '501042',
  room: 'F307',
  group: 'Nhóm 5',
  dayOfWeek: 1,
  periodStart: 1,
  periodEnd: 3,
  exactDate: '2026-11-09'
};

async function run({ browser: sharedBrowser, artifactDir } = {}) {
  const ownBrowser = !sharedBrowser;
  const browser = sharedBrowser || await launchBrowser();
  const { context, page, errors, noOverflow, assertContrast, assertLightSurface, artifactDir: outDir } = await createExtensionPage(browser, {
    viewport: { width: 1100, height: 820 },
    artifactDir
  });
  let checks = 0;

  async function fetchPopupClasses(rows) {
    await page.evaluate(data => {
      window.mockApiState.weeks = [{
        range: { from: '2026-11-09', to: '2026-11-16' },
        classes: data,
        complete: true
      }];
      window.mockApiState.slow = false;
      window.mockApiState.failCode = '';
    }, rows);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
  }

  try {
    // 1. Light/System Theme & Minimal Mode across Options, Popup, and Collection (including live storage.onChanged)
    await page.goto('http://localhost/options.html');
    await page.locator('#uiTheme').waitFor({ timeout: 2500 });
    await page.locator('#uiTheme').selectOption('light');
    await page.locator('#minimalMode').check();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));
    const minimalOptState = await page.evaluate(() => ({
      mascotDisplay: getComputedStyle(document.querySelector('.mascot-head')).display,
      notesDisplay: getComputedStyle(document.querySelector('.ambient-notes')).display,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      saved: JSON.parse(localStorage.getItem('settings') || '{}')
    }));
    assert.equal(minimalOptState.mascotDisplay, 'none');
    assert.equal(minimalOptState.notesDisplay, 'none');
    assert.equal(minimalOptState.overflow, false);
    assert.equal(minimalOptState.saved.uiTheme, 'light');
    assert.equal(minimalOptState.saved.minimalMode, true);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);

    // Verify System theme tracks prefers-color-scheme live, then restore light for cross-page assertion
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('#uiTheme').selectOption('system');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.emulateMedia({ colorScheme: null });
    await page.locator('#uiTheme').selectOption('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');

    // Popup applies Light + Minimal mode and reacts live to storage.onChanged
    await page.goto('http://localhost/popup.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, uiTheme: 'dark', minimalMode: false } });
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !document.documentElement.classList.contains('minimal-mode'));
    await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, uiTheme: 'light', minimalMode: true } });
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));

    // Collection applies Light + Minimal mode cleanly at 1100px and 320px
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.setItem('collectionUiTheme', 'light');
      sessionStorage.setItem('collectionMinimalMode', '1');
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [{ name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] }],
        examTabs: [],
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.goto('http://localhost/collection.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.evaluate(() => window.triggerSettingsUpdate({ ...window.collectionSettings, uiTheme: 'dark', minimalMode: false }));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !document.documentElement.classList.contains('minimal-mode'));
    await page.evaluate(() => window.triggerSettingsUpdate({ ...window.collectionSettings, uiTheme: 'light', minimalMode: true }));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.evaluate(() => {
      sessionStorage.removeItem('collectionUiTheme');
      sessionStorage.removeItem('collectionMinimalMode');
    });
    checks++;

    // 2. Options light WCAG AA contrast & mobile layout (1100px, 600px, 320px)
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      localStorage.setItem('settings', JSON.stringify({ ...s, uiTheme: 'light', minimalMode: false }));
      localStorage.setItem('syncHistory', JSON.stringify([
        { id: 'h1', ts: Date.now(), kind: 'classes', action: 'sync', calendarId: 'primary', counts: { created: 2, updated: 0, deleted: 0 }, state: 'done', error: '' },
        { id: 'h2', ts: Date.now() - 60000, kind: 'exams', action: 'sync', calendarId: 'primary', counts: { created: 0, updated: 0, deleted: 0 }, state: 'cancelled', error: '' },
        { id: 'h3', ts: Date.now() - 120000, kind: 'all', action: 'purge', calendarId: 'primary', counts: { created: 0, updated: 0, deleted: 1 }, state: 'error', error: 'Simulated error' }
      ]));
    });
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.evaluate(() => {
      document.getElementById('oauthWizard').open = true;
      document.getElementById('syncHistoryPanel').open = true;
    });
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await noOverflow();
      await assertContrast('#syncHistoryPanel summary', 'rgb(255, 255, 255)');
      await assertContrast('.history-counts', 'rgb(245, 250, 249)');
      await assertContrast('#oauthWizard summary', 'rgb(255, 255, 255)');
      await assertContrast('#wizardStep1 .wizard-step-body', 'rgb(245, 250, 249)');
      await assertContrast('.filter-modes legend', 'rgb(255, 255, 255)');
      await assertContrast('.portal-security-note', 'rgb(255, 255, 255)');
      await assertContrast('.filter-setting-copy label', 'rgb(242, 247, 247)');
      await assertContrast('.filter-toggle strong', 'rgb(242, 247, 247)');
      await assertLightSurface('.history-kind');
      await assertLightSurface('.history-kind.is-exam');
      await assertLightSurface('.history-kind.is-purge');
      await assertLightSurface('.history-status');
      await assertLightSurface('.history-status.is-cancelled');
      await assertLightSurface('.history-status.is-error');
      const filterToggleBg = await page.locator('.filter-toggle').first().evaluate(el => getComputedStyle(el).backgroundColor);
      assert.equal(filterToggleBg, 'rgba(0, 0, 0, 0)', `.filter-toggle must be transparent in light mode, got ${filterToggleBg}`);
    }
    await page.locator('.filter-mode-options label').first().hover();
    await assertContrast('.filter-mode-options input:checked+span', 'rgb(11, 122, 117)');
    for (const mobileWidth of [600, 320]) {
      await page.setViewportSize({ width: mobileWidth, height: 820 });
      const filterBtnWidth = await page.locator('.filter-composer .btn').evaluate(el => el.getBoundingClientRect().width);
      assert(filterBtnWidth >= 200, `Expected .filter-composer .btn width >= 200px at ${mobileWidth}px, got ${filterBtnWidth}`);
    }
    checks++;

    // 3. Popup light WCAG AA contrast (320px: signed-out inline sign-in form + loaded schedule)
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('http://localhost/popup.html');
    await page.evaluate(() => {
      sessionStorage.clear();
      window.setMockApiState({ authenticated: false, session: null, weeks: null, failCode: '', slow: false });
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 6, language: 'en', uiTheme: 'light', minimalMode: false,
        upcomingOnly: false, showRoomHelper: true, freshnessDays: 7,
        subjects: { '501042': { color: 'tomato', name: 'PPLT', note: 'Lab seat 12' } }
      }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.body.dataset.stage === 'signin');
    await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
    await noOverflow();
    await assertContrast('#popupSignInTitle', 'rgb(255, 255, 255)');
    await assertContrast('.popup-signin-hint', 'rgb(255, 255, 255)');
    await assertContrast('.popup-signin-field label', 'rgb(255, 255, 255)');
    await assertContrast('#popupSignInBtn', 'rgb(11, 122, 117)');

    await page.locator('#popupStudentId').fill('52200123');
    await page.locator('#popupPassword').fill('ValidPass#99');
    await page.locator('#popupSignInBtn').click();
    await page.locator('#popupAccountBar').waitFor({ state: 'visible' });
    await assertContrast('#popupAccountName', 'rgb(255, 255, 255)');

    await fetchPopupClasses([base, { ...base, code: '502044', name: 'Tổ chức máy tính', note: 'Bring lab notes', periodEnd: 4 }]);
    if (!(await page.locator('#scheduleContainer').evaluate(el => el.open))) {
      await page.locator('#scheduleLabel').click();
    }
    await noOverflow();
    await page.locator('#popupTermRow').waitFor({ state: 'visible' });
    await assertContrast('#popupTermRow label', 'rgb(255, 255, 255)');
    await assertLightSurface('#popupTermSelect', 'rgb(255, 255, 255)');
    await assertContrast('.section-label', 'rgb(255, 255, 255)');
    await assertContrast('.day-view-tools>span', 'rgb(255, 255, 255)');
    await assertContrast('.week-day-name', 'rgb(231, 244, 243)');
    await assertContrast('.class-card .class-name', 'rgb(255, 255, 255)');
    await assertContrast('.badge.room', 'rgb(255, 255, 255)');
    await assertContrast('.destination-description', 'rgb(242, 247, 247)');
    await assertLightSurface('.week-day-name', 'rgb(231, 244, 243)');
    await assertLightSurface('.badge.subject-note');
    await assertLightSurface('.badge.conflict');
    await assertLightSurface('.overlap-warning');
    await page.locator('#kindClassesBtn').hover();
    await assertContrast('#kindClassesBtn', 'rgb(11, 122, 117)');
    await page.evaluate(() => { window.mockApiState.weeks = null; });
    checks++;

    // 4. Collection light WCAG AA contrast (#tdtuAuthDialog + collecting step + 1100px & 320px ready Agenda/Grid + .scope-row wrap)
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('collectionUiTheme', 'light');
      sessionStorage.setItem('collectionMinimalMode', '0');
      window.setMockApiState({ authenticated: false, session: null, slow: false });
    });
    await page.goto('http://localhost/collection.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.locator('#tdtuAuthDialog').waitFor({ state: 'visible' });
    await assertLightSurface('#authDialogTitle', 'rgb(255, 255, 255)');
    await assertLightSurface('#authDialogHint', 'rgb(255, 255, 255)');
    await assertContrast('#tdtuAuthDialog .vault-unlock-label', 'rgb(255, 255, 255)');
    await assertContrast('#authSubmitBtn', 'rgb(11, 122, 117)');
    await page.locator('#authCancelBtn').click();
    await page.locator('#tdtuAuthDialog').waitFor({ state: 'hidden' });
    await page.locator('.review-step-label').first().waitFor({ state: 'visible' });
    await assertLightSurface('.review-step-label', 'rgb(255, 255, 255)');

    await page.evaluate(() => {
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{
          range: { from: '2026-11-09', to: '2026-11-16' },
          classes: [
            { name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', note: 'Bring lab notes', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
            { name: 'Giải thuật', engName: 'Algorithms', code: '502044', room: 'B204', group: 'Nhóm 2', dayOfWeek: 1, periodStart: 2, periodEnd: 4, exactDate: '2026-11-09' }
          ]
        }],
        examTabs: [],
        scope: {
          portalOptions: {
            classes: {
              terms: [
                { value: '20261', label: 'HK1/2026-2027', selected: true },
                { value: '20262', label: 'HK2/2026-2027', selected: false }
              ],
              weeks: [
                { value: '1', label: 'Week 1 (09/11/2026)', fromIso: '2026-11-09', selected: true }
              ]
            },
            exams: { terms: [] }
          },
          selectedTermId: { classes: '20261', exams: '' },
          selectedStartIso: '2026-11-09',
          scopeWeeksCount: 4
        },
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.querySelectorAll('.agenda-class').length >= 2);
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await noOverflow();
      await assertContrast('.review-heading h2', 'rgb(242, 247, 247)');
      await assertContrast('.agenda-day h3', 'rgb(242, 247, 247)');
      await assertContrast('.agenda-class .class-name', 'rgb(255, 255, 255)');
      await assertContrast('.agenda-time', 'rgb(255, 255, 255)');
      await assertLightSurface('.week-summary-chip');
      await assertLightSurface('.week-summary-chip.muted');
      await assertLightSurface('.badge.room');
      await assertLightSurface('.badge.note');
      await assertLightSurface('.overlap-warning');
      await assertContrast('.review-week-item', 'rgb(255, 255, 255)');
    }
    const scopeRowWrap = await page.locator('.scope-row').evaluate(el => getComputedStyle(el).flexWrap);
    assert.equal(scopeRowWrap, 'wrap', `Expected .scope-row flex-wrap: wrap, got ${scopeRowWrap}`);
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.locator('#viewGridBtn').click();
    await page.locator('.grid-period-tag').first().waitFor({ state: 'visible' });
    await assertContrast('.grid-period-tag', 'rgb(231, 244, 243)');
    await assertContrast('.grid-period-time', 'rgb(231, 244, 243)');
    await assertLightSurface('.grid-block');
    await assertContrast('.grid-block-title', 'rgb(255, 255, 255)');
    await page.evaluate(() => {
      sessionStorage.removeItem('collectionUiTheme');
      sessionStorage.removeItem('collectionMinimalMode');
    });
    checks++;

    // 5. Dark-mode WCAG 1.4.11 non-text contrast (>= 3.0:1, >= 7.0:1) across Options, Popup, and Collection
    async function assertFillContrast(fgSel, bgSel, minRatio = 7.0) {
      const info = await page.evaluate(({ fgSelector, bgSelector }) => {
        const fgEl = document.querySelector(fgSelector);
        const bgEl = document.querySelector(bgSelector);
        if (!fgEl || !bgEl) return { missing: true };
        const parseRgb = str => {
          const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
          if (!m) return null;
          return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
        };
        const lum = ({ r, g, b }) => [r, g, b].map(v => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
        const fg = parseRgb(getComputedStyle(fgEl).backgroundColor);
        const bg = parseRgb(getComputedStyle(bgEl).backgroundColor);
        const l1 = Math.max(lum(fg), lum(bg));
        const l2 = Math.min(lum(fg), lum(bg));
        return {
          ratio: (l1 + 0.05) / (l2 + 0.05),
          fg: getComputedStyle(fgEl).backgroundColor,
          bg: getComputedStyle(bgEl).backgroundColor
        };
      }, { fgSelector: fgSel, bgSelector: bgSel });
      assert(!info.missing, `Fill contrast target missing: ${fgSel} / ${bgSel}`);
      assert(info.ratio >= 3.0, `WCAG 1.4.11 contrast failure on ${fgSel} over ${bgSel}: ${info.ratio.toFixed(2)}:1 < 3.0:1 (fg=${info.fg}, bg=${info.bg})`);
      assert(info.ratio >= minRatio, `Fill contrast failure on ${fgSel} over ${bgSel}: ${info.ratio.toFixed(2)}:1 < ${minRatio}:1 (fg=${info.fg}, bg=${info.bg})`);
      return info;
    }

    await page.setViewportSize({ width: 1100, height: 820 });
    await page.goto('http://localhost/options.html');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      localStorage.setItem('settings', JSON.stringify({
        ...s,
        uiTheme: 'dark',
        minimalMode: false,
        blacklist: [{ type: 'code', match: '501042' }]
      }));
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !!document.querySelector('.hidden-rule>.ui-icon'));
    await assertContrast('.hidden-rule>.ui-icon', 'rgb(13, 34, 40)', 7.0);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('http://localhost/popup.html');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      localStorage.setItem('settings', JSON.stringify({ ...s, uiTheme: 'dark', minimalMode: false }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
      const session = { mssv: '52200123', fullName: 'Nguyen Van A', email: '52200123@student.tdtu.edu.vn', hasSecondMajor: false, authenticatedAt: Date.now() };
      window.setMockApiState({ authenticated: true, session, slow: false });
      sessionStorage.setItem('ext_session_tdtuApiSession', JSON.stringify({ token: 'tok-dark', ...session }));
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !!document.body.dataset.stage);
    await fetchPopupClasses([base, { ...base, code: '502044', name: 'Tổ chức máy tính', periodEnd: 4 }]);
    await page.locator('.week-day.has-classes:not([aria-pressed="true"]) .week-day-dot').first().waitFor({ state: 'visible' });
    await assertFillContrast(
      '.week-day.has-classes:not([aria-pressed="true"]) .week-day-dot',
      '.week-day.has-classes:not([aria-pressed="true"])',
      7.0
    );
    await page.evaluate(() => { window.mockApiState.weeks = null; });

    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.setItem('collectionUiTheme', 'dark');
      sessionStorage.setItem('collectionMinimalMode', '0');
    });
    await page.goto('http://localhost/collection.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && !!document.querySelector('.week-day.has-classes:not([aria-pressed="true"]) .week-day-dot'));
    await assertFillContrast(
      '.week-day.has-classes:not([aria-pressed="true"]) .week-day-dot',
      '.week-day.has-classes:not([aria-pressed="true"])',
      7.0
    );
    await page.evaluate(() => {
      sessionStorage.removeItem('collectionUiTheme');
      sessionStorage.removeItem('collectionMinimalMode');
    });
    checks++;

    // 6. Reduced motion (prefers-reduced-motion: reduce) and #animateMascot toggle
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => !!document.querySelector('#animateMascot'));
    assert.equal(await page.locator('#animateMascot').isChecked(), true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedState = await page.evaluate(() => ({
      notesDisplay: getComputedStyle(document.querySelector('.ambient-notes')).display,
      eyesAnim: getComputedStyle(document.querySelector('.mascot-eyes')).animationName
    }));
    assert.equal(reducedState.notesDisplay, 'none');
    assert.equal(reducedState.eyesAnim, 'none');
    await page.emulateMedia({ reducedMotion: null });
    await page.locator('#animateMascot').uncheck();
    await page.waitForFunction(() => document.body.classList.contains('motion-off') && JSON.parse(localStorage.getItem('settings') || '{}').animateMascot === false);
    const motionOffState = await page.evaluate(() => {
      const dialog = document.querySelector('.format-dialog');
      dialog.showModal();
      const dialogStyle = getComputedStyle(dialog);
      const backdropStyle = getComputedStyle(dialog, '::backdrop');
      const result = {
        notesDisplay: getComputedStyle(document.querySelector('.ambient-notes')).display,
        eyesAnim: getComputedStyle(document.querySelector('.mascot-eyes')).animationName,
        dialogTransition: dialogStyle.transitionProperty,
        dialogDuration: dialogStyle.transitionDuration,
        backdropTransition: backdropStyle.transitionProperty,
        backdropDuration: backdropStyle.transitionDuration
      };
      dialog.close();
      return result;
    });
    assert.equal(motionOffState.notesDisplay, 'none');
    assert.equal(motionOffState.eyesAnim, 'none');
    assert.equal(motionOffState.dialogTransition, 'none', `Expected .motion-off .format-dialog transitionProperty === 'none', got ${motionOffState.dialogTransition}`);
    assert.equal(motionOffState.dialogDuration, '0s', `Expected .motion-off .format-dialog transitionDuration === '0s', got ${motionOffState.dialogDuration}`);
    assert.equal(motionOffState.backdropTransition, 'none', `Expected .motion-off .format-dialog::backdrop transitionProperty === 'none', got ${motionOffState.backdropTransition}`);
    assert.equal(motionOffState.backdropDuration, '0s', `Expected .motion-off .format-dialog::backdrop transitionDuration === '0s', got ${motionOffState.backdropDuration}`);
    await page.locator('#animateMascot').check();
    await page.waitForFunction(() => !document.body.classList.contains('motion-off') && JSON.parse(localStorage.getItem('settings') || '{}').animateMascot === true);
    checks++;

    // 7. Modern CSS Task 4 checks: WCAG 2.5.8 target sizing (>= 24x24), forced-color-adjust on swatches, no root overflow lock on modal open, and light-dark() exact token parity
    async function resolveTokenColors() {
      return page.evaluate(() => {
        const resolve = token => {
          const probe = document.createElement('span');
          probe.style.color = `var(${token})`;
          document.body.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        };
        const rootStyle = getComputedStyle(document.documentElement);
        return {
          colorScheme: rootStyle.colorScheme,
          rawBgCanvas: rootStyle.getPropertyValue('--bg-canvas').trim(),
          bgCanvas: resolve('--bg-canvas'),
          ink: resolve('--ink'),
          dangerInk: resolve('--danger-ink')
        };
      });
    }

    // 7a. Verify exact computed Dark & Light token colors under light-dark()
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.goto('http://localhost/options.html');
    await page.locator('#uiTheme').waitFor({ timeout: 2500 });
    await page.locator('#uiTheme').selectOption('dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    const darkTokens = await resolveTokenColors();
    assert.match(darkTokens.rawBgCanvas, /light-dark\(/, `Expected --bg-canvas to use light-dark(), got "${darkTokens.rawBgCanvas}"`);
    assert.equal(darkTokens.bgCanvas, 'rgb(13, 34, 40)');
    assert.equal(darkTokens.ink, 'rgb(232, 250, 246)');
    assert.equal(darkTokens.dangerInk, 'rgb(255, 199, 223)');

    await page.locator('#uiTheme').selectOption('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    const lightTokens = await resolveTokenColors();
    assert.equal(lightTokens.bgCanvas, 'rgb(242, 247, 247)');
    assert.equal(lightTokens.ink, 'rgb(15, 43, 48)');
    assert.equal(lightTokens.dangerInk, 'rgb(157, 23, 77)');

    // 7b. Popup: .popup-color-btn >= 24x24, .color-swatch forcedColorAdjust === 'none', #exportDialog does not lock root overflow
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('http://localhost/popup.html');
    await page.evaluate(() => {
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 6, language: 'en', uiTheme: 'dark', minimalMode: false,
        upcomingOnly: false, showRoomHelper: true, freshnessDays: 7
      }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
      const session = { mssv: '52200123', fullName: 'Nguyen Van A', email: '52200123@student.tdtu.edu.vn', hasSecondMajor: false, authenticatedAt: Date.now() };
      window.setMockApiState({ authenticated: true, session, slow: false });
      sessionStorage.setItem('ext_session_tdtuApiSession', JSON.stringify({ token: 'tok-7b', ...session }));
    });
    await page.reload();
    await page.waitForFunction(() => !!document.body.dataset.stage);
    await fetchPopupClasses([base]);
    if (!(await page.locator('#scheduleContainer').evaluate(el => el.open))) {
      await page.locator('#scheduleLabel').click();
    }
    const popupColorRect = await page.locator('.popup-color-btn').first().evaluate(el => {
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    });
    assert(popupColorRect.width >= 24 && popupColorRect.height >= 24, `Expected .popup-color-btn >= 24x24, got ${popupColorRect.width}x${popupColorRect.height}`);

    await page.locator('.popup-color-btn').first().click();
    await page.locator('#colorPopover').waitFor({ state: 'visible' });
    const swatchForcedAdjust = await page.locator('#colorPopoverGrid .color-swatch').first().evaluate(el => getComputedStyle(el).forcedColorAdjust);
    assert.equal(swatchForcedAdjust, 'none', `Expected .color-swatch forcedColorAdjust === 'none', got ${swatchForcedAdjust}`);
    await page.keyboard.press('Escape');
    await page.locator('#colorPopover').waitFor({ state: 'hidden' });

    await page.locator('#downloadBtn').click();
    await page.locator('#exportDialog').waitFor({ state: 'visible' });
    const popupRootOverflow = await page.evaluate(() => getComputedStyle(document.documentElement).overflow);
    assert.notEqual(popupRootOverflow, 'hidden', 'Opening #exportDialog on popup.html must not set root overflow: hidden');
    await page.keyboard.press('Escape');
    await page.locator('#exportDialog').waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.mockApiState.weeks = null; });

    // 7c. Collection: .agenda-color-btn >= 24x24, #exportDialog does not lock root overflow
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.setItem('collectionUiTheme', 'dark');
      sessionStorage.setItem('collectionMinimalMode', '0');
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{
          range: { from: '2026-11-09', to: '2026-11-16' },
          classes: [{ ...{ name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' } }]
        }],
        examTabs: [],
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.goto('http://localhost/collection.html');
    await page.waitForFunction(() => document.querySelectorAll('.agenda-color-btn').length >= 1);
    const agendaColorRect = await page.locator('.agenda-color-btn').first().evaluate(el => {
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    });
    assert(agendaColorRect.width >= 24 && agendaColorRect.height >= 24, `Expected .agenda-color-btn >= 24x24, got ${agendaColorRect.width}x${agendaColorRect.height}`);

    await page.locator('#downloadAllBtn').click();
    await page.locator('#exportDialog').waitFor({ state: 'visible' });
    const collectionRootOverflow = await page.evaluate(() => getComputedStyle(document.documentElement).overflow);
    assert.notEqual(collectionRootOverflow, 'hidden', 'Opening #exportDialog on collection.html must not set root overflow: hidden');
    await page.keyboard.press('Escape');
    await page.locator('#exportDialog').waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      sessionStorage.removeItem('collectionUiTheme');
      sessionStorage.removeItem('collectionMinimalMode');
    });
    checks++;

    assert.deepEqual(errors, []);
    return { checks, errors, artifactDir: outDir };
  } finally {
    await context.close();
    if (ownBrowser) await browser.close();
  }
}

if (require.main === module) {
  run()
    .then(({ checks, artifactDir }) => {
      console.log(`PASS: theme-contrast E2E (${checks} checks, 0 page errors, 0 overflow). Artifacts: ${artifactDir}`);
    })
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { run };
