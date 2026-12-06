// Run with Node + Playwright installed. Uses extension API mocks; never contacts Google/TDTU.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const artifactDir = process.env.UI_ARTIFACT_DIR || '/tmp/tdtu-design-audit';
fs.mkdirSync(artifactDir, { recursive: true });
const base = { name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' };

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/lib/chromium/chromium',
    headless: true
  });
  let checks = 0;
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://ui.test/**', route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const file = path.join(root, name);
      const mime = name.endsWith('.css')
        ? 'text/css'
        : (name.endsWith('.js') || name.endsWith('.mjs'))
          ? 'application/javascript'
          : name.endsWith('.svg')
            ? 'image/svg+xml'
            : 'text/html';
      route.fulfill({ body: fs.readFileSync(file), contentType: mime });
    });

    await page.addInitScript(() => {
      const listeners = [];
      const tabUpdatedListeners = new Set();
      const tabRemovedListeners = new Set();
      window.fixture = [];
      window.mode = 'normal';
      window.failSave = false;
      window.removedTabs = [];

      const sessionStore = {
        get: async keys => Object.fromEntries([keys].flat().map(k => [k, JSON.parse(sessionStorage.getItem('ext_session_' + k) || 'null')])),
        set: async obj => { for (const k in obj) sessionStorage.setItem('ext_session_' + k, JSON.stringify(obj[k])); },
        remove: async k => sessionStorage.removeItem('ext_session_' + k)
      };

      window.chrome = {
        storage: {
          local: {
            get: async keys => Object.fromEntries([keys].flat().map(key => [key, JSON.parse(localStorage.getItem(key) || 'null')])),
            set: async object => {
              if (window.failSave) throw Error('Storage failed');
              for (const key in object) {
                localStorage.setItem(key, JSON.stringify(object[key]));
                listeners.forEach(fn => fn({ [key]: { newValue: object[key] } }, 'local'));
              }
            },
            remove: async key => localStorage.removeItem(key)
          },
          session: sessionStore,
          onChanged: { addListener: fn => listeners.push(fn) }
        },
        tabs: {
          query: async () => [{ id: 1, url: window.popupTabUrl || 'https://lichhoc-lichthi.tdtu.edu.vn/' }],
          create: () => {},
          remove: async id => {
            window.removedTabs.push(id);
            tabRemovedListeners.forEach(fn => fn(id));
          },
          onUpdated: { addListener: fn => tabUpdatedListeners.add(fn), removeListener: fn => tabUpdatedListeners.delete(fn) },
          onRemoved: { addListener: fn => tabRemovedListeners.add(fn), removeListener: fn => tabRemovedListeners.delete(fn) }
        },
        runtime: {
          openOptionsPage: () => {},
          getURL: url => '/' + url,
          sendMessage: async msg => {
            if (window.failMessage) throw Error('No worker');
            if (msg?.type === 'calendar:list') {
              return {
                calendars: [
                  { id: 'primary', summary: 'Personal Calendar', primary: true },
                  { id: 'tdtu-cal@group.calendar.google.com', summary: 'TDTU Classes', primary: false },
                  { id: 'tdtu-exams@group.calendar.google.com', summary: 'TDTU Exams', primary: false }
                ]
              };
            }
            if (msg?.type === 'sync:purgePreview') {
              window.lastPurgePreview = msg;
              return { total: 4, classes: 3, exams: 1 };
            }
            if (msg?.type === 'sync:purge') {
              window.lastPurgeExecute = msg;
              return { deleted: 4 };
            }
            if (msg?.type === 'sync:cancel') return { cancelled: true };
            return { started: true };
          }
        },
        action: { setBadgeText: () => {}, setTitle: () => {} },
        identity: { getRedirectURL: () => 'https://demo.chromiumapp.org/' },
        scripting: {
          executeScript: async () => {
            if (window.mode === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
            if (window.mode === 'error') throw Error('Test failure');
            if (window.mode === 'general') return [{ result: { view: 'general' } }];
            return [{ result: window.fixture }];
          }
        }
      };

      const isCollectionEntry = (location.pathname === '/popup.html' && location.search === '?testCollection=1') ||
        location.pathname === '/collection.html';
      if (!isCollectionEntry) return;

      window.collectionSettings = {
        schemaVersion: 4,
        language: sessionStorage.getItem('collectionLanguage') || 'en',
        weeksToCollect: Number(sessionStorage.getItem('collectionWeeks')) || 2,
        clientId: '12345-demo.apps.googleusercontent.com',
        upcomingOnly: false,
        subjects: {
          '501042': { color: 'tomato', name: 'Distributed systems' },
          '502044': { color: 'peacock', name: 'Algorithms' },
          '302053': { color: 'basil', name: 'Database lab' }
        },
        blacklist: [{ type: 'name', match: 'Excluded seminar' }]
      };
      chrome.storage.local.get = async keys => {
        const list = [keys].flat();
        const out = {};
        for (const k of list) {
          if (k === 'settings') out.settings = window.collectionSettings;
          else out[k] = null;
        }
        return out;
      };
      chrome.storage.local.set = async obj => {
        if (obj.settings) {
          window.collectionSettings = obj.settings;
          listeners.forEach(fn => fn({ settings: { newValue: obj.settings } }, 'local'));
        }
      };

      const review = location.pathname === '/collection.html';
      const portal = { id: 1, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
      const timetable = { id: 2, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
      const examTab = { id: 7, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
      const stale = { ...timetable, id: 5 };
      const fallback = { ...timetable, id: 6 };
      const probe = { id: 8, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
      const surveyUrl = 'https://teaching-quality-survey.tdtu.edu.vn/choosesurvey.aspx';
      const surveyMode = sessionStorage.getItem('surveyMode');
      const examFastSession = () => sessionStorage.getItem('examSession') === '1';

      let loginTabOpen = false;
      let portalOpened = false;
      let weekly = false;
      let shown = -1;
      let activeExamTab = '0';

      Object.assign(chrome.tabs, {
        query: async () => review
          ? [stale, ...(loginTabOpen ? [portal] : []), ...(portalOpened ? [timetable] : []),
            ...(window.fallbackOpens && !window.closedSurvey ? [fallback] : [])]
          : [{ id: 3, url: 'https://example.org/' }],
        create: async ({ url, active }) => {
          if (!review) {
            location.assign(url);
            return { id: 99, url };
          }
          if (!active && !loginTabOpen && (url.endsWith('/tkb2.aspx') || url.endsWith('/xemlichthi.aspx'))) {
            if (url.endsWith('/xemlichthi.aspx') && examFastSession()) return examTab;
            return probe;
          }
          if (url === 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx' && !active && surveyMode) {
            window.fallbackOpens = (window.fallbackOpens || 0) + 1;
            if (surveyMode === 'wait') fallback.url = surveyUrl;
            return fallback;
          }
          if (url !== 'https://stdportal.tdtu.edu.vn' || !active) throw Error('Expected the portal sign-in tab, got ' + url);
          loginTabOpen = true;
          return portal;
        },
        get: async id => {
          if (id === 1) return loginTabOpen ? portal : null;
          if (id === probe.id) return probe;
          if (id === fallback.id) return fallback;
          if (id === examTab.id) return examTab;
          return timetable;
        },
        update: async id => { window.activatedTab = id; return id === portal.id ? portal : { id }; },
        remove: async id => {
          window.removedTabs.push(id);
          if (id === portal.id) loginTabOpen = false;
          tabRemovedListeners.forEach(fn => fn(id));
        },
        getCurrent: async () => ({ id: 4 })
      });

      window.finishPortalLogin = () => {
        portal.url = surveyMode ? surveyUrl : 'https://stdportal.tdtu.edu.vn/';
        tabUpdatedListeners.forEach(fn => fn(portal.id, { status: 'complete', url: portal.url }));
      };
      window.completeSurvey = () => {
        portal.url = timetable.url;
        tabUpdatedListeners.forEach(fn => fn(portal.id, { status: 'complete', url: portal.url }));
      };
      window.closeSurvey = () => {
        loginTabOpen = false;
        window.closedSurvey = true;
        tabRemovedListeners.forEach(fn => fn(portal.id));
      };

      chrome.scripting.executeScript = async ({ func, args, target }) => {
        if (target.tabId === stale.id) throw Error('Read an unrelated timetable');
        if (func.name === 'useExamTabControl') {
          if (activeExamTab === String(args[0])) return [{ result: 'active' }];
          activeExamTab = String(args[0]);
          return [{ result: 'clicked' }];
        }
        if (func.name === 'scrapeExamSchedule') {
          if (activeExamTab === '0') {
            return [{
              result: {
                termId: '136', termName: 'HK1/2026-2027', kind: 'midterm', availableTabs: ['0', '1'],
                exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: '2026-11-18T08:00:00', duration: 60 }]
              }
            }];
          }
          return [{
            result: {
              termId: '136', termName: 'HK1/2026-2027', kind: 'final', availableTabs: ['0', '1'],
              exams: [{ name: 'Database Systems', engName: 'Database Systems', code: '302053', group: 'Nhóm 2', room: 'B305', start: '2026-12-20T13:30:00', duration: 90 }]
            }
          }];
        }
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') return [{ result: portal.url.includes('/Login/') }];
          if (args[0] === 'portal') portalOpened = true;
          if (args[0] === 'weekly') weekly = true;
          if (args[0] === 'jump') return [{ result: false }];
          if (args[0] === 'next') shown++;
          return [{ result: true }];
        }
        if (!weekly) return [{ result: { view: 'general' } }];
        const today = vietnamDate();
        const monday = offsetCalendarDate(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7));
        const from = offsetCalendarDate(monday, shown * 7);
        const course = (name, day, periodStart, periodEnd, code = '') => ({
          name, code, room: 'F307', group: 'Group 5', note: 'Bring lab notes', dayOfWeek: day + 1,
          exactDate: offsetCalendarDate(from, day), periodStart, periodEnd
        });
        const classes = shown === 1 ? [
          course('Distributed systems and advanced network architecture for application development', 1, 1, 3, '501042'),
          course('Algorithms', 1, 2, 4, '502044'),
          course('Database lab', 2, 1, 2, '302053')
        ] : shown === 2 ? [course('Excluded seminar', 1, 1, 2, '999999')] : [];
        return [{ result: { from, last: offsetCalendarDate(from, 6), classes } }];
      };

      let pendingSyncTimer = null;
      chrome.runtime.sendMessage = async message => {
        window.batch = message;
        if (message.type === 'sync:preview') {
          const allEvs = (message.weeks || []).flatMap(w => w.events || []);
          const itemDiffs = {};
          if (allEvs[0]) itemDiffs[allEvs[0].key] = { status: 'updated', changes: ['room'], prevLocation: 'F301' };
          if (allEvs[1]) itemDiffs[allEvs[1].key] = { status: 'new', changes: [], prevLocation: '' };
          return {
            counts: { created: 2, updated: 1, unchanged: 0, deleted: 0 },
            breakdown: { time: 0, room: 1, title: 0, note: 0, color: 0, reminder: 0, metadata: 0 },
            itemDiffs
          };
        }
        if (message.type === 'sync:cancel') {
          if (pendingSyncTimer) { clearTimeout(pendingSyncTimer); pendingSyncTimer = null; }
          listeners.forEach(fn => fn({ syncJob: { newValue: { jobId: message.jobId, kind: 'classes', state: 'cancelled', completedIndices: [] } } }, 'local'));
          return { cancelled: true };
        }
        if (message.type === 'sync:start') {
          const jobId = message.jobId;
          const delay = window.holdSyncForCancel ? 500 : 20;
          pendingSyncTimer = setTimeout(() => {
            pendingSyncTimer = null;
            if (message.kind === 'classes' && message.weeks.length === 2) {
              listeners.forEach(fn => fn({
                syncJob: {
                  newValue: {
                    jobId, kind: 'classes', state: 'error',
                    completedIndices: [message.weeks[0].index],
                    error: 'Simulated partial failure'
                  }
                }
              }, 'local'));
            } else {
              const indices = message.kind === 'exams' ? message.tabs.map(t => t.index) : message.weeks.map(w => w.index);
              listeners.forEach(fn => fn({
                syncJob: {
                  newValue: {
                    jobId, kind: message.kind, state: 'done',
                    completedIndices: indices,
                    summary: 'Done ✓ Created 3, updated 0, deleted 0 events'
                  }
                }
              }, 'local'));
            }
          }, delay);
          return { started: true, jobId };
        }
        return { started: true };
      };
    });

    async function open(language) {
      await page.goto('http://ui.test/popup.html');
      await page.evaluate(language => {
        localStorage.setItem('settings', JSON.stringify({
          schemaVersion: 4, language, automaticTimetable: false, upcomingOnly: false
        }));
        localStorage.removeItem('cachedSchedule');
      }, language);
      await page.reload();
      await page.waitForFunction(language => document.documentElement.lang === language && !!document.body.dataset.stage, language);
    }
    async function fetchClasses(rows) {
      await page.evaluate(rows => { window.fixture = rows; window.mode = 'normal'; }, rows);
      await page.locator('#fetchBtn').click();
      await page.waitForFunction(() => !document.querySelector('#fetchBtn').disabled);
    }
    async function noOverflow() {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal page overflow');
      const overflowing = await page.evaluate(() => [...document.querySelectorAll('.workflow h2,.class-name,.badge,.status-banner,.destination-description')]
        .filter(el => el.getBoundingClientRect().width && el.scrollWidth > el.clientWidth + 2)
        .map(el => el.className));
      assert.deepEqual(overflowing, [], 'clipped text');
    }

    // ─── 1. Popup checks (EN + VI, Auto/Manual toggle, inline color popover, exam ICS/CSV) ──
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
      await page.screenshot({ path: path.join(artifactDir, `popup-auto-${language}.png`), fullPage: true });
      await page.locator('#modeManualBtn').click();
      assert.equal(await page.locator('#modeManualBtn').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).automaticTimetable), false);
      checks++;

      await fetchClasses([base]);
      assert(await page.locator('#exportICS').isEnabled());
      // Switching Manual -> Auto while a manual schedule is loaded clears the inline schedule cleanly
      await page.locator('#modeAutoBtn').click();
      assert.equal(await page.locator('.class-card').count(), 0);
      assert(!(await page.locator('#exportBtns').isVisible()));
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
      // Test popup inline color popover!
      await page.locator('.popup-color-btn').first().click();
      await page.locator('#colorPopover').waitFor({ state: 'visible' });
      await page.locator('#colorPopoverGrid button[data-color="banana"]').click();
      assert.equal(await page.locator('.class-card').first().evaluate(el => el.style.getPropertyValue('--subject-color')), '#F6BF26');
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

      for (const [id, extension] of [['exportICS', '.ics'], ['exportExcel', '.csv']]) {
        await page.locator('#downloadBtn').click();
        assert(await page.locator('#exportDialog').evaluate(el => el.open));
        const pending = page.waitForEvent('download', { timeout: 10000 });
        await page.locator('#' + id).click();
        const download = await pending;
        assert(download.suggestedFilename().endsWith(extension));
        const body = fs.readFileSync(await download.path(), 'utf8');
        if (extension === '.ics') {
          assert.match(body, /BEGIN:VTIMEZONE/);
          assert.equal((body.match(/BEGIN:VEVENT/g) || []).length, 3);
        } else {
          assert.equal(body.trim().split('\n').length, 4);
        }
        checks++;
      }
    }

    // Popup Exam mode ICS & CSV download
    await open('en');
    await page.evaluate(() => {
      window.popupTabUrl = 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx';
      window.fixture = {
        termId: '136', termName: 'HK1', kind: 'final',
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

    // Popup Up Next card rendered from cachedSchedule + zero overflow
    await open('en');
    await page.evaluate(() => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(tomorrow);
      localStorage.setItem('cachedSchedule', JSON.stringify({
        updatedAt: Date.now(),
        classes: [{ name: 'Distributed Systems', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: iso }],
        exams: []
      }));
    });
    await page.reload();
    await page.locator('#upNextCard').waitFor({ state: 'visible' });
    assert.match(await page.locator('#upNextName').innerText(), /Distributed Systems/);
    assert.match(await page.locator('#upNextRoom').innerText(), /F307/);
    await noOverflow();
    await page.screenshot({ path: path.join(artifactDir, 'popup-upnext-en.png'), fullPage: true });
    checks++;

    // ─── 2. Options page checks (Schema v4, reminders, examCalendarId, 20w, purge, backup/restore) ──
    await page.goto('http://ui.test/options.html');
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    assert.equal(await page.locator('.settings-nav [aria-current=location]').getAttribute('href'), '#appearance');

    // Title format + class/exam reminders + per-subject reminder + 20-week stepper save cleanly to Schema v4
    await page.locator('#titleFormat').selectOption('code-vi');
    await page.locator('#classReminder').selectOption('15');
    await page.locator('#examReminder').selectOption('60');
    await page.locator('#subjects select.subject-reminder').first().selectOption('30');
    await page.locator('#automaticTimetable').check();
    await page.locator('#weeksToCollect').fill('16');
    await page.locator('#weeksToCollect').dispatchEvent('input');
    await page.waitForTimeout(450);
    const savedV4 = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')));
    assert.equal(savedV4.schemaVersion, 4);
    assert.equal(savedV4.titleFormat, 'code-vi');
    assert.equal(savedV4.classReminder, '15');
    assert.equal(savedV4.examReminder, '60');
    assert.equal(savedV4.weeksToCollect, 16);
    const firstCodeKey = Object.keys(savedV4.subjects)[0];
    assert.equal(savedV4.subjects[firstCodeKey].reminder, '30');
    checks++;

    // Case-insensitive duplicate code warning
    const inputs = page.locator('#subjects input.code');
    const firstCodeVal = await inputs.first().inputValue();
    await inputs.nth(1).fill(firstCodeVal.toLowerCase());
    assert(await page.locator('#duplicateCodes').isVisible());
    await inputs.nth(1).fill('UNIQUE99');
    assert(!(await page.locator('#duplicateCodes').isVisible()));
    checks++;

    // Client ID + opt-in Browse calendars picker for main & exam calendars (calendar:list)
    await page.locator('#clientId').fill('invalid');
    assert.equal(await page.locator('#clientId').getAttribute('aria-invalid'), 'true');
    await page.locator('#clientId').fill('12345-demo.apps.googleusercontent.com');
    await page.locator('#browseCalendars').click();
    await page.locator('#calendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#calendarPicker').selectOption('tdtu-cal@group.calendar.google.com');
    assert.equal(await page.locator('#calendarId').inputValue(), 'tdtu-cal@group.calendar.google.com');
    await page.locator('#browseExamCalendars').click();
    await page.locator('#examCalendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#examCalendarPicker').selectOption('tdtu-exams@group.calendar.google.com');
    assert.equal(await page.locator('#examCalendarId').inputValue(), 'tdtu-exams@group.calendar.google.com');
    checks++;

    // Two-step Manage synced events (Scan -> Remove synced events)
    page.once('dialog', d => d.accept());
    await page.locator('#scanPurgeBtn').click();
    await page.locator('#executePurgeBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('#executePurgeBtn').innerText(), /Remove 4 synced events/);
    await page.locator('#executePurgeBtn').click();
    await page.locator('#purgeStatus').filter({ hasText: 'Removed 4 synced event(s)' }).waitFor();
    assert.equal(await page.locator('#executePurgeBtn').isVisible(), false);
    checks++;

    // Settings JSON Export (v4, excludes clientId) & Import
    const exportWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportSettingsBtn').click();
    const exportDl = await exportWait;
    const exportedJson = JSON.parse(fs.readFileSync(await exportDl.path(), 'utf8'));
    assert.equal(exportedJson.version, 4);
    assert.equal('clientId' in exportedJson.settings, false);
    exportedJson.settings.weeksToCollect = 12;
    const importPath = path.join(artifactDir, 'test-import-v4.json');
    fs.writeFileSync(importPath, JSON.stringify(exportedJson));
    await page.locator('#importSettingsFile').setInputFiles(importPath);
    await page.waitForFunction(() => document.querySelector('#weeksToCollect').value === '12');
    assert.equal(await page.locator('#clientId').inputValue(), '12345-demo.apps.googleusercontent.com');
    checks++;

    for (const language of ['en', 'vi']) {
      await page.locator('#language').selectOption(language);
      for (const width of [320, 1100]) {
        await page.setViewportSize({ width, height: 850 });
        await noOverflow();
        await page.screenshot({ path: path.join(artifactDir, `settings-${language}-${width}.png`), fullPage: true });
        checks++;
      }
    }

    // ─── 3. Standalone Collection Workspace (`collection.html`) ───────────────
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('http://ui.test/popup.html?testCollection=1');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForURL('**/collection.html');
    await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();

    // Cancel collection aborts sign-in & cleans up helper tabs
    await page.locator('#cancelCollectBtn').click();
    await page.getByRole('status').filter({ hasText: 'Collection cancelled.' }).waitFor();
    assert((await page.evaluate(() => window.removedTabs.length)) >= 1);
    checks++;

    // Retry and complete portal login (event-driven tab update!)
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
    // Weekly load summary strip visible on non-empty class week
    assert(await page.locator('#weekSummaryStrip').isVisible());
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /periods/);
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /active days/);
    checks++;

    // Reload collection.html -> restores instantly from RAM-only storage.session without re-scraping!
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Restored schedule from this session' }).waitFor();
    assert.equal(await page.locator('.review-week-item').count(), 2);
    checks++;

    // Preview changes (`sync:preview`) shows breakdown + inline diff chips on agenda cards
    await page.locator('#previewDiffBtn').click();
    await page.getByRole('status').filter({ hasText: /Will create 2, update 1, delete 0.*1 room/ }).waitFor();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:preview');
    assert.match(await page.locator('.badge.diff-updated').first().innerText(), /Room: F301 → F307/);
    assert.match(await page.locator('.badge.diff-new').first().innerText(), /New/);
    checks++;

    // Cancel in-flight sync (`sync:cancel`)
    await page.evaluate(() => { window.holdSyncForCancel = true; });
    await page.locator('#syncAllBtn').click();
    await page.locator('#cancelSyncBtn').waitFor({ state: 'visible' });
    await page.locator('#cancelSyncBtn').click();
    await page.getByRole('status').filter({ hasText: 'Sync cancelled.' }).waitFor();
    await page.evaluate(() => { window.holdSyncForCancel = false; });
    checks++;

    // Full sync partial failure -> retry -> synced
    await page.locator('#syncAllBtn').click();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:start');
    await page.getByRole('status').filter({ hasText: 'Simulated partial failure' }).waitFor();
    await page.locator('#syncAllBtn').click();
    await page.getByRole('status').filter({ hasText: 'All weeks synced.' }).waitFor();
    assert.equal(await page.locator('#syncAllBtn').isVisible(), false);
    checks++;

    // Inline 11-color popover on collection.html repaints live & marks only affected Week 2 unsynced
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

    for (const width of [320, 1100]) {
      await page.setViewportSize({ width, height: 740 });
      await noOverflow();
      await page.screenshot({ path: path.join(artifactDir, `collection-${width}.png`), fullPage: true });
    }

    // Automatic Exam Collection + Exam ICS/CSV download + unified sync:start (kind: 'exams')
    await page.evaluate(() => sessionStorage.setItem('examSession', '1'));
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    assert.equal(await page.locator('.review-week-item').count(), 2);
    // Download exams as ICS!
    await page.locator('#downloadAllBtn').click();
    const colExamIcsWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportICS').click();
    const colExamIcs = await colExamIcsWait;
    assert.equal(colExamIcs.suggestedFilename(), 'tdtu-lichthi.ics');
    assert.equal((fs.readFileSync(await colExamIcs.path(), 'utf8').match(/BEGIN:VEVENT/g) || []).length, 2);
    // Sync exams via unified sync:start
    await page.locator('#syncAllBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exams synced.' }).waitFor();
    assert.equal(await page.evaluate(() => window.batch.type), 'sync:start');
    assert.equal(await page.evaluate(() => window.batch.kind), 'exams');
    assert.equal(await page.evaluate(() => window.batch.tabs.length), 2);
    await page.screenshot({ path: path.join(artifactDir, 'collection-exams-1100.png'), fullPage: true });
    checks++;

    // Survey resilience check (clear session snapshot so it runs fresh collection)
    for (const mode of ['direct', 'wait', 'closed']) {
      await page.evaluate(mode => {
        sessionStorage.clear();
        sessionStorage.setItem('collectionLanguage', 'en');
        sessionStorage.setItem('collectionWeeks', '1');
        sessionStorage.setItem('surveyMode', mode === 'closed' ? 'wait' : mode);
      }, mode);
      await page.reload();
      await page.getByRole('status').filter({ hasText: 'Sign in to the Student Portal' }).waitFor();
      await page.evaluate(() => window.finishPortalLogin());
      if (mode !== 'direct') {
        const back = page.getByRole('button', { name: 'Return to survey' });
        await back.click();
        assert.equal(await page.evaluate(() => window.activatedTab), 1);
        await page.evaluate(mode => {
          if (mode === 'closed') window.closeSurvey();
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

    assert.deepEqual(errors, []);
    console.log(`PASS: ${checks} v4 E2E checks (Up Next, popup inline colors, Schema v4 reminders/examCalendar/20w/purge, weekly summary, preview diff chips, session restore, sync:cancel, unified sync:start, survey flows). Artifacts: ${artifactDir}`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
