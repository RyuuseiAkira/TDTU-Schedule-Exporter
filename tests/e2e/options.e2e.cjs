// tests/e2e/options.e2e.cjs — Isolated Settings/Options E2E suite (IA, autosave, subjects, filters, Portal Vault, backup, templates, OAuth wizard, auto-recheck, purge, sync history).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, launchBrowser, createExtensionPage } = require('../helpers/browser-harness.cjs');

async function run({ browser: sharedBrowser, artifactDir } = {}) {
  const ownBrowser = !sharedBrowser;
  const browser = sharedBrowser || await launchBrowser();
  const { context, page, errors, noOverflow, artifactDir: outDir } = await createExtensionPage(browser, {
    viewport: { width: 1100, height: 850 },
    artifactDir
  });
  let checks = 0;

  try {
    // Seed initial Settings & Sync History on http://localhost origin before testing options.html
    await page.goto('http://localhost/options.html');
    await page.evaluate(() => {
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 6,
        language: 'en',
        upcomingOnly: false,
        showRoomHelper: true,
        freshnessDays: 7,
        skippedSessions: ['2099-12-09|501042|1|3', '2099-12-10|502044|4|6']
      }));
      localStorage.setItem('syncHistory', JSON.stringify([
        { id: 'h-1', ts: Date.now() - 300000, kind: 'classes', action: 'sync', calendarId: 'primary', counts: { created: 4, updated: 1, unchanged: 2, deleted: 0 }, state: 'done', error: '' },
        { id: 'h-2', ts: Date.now() - 3600000, kind: 'all', action: 'purge', calendarId: 'primary', counts: { created: 0, updated: 0, unchanged: 0, deleted: 2 }, state: 'done', error: '' }
      ]));
    });
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);

    // 1. 6-section IA scrollspy + semantic landmarks + Schema v6 preferences save cleanly
    assert.equal(await page.locator('main#settings-main').count(), 1);
    assert.equal(await page.locator('main#settings-main > section[tabindex="-1"]').count(), 6);
    assert.equal(await page.locator('.skip-link').getAttribute('href'), '#settings-main');
    assert.equal(await page.locator('#subjectSearchWrap').evaluate(el => el.tagName), 'SEARCH');
    assert.equal(await page.locator('#subjectSearchWrap').getAttribute('role'), 'search');
    assert.deepEqual(
      await page.locator('.settings-nav a').evaluateAll(els => els.map(el => el.getAttribute('href'))),
      ['#appearance', '#colors', '#portal', '#classes', '#calendar', '#backup-section']
    );
    assert.equal(await page.locator('.settings-nav [aria-current=location]').getAttribute('href'), '#appearance');
    await page.locator('#calendar').scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const cal = document.querySelector('#calendar');
      window.scrollTo(0, cal.offsetTop - 40);
    });
    await page.waitForFunction(() => document.querySelector('.settings-nav [aria-current=location]')?.getAttribute('href') === '#calendar');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('.settings-nav [aria-current=location]')?.getAttribute('href') === '#backup-section');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('.settings-nav [aria-current=location]')?.getAttribute('href') === '#appearance');

    await page.locator('#titleFormat').selectOption('code-vi');
    await page.locator('#classReminder').selectOption('15');
    await page.locator('#examReminder').selectOption('60');
    await page.locator('#defaultViewMode').selectOption('grid');
    await page.locator('#pngTheme').selectOption('light');
    await page.locator('#subjects select.subject-reminder').first().selectOption('30');
    await page.locator('#subjects input.subject-note').first().fill('Dr. Minh · Lab seat 12');
    assert.equal(await page.locator('#weeksToCollect').isDisabled(), false);
    assert.equal(await page.locator('#showPastSemesters').isChecked(), false);
    await page.locator('#showPastSemesters').check();
    assert.equal(await page.locator('#defaultSemester').inputValue(), 'auto');
    await page.locator('#defaultSemester').selectOption('hk2');
    await page.locator('#weeksToCollect').fill('16');
    await page.locator('#weeksToCollect').dispatchEvent('input');
    await page.locator('#showRoomHelper').uncheck();
    await page.locator('#freshnessDays').selectOption('3');
    await page.waitForFunction(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      return s.freshnessDays === 3 && s.weeksToCollect === 16 && s.showPastSemesters === true && s.defaultSemester === 'hk2' && s.showRoomHelper === false;
    });
    const savedV5 = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')));
    assert.equal(savedV5.schemaVersion, 6);
    assert.equal(savedV5.titleFormat, 'code-vi');
    assert.equal(savedV5.classReminder, '15');
    assert.equal(savedV5.examReminder, '60');
    assert.equal(savedV5.defaultViewMode, 'grid');
    assert.equal(savedV5.pngTheme, 'light');
    assert.equal(savedV5.weeksToCollect, 16);
    assert.equal(savedV5.showPastSemesters, true);
    assert.equal(savedV5.defaultSemester, 'hk2');
    assert.equal(savedV5.showRoomHelper, false);
    assert.equal(savedV5.freshnessDays, 3);
    const firstCodeKey = Object.keys(savedV5.subjects)[0];
    assert.equal(savedV5.subjects[firstCodeKey].reminder, '30');
    assert.equal(savedV5.subjects[firstCodeKey].note, 'Dr. Minh · Lab seat 12');
    await page.locator('#showRoomHelper').check();
    await page.locator('#freshnessDays').selectOption('7');
    checks++;

    // 2. Autosave must not drop focus while typing in #subjects
    const firstNameInput = page.locator('#subjects input.name').first();
    await firstNameInput.focus();
    await firstNameInput.fill('');
    await firstNameInput.type('Updated Note');
    await page.waitForFunction(k => JSON.parse(localStorage.getItem('settings') || '{}').subjects?.[k]?.name === 'Updated Note', firstCodeKey);
    assert.equal(await firstNameInput.evaluate(el => el === document.activeElement), true, 'autosave must preserve active input focus');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeKey].name, 'Updated Note');
    checks++;

    // 3. Auto-assign colors & Palette preset preserve subject notes & reminders
    await page.locator('#autoAssignColorsBtn').click();
    await page.locator('#palettePreset').selectOption('calm');
    await page.locator('#applyPresetBtn').click();
    await page.waitForFunction(k => JSON.parse(localStorage.getItem('settings') || '{}').subjects?.[k]?.color === 'sage', firstCodeKey);
    const afterPreset = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')));
    assert.equal(afterPreset.subjects[firstCodeKey].color, 'sage');
    assert.equal(afterPreset.subjects[firstCodeKey].reminder, '30');
    assert.equal(afterPreset.subjects[firstCodeKey].note, 'Dr. Minh · Lab seat 12');
    checks++;

    // 4. Skipped sessions expandable block: per-item restore & restore all
    await page.locator('#skippedSessionsBlock').waitFor({ state: 'visible' });
    assert.match(await page.locator('#skippedSessionsCount').innerText(), /2/);
    assert.equal(await page.locator('#skippedSessionsList li').count(), 2);
    assert.match(await page.locator('#skippedSessionsList li').first().innerText(), /2099-12-09 · 501042 · P1–3/);
    await page.locator('#skippedSessionsList li button').first().click();
    await page.waitForFunction(() => document.querySelectorAll('#skippedSessionsList li').length === 1);
    assert.deepEqual(
      await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).skippedSessions),
      ['2099-12-10|502044|4|6']
    );
    await page.locator('#restoreAllSkippedBtn').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBlock').hidden === true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'upcomingOnly');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).skippedSessions), []);
    checks++;

    // 5. Sync History panel rendering & Clear History
    await page.locator('#syncHistoryPanel summary').click();
    assert.equal(await page.locator('#syncHistoryPanel').evaluate(el => el.open), true);
    assert.equal(await page.locator('#historyCountBadge').innerText(), '2');
    assert.equal(await page.locator('#syncHistoryList .history-item').count(), 2);
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `options-v5-en-${width}.png`), fullPage: true });
    }
    await page.locator('#clearHistoryBtn').click();
    await page.waitForFunction(() => document.querySelector('#historyCountBadge').textContent === '0');
    assert.equal(await page.locator('#syncHistoryList .history-item').count(), 0);
    checks++;

    // 6. Case-insensitive duplicate code warning & no silent overwrite of earlier row
    const inputs = page.locator('#subjects input.code');
    const firstCodeVal = await inputs.first().inputValue();
    const firstColorBeforeDup = JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeVal].color;
    await page.evaluate(() => {
      const set = chrome.storage.local.set;
      window.__origSetForDup = set;
      window.__dupSaveCount = 0;
      chrome.storage.local.set = async payload => {
        try { return await set(payload); }
        finally { if (payload?.settings) window.__dupSaveCount++; }
      };
    });
    await inputs.nth(1).fill(firstCodeVal.toLowerCase());
    assert(await page.locator('#duplicateCodes').isVisible());
    assert.equal(await inputs.first().evaluate(el => el.style.borderColor), '');
    await page.waitForFunction(() => window.__dupSaveCount >= 1);
    await page.evaluate(() => {
      if (window.__origSetForDup) {
        chrome.storage.local.set = window.__origSetForDup;
        delete window.__origSetForDup;
      }
    });
    assert.equal(
      JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeVal].color,
      firstColorBeforeDup,
      'duplicate subject code must not overwrite earlier row color'
    );
    await inputs.nth(1).fill('UNIQUE99');
    assert(!(await page.locator('#duplicateCodes').isVisible()));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').subjects?.UNIQUE99?.color === 'peacock');
    const afterUnique = JSON.parse(await page.evaluate(() => localStorage.getItem('settings')));
    assert.equal(afterUnique.subjects[firstCodeVal].color, firstColorBeforeDup);
    assert.equal(afterUnique.subjects.UNIQUE99.color, 'peacock');
    checks++;

    // 7. Import subjects from cached schedule + live subject search (>4 subjects)
    assert.equal(await page.locator('#subjectSearchInput').isVisible(), false);
    await page.evaluate(() => {
      localStorage.setItem('cachedSchedule', JSON.stringify({
        updatedAt: Date.now(),
        classes: [
          { name: 'Software Engineering', code: '503001', room: 'C201', dayOfWeek: 2, periodStart: 1, periodEnd: 3, exactDate: '2099-12-10' }
        ],
        exams: [
          { key: '136|final|503002||1', name: 'Computer Networks', code: '503002', room: 'F102', start: '2099-12-20T08:00:00', end: '2099-12-20T09:30:00' }
        ]
      }));
    });
    await page.locator('#importCachedSubjectsBtn').click();
    await page.waitForFunction(() => /Imported 2 subject/.test(document.querySelector('#saved')?.textContent || ''));
    const afterCachedImport = JSON.parse(await page.evaluate(() => localStorage.getItem('settings')));
    assert.equal(afterCachedImport.subjects['503001']?.name, 'Software Engineering');
    assert.ok(afterCachedImport.subjects['503001']?.color);
    assert.equal(afterCachedImport.subjects['503002']?.name, 'Computer Networks');
    await page.locator('#subjectSearchInput').waitFor({ state: 'visible' });
    await page.locator('#subjectSearchInput').fill('503001');
    assert.equal(await page.locator('#subjects .row:visible').count(), 1);
    assert.equal(Object.keys(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects).length, 5);
    await page.locator('#subjectSearchInput').fill('');
    assert.equal(await page.locator('#subjects .row:visible').count(), 5);
    await page.locator('#importCachedSubjectsBtn').click();
    await page.waitForFunction(() => /No new subjects/.test(document.querySelector('#saved')?.textContent || ''));
    checks++;

    // 8. Client ID + opt-in Browse calendars picker for main & exam calendars + create dedicated calendar
    assert.equal(await page.locator('#clientId').getAttribute('aria-describedby'), null);
    await page.locator('#clientId').fill('invalid');
    assert.equal(await page.locator('#clientId').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#clientId').getAttribute('aria-describedby'), 'clientIdHint');
    assert.equal(await page.locator('#clientIdHint').isVisible(), true);
    assert.equal(await page.locator('#clientIdHint').evaluate(el => el.style.display), '');
    await page.locator('#clientId').fill('12345-demo.apps.googleusercontent.com');
    assert.equal(await page.locator('#clientIdHint').isVisible(), false);
    assert.equal(await page.locator('#clientId').getAttribute('aria-describedby'), null);
    await page.locator('#browseCalendars').click();
    await page.locator('#calendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#calendarPicker').selectOption('tdtu-cal@group.calendar.google.com');
    assert.equal(await page.locator('#calendarId').inputValue(), 'tdtu-cal@group.calendar.google.com');
    await page.locator('#browseExamCalendars').click();
    await page.locator('#examCalendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#examCalendarPicker').selectOption('tdtu-exams@group.calendar.google.com');
    assert.equal(await page.locator('#examCalendarId').inputValue(), 'tdtu-exams@group.calendar.google.com');
    await page.locator('#createCalendarBtn').click();
    await page.waitForFunction(() => document.querySelector('#calendarId')?.value === 'created-tdtu@group.calendar.google.com');
    assert.equal(await page.evaluate(() => window.lastCreateCalendarMsg?.type), 'calendar:create');
    assert.match(await page.locator('#saved').innerText(), /Created “TDTU Schedule” calendar/);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).calendarId, 'created-tdtu@group.calendar.google.com');
    checks++;

    // 9. Two-step Manage synced events (Scan -> Remove synced events)
    await page.locator('#scanPurgeBtn').click();
    await page.locator('#executePurgeBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('#executePurgeBtn').innerText(), /Remove 4 synced events/);
    await page.locator('#executePurgeBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.locator('#confirmDialogConfirmBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    await page.locator('#purgeStatus').filter({ hasText: 'Removed 4 synced event(s)' }).waitFor();
    assert.equal(await page.locator('#executePurgeBtn').isVisible(), false);
    checks++;

    // 10. Settings JSON Export (v6, excludes clientId) & Import
    const exportWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportSettingsBtn').click();
    const exportDl = await exportWait;
    const exportedJson = JSON.parse(fs.readFileSync(await exportDl.path(), 'utf8'));
    assert.equal(exportedJson.version, 6);
    assert.equal('clientId' in exportedJson.settings, false);
    assert.equal(exportedJson.settings.defaultSemester, 'hk2');
    exportedJson.settings.weeksToCollect = 12;
    const importPath = path.join(outDir, 'test-import-v5.json');
    fs.writeFileSync(importPath, JSON.stringify(exportedJson));
    await page.locator('#importSettingsFile').setInputFiles(importPath);
    await page.waitForFunction(() => document.querySelector('#weeksToCollect').value === '12');
    assert.match(await page.locator('#saved').innerText(), /Imported \d+ subject\(s\) and \d+ filter rule\(s\)/);
    assert.match(await page.locator('#backup-section .hint').innerText(), /saved TDTU login/);
    assert.equal(await page.locator('#clientId').inputValue(), '12345-demo.apps.googleusercontent.com');
    checks++;

    // 11-14. EN + VI responsive screenshots (320px, 1100px)
    for (const language of ['en', 'vi']) {
      await page.locator('#language').selectOption(language);
      for (const width of [320, 1100]) {
        await page.setViewportSize({ width, height: 850 });
        await noOverflow();
        await page.screenshot({ path: path.join(outDir, `settings-${language}-${width}.png`), fullPage: true });
        checks++;
      }
    }

    // 15. CSP & Accessibility sanity + #togglePortalPassword EN/VI label toggle
    await page.locator('#language').selectOption('en');
    await page.setViewportSize({ width: 1100, height: 850 });
    assert.equal(fs.readFileSync(path.join(ROOT, 'options.html'), 'utf8').includes(' style="'), false);
    assert.equal(await page.locator('#portalVaultStatus').getAttribute('aria-live'), 'polite');
    assert.equal(await page.locator('#copyRedirect').getAttribute('type'), 'button');
    assert.equal(await page.locator('#reset').getAttribute('type'), 'button');
    assert.equal(await page.locator('#addRow').getAttribute('type'), 'button');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-label'), 'Show password');
    await page.locator('#togglePortalPassword').click();
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'text');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-label'), 'Hide password');
    await page.locator('#language').selectOption('vi');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-label'), 'Ẩn mật khẩu');
    await page.locator('#togglePortalPassword').click();
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'password');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-label'), 'Hiện mật khẩu');
    await page.locator('#language').selectOption('en');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-label'), 'Show password');

    // Rapid double-click on #copyRedirect announces via #saved without premature label flicker
    await page.evaluate(() => {
      window.__copiedTexts = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedTexts.push(text); } }
      });
    });
    await page.locator('#copyRedirect').click();
    await page.waitForFunction(() => /copied/i.test(document.querySelector('#saved')?.textContent || ''));
    const firstCopyNotice = await page.locator('#saved').evaluate(el => el.textContent);
    assert.equal(await page.locator('#copyRedirect').innerText(), 'Copied ✓');
    await page.waitForTimeout(700);
    await page.locator('#copyRedirect').click();
    await page.waitForFunction(prev => {
      const text = document.querySelector('#saved')?.textContent || '';
      return /copied/i.test(text) && text !== prev;
    }, firstCopyNotice);
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#copyRedirect').innerText(), 'Copied ✓', 'second click must clear first reset timer via WeakMap');
    await page.waitForFunction(() => document.querySelector('#copyRedirect')?.textContent === 'Copy', null, { timeout: 2500 });
    assert.equal(await page.evaluate(() => window.__copiedTexts.length), 2);

    // Dynamic error aria-describedby on #portalStudentId and #filterMatch
    assert.equal(await page.locator('#portalStudentId').getAttribute('aria-describedby'), null);
    await page.locator('#savePortalLoginBtn').click();
    assert.equal(await page.locator('#portalStudentId').getAttribute('aria-describedby'), 'portalLoginError');
    await page.locator('#portalStudentId').fill('5');
    assert.equal(await page.locator('#portalStudentId').getAttribute('aria-describedby'), null);
    await page.locator('#portalStudentId').fill('');

    assert.equal(await page.locator('#filterMatch').getAttribute('aria-describedby'), 'filterCombinedHint');
    await page.locator('#addBlack').click();
    assert.equal(await page.locator('#filterMatch').getAttribute('aria-describedby'), 'filterError filterCombinedHint');
    await page.locator('#filterMatch').fill('5');
    assert.equal(await page.locator('#filterMatch').getAttribute('aria-describedby'), 'filterCombinedHint');
    await page.locator('#filterMatch').fill('');

    // Chunked scheduler.yield() for >24 subjects + superseding guard
    const subjectsBeforeChunk = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}').subjects || {});
    await page.evaluate(async () => {
      const origYield = globalThis.scheduler?.yield?.bind(globalThis.scheduler);
      let yieldCount = 0;
      const resolvers = [];
      const mockScheduler = {
        yield() {
          yieldCount++;
          return new Promise(resolve => resolvers.push(resolve));
        }
      };
      const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
      Object.defineProperty(globalThis, 'scheduler', { configurable: true, writable: true, value: mockScheduler });
      window.__chunkTest = {
        getYieldCount: () => yieldCount,
        flushYields: () => { while (resolvers.length) resolvers.shift()(); },
        restore: () => {
          if (prevDesc) Object.defineProperty(globalThis, 'scheduler', prevDesc);
          else if (origYield) globalThis.scheduler.yield = origYield;
        }
      };
      const base = JSON.parse(localStorage.getItem('settings') || '{}');
      const many30 = {};
      for (let i = 1; i <= 30; i++) many30['60' + String(i).padStart(4, '0')] = { color: 'sage', name: 'Sub ' + i };
      await chrome.storage.local.set({ settings: { ...base, subjects: many30 } });
      const many28 = {};
      for (let i = 1; i <= 28; i++) many28['70' + String(i).padStart(4, '0')] = { color: 'peacock', name: 'New ' + i };
      await chrome.storage.local.set({ settings: { ...base, subjects: many28 } });
    });
    assert.equal(await page.locator('#subjects .row').count(), 24, 'first chunk of 24 renders synchronously before yield');
    assert((await page.evaluate(() => window.__chunkTest.getYieldCount())) >= 2, 'both >24 renders must call scheduler.yield()');
    await page.evaluate(() => window.__chunkTest.flushYields());
    await page.waitForFunction(() => document.querySelectorAll('#subjects .row').length === 28);
    assert.equal(await page.locator('#subjects .row input.code').first().inputValue(), '700001');
    await page.evaluate(async prevSubjects => {
      window.__chunkTest.restore();
      const base = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...base, subjects: prevSubjects } });
    }, subjectsBeforeChunk);
    await page.waitForFunction(n => document.querySelectorAll('#subjects .row').length === n, Object.keys(subjectsBeforeChunk).length);
    checks++;

    // 16. Portal Vault (Real Web Crypto PIN/Device modes, lock, delete, resume, reveal, restore defaults)
    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('4829');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /PIN unlocked/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    assert.equal(await page.locator('#portalPassword').inputValue(), '');
    assert.equal(await page.locator('#portalPin').inputValue(), '');
    assert.equal(await page.locator('#autoPortalLogin').isChecked(), true);
    const storedPinVaultStr = await page.evaluate(() => localStorage.getItem('portalVault') || '');
    assert(storedPinVaultStr.includes('"mode":"pin"'));
    assert.equal(storedPinVaultStr.includes('52200123'), false);
    assert.equal(storedPinVaultStr.includes('MyTdtuSecret#99'), false);
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `options-portal-vault-${width}.png`), fullPage: true });
    }
    await page.locator('#lockPortalVaultBtn').click();
    await page.waitForFunction(() => /PIN locked/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    await page.locator('#clearPortalLoginBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    assert.notEqual(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    await page.locator('#clearPortalLoginBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.locator('#confirmDialogConfirmBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => /Not configured/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    await page.locator('#calendarId').fill('tdtu-race@group.calendar.google.com');
    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /Auto-unlock/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').calendarId === 'tdtu-race@group.calendar.google.com');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).calendarId, 'tdtu-race@group.calendar.google.com');
    assert.match(await page.locator('#saved').innerText(), /TDTU login saved securely/);
    const storedDevVaultStr = await page.evaluate(() => localStorage.getItem('portalVault') || '');
    assert(storedDevVaultStr.includes('"mode":"device"'));
    assert.equal(storedDevVaultStr.includes('52200123'), false);
    assert.equal(storedDevVaultStr.includes('MyTdtuSecret#99'), false);
    assert.equal(await page.locator('#resumePortalLoginBtn').isVisible(), false);
    await page.evaluate(() => {
      const vault = JSON.parse(localStorage.getItem('portalVault'));
      vault.failed = true;
      return chrome.storage.local.set({ portalVault: vault });
    });
    await page.locator('#resumePortalLoginBtn').waitFor({ state: 'visible' });
    await page.locator('#resumePortalLoginBtn').click();
    await page.waitForFunction(() => document.querySelector('#resumePortalLoginBtn').hidden === true);
    await page.waitForFunction(() => /Auto-unlock/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    const resumedVault = JSON.parse(await page.evaluate(() => localStorage.getItem('portalVault')));
    assert.equal(await page.evaluate(async () => (await (await import('/lib/portal-vault.mjs')).getPortalVaultStatus()).failed), false);
    assert.ok(resumedVault.ct);
    assert.match(await page.locator('#saved').innerText(), /Auto sign-in resumed/);
    await page.locator('#toggleClientId').click();
    assert.equal(await page.locator('#clientId').getAttribute('type'), 'text');
    assert.equal(await page.locator('#toggleClientId').getAttribute('aria-pressed'), 'true');
    await page.locator('#togglePortalPassword').click();
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'text');
    await page.locator('#reset').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    assert.notEqual(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    await page.locator('#reset').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.locator('#confirmDialogConfirmBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => /Not configured/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    assert.equal(await page.locator('#autoPortalLogin').isChecked(), false);
    assert.equal(await page.locator('#defaultSemester').inputValue(), 'auto');
    assert.equal(await page.locator('#clientId').getAttribute('type'), 'password');
    assert.equal(await page.locator('#toggleClientId').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'password');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-pressed'), 'false');
    checks++;

    // TDTU Account Session card: Not signed in -> Sign in via #tdtuAuthDialog -> Signed in + Dual major -> Sign out
    await page.locator('#tdtuAccountCard').waitFor({ state: 'visible' });
    assert.match(await page.locator('#tdtuAccountStatus').innerText(), /Not signed in/);
    assert.equal(await page.locator('#tdtuAccountSignInBtn').isVisible(), true);
    assert.equal(await page.locator('#tdtuAccountSignOutBtn').isVisible(), false);
    await page.evaluate(() => { window.mockApiState.loginHasSecondMajor = true; });
    await page.locator('#tdtuAccountSignInBtn').click();
    await page.locator('#tdtuAuthDialog').waitFor({ state: 'visible' });
    await page.locator('#authStudentId').fill('52200123');
    await page.locator('#authPassword').fill('MyTdtuSecret#99');
    await page.locator('#authSubmitBtn').click();
    await page.locator('#tdtuAuthDialog').waitFor({ state: 'hidden' });
    await page.locator('#tdtuAccountSignOutBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('#tdtuAccountStatus').innerText(), /Signed in as Nguyen Van A \(52200123\)/);
    assert.equal(await page.locator('#tdtuAccountDualMajor').isVisible(), true);
    await page.locator('#tdtuAccountSignOutBtn').click();
    await page.locator('#tdtuAccountSignInBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('#tdtuAccountStatus').innerText(), /Not signed in/);
    assert.equal(await page.locator('#tdtuAccountDualMajor').isVisible(), false);
    await page.evaluate(() => { window.mockApiState.loginHasSecondMajor = false; });
    checks++;

    // 17. Custom Event Title & Description Template Editor + token chips + live preview
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.reload();
    await page.locator('#titleFormat').selectOption('custom');
    await page.locator('#titleTemplate').waitFor({ state: 'visible', timeout: 2500 });
    await page.locator('#titleTemplate').fill('{code} · {name} ({room})');
    await page.waitForFunction(() => document.querySelector('#templatePreviewTitle')?.textContent?.includes('501042 · Phương pháp lập trình (F307)'));
    assert.match(await page.locator('#templatePreviewExamTitle').innerText(), /Thi: 501042 · Phương pháp lập trình/);
    await page.locator('#titleTemplate').fill('{code}');
    await page.locator('#titleTokenBar button[data-token="{name}"]').click();
    assert.equal(await page.locator('#titleTemplate').inputValue(), '{code} {name}');
    await page.locator('#titleTemplate').fill('{code} · {name} ({room})');
    await page.locator('#titleTokenBar button[data-token="{group}"]').click();
    assert.equal(await page.locator('#titleTemplate').inputValue(), '{code} · {name} ({room}) {group}');
    await page.locator('#descriptionTemplate').fill('{roomHelper} · {periods}');
    await page.waitForFunction(() => document.querySelector('#templatePreviewDesc')?.textContent?.includes('Bldg F · Fl 3 · P1–P3'));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').descriptionTemplate === '{roomHelper} · {periods}');
    const savedT3 = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}'));
    assert.equal(savedT3.titleFormat, 'custom');
    assert.match(savedT3.titleTemplate, /\{group\}/);
    assert.equal(savedT3.descriptionTemplate, '{roomHelper} · {periods}');
    await page.locator('#titleTemplate').fill('');
    await page.waitForFunction(() => document.querySelector('#templatePreviewTitle')?.textContent?.trim() === 'Phương pháp lập trình');
    await page.locator('#titleFormat').selectOption('vi');
    await page.locator('#descriptionTemplate').fill('');
    checks++;

    // 18. Guided Google OAuth Wizard & Live Connection Test
    await page.locator('#clientId').fill('12345-wizard.apps.googleusercontent.com');
    await page.waitForFunction(() => document.querySelector('#wizardStep3')?.classList.contains('is-done'));
    await page.evaluate(() => { const w = document.querySelector('#oauthWizard'); if (w) w.open = true; });
    await page.locator('#testCalendarConnBtn').click();
    await page.locator('#calendarConnStatus').filter({ hasText: /Connected to “TDTU Schedule” \(Asia\/Ho_Chi_Minh\)/ }).waitFor();
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), true);
    checks++;

    // 19. Auto-Recheck Controls in Options
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.reload();
    await page.locator('#autoRecheckHours').selectOption('12');
    await page.locator('#recheckNowBtn').click();
    await page.locator('#autoRecheckStatus').filter({ hasText: /1 room change/ }).waitFor();
    const savedRecheck = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}'));
    assert.equal(savedRecheck.autoRecheckHours, 12);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    checks++;

    // 20. Omitted autoRecheckNotify, recheck:now busy toast, & wizard Step 4 picker/create reset
    await page.setViewportSize({ width: 1100, height: 850 });
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      delete s.autoRecheckNotify;
      s.clientId = '12345-wizard.apps.googleusercontent.com';
      s.calendarId = 'primary';
      localStorage.setItem('settings', JSON.stringify(s));
    });
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    assert.equal(await page.locator('#autoRecheckNotify').isChecked(), false, 'omitted autoRecheckNotify must render unchecked');

    await page.evaluate(() => { window.mockRecheckResponse = { status: 'skipped', reason: 'busy' }; });
    await page.locator('#recheckNowBtn').click();
    await page.locator('#saved').filter({ hasText: /already running/i }).waitFor();
    await page.evaluate(() => { window.mockRecheckResponse = null; });

    await page.evaluate(() => { const w = document.querySelector('#oauthWizard'); if (w) w.open = true; });
    await page.locator('#testCalendarConnBtn').click();
    await page.waitForFunction(() => document.querySelector('#wizardStep4')?.classList.contains('is-done'));
    const prevTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, uiTheme: s.uiTheme === 'light' ? 'dark' : 'light' } });
    });
    await page.waitForFunction(prev => document.documentElement.dataset.theme !== prev, prevTheme);
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), true, 'unrelated external settings update must preserve connectionVerified');

    // External storage.onChanged during hasPendingSave() must not overwrite active input, steal focus,
    // revert the external field on subsequent edits while focused, and must update DOM cleanly on blur.
    await page.locator('#titleFormat').selectOption('custom');
    const titleTemplateInput = page.locator('#titleTemplate');
    await titleTemplateInput.waitFor({ state: 'visible', timeout: 2500 });
    const pastBeforeExternal = await page.locator('#showPastSemesters').isChecked();
    await titleTemplateInput.focus();
    await titleTemplateInput.fill('');
    await titleTemplateInput.type('Draft {name}');
    await page.evaluate(async ({ theme, nextPast }) => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, uiTheme: theme, showPastSemesters: nextPast } });
    }, { theme: prevTheme, nextPast: !pastBeforeExternal });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').titleTemplate === 'Draft {name}');
    assert.equal(await titleTemplateInput.evaluate(el => el === document.activeElement), true);
    assert.equal(await titleTemplateInput.inputValue(), 'Draft {name}');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).showPastSemesters, !pastBeforeExternal);
    assert.equal(await page.locator('#showPastSemesters').isChecked(), pastBeforeExternal, 'DOM must defer update while form control is focused');
    await titleTemplateInput.type(' B');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').titleTemplate === 'Draft {name} B');
    assert.equal(await titleTemplateInput.evaluate(el => el === document.activeElement), true);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).showPastSemesters, !pastBeforeExternal, 'subsequent keystroke must not revert deferred external key');
    await titleTemplateInput.blur();
    await page.waitForFunction(expected => document.querySelector('#showPastSemesters')?.checked === expected, !pastBeforeExternal);
    await page.locator('#showPastSemesters').setChecked(pastBeforeExternal);
    await page.waitForFunction(expected => JSON.parse(localStorage.getItem('settings') || '{}').showPastSemesters === expected, pastBeforeExternal);
    await titleTemplateInput.fill('');
    await page.locator('#titleFormat').selectOption('vi');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').titleFormat === 'vi');

    // Clicking a rebuilt button while deferredExternalKeys is pending must not swallow the click
    await page.locator('#titleFormat').selectOption('custom');
    await titleTemplateInput.waitFor({ state: 'visible', timeout: 2500 });
    const pastBeforeClick = await page.locator('#showPastSemesters').isChecked();
    await titleTemplateInput.focus();
    await titleTemplateInput.fill('');
    await titleTemplateInput.type('Keep {code}');
    await page.evaluate(async nextPast => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, showPastSemesters: nextPast } });
    }, !pastBeforeClick);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').titleTemplate === 'Keep {code}');
    assert.equal(await titleTemplateInput.evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator('#showPastSemesters').isChecked(), pastBeforeClick);

    const targetRowIndex = await page.locator('#subjects .row input.code').evaluateAll(els => els.findIndex(el => el.value === '501042'));
    assert(targetRowIndex >= 0);
    const bananaDot = page.locator('#subjects .row').nth(targetRowIndex).locator('button.dot[data-color="banana"]');
    await bananaDot.click();
    await page.waitForFunction(({ expectedPast }) => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      return s.subjects?.['501042']?.color === 'banana'
        && document.querySelector('#showPastSemesters')?.checked === expectedPast;
    }, { expectedPast: !pastBeforeClick }, { timeout: 5000 });
    const afterBananaClick = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}'));
    assert.equal(afterBananaClick.titleTemplate, 'Keep {code}');
    assert.equal(afterBananaClick.subjects?.['501042']?.color, 'banana');
    assert.equal(afterBananaClick.showPastSemesters, !pastBeforeClick);
    assert.equal(await page.locator('#showPastSemesters').isChecked(), !pastBeforeClick);
    assert.equal(await titleTemplateInput.inputValue(), 'Keep {code}');
    assert.equal(
      await page.locator('#subjects .row').nth(targetRowIndex).locator('button.dot[data-color="banana"]').getAttribute('aria-pressed'),
      'true'
    );

    await page.locator('#showPastSemesters').setChecked(pastBeforeClick);
    await page.waitForFunction(expected => JSON.parse(localStorage.getItem('settings') || '{}').showPastSemesters === expected, pastBeforeClick);
    await titleTemplateInput.fill('');
    await page.locator('#titleFormat').selectOption('vi');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings') || '{}').titleFormat === 'vi');

    // Denied notifications permission unchecks #autoRecheckNotify without overwriting notice with Saved
    await page.evaluate(() => {
      chrome.permissions = { ...chrome.permissions, request: async () => false };
    });
    await page.locator('#autoRecheckNotify').click();
    await page.locator('#saved').filter({ hasText: 'Notification permission not granted' }).waitFor();
    assert.equal(await page.locator('#autoRecheckNotify').isChecked(), false);
    assert.equal(await page.locator('#saved').evaluate(el => el.classList.contains('error')), true);

    await page.locator('#browseCalendars').click();
    await page.locator('#calendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#calendarPicker').selectOption('tdtu-cal@group.calendar.google.com');
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), false, '#calendarPicker selection must reset #wizardStep4.is-done');
    assert.equal(await page.locator('#calendarConnStatus').isVisible(), false);

    await page.locator('#testCalendarConnBtn').click();
    await page.waitForFunction(() => document.querySelector('#wizardStep4')?.classList.contains('is-done'));
    await page.locator('#createCalendarBtn').click();
    await page.waitForFunction(() => document.querySelector('#calendarId')?.value === 'created-tdtu@group.calendar.google.com');
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), false, '#createCalendarBtn must reset #wizardStep4.is-done');
    assert.equal(await page.locator('#calendarConnStatus').isVisible(), false);
    checks++;

    const savedWeeks = await page.locator('#weeksToCollect').inputValue();
    await page.evaluate(() => {
      const set = chrome.storage.local.set;
      window.restoreSettingsWrite = () => { chrome.storage.local.set = set; };
      chrome.storage.local.set = async payload => {
        if (payload.settings) throw Error('Settings write failed with a private message');
        return set(payload);
      };
    });
    await page.locator('#showPastSemesters').click();
    await page.locator('#saved').filter({ hasText: 'Could not save settings' }).waitFor();
    assert.equal(await page.locator('#weeksToCollect').inputValue(), savedWeeks);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('diagnosticLog') || '[]').some(entry => entry.event === 'settings.save-failed'));
    const logDownload = page.waitForEvent('download');
    await page.locator('#downloadDiagnosticsBtn').click();
    const logText = fs.readFileSync(await (await logDownload).path(), 'utf8');
    assert(JSON.parse(logText).some(entry => entry.event === 'settings.save-failed'));
    assert(!logText.includes('private message'));
    checks++;

    await page.locator('#importSettingsFile').setInputFiles({
      name: 'rejected-settings.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ settings: { language: 'en', weeksToCollect: 17 } }))
    });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('diagnosticLog') || '[]')
      .filter(entry => entry.event === 'settings.save-failed').length >= 2);
    assert.equal(await page.locator('#weeksToCollect').inputValue(), savedWeeks);
    await page.evaluate(() => window.restoreSettingsWrite());
    await page.locator('#freshnessDays').selectOption('3');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings')).freshnessDays === 3);
    assert.equal(await page.evaluate(() => String(JSON.parse(localStorage.getItem('settings')).weeksToCollect)), savedWeeks);
    checks++;

    await page.evaluate(() => {
      const remove = chrome.storage.local.remove;
      chrome.storage.local.remove = async key => {
        if (key === 'settings') await new Promise(resolve => { window.finishSettingsReset = resolve; });
        return remove(key);
      };
    });
    await page.locator('#reset').click();
    await page.locator('#confirmDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#confirmDialogCancelBtn').evaluate(el => el === document.activeElement));
    await page.locator('#confirmDialogConfirmBtn').click();
    await page.locator('#confirmDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => Boolean(window.finishSettingsReset));
    assert.equal(await page.locator('.wrap').evaluate(form => form.inert), true);
    await page.evaluate(() => {
      const freshness = document.getElementById('freshnessDays');
      freshness.value = '7';
      freshness.dispatchEvent(new Event('change', { bubbles: true }));
      window.finishSettingsReset();
    });
    await page.waitForFunction(() => !document.querySelector('.wrap').inert);
    assert.equal(await page.evaluate(() => localStorage.getItem('settings')), null);
    const weeks = await page.locator('#weeksToCollect').inputValue();
    assert.equal(weeks, '2');
    await page.locator('#freshnessDays').selectOption('3');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('settings'))?.freshnessDays === 3);
    checks++;

    const storedBeforeReload = await page.evaluate(() => {
      sessionStorage.setItem('failSettingsRead', '1');
      return localStorage.getItem('settings');
    });
    await page.reload();
    await page.locator('#saved').filter({ hasText: 'Could not load settings' }).waitFor();
    await page.locator('#showPastSemesters').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('settings')), storedBeforeReload);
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
      console.log(`PASS: options E2E (${checks} checks, 0 page errors, 0 overflow). Artifacts: ${artifactDir}`);
    })
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { run };
