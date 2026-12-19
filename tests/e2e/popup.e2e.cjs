// tests/e2e/popup.e2e.cjs — Isolated Popup E2E suite (inline TDTU sign-in, account bar, Classes|Exams switch, 1-week API load, day strip, conflicts, color popover, exports, Up Next, alerts, Sign Out, 320px responsiveness).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
  const { context, page, errors, noOverflow, artifactDir: outDir } = await createExtensionPage(browser, {
    viewport: { width: 320, height: 640 },
    artifactDir
  });
  let checks = 0;

  async function open(language, { authenticated = true, hasSecondMajor = false } = {}) {
    await page.goto('http://localhost/popup.html');
    await page.evaluate(({ lang, auth, dual }) => {
      sessionStorage.clear();
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 6,
        language: lang,
        upcomingOnly: false,
        showRoomHelper: true,
        freshnessDays: 7
      }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
      localStorage.removeItem('syncJob');
      localStorage.removeItem('portalVault');
      if (auth) {
        const session = {
          mssv: '52200123',
          fullName: 'Nguyen Van A',
          email: '52200123@student.tdtu.edu.vn',
          hasSecondMajor: dual,
          authenticatedAt: Date.now()
        };
        window.setMockApiState({ authenticated: true, session, weeks: null, examTabs: null, failCode: '', slow: false });
        sessionStorage.setItem('ext_session_tdtuApiSession', JSON.stringify({ token: 'tok-init', ...session }));
      } else {
        window.setMockApiState({ authenticated: false, session: null, weeks: null, examTabs: null, failCode: '', slow: false, loginHasSecondMajor: dual });
      }
    }, { lang: language, auth: authenticated, dual: hasSecondMajor });
    await page.reload();
    await page.waitForFunction(lang => document.documentElement.lang === lang && !!document.body.dataset.stage, language);
  }

  async function fetchClasses(rows, { complete = true, from = '2026-11-09', to = '2026-11-16' } = {}) {
    await page.evaluate(({ data, isComplete, f, t }) => {
      window.mockApiState.weeks = [{
        range: isComplete ? { from: f, to: t } : null,
        classes: data,
        complete: isComplete
      }];
      window.mockApiState.slow = false;
      window.mockApiState.failCode = '';
    }, { data: rows, isComplete: complete, f: from, t: to });
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
  }

  try {
    // 1. Unauthenticated inline sign-in form -> validation error -> wrong credentials -> sign in -> account bar -> Sign Out (EN & VI)
    for (const language of ['en', 'vi']) {
      await open(language, { authenticated: false, hasSecondMajor: true });
      await noOverflow();

      assert.equal(await page.locator('#popupSignInPanel').isVisible(), true);
      assert.equal(await page.locator('#timetablePanel').isVisible(), false);
      assert.equal(await page.locator('#popupAccountBar').isVisible(), false);
      assert.equal(await page.locator('#fetchBtn').isVisible(), false);

      // Empty submit shows validation error
      await page.locator('#popupSignInBtn').click();
      await page.locator('#popupSignInError').waitFor({ state: 'visible' });

      // Wrong password shows auth error and wipes password input
      await page.locator('#popupStudentId').fill('52200123');
      await page.locator('#popupPassword').fill('wrong');
      await page.locator('#popupSignInBtn').click();
      await page.locator('#popupSignInError').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#popupPassword').inputValue(), '', 'password input must be wiped immediately');

      // Valid sign-in transitions to timetablePanel + account bar with dual-major badge
      await page.locator('#popupPassword').fill('MySecret123');
      await page.locator('#popupSignInBtn').click();
      await page.locator('#popupAccountBar').waitFor({ state: 'visible' });
      assert.match(await page.locator('#popupAccountName').innerText(), /Nguyen Van A \(52200123\)/);
      assert.equal(await page.locator('#popupDualMajorBadge').isVisible(), true);
      assert.equal(await page.locator('#popupSignInPanel').isVisible(), false);
      assert.equal(await page.locator('#timetablePanel').isVisible(), true);
      assert.equal(await page.locator('#fetchBtn').isVisible(), true);
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `popup-signedin-${language}.png`), fullPage: true });
      checks++;

      // Classes | Exams segmented switch + keyboard navigation
      assert.equal(await page.locator('#kindClassesBtn').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#kindExamsBtn').getAttribute('aria-pressed'), 'false');
      await page.locator('#kindClassesBtn').focus();
      await page.keyboard.press('ArrowRight');
      assert(await page.locator('#kindExamsBtn').evaluate(el => el === document.activeElement));
      await page.locator('#kindExamsBtn').click();
      assert.equal(await page.locator('#kindExamsBtn').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#kindClassesBtn').getAttribute('aria-pressed'), 'false');
      await noOverflow();
      await page.locator('#kindClassesBtn').click();
      assert.equal(await page.locator('#kindClassesBtn').getAttribute('aria-pressed'), 'true');
      checks++;

      // Fetch 1-week classes, select day, switch Classes -> Exams clears inline schedule cleanly
      await fetchClasses([base]);
      assert(await page.locator('#exportICS').isEnabled());
      await page.locator('.week-day').first().click();
      await page.locator('#dayViewHint').waitFor({ state: 'visible' });
      await page.locator('#kindExamsBtn').click();
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
      assert(!(await page.locator('#weekStrip').isVisible()));
      assert(!(await page.locator('#dayViewTools').isVisible()));
      assert(!(await page.locator('#dayViewHint').isVisible()));
      await page.locator('#kindClassesBtn').click();

      // Slow API request disables interactive controls cleanly
      await fetchClasses([base]);
      await page.evaluate(() => { window.mockApiState.slow = 400; });
      await page.locator('#fetchBtn').click();
      assert(await page.locator('#syncGoogle').isDisabled());
      assert(await page.locator('#kindClassesBtn').isDisabled());
      assert(await page.locator('#kindExamsBtn').isDisabled());
      assert(await page.locator('#popupTermSelect').isDisabled());
      assert(await page.locator('#exportICS').isDisabled());
      assert(await page.locator('#downloadBtn').isDisabled());
      assert(await page.locator('.week-day').first().isDisabled());
      assert(await page.locator('#allDaysBtn').isDisabled());
      await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
      checks++;

      // Empty week (complete: true, classes: []) shows idle no-classes state
      await fetchClasses([], { complete: true });
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
      checks++;

      // Empty unverified week shows error status
      await fetchClasses([], { complete: false });
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
      assert(await page.locator('#statusBanner').evaluate(el => el.classList.contains('error')));
      checks++;

      // Time conflict detection + inline color popover + live language switch
      await fetchClasses([base, { ...base, code: '502044', name: 'Tổ chức máy tính', periodEnd: 4 }]);
      assert(await page.locator('#scheduleContainer').evaluate(el => el.open));
      assert(await page.locator('#overlapWarn').isVisible());
      assert.equal(await page.locator('.week-day').first().locator('.week-day-dot').count(), 2);
      assert.equal(await page.locator('#colorPopover').getAttribute('aria-labelledby'), 'colorPopoverTitle');
      await page.locator('.popup-color-btn').first().click();
      await page.locator('#colorPopover').waitFor({ state: 'visible' });
      await page.locator('#colorPopoverGrid button[data-color="banana"]').click();
      assert.equal(await page.locator('.class-card').first().evaluate(el => el.style.getPropertyValue('--subject-color')), '#F6BF26');
      if (language === 'en') {
        await page.evaluate(() => {
          const s = JSON.parse(localStorage.getItem('settings'));
          s.language = 'vi';
          return chrome.storage.local.set({ settings: s });
        });
        await page.waitForFunction(() => document.querySelector('#statusText')?.textContent?.includes('Có lớp trùng giờ'));
        await page.evaluate(() => {
          const s = JSON.parse(localStorage.getItem('settings'));
          s.language = 'en';
          return chrome.storage.local.set({ settings: s });
        });
        await page.waitForFunction(() => document.querySelector('#statusText')?.textContent?.includes('Time conflict'));
      }
      checks++;

      // Day strip keyboard navigation + ICS/CSV/PNG exports
      await fetchClasses([base, { ...base, periodStart: 7, periodEnd: 9 }, { ...base, code: '502044', dayOfWeek: 2, exactDate: '2026-11-10' }]);
      await page.locator('.week-day').first().click();
      assert.equal(await page.locator('.class-card').count(), 2);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.class-card').count(), 1);
      await page.locator('#allDaysBtn').click();
      assert.equal(await page.locator('.class-card').count(), 3);
      checks++;

      for (const [id, extension] of [['exportICS', '.ics'], ['exportExcel', '.csv'], ['exportPNG', '.png']]) {
        await page.locator('#downloadBtn').click();
        assert(await page.locator('#exportDialog').evaluate(el => el.open));
        const pending = page.waitForEvent('download', { timeout: 10000 });
        await page.locator('#' + id).click();
        const download = await pending;
        assert(download.suggestedFilename().endsWith(extension));
        const dlPath = await download.path();
        if (extension === '.png') {
          const buf = fs.readFileSync(dlPath);
          assert.equal(buf[0], 0x89);
          assert.equal(buf.subarray(1, 4).toString('ascii'), 'PNG');
          assert(buf.length > 5000, 'exported PNG should be non-trivial image');
          if (language === 'en') {
            fs.copyFileSync(dlPath, path.join(outDir, 'timetable-popup-en.png'));
          }
        } else {
          const body = fs.readFileSync(dlPath, 'utf8');
          if (extension === '.ics') {
            assert.match(body, /BEGIN:VTIMEZONE/);
            assert.equal((body.match(/BEGIN:VEVENT/g) || []).length, 3);
          } else {
            assert.equal(body.trim().split('\n').length, 4);
          }
        }
        checks++;
      }

      // Sign Out clears schedule, hides account bar, and shows inline sign-in panel
      await page.locator('#popupSignOutBtn').click();
      await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#popupAccountBar').isVisible(), false);
      assert.equal(await page.locator('.class-card').count(), 0);
      assert.equal(await page.evaluate(() => window.tdtuLogoutCalls >= 1), true);
      await noOverflow();
      checks++;
    }

    // 2. Partial week read preserves existing cachedSchedule and still allows exports
    await open('en', { authenticated: true });
    await page.evaluate(async lesson => {
      const { mondayOfIso, offsetCalendarDate, vietnamDate } = await import('/lib/dates.mjs');
      const monday = mondayOfIso(vietnamDate());
      const saved = { ...lesson, dayOfWeek: 2, exactDate: offsetCalendarDate(monday, 1) };
      localStorage.setItem('cachedSchedule', JSON.stringify({ classes: [saved], exams: [] }));
      window.mockApiState.weeks = [{
        range: null,
        classes: [{ ...lesson, exactDate: monday }],
        complete: false
      }];
    }, base);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    assert.match(await page.locator('#statusText').innerText(), /Google Calendar sync requires a complete week/);
    const cachedDays = await page.evaluate(() => JSON.parse(localStorage.getItem('cachedSchedule')).classes.map(cls => cls.dayOfWeek));
    assert.deepEqual(cachedDays, [2]);
    assert.equal(await page.locator('#syncGoogle').isDisabled(), true);
    assert.equal(await page.locator('#syncStatus').isVisible(), false);
    assert.equal(await page.locator('#exportICS').isEnabled(), true);
    checks++;

    // 3. Popup Exam mode fetch + Exam tab strip switch + ICS download
    await open('en', { authenticated: true });
    await page.locator('#kindExamsBtn').click();
    await page.evaluate(() => {
      window.mockApiState.examTabs = [
        {
          termId: '136', termName: 'HK1/2026-2027', kind: 'midterm', complete: true,
          exams: [{ key: '136|midterm|501042|Nhóm 1|1', termId: '136', name: 'Programming', engName: 'Programming', code: '501042', group: 'Nhóm 1', room: 'F307', start: '2026-11-15T08:00:00', end: '2026-11-15T09:00:00', examKind: 'midterm' }]
        },
        {
          termId: '136', termName: 'HK1/2026-2027', kind: 'final', complete: true,
          exams: [{ key: '136|final|502044|Nhóm 5|1', termId: '136', name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' }]
        }
      ];
    });
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    await page.locator('#examTabStrip').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#examTabStrip .exam-tab-pill').count(), 2);
    await page.locator('#examTabStrip .exam-tab-pill').nth(1).click();
    assert.equal(await page.locator('#examTabStrip .exam-tab-pill').nth(1).getAttribute('aria-pressed'), 'true');
    assert(await page.locator('#downloadBtn').isVisible());
    await page.locator('#downloadBtn').click();
    const examIcsWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportICS').click();
    const examIcs = await examIcsWait;
    assert.equal(examIcs.suggestedFilename(), 'tdtu-lichthi.ics');
    assert.match(fs.readFileSync(await examIcs.path(), 'utf8'), /SUMMARY:Thi: Algorithms/);
    checks++;

    // 4. Popup Up Next card + Next Exam line + Room Helper + Stale Cache Notice + zero overflow
    await open('en', { authenticated: true });
    await page.evaluate(() => {
      const fmtIso = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
      const tomorrowIso = fmtIso(Date.now() + 24 * 60 * 60 * 1000);
      const examIso = fmtIso(Date.now() + 5 * 24 * 60 * 60 * 1000);
      localStorage.setItem('cachedSchedule', JSON.stringify({
        updatedAt: Date.now() - 9 * 86400000,
        classes: [{ name: 'Distributed Systems', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: tomorrowIso }],
        exams: [{ key: '136|final|502044||1', name: 'Algorithms', code: '502044', room: 'A0702', start: `${examIso}T08:00:00`, end: `${examIso}T09:30:00` }]
      }));
      localStorage.setItem('scheduleAlert', JSON.stringify({ kind: 'stale', daysOld: 9, ts: Date.now() }));
      sessionStorage.setItem('mockBadgeText', '•');
    });
    await page.reload();
    await page.locator('#upNextCard').waitFor({ state: 'visible' });
    assert.match(await page.locator('#upNextName').innerText(), /Distributed Systems/);
    assert.match(await page.locator('#upNextRoom').innerText(), /F307/);
    assert.match(await page.locator('#upNextRoom').innerText(), /Bldg F · Fl 3/);
    await page.locator('#nextExamLine').waitFor({ state: 'visible' });
    assert.match(await page.locator('#nextExamLine').innerText(), /Next exam: Algorithms · D-5/);
    await page.locator('#staleCacheNotice').waitFor({ state: 'visible' });
    assert.match(await page.locator('#staleCacheNotice').innerText(), /9d old/);
    assert.equal(await page.evaluate(() => window.badgeTextCalls.includes('')), false, 'stale badge must not be wiped on popup open');
    assert.equal(await page.evaluate(() => window.mockBadgeText), '•');
    await page.evaluate(() => sessionStorage.removeItem('mockBadgeText'));
    await noOverflow();
    await page.screenshot({ path: path.join(outDir, 'popup-upnext-en.png'), fullPage: true });
    checks++;

    // 5. Reopening popup mid-sync restores Cancel sync with active syncJob.jobId
    await open('en', { authenticated: true });
    await page.evaluate(() => {
      localStorage.setItem('syncJob', JSON.stringify({
        jobId: 'bg-99',
        state: 'running',
        ts: Date.now(),
        leaseUntil: Date.now() + 60000,
        msg: 'Syncing 1/3…'
      }));
    });
    await page.reload();
    await page.locator('#cancelSyncBtn').waitFor({ state: 'visible' });
    await page.locator('#syncStatus').filter({ hasText: 'Syncing 1/3…' }).waitFor();
    await page.locator('#cancelSyncBtn').click();
    assert.deepEqual(await page.evaluate(() => window.syncCancelCalls.at(-1)), { type: 'sync:cancel', jobId: 'bg-99' });
    await page.evaluate(() => localStorage.removeItem('syncJob'));
    checks++;

    // 6. Expandable "Today's remaining classes" strip when >=2 classes remain today
    await page.evaluate(() => {
      sessionStorage.setItem('popupFixedNowIso', '2026-12-09T06:00:00+07:00');
      localStorage.setItem('cachedSchedule', JSON.stringify({
        updatedAt: Date.now(),
        classes: [
          { name: 'Morning Algo', code: '502044', room: 'F307', dayOfWeek: 3, periodStart: 1, periodEnd: 3, exactDate: '2026-12-09' },
          { name: 'Afternoon DB', code: '302053', room: 'B204', dayOfWeek: 3, periodStart: 7, periodEnd: 9, exactDate: '2026-12-09' }
        ],
        exams: []
      }));
      localStorage.removeItem('scheduleAlert');
    });
    await page.reload();
    await page.locator('#upNextCard').waitFor({ state: 'visible' });
    assert.match(await page.locator('#upNextName').innerText(), /Morning Algo/);
    await page.locator('#todayRemainingWrap').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#todayRemainingToggle').innerText(), '1 more class today');
    assert.equal(await page.locator('#todayRemainingWrap').evaluate(el => el.open), false);
    await page.locator('#todayRemainingToggle').click();
    assert.equal(await page.locator('#todayRemainingWrap').evaluate(el => el.open), true);
    await page.locator('#todayRemainingList').waitFor({ state: 'visible' });
    assert.match(await page.locator('#todayRemainingList').innerText(), /Afternoon DB/);
    await noOverflow();
    await page.evaluate(() => sessionStorage.removeItem('popupFixedNowIso'));
    checks++;

    // 7. #scheduleLabelText preserves data-i18n across schedule load, kind switch, and EN->VI switch
    await open('en', { authenticated: true });
    await fetchClasses([base]);
    assert.equal(await page.locator('#scheduleLabelText').getAttribute('data-i18n'), 'popup.scheduleLabel');
    await page.locator('#kindExamsBtn').click();
    assert.equal(await page.locator('#scheduleLabelText').getAttribute('data-i18n'), 'popup.scheduleLabel');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings'));
      s.language = 'vi';
      return chrome.storage.local.set({ settings: s });
    });
    await page.waitForFunction(() => document.querySelector('#scheduleLabelText')?.textContent === 'Lịch học');
    checks++;

    // 8. D-1/D-0 exam alert banner + personal subject-note badge + .btn-inline-add
    await open('en', { authenticated: true });
    await page.evaluate(() => {
      localStorage.setItem('scheduleAlert', JSON.stringify({ kind: 'exam-tomorrow', name: 'Algorithms', daysUntil: 1 }));
    });
    await page.reload();
    await page.locator('#staleCacheNotice.is-exam-alert').waitFor({ state: 'visible' });
    assert.match(await page.locator('#staleCacheText').innerText(), /Exam tomorrow: Algorithms/);
    assert.equal(await page.locator('#staleCacheRefreshBtn').isVisible(), false);
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      s.subjects = { '501042': { color: 'tomato', name: 'PPLT', note: 'Lab seat 12' } };
      return chrome.storage.local.set({ settings: s });
    });
    await fetchClasses([base, { ...base, code: '999111', name: 'Uncolored Course', periodStart: 7, periodEnd: 9 }]);
    await page.waitForFunction(() => !!localStorage.getItem('cachedSchedule'));
    await page.evaluate(() => chrome.storage.local.set({
      cachedSchedule: { updatedAt: Date.now(), classes: [], exams: [] }
    }));
    await page.waitForTimeout(50);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('scheduleAlert')))?.kind, 'exam-tomorrow');
    assert.equal(await page.locator('#staleCacheNotice.is-exam-alert').isVisible(), true);
    await page.locator('#scheduleLabel').click();
    await page.locator('.badge.subject-note').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('.badge.subject-note').first().innerText(), /Lab seat 12/);
    await page.locator('#colorHint .btn-inline-add').waitFor({ state: 'visible' });
    await noOverflow();
    await page.locator('#colorHint .btn-inline-add').click();
    await page.waitForFunction(() => document.querySelector('#colorHint').hidden === true);
    assert.equal(await page.evaluate(() => Boolean(JSON.parse(localStorage.getItem('settings')).subjects['999111']?.color)), true);
    checks++;

    // 9. Background changes alert banner in Popup + Open full workspace button
    await open('en', { authenticated: true });
    await page.evaluate(() => {
      localStorage.setItem('scheduleAlert', JSON.stringify({ kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() }));
    });
    await page.reload();
    await page.locator('#staleCacheNotice.is-changes-alert').waitFor({ state: 'visible' });
    assert.match(await page.locator('#staleCacheText').innerText(), /1 room change/);
    assert.match(await page.locator('#staleCacheRefreshBtn').innerText(), /View schedule/);
    await page.locator('#openWorkspaceBtn').click();
    assert.equal(await page.evaluate(() => window.createdTabs.at(-1)?.url), '/collection.html');
    await page.evaluate(() => localStorage.removeItem('scheduleAlert'));
    checks++;

    // 10. Cold-start locked PIN vault keeps #timetablePanel/#fetchBtn accessible and opens #vaultUnlockDialog on click
    await open('en', { authenticated: false });
    await page.evaluate(async lesson => {
      const s = JSON.parse(localStorage.getItem('settings'));
      s.autoPortalLogin = true;
      localStorage.setItem('settings', JSON.stringify(s));
      const { savePortalCredentials, lockPortalVault } = await import('/lib/portal-vault.mjs');
      await savePortalCredentials({ studentId: '52200123', password: 'MyTdtuSecret#99', pin: '4829' });
      await lockPortalVault();
      window.setMockApiState({
        authenticated: false,
        session: null,
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [lesson], complete: true }],
        failCode: '',
        evictSessionOnFail: false,
        slow: false
      });
    }, base);
    await page.reload();
    await page.waitForFunction(() => document.documentElement.lang === 'en' && !!document.body.dataset.stage);
    assert.equal(await page.locator('#popupSignInPanel').isVisible(), false, 'Cold-start PIN-locked vault must not hide timetablePanel behind inline sign-in');
    assert.equal(await page.locator('#timetablePanel').isVisible(), true);
    assert.equal(await page.locator('#fetchBtn').isVisible(), true);
    await page.locator('#fetchBtn').click();
    await page.locator('#vaultUnlockDialog').waitFor({ state: 'visible' });
    await page.locator('#vaultUnlockPin').fill('4829');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('#vaultUnlockDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled && document.querySelectorAll('.class-card').length === 1);
    assert.equal(await page.locator('#popupAccountBar').isVisible(), true);
    checks++;

    // 11. Mid-fetch 401 session eviction (storage.onChanged before response) still opens #vaultUnlockDialog / #popupSignInPanel, and external tdtu:logout wipes stale state
    // (a) 401 eviction -> VAULT_LOCKED still opens #vaultUnlockDialog and retries cleanly
    await page.evaluate(async lesson => {
      const { lockPortalVault } = await import('/lib/portal-vault.mjs');
      await lockPortalVault();
      window.setMockApiState({
        failCode: 'VAULT_LOCKED',
        failError: 'Credential vault is locked',
        failOnce: true,
        evictSessionOnFail: true,
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [lesson], complete: true }],
        slow: false
      });
    }, base);
    await page.locator('#fetchBtn').click();
    await page.locator('#vaultUnlockDialog').waitFor({ state: 'visible' });
    await page.locator('#vaultUnlockPin').fill('4829');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('#vaultUnlockDialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled && document.querySelectorAll('.class-card').length === 1);
    assert.equal(await page.locator('#popupAccountBar').isVisible(), true);

    // (b) 401 eviction -> AUTH_REQUIRED transitions cleanly to sign-in panel and logs auth.token-expired (not "Signed out of TDTU.")
    await open('en', { authenticated: true });
    await page.evaluate(async () => {
      localStorage.removeItem('diagnosticLog');
      window.setMockApiState({
        failCode: 'AUTH_REQUIRED',
        failError: 'Authentication required',
        failOnce: true,
        evictSessionOnFail: true,
        slow: false
      });
    });
    await page.locator('#fetchBtn').click();
    await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
    assert.match(await page.locator('#statusText').innerText(), /Sign in with your TDTU account/);
    await page.waitForFunction(() => {
      try {
        const raw = localStorage.getItem('diagnosticLog');
        const entries = raw ? JSON.parse(raw) : [];
        return Array.isArray(entries) && entries.some(e => e.event === 'auth.token-expired');
      } catch {
        return false;
      }
    });

    // (c) External tdtu:logout mid-fetch wipes stale schedule and shows signed-out status
    await open('en', { authenticated: true });
    await fetchClasses([base]);
    assert.equal(await page.locator('.class-card').count(), 1);
    await page.evaluate(() => { window.mockApiState.slow = 500; });
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => document.querySelector('#fetchBtn').disabled === true);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'tdtu:logout' }));
    await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#popupAccountBar').isVisible(), false);
    assert.equal(await page.locator('.class-card').count(), 0);
    assert.match(await page.locator('#statusText').innerText(), /Signed out of TDTU/);
    checks++;

    // 12. Empty-but-incomplete exam tab surfaces error / exam.partialRead instead of idle / exam.noneFound
    await open('en', { authenticated: true });
    await page.locator('#kindExamsBtn').click();
    await page.evaluate(() => {
      window.mockApiState.examTabs = [{
        termId: '136',
        termName: 'HK1/2026-2027',
        kind: 'second-final',
        complete: false,
        exams: []
      }];
    });
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    assert.equal(await page.locator('#statusBanner').evaluate(el => el.classList.contains('error')), true);
    assert.match(await page.locator('#statusText').innerText(), /Some exam data could not be read/);
    checks++;

    // 13. Popup 320px semester picker: Auto -> explicit immediate fetch -> empty-result recovery -> showPastSemesters & EN/VI live sync -> Exams preferredTerm -> reload restore -> Sign Out cleanup
    await open('en', { authenticated: true });
    assert.equal(await page.locator('#popupTermRow').isVisible(), false);
    await page.evaluate(lesson => {
      window.tdtuRequests.length = 0;
      window.setMockApiState({
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [lesson], complete: true }],
        portalOptions: {
          classes: {
            terms: [
              { value: '20251', label: 'HK1/2025-2026', selected: false },
              { value: '20262', label: 'HK2/2026-2027', selected: true },
              { value: '20263', label: 'Học kỳ hè năm học 2026-2027', selected: false }
            ],
            currentTermId: '20262',
            weeks: []
          },
          exams: {
            terms: [
              { value: '136', label: 'HK2/2026-2027', selected: true },
              { value: '137', label: 'HK hè/2026-2027', selected: false }
            ],
            currentTermId: '136'
          }
        }
      });
    }, base);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    await page.locator('#popupTermRow').waitFor({ state: 'visible' });
    assert.deepEqual(
      await page.locator('#popupTermSelect option').evaluateAll(opts => opts.map(o => o.value)),
      ['', '20262', '20263']
    );
    assert.equal(await page.locator('#popupTermSelect option').first().innerText(), 'Auto · HK2/2026-2027');
    assert.equal(await page.evaluate(() => window.tdtuRequests.at(-1)?.termId), null);

    // Changing #popupTermSelect immediately triggers fetch with chosen termId and zero overflow at 320px
    const reqsBefore = await page.evaluate(() => window.tdtuRequests.length);
    await page.locator('#popupTermSelect').selectOption('20263');
    await page.waitForFunction(n => window.tdtuRequests.length > n && !document.querySelector('#fetchBtn').disabled, reqsBefore);
    assert.equal(await page.evaluate(() => window.tdtuRequests.at(-1)?.termId), '20263');
    await noOverflow();

    // Live showPastSemesters + language toggle updates options & Auto label without overflow
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings'));
      s.showPastSemesters = true;
      s.language = 'vi';
      return chrome.storage.local.set({ settings: s });
    });
    await page.waitForFunction(() => document.querySelectorAll('#popupTermSelect option').length === 4);
    assert.equal(await page.locator('#popupTermSelect option').first().innerText(), 'Tự động · HK2/2026-2027');
    await noOverflow();

    // Selecting empty past term still keeps #popupTermRow visible; hiding past semesters stops submitting hidden past termId
    await page.evaluate(() => { window.mockApiState.weeks = [{ range: { from: '2025-09-01', to: '2025-09-08' }, classes: [], complete: true }]; });
    const reqsBeforePast = await page.evaluate(() => window.tdtuRequests.length);
    await page.locator('#popupTermSelect').selectOption('20251');
    await page.waitForFunction(n => window.tdtuRequests.length > n && !document.querySelector('#fetchBtn').disabled, reqsBeforePast);
    assert.equal(await page.locator('#popupTermRow').isVisible(), true);
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings'));
      s.showPastSemesters = false;
      s.language = 'en';
      return chrome.storage.local.set({ settings: s });
    });
    await page.waitForFunction(() => document.querySelectorAll('#popupTermSelect option').length === 3);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    assert.equal(await page.evaluate(() => window.tdtuRequests.at(-1)?.termId), '20262');

    // Explicit -> Auto ('') round-trip triggers immediate fetch with termId: null
    const reqsBeforeAuto = await page.evaluate(() => window.tdtuRequests.length);
    await page.locator('#popupTermSelect').selectOption('');
    await page.waitForFunction(n => window.tdtuRequests.length > n && !document.querySelector('#fetchBtn').disabled, reqsBeforeAuto);
    assert.equal(await page.evaluate(() => window.tdtuRequests.at(-1)?.termId), null);

    // Exams mode sends termId: null + preferredTerm in Auto mode (non-past 20262) and persists across reload; Sign Out wipes popupTermState
    await page.locator('#kindExamsBtn').click();
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    const examReq = await page.evaluate(() => window.tdtuRequests.at(-1));
    assert.equal(examReq.type, 'tdtu:collect-exams');
    assert.equal(examReq.termId, null);
    assert.equal(examReq.preferredTerm?.value, '20262');
    await page.reload();
    await page.locator('#popupTermRow').waitFor({ state: 'visible' });
    await page.locator('#popupSignOutBtn').click();
    await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ext_session_popupTermState')), null);

    // Mismatched-mssv popupTermState is ignored on init() and removed from session storage
    await open('en', { authenticated: true });
    await page.evaluate(() => {
      sessionStorage.setItem('ext_session_popupTermState', JSON.stringify({
        mssv: '52200999',
        portalOptions: {
          classes: {
            terms: [{ value: '20262', label: 'HK2/2026-2027', selected: true }],
            currentTermId: '20262'
          },
          exams: { terms: [], currentTermId: '' }
        },
        selectedTermId: { classes: '20262', exams: '' }
      }));
    });
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.stage === 'idle');
    assert.equal(await page.locator('#popupTermRow').isVisible(), false, 'mismatched mssv popupTermState must not hydrate picker');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ext_session_popupTermState')), null);
    await page.evaluate(lesson => {
      window.tdtuRequests.length = 0;
      window.setMockApiState({
        weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [lesson], complete: true }],
        portalOptions: {
          classes: {
            terms: [
              { value: '20262', label: 'HK2/2026-2027', selected: true },
              { value: '20263', label: 'HK hè/2026-2027', selected: false }
            ],
            currentTermId: '20262',
            weeks: []
          }
        }
      });
    }, base);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    assert.equal(await page.evaluate(() => window.tdtuRequests.at(-1)?.termId), null, 'first fetch after mismatch must stay in Auto mode');
    await page.locator('#popupTermRow').waitFor({ state: 'visible' });
    assert.equal(
      await page.evaluate(() => JSON.parse(sessionStorage.getItem('ext_session_popupTermState') || '{}').mssv),
      '52200123'
    );

    // AUTH_REQUIRED during fetch clears popupTermState and hides #popupTermRow
    await page.evaluate(() => {
      window.setMockApiState({
        failCode: 'AUTH_REQUIRED',
        failError: 'Authentication required',
        failOnce: true,
        evictSessionOnFail: true,
        slow: false
      });
    });
    await page.locator('#fetchBtn').click();
    await page.locator('#popupSignInPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#popupTermRow').isVisible(), false);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ext_session_popupTermState')), null);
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
      console.log(`PASS: popup E2E (${checks} checks, 0 page errors, 0 overflow). Artifacts: ${artifactDir}`);
    })
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = { run };
