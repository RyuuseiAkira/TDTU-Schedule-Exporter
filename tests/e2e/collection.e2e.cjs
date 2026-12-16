// tests/e2e/collection.e2e.cjs — Isolated Collection E2E suite (Agenda/Grid, inspect popover, search/conflicts, shortcuts, PNG exports, exams, survey, auto-login, mode-switch race, scope controls).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, createExtensionPage } = require('../helpers/browser-harness.cjs');

async function run({ browser: sharedBrowser, artifactDir } = {}) {
  const ownBrowser = !sharedBrowser;
  const browser = sharedBrowser || await launchBrowser();
  const { context, page, errors, noOverflow, artifactDir: outDir } = await createExtensionPage(browser, {
    viewport: { width: 1100, height: 820 },
    artifactDir
  });
  let checks = 0;

  try {
    // 1. Standalone Collection Workspace entry & cancel sign-in
    await page.goto('http://localhost/popup.html?testCollection=1');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForURL('**/collection.html');
    await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();

    // Task 3 semantic HTML assertions: native <progress>, <search>, and aria-current="step"
    assert.equal(await page.locator('#collectProgressBar').evaluate(el => el.tagName), 'PROGRESS');
    assert.equal(await page.locator('#collectProgressBar').getAttribute('aria-labelledby'), 'collectProgressLabel');
    assert.equal(await page.locator('#scheduleFilterBar').evaluate(el => el.tagName), 'SEARCH');
    assert.equal(await page.locator('#scheduleFilterBar').getAttribute('role'), 'search');
    assert.equal(await page.locator('#stepList .review-step.is-current').getAttribute('aria-current'), 'step');
    assert.equal(await page.locator('#stepList .review-step[aria-current="step"]').count(), 1);

    await page.locator('#cancelCollectBtn').click();
    await page.getByRole('status').filter({ hasText: 'Collection cancelled.' }).waitFor();
    assert((await page.evaluate(() => window.removedTabs.length)) >= 1);
    checks++;

    // 2. Retry, portal login, weekly summary, shortcuts, quick search, conflicts filter, keyboard nav, subject note badge
    await page.locator('#retryBtn').click();
    await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();
    await page.evaluate(() => window.finishPortalLogin());

    const visibleWeek = page.locator('.review-week-body:visible');
    const weekInfo = page.locator('.review-week-info');
    const previous = page.getByRole('button', { name: 'Previous week' });
    const next = page.getByRole('button', { name: 'Next week' });
    await visibleWeek.waitFor();
    const secondWeek = page.locator('.review-week-body').nth(1);
    assert.match(await weekInfo.innerText(), /Week 2 of 2/);
    assert.equal(await secondWeek.locator('.class-card').count(), 3);
    assert(await page.locator('#weekSummaryStrip').isVisible());
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /periods/);
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /active days/);
    assert(await page.locator('#weekSummaryStrip .week-summary-chip.free-slot').count() >= 1);
    assert(await secondWeek.locator('.badge.room-hint').first().isVisible());
    assert.match(await secondWeek.locator('.badge.room-hint').first().innerText(), /Bldg F · Fl 3/);
    await page.locator('#lastSyncedLabel').waitFor({ state: 'visible' });
    assert.match(await page.locator('#lastSyncedLabel').innerText(), /Last synced/);

    const nextOpacity = await next.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity));
    assert(nextOpacity < 0.6, `Expected disabled #nextWeekBtn opacity < 0.6, got ${nextOpacity}`);
    await page.locator('#jumpTodayBtn').waitFor({ state: 'visible' });
    await page.locator('#jumpTodayBtn').click();
    await page.waitForFunction(() => /Week 1 of 2/.test(document.querySelector('#weekInfo')?.textContent || ''));
    const prevOpacity = await previous.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity));
    assert(prevOpacity < 0.6, `Expected disabled #prevWeekBtn opacity < 0.6, got ${prevOpacity}`);
    await page.keyboard.press(']');
    await page.waitForFunction(() => /Week 2 of 2/.test(document.querySelector('#weekInfo')?.textContent || ''));
    assert.match(await weekInfo.innerText(), /Week 2 of 2/);

    await page.locator('#scheduleFilterInput').waitFor({ state: 'visible' });
    await page.locator('#scheduleFilterInput').click();
    await page.keyboard.type('g');
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');
    await page.locator('#scheduleFilterInput').fill('Database');
    assert.equal(await secondWeek.locator('.class-card').count(), 1);
    await page.locator('#scheduleFilterInput').fill('');
    assert.equal(await secondWeek.locator('.class-card').count(), 3);
    await page.locator('#filterConflictsBtn').click();
    assert.equal(await page.locator('#filterConflictsBtn').getAttribute('aria-pressed'), 'true');
    assert.equal(await secondWeek.locator('.class-card').count(), 2);
    await page.locator('#filterConflictsBtn').click();
    assert.equal(await page.locator('#filterConflictsBtn').getAttribute('aria-pressed'), 'false');
    assert.equal(await secondWeek.locator('.class-card').count(), 3);

    assert.equal(await page.locator('.mode-switch').getAttribute('aria-label'), 'Schedule mode');
    await page.locator('#modeClassesBtn').focus();
    await page.keyboard.press('ArrowRight');
    assert(await page.locator('#modeExamsBtn').evaluate(el => el === document.activeElement));
    await page.locator('#viewAgendaBtn').focus();
    await page.keyboard.press('ArrowRight');
    assert(await page.locator('#viewGridBtn').evaluate(el => el === document.activeElement));
    await page.evaluate(() => {
      const next = JSON.parse(JSON.stringify(window.collectionSettings));
      next.subjects['501042'].note = 'Bring student ID';
      window.triggerSettingsUpdate(next);
    });
    await secondWeek.locator('.badge.subject-note').first().waitFor({ state: 'visible' });
    assert.match(await secondWeek.locator('.badge.subject-note').first().innerText(), /Bring student ID/);
    checks++;

    // 3. Per-session skip + #skippedSessionsBar restore
    await secondWeek.locator('.agenda-skip-btn').first().click();
    await page.locator('#skippedSessionsBar').waitFor({ state: 'visible' });
    assert.match(await page.locator('#skippedSessionsBar').innerText(), /1 session skipped this week/);
    assert.equal(await secondWeek.locator('.class-card').count(), 2);
    await page.locator('#skippedSessionsBar .btn-restore-skipped').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBar').hidden === true);
    assert.equal(await secondWeek.locator('.class-card').count(), 3);
    checks++;

    // 4. Agenda <-> Grid toggle ('g'), Grid inspect popover, inline actions, Light/Dark PNG export
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.keyboard.press('g');
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true');
    assert(await secondWeek.locator('.timetable-grid').isVisible());
    assert.equal(await secondWeek.locator('.grid-block').count(), 3);

    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectPopover').waitFor({ state: 'visible' });
    const inspectText = await page.locator('#gridInspectPopover').innerText();
    assert.match(inspectText, /Distributed systems and advanced network architecture for application development/);
    assert.match(inspectText, /Bldg F · Fl 3/);
    assert.match(inspectText, /Bring student ID/);
    await noOverflow();
    await page.screenshot({ path: path.join(outDir, 'collection-grid-inspect-1100.png') });
    await page.keyboard.press('Escape');
    await page.locator('#gridInspectPopover').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.review-week-body')[1]?.querySelector('.grid-block')?.contains(document.activeElement));

    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectColorBtn').click();
    await page.locator('#colorPopover').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#colorPopover').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.review-week-body')[1]?.querySelector('.grid-block .agenda-color-btn') === document.activeElement);
    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectSkipBtn').click();
    await page.locator('#skippedSessionsBar').waitFor({ state: 'visible' });
    assert.equal(await secondWeek.locator('.grid-block').count(), 2);
    await page.locator('#skippedSessionsBar .btn-restore-skipped').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBar').hidden === true);
    assert.equal(await secondWeek.locator('.grid-block').count(), 3);

    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectPopover').waitFor({ state: 'visible' });
    await secondWeek.locator('.grid-block').nth(1).locator('.agenda-color-btn').click();
    await page.locator('#colorPopover').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#gridInspectPopover').isVisible(), false);
    await page.keyboard.press('Escape');
    await page.locator('#colorPopover').waitFor({ state: 'hidden' });
    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectPopover').waitFor({ state: 'visible' });
    await secondWeek.locator('.grid-block').nth(1).locator('.grid-skip-btn').click();
    await page.locator('#skippedSessionsBar').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#gridInspectPopover').isVisible(), false);
    assert.equal(await secondWeek.locator('.grid-block').count(), 2);
    await page.locator('#skippedSessionsBar .btn-restore-skipped').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBar').hidden === true);
    assert.equal(await secondWeek.locator('.grid-block').count(), 3);
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `collection-grid-${width}.png`), fullPage: true });
    }

    await page.locator('#downloadAllBtn').click();
    await page.locator('#pngThemeToggle').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#pngThemeDarkBtn').getAttribute('aria-pressed'), 'true');
    const colPngWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportPNG').click();
    const colPng = await colPngWait;
    assert.match(colPng.suggestedFilename(), /^tdtu-week-\d{4}-\d{2}-\d{2}\.png$/);
    const colPngBuf = fs.readFileSync(await colPng.path());
    assert.equal(colPngBuf[0], 0x89);
    assert.equal(colPngBuf.subarray(1, 4).toString('ascii'), 'PNG');
    assert(colPngBuf.length > 5000);
    fs.copyFileSync(await colPng.path(), path.join(outDir, 'timetable-week-collection.png'));

    await page.locator('#downloadAllBtn').click();
    await page.locator('#pngThemeLightBtn').click();
    assert.equal(await page.locator('#pngThemeLightBtn').getAttribute('aria-pressed'), 'true');
    const colPngLightWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportPNG').click();
    const colPngLight = await colPngLightWait;
    const colPngLightBuf = fs.readFileSync(await colPngLight.path());
    assert.equal(colPngLightBuf[0], 0x89);
    assert.equal(colPngLightBuf.equals(colPngBuf), false, 'Light PNG export should differ from Dark PNG');

    await page.keyboard.press('g');
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');
    checks++;

    // 5. defaultViewMode='grid' + reload restores from RAM-only storage.session without re-scraping
    await page.evaluate(() => sessionStorage.setItem('collectionDefaultViewMode', 'grid'));
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Restored schedule from this session' }).waitFor();
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true');
    assert(await page.locator('.review-week-body').nth(1).locator('.timetable-grid').isVisible());
    await page.evaluate(() => sessionStorage.removeItem('collectionDefaultViewMode'));
    await page.locator('#viewAgendaBtn').click();
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');

    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Restored schedule from this session' }).waitFor();
    assert.equal(await page.locator('.review-week-item').count(), 2);
    checks++;

    // 6. Preview changes (sync:preview) shows breakdown + inline diff chips
    await page.locator('#previewDiffBtn').click();
    await page.getByRole('status').filter({ hasText: /Will create 2, update 1, delete 0.*1 room/ }).waitFor();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:preview');
    assert.match(await page.locator('.badge.diff-updated').first().innerText(), /Room: F301 → F307/);
    assert.match(await page.locator('.badge.diff-new').first().innerText(), /New/);
    checks++;

    // 7. Cancel in-flight sync (sync:cancel)
    await page.evaluate(() => { window.holdSyncForCancel = true; });
    await page.locator('#syncAllBtn').click();
    await page.locator('#cancelSyncBtn').waitFor({ state: 'visible' });
    await page.locator('#cancelSyncBtn').click();
    await page.getByRole('status').filter({ hasText: 'Sync cancelled.' }).waitFor();
    await page.evaluate(() => { window.holdSyncForCancel = false; });
    checks++;

    // 8. Full sync partial failure -> retry -> synced
    await page.locator('#syncAllBtn').click();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:start');
    await page.getByRole('status').filter({ hasText: 'Simulated partial failure' }).waitFor();
    await page.locator('#syncAllBtn').click();
    await page.getByRole('status').filter({ hasText: 'All weeks synced.' }).waitFor();
    assert.equal(await page.locator('#syncAllBtn').isVisible(), false);
    checks++;

    // 9. Inline 11-color popover on collection.html repaints live & marks only affected Week 2 unsynced
    const secondWeekAfterReload = page.locator('.review-week-body').nth(1);
    await secondWeekAfterReload.locator('.agenda-color-btn').first().click();
    await page.locator('#colorPopoverGrid button[data-color="banana"]').click();
    await page.locator('#syncAllBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('.review-week-item').first().innerText(), /Synced/);
    assert.doesNotMatch(await page.locator('.review-week-item').nth(1).innerText(), /Synced/);
    assert.equal(await secondWeekAfterReload.locator('.class-card').first().evaluate(el => el.style.getPropertyValue('--subject-color')), '#F6BF26');
    await page.locator('#syncAllBtn').click();
    await page.getByRole('status').filter({ hasText: 'All weeks synced.' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.batch.weeks.map(w => w.events.map(e => e.body.colorId))), [['5', '7', '10']]);
    checks++;

    // 10. #autoColorBtn assigns missing color live + Agenda 320/1100 screenshots
    await page.evaluate(() => {
      const next = JSON.parse(JSON.stringify(window.collectionSettings));
      delete next.subjects['302053'];
      window.triggerSettingsUpdate(next);
    });
    await page.locator('#autoColorBtn').waitFor({ state: 'visible' });
    await page.locator('#autoColorBtn').click();
    await page.waitForFunction(() => document.querySelector('#autoColorBtn').hidden === true);
    assert(await page.evaluate(() => Boolean(window.collectionSettings.subjects['302053']?.color)));
    checks++;

    for (const width of [320, 1100]) {
      await page.setViewportSize({ width, height: 740 });
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `collection-agenda-${width}.png`), fullPage: true });
    }

    // 11. Automatic Exam Collection + Exam D-N countdown pills + Exam ICS + unified sync:start (kind: 'exams')
    await page.evaluate(() => sessionStorage.setItem('examSession', '1'));
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    assert.equal(await page.locator('.review-week-item').count(), 2);
    assert(await page.locator('.badge.exam-countdown').first().isVisible());
    assert.match(await page.locator('.badge.exam-countdown').first().innerText(), /^D-3$/);
    assert(await page.locator('.badge.exam-countdown.is-urgent').first().isVisible());
    assert.equal(await page.locator('#jumpTodayBtn').isVisible(), false);
    await page.locator('#downloadAllBtn').click();
    assert.equal(await page.locator('#exportPNG').isVisible(), false);
    assert.equal(await page.locator('#pngThemeToggle').isVisible(), false);
    assert(await page.locator('#exportICS').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#exportCSV').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#exportDialog .format-cancel').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.evaluate(() => {
      const dlg = document.querySelector('#exportDialog');
      return document.activeElement === document.body || dlg.contains(document.activeElement);
    }), 'Native modal <dialog> must keep background inert on Tab past last control');
    // Backdrop click light-dismisses #exportDialog and restores focus to #downloadAllBtn
    await page.mouse.click(5, 5);
    await page.locator('#exportDialog').waitFor({ state: 'hidden' });
    assert(await page.locator('#downloadAllBtn').evaluate(el => el === document.activeElement));
    await page.locator('#downloadAllBtn').click();
    await page.locator('#exportDialog').waitFor({ state: 'visible' });
    const colExamIcsWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportICS').click();
    const colExamIcs = await colExamIcsWait;
    assert.equal(colExamIcs.suggestedFilename(), 'tdtu-lichthi.ics');
    assert.equal((fs.readFileSync(await colExamIcs.path(), 'utf8').match(/BEGIN:VEVENT/g) || []).length, 2);
    await page.locator('#syncAllBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exams synced.' }).waitFor();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:start');
    assert.equal(await page.evaluate(() => window.batch.kind), 'exams');
    assert.equal(await page.evaluate(() => window.batch.tabs.length), 2);
    await page.screenshot({ path: path.join(outDir, 'collection-exams-1100.png'), fullPage: true });
    checks++;

    // 12-14. Survey resilience check (direct, wait, closed)
    for (const mode of ['direct', 'wait', 'closed']) {
      await page.evaluate(surveyM => {
        sessionStorage.clear();
        sessionStorage.setItem('collectionLanguage', 'en');
        sessionStorage.setItem('collectionWeeks', '1');
        sessionStorage.setItem('surveyMode', surveyM === 'closed' ? 'wait' : surveyM);
      }, mode);
      await page.reload();
      await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();
      await page.evaluate(() => window.finishPortalLogin());
      if (mode !== 'direct') {
        const back = page.getByRole('button', { name: 'Return to survey' });
        await back.click();
        assert.equal(await page.evaluate(() => window.activatedTab), 1);
        await page.evaluate(surveyM => {
          if (surveyM === 'closed') window.closeSurvey();
          else {
            const now = Date.now;
            Date.now = () => now() + 120_000;
          }
        }, mode);
        if (mode === 'closed') {
          await page.getByRole('button', { name: 'Try again' }).waitFor();
        } else {
          await page.waitForTimeout(600);
          assert(await back.isVisible());
          await page.evaluate(() => window.completeSurvey());
        }
      }
      if (mode !== 'closed') await visibleWeek.waitFor();
      assert.equal(await page.evaluate(() => window.fallbackOpens), 1);
      checks++;
    }

    // 15-17. Collection Auto-Login E2E (PIN unlock dialog, CAPTCHA bail-out, Anti-lockout fuse)
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('4829');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /PIN unlocked/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    await page.locator('#lockPortalVaultBtn').click();
    await page.waitForFunction(() => /PIN locked/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));

    // 15. PIN-locked vault -> #vaultUnlockDialog Tab trap -> wrong PIN error -> right PIN unlocks -> auto-login collects
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('collectionLanguage', 'en');
      sessionStorage.setItem('collectionWeeks', '2');
      sessionStorage.setItem('collectionAutoLogin', '1');
      sessionStorage.setItem('autoLoginTestMode', 'success');
    });
    await page.goto('http://localhost/collection.html');
    await page.locator('#vaultUnlockDialog').waitFor({ state: 'visible' });
    assert(await page.locator('#vaultUnlockPin').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#vaultUnlockSubmit').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#vaultUnlockManual').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.evaluate(() => {
      const dlg = document.querySelector('#vaultUnlockDialog');
      return document.activeElement === document.body || dlg.contains(document.activeElement);
    }), 'Native modal <dialog> must keep background inert on Tab past last control');
    await page.keyboard.press('Shift+Tab');
    assert(await page.locator('#vaultUnlockManual').evaluate(el => el === document.activeElement));
    await noOverflow();
    await page.screenshot({ path: path.join(outDir, 'collection-vault-unlock-1100.png'), fullPage: true });
    await page.locator('#vaultUnlockPin').fill('0000');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('#vaultUnlockError').waitFor({ state: 'visible' });
    assert.match(await page.locator('#vaultUnlockError').innerText(), /Incorrect PIN/);
    assert.equal(await page.locator('#vaultUnlockPin').inputValue(), '');
    await page.locator('#vaultUnlockPin').fill('4829');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('.review-week-body:visible').waitFor();
    const happyCalls = await page.evaluate(() => window.autoLoginCalls);
    assert.equal(happyCalls.length, 1);
    assert.equal(happyCalls[0].allFrames, false);
    assert.equal(happyCalls[0].studentId, '52200123');
    assert.equal(happyCalls[0].hasPassword, true);
    checks++;

    // 16. CAPTCHA leaves portal inactive until clicked and keeps the fuse clear.
    await page.evaluate(() => {
      sessionStorage.removeItem('ext_session_lastCollection');
      sessionStorage.setItem('collectionAutoLogin', '1');
      sessionStorage.setItem('autoLoginTestMode', 'captcha');
    });
    await page.reload();
    await page.getByRole('status').filter({ hasText: /Verification required/ }).waitFor();
    assert.equal(await page.evaluate(() => window.activatedTab), undefined);
    await page.getByRole('button', { name: 'Open Student Portal' }).click();
    assert.equal(await page.evaluate(() => window.activatedTab), 1);
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    assert.equal(await page.evaluate(async () => (await (await import('/lib/portal-vault.mjs')).getPortalVaultStatus()).failed), false);
    await page.evaluate(() => window.finishPortalLogin());
    await page.locator('.review-week-body:visible').waitFor();
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    checks++;

    // 17. Failed login trips the fuse and offers manual sign-in.
    await page.evaluate(() => {
      sessionStorage.removeItem('ext_session_lastCollection');
      sessionStorage.setItem('collectionAutoLogin', '1');
      sessionStorage.setItem('autoLoginTestMode', 'fail');
    });
    await page.reload();
    await page.getByRole('status').filter({ hasText: /Auto sign-in failed/ }).waitFor();
    await page.waitForFunction(async () => (await (await import('/lib/portal-vault.mjs')).getPortalVaultStatus()).failed === true);
    assert.equal(await page.evaluate(() => window.activatedTab), undefined);
    assert(await page.getByRole('button', { name: 'Open Student Portal' }).isVisible());
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    assert.equal(await page.evaluate(async () => (await (await import('/lib/portal-vault.mjs')).getPortalVaultStatus()).failed), true);
    checks++;

    // 18. Mid-Collection Mode Switch & Retry Race Regression (#35/#36)
    await page.evaluate(() => {
      localStorage.removeItem('portalVault');
      sessionStorage.clear();
      sessionStorage.setItem('collectionLanguage', 'en');
      sessionStorage.setItem('collectionWeeks', '4');
      sessionStorage.setItem('examSession', '1');
      sessionStorage.setItem('slowTabCleanup', '1');
      sessionStorage.setItem('slowClassScrape', '1');
    });
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();
    await page.evaluate(() => window.finishPortalLogin());
    await page.getByRole('status').filter({ hasText: /Reading week/ }).waitFor();
    assert.equal(await page.locator('#stepList .review-step').nth(1).getAttribute('aria-current'), 'step');
    assert.equal(await page.locator('#stepList .review-step[aria-current="step"]').count(), 1);
    assert((await page.locator('#collectProgressBar').evaluate(el => el.value)) > 0);
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    assert.equal(await page.locator('.review-week-item').count(), 2);
    const tabLog = await page.evaluate(() => window.tabEventLog);
    const removePortalIdx = tabLog.lastIndexOf('remove:1');
    const createExamIdx = tabLog.findIndex(e => e.startsWith('create:7:'));
    assert(removePortalIdx >= 0 && createExamIdx > removePortalIdx, `Expected Run 1 remove:1 before Run 2 create:7, got ${JSON.stringify(tabLog)}`);
    await page.locator('#modeClassesBtn').click();
    await page.locator('#workspace[data-phase="collecting"]').waitFor();
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    assert.equal(await page.locator('.review-week-item').count(), 2);
    await page.evaluate(() => sessionStorage.setItem('examSession', '0'));
    await page.locator('#recollectBtn').click();
    await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();
    await page.locator('#cancelCollectBtn').click();
    await page.getByRole('status').filter({ hasText: 'Collection cancelled.' }).waitFor();
    await page.evaluate(() => sessionStorage.setItem('examSession', '1'));
    await page.locator('#retryBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    checks++;

    // 19. Hiding past semesters also resets the effective semester and week in restored workspaces.
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [{ name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] }],
        examTabs: [],
        scope: {
          portalOptions: {
            classes: {
              terms: [
                { value: '20231', label: 'HK1/23-24', selected: false },
                { value: '20261', label: 'HK1/2026-2027', selected: true },
                { value: '20262', label: 'HK2/2026-2027', selected: false },
                { value: '20263', label: 'HK hè/2026-2027', selected: false },
                { value: '20271', label: 'HK1/2027-2028', selected: false }
              ],
              currentTermId: '20262',
              weeks: [
                { value: '1', label: 'Week 1 (09/11/2026)', fromIso: '2026-11-09', selected: true },
                { value: '2', label: 'Week 2 (16/11/2026)', fromIso: '2026-11-16', selected: false }
              ]
            },
            exams: { terms: [] }
          },
          selectedTermId: { classes: '20261', exams: '' },
          selectedStartIso: '2026-11-16',
          scopeWeeksCount: 4
        },
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.reload();
    await page.locator('#scopeControls').waitFor({ state: 'visible' });
    const termOptions = page.locator('#termSelect option');
    assert.deepEqual(await termOptions.evaluateAll(opts => opts.map(opt => opt.value)), ['20262', '20263', '20271']);
    assert.equal(await page.locator('#termSelect').inputValue(), '20262');
    assert.equal(await page.locator('#startWeekSelect').isVisible(), false);
    await page.evaluate(() => window.triggerSettingsUpdate({ ...window.collectionSettings, showPastSemesters: true }));
    await termOptions.nth(4).waitFor({ state: 'attached' });
    assert.equal(await page.locator('#termSelect').inputValue(), '20261');
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '2026-11-16');
    assert.equal(await page.locator('#scopeWeeksInput').inputValue(), '4');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    checks++;

    // 20. #termSelect resets #startWeekSelect.value to '', Shift+G toggles Grid view, live uiTheme applies while syncing
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.setItem('collectionUiTheme', 'dark');
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [{ name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] }],
        examTabs: [],
        scope: {
          portalOptions: {
            classes: {
              terms: [
                { value: '20261', label: 'HK1/2026-2027', selected: true },
                { value: '20262', label: 'HK2/2026-2027', selected: false }
              ],
              weeks: [
                { value: '1', label: 'Week 1 (09/11/2026)', fromIso: '2026-11-09', selected: true },
                { value: '2', label: 'Week 2 (16/11/2026)', fromIso: '2026-11-16', selected: false }
              ]
            },
            exams: { terms: [] }
          },
          selectedTermId: { classes: '20261', exams: '' },
          selectedStartIso: '2026-11-16',
          scopeWeeksCount: 4
        },
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.reload();
    await page.locator('#scopeControls').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '2026-11-16');
    await page.locator('#termSelect').selectOption('20262');
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '', 'changing #termSelect must immediately reset #startWeekSelect.value to empty');

    await page.locator('#viewAgendaBtn').click();
    await page.locator('#review-title').click();
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Shift+G');
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true', 'Shift+G must toggle to Grid view');
    await page.keyboard.press('Shift+G');
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true', 'Shift+G must toggle back to Agenda view');

    await page.evaluate(() => { window.holdSyncForCancel = true; });
    await page.locator('#syncAllBtn').click();
    await page.locator('#cancelSyncBtn').waitFor({ state: 'visible' });
    await page.evaluate(() => window.triggerSettingsUpdate({ ...window.collectionSettings, uiTheme: 'light', minimalMode: true }));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.classList.contains('minimal-mode'));
    await page.locator('#cancelSyncBtn').click();
    await page.getByRole('status').filter({ hasText: 'Sync cancelled.' }).waitFor();
    await page.evaluate(() => {
      window.holdSyncForCancel = false;
      sessionStorage.removeItem('collectionUiTheme');
    });
    checks++;

    for (const cacheReply of ['missing', 'pending']) {
      await page.evaluate(mode => {
        sessionStorage.clear();
        sessionStorage.setItem('examSession', '1');
        sessionStorage.setItem('cacheReply', mode);
      }, cacheReply);
      await page.goto('http://localhost/collection.html?mode=exams');
      await page.getByRole('status').filter({ hasText: 'Schedule collected. The cache save could not be confirmed.' }).waitFor({ timeout: 8000 });
      await page.locator('#workspace[data-phase="ready"]').waitFor();
      assert.equal(await page.locator('.review-week-item').count(), 2);
      assert.equal(await page.locator('#downloadAllBtn').isEnabled(), true);
      assert.equal(await page.locator('#syncAllBtn').isEnabled(), true);
      assert.equal(await page.locator('#retryBtn').isVisible(), false);
      checks++;
    }
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('missingCollectionWorker', '1');
    });
    await page.goto('http://localhost/popup.html?testCollection=1');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Reload TDTU Schedule Exporter' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.tabEventLog), []);
    checks++;

    // 21. Empty examTabs -> exam.noneFound, partial examTab -> error & not synced, .badge.exam-clash at 320px
    await page.route('http://localhost/lib/collector.mjs', route => {
      if (!new URL(route.request().url()).search) {
        return route.fulfill({
          contentType: 'application/javascript',
          body: "export * from '/lib/collector.mjs?orig=1';\nexport async function collectAllExamTabs() { return []; }\n"
        });
      }
      return route.fallback();
    });
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('examSession', '1');
    });
    await page.goto('http://localhost/collection.html?mode=exams');
    await page.getByRole('status').filter({ hasText: 'No exam sessions found.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#syncAllBtn').isVisible(), false);
    await page.unroute('http://localhost/lib/collector.mjs');

    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('examSession', 'partial');
    });
    await page.goto('http://localhost/collection.html?mode=exams');
    await page.getByRole('status').filter({ hasText: /Some exam data could not be read/ }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#statusBanner').evaluate(el => el.classList.contains('error')), true);
    assert.notEqual(await page.locator('#workspace').getAttribute('data-phase'), 'synced');
    assert.equal(await page.locator('#syncAllBtn').isVisible(), false);
    assert.equal(await page.locator('#downloadAllBtn').isEnabled(), true);

    await page.setViewportSize({ width: 320, height: 820 });
    await page.evaluate(() => {
      sessionStorage.clear();
      localStorage.setItem('cachedSchedule', JSON.stringify({
        updatedAt: Date.now(),
        classes: [],
        exams: [{
          key: '136|final|502044||1',
          name: 'Algorithms and Distributed Computing Final Examination Session',
          code: '502044',
          room: 'A0702',
          start: '2099-11-09T07:30:00',
          end: '2099-11-09T09:00:00'
        }]
      }));
      sessionStorage.setItem('ext_session_lastCollection', JSON.stringify({
        ts: Date.now(),
        weeks: [{
          range: { from: '2099-11-09', to: '2099-11-16' },
          classes: [{
            name: 'Phương pháp lập trình',
            engName: 'Programming Methodology',
            code: '501042',
            room: 'F307',
            group: 'Nhóm 5',
            dayOfWeek: 1,
            periodStart: 1,
            periodEnd: 3,
            exactDate: '2099-11-09'
          }]
        }],
        examTabs: [],
        syncedClassPayloads: [],
        syncedExamPayloads: []
      }));
    });
    await page.goto('http://localhost/collection.html');
    await page.locator('.badge.exam-clash').first().waitFor({ state: 'visible' });
    await noOverflow();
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
      console.log(`PASS: collection E2E (${checks} checks, 0 page errors, 0 overflow). Artifacts: ${artifactDir}`);
    })
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { run };
