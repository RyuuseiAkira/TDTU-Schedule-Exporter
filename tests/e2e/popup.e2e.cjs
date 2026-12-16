// tests/e2e/popup.e2e.cjs — Isolated Popup E2E suite (workflows, Up Next, alerts, inline color popover, exports, Auto/Manual toggle, 320px responsiveness).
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

  async function open(language) {
    await page.goto('http://localhost/popup.html');
    await page.evaluate(lang => {
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 5,
        language: lang,
        automaticTimetable: false,
        upcomingOnly: false,
        showRoomHelper: true,
        freshnessDays: 7
      }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
    }, language);
    await page.reload();
    await page.waitForFunction(lang => document.documentElement.lang === lang && !!document.body.dataset.stage, language);
  }

  async function fetchClasses(rows) {
    await page.evaluate(data => { window.fixture = data; window.mode = 'normal'; }, rows);
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
  }

  try {
    // 1. Popup checks (EN + VI, Auto/Manual toggle, inline color popover, ICS/CSV/PNG exports)
    for (const language of ['en', 'vi']) {
      await open(language);
      await noOverflow();

      // Popup Auto/Manual segmented toggle persists to storage.local & switches workflow live
      assert.equal(await page.locator('#modeManualBtn').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#modeAutoBtn').getAttribute('aria-pressed'), 'false');
      assert(!(await page.locator('#autoWeeksBadge').isVisible()));
      await page.locator('#modeManualBtn').focus();
      await page.keyboard.press('ArrowLeft');
      assert(await page.locator('#modeAutoBtn').evaluate(el => el === document.activeElement));
      await page.locator('#modeAutoBtn').click();
      assert.equal(await page.locator('#modeAutoBtn').getAttribute('aria-pressed'), 'true');
      assert(await page.locator('#autoWeeksBadge').isVisible());
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).automaticTimetable), true);
      await noOverflow();
      await page.screenshot({ path: path.join(outDir, `popup-auto-${language}.png`), fullPage: true });
      await page.evaluate(() => {
        const save = chrome.storage.local.set;
        const gate = new Promise(resolve => { window.finishModeSave = resolve; });
        chrome.storage.local.set = async data => {
          if ('settings' in data) {
            await gate;
            chrome.storage.local.set = save;
          }
          return save(data);
        };
      });
      await page.locator('#modeManualBtn').click();
      assert(await page.locator('#fetchBtn').isDisabled());
      await page.evaluate(() => window.finishModeSave());
      await page.locator('#modeManualBtn[aria-pressed="true"]').waitFor();
      assert.equal(await page.locator('#modeManualBtn').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).automaticTimetable), false);
      checks++;

      await fetchClasses([base]);
      assert(await page.locator('#exportICS').isEnabled());
      await page.locator('.week-day').first().click();
      await page.locator('#dayViewHint').waitFor({ state: 'visible' });
      // Switching Manual -> Auto after selecting a day clears the inline schedule and day-view UI cleanly
      await page.locator('#modeAutoBtn').click();
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
      assert(!(await page.locator('#weekStrip').isVisible()));
      assert(!(await page.locator('#dayViewTools').isVisible()));
      assert(!(await page.locator('#dayViewHint').isVisible()));
      await page.locator('#modeManualBtn').click();
      await fetchClasses([base]);
      await page.evaluate(() => { window.mode = 'slow'; });
      await page.locator('#fetchBtn').click();
      assert(await page.locator('#syncGoogle').isDisabled());
      assert(await page.locator('#modeAutoBtn').isDisabled());
      assert(await page.locator('#modeManualBtn').isDisabled());
      assert(await page.locator('#exportICS').isDisabled());
      assert(await page.locator('#downloadBtn').isDisabled());
      assert(await page.locator('.week-day').first().isDisabled());
      assert(await page.locator('#allDaysBtn').isDisabled());
      await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
      checks++;

      await fetchClasses([]);
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
      assert(await page.locator('#statusBanner').evaluate(el => el.classList.contains('error')));
      checks++;

      await fetchClasses([base, { ...base, code: '502044', name: 'Tổ chức máy tính', periodEnd: 4 }]);
      assert(await page.locator('#scheduleContainer').evaluate(el => el.open));
      assert(await page.locator('#overlapWarn').isVisible());
      assert.equal(await page.locator('.week-day').first().locator('.week-day-dot').count(), 2);
      // Test popup inline color popover & ARIA labelledby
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
    }

    // A partial manual read preserves the cached week and still allows exports.
    await open('en');
    await page.evaluate(async lesson => {
      const { mondayOfIso, offsetCalendarDate, vietnamDate } = await import('/lib/dates.mjs');
      const monday = mondayOfIso(vietnamDate());
      const saved = { ...lesson, dayOfWeek: 2, exactDate: offsetCalendarDate(monday, 1) };
      localStorage.setItem('cachedSchedule', JSON.stringify({ classes: [saved], exams: [] }));
      window.fixture = { classes: [{ ...lesson, exactDate: monday }] };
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

    // 2. Popup Exam mode ICS download
    await open('en');
    await page.evaluate(() => {
      window.popupTabUrl = 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx';
      window.fixture = {
        termId: '136', termName: 'HK1', kind: 'final', complete: true,
        exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: '2026-12-20T08:00:00', duration: 90 }]
      };
    });
    await page.locator('#fetchBtn').click();
    await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    assert(await page.locator('#downloadBtn').isVisible());
    await page.locator('#downloadBtn').click();
    const examIcsWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportICS').click();
    const examIcs = await examIcsWait;
    assert.equal(examIcs.suggestedFilename(), 'tdtu-lichthi.ics');
    assert.match(fs.readFileSync(await examIcs.path(), 'utf8'), /SUMMARY:Thi: Algorithms/);
    await page.evaluate(() => { window.popupTabUrl = null; });
    checks++;

    // 3. Popup Up Next card + Next Exam line + Room Helper + Stale Cache Notice + zero overflow
    await open('en');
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

    // 4. Reopening popup mid-sync restores Cancel sync with active syncJob.jobId
    await open('en');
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

    // 5. Expandable "Today's remaining classes" strip when >=2 classes remain today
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

    // 6. #scheduleLabelText preserves data-i18n across schedule load, clear, and EN->VI switch
    await open('en');
    await fetchClasses([base]);
    assert.equal(await page.locator('#scheduleLabelText').getAttribute('data-i18n'), 'popup.scheduleLabel');
    await page.locator('#modeAutoBtn').click();
    assert.equal(await page.locator('#scheduleLabelText').getAttribute('data-i18n'), 'popup.scheduleLabel');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings'));
      s.language = 'vi';
      return chrome.storage.local.set({ settings: s });
    });
    await page.waitForFunction(() => document.querySelector('#scheduleLabelText')?.textContent === 'Lịch học');
    checks++;

    // 7. D-1/D-0 exam alert banner + personal subject-note badge + .btn-inline-add
    await open('en');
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

    // 8. Background changes alert banner in Popup
    await open('en');
    await page.evaluate(() => {
      localStorage.setItem('scheduleAlert', JSON.stringify({ kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() }));
    });
    await page.reload();
    await page.locator('#staleCacheNotice.is-changes-alert').waitFor({ state: 'visible' });
    assert.match(await page.locator('#staleCacheText').innerText(), /1 room change/);
    assert.match(await page.locator('#staleCacheRefreshBtn').innerText(), /View schedule/);
    await page.evaluate(() => localStorage.removeItem('scheduleAlert'));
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
