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
    await page.route('http://localhost/**', route => {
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
      window.syncCancelCalls = [];
      window.badgeTextCalls = [];
      window.mockBadgeText = sessionStorage.getItem('mockBadgeText') || '';

      const fixedNowIso = sessionStorage.getItem('popupFixedNowIso');
      if (fixedNowIso) {
        const RealDate = window.Date;
        const fixedMs = RealDate.parse(fixedNowIso);
        window.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [fixedMs])); }
          static now() { return fixedMs; }
        };
      }

      const sessionStore = {
        get: async keys => Object.fromEntries([keys].flat().map(k => [k, JSON.parse(sessionStorage.getItem('ext_session_' + k) || 'null')])),
        set: async obj => {
          for (const k in obj) {
            sessionStorage.setItem('ext_session_' + k, JSON.stringify(obj[k]));
            listeners.forEach(fn => fn({ [k]: { newValue: obj[k] } }, 'session'));
          }
        },
        remove: async keys => {
          for (const k of [keys].flat()) {
            sessionStorage.removeItem('ext_session_' + k);
            listeners.forEach(fn => fn({ [k]: { newValue: undefined } }, 'session'));
          }
        }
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
            remove: async keys => {
              for (const key of [keys].flat()) {
                localStorage.removeItem(key);
                listeners.forEach(fn => fn({ [key]: { newValue: undefined } }, 'local'));
              }
            }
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
            if (msg?.type === 'calendar:create') {
              window.lastCreateCalendarMsg = msg;
              return {
                calendar: { id: 'created-tdtu@group.calendar.google.com', summary: msg.summary || 'TDTU Schedule' }
              };
            }
            if (msg?.type === 'calendar:test') {
              return { ok: true, id: msg.calendarId || 'primary', summary: 'TDTU Schedule', timeZone: 'Asia/Ho_Chi_Minh', accessRole: 'owner' };
            }
            if (msg?.type === 'recheck:now') {
              if (window.mockRecheckResponse) return window.mockRecheckResponse;
              const rec = { ts: Date.now(), status: 'ok', changesCount: 1, summary: '1 room change' };
              localStorage.setItem('lastAutoRecheck', JSON.stringify(rec));
              listeners.forEach(fn => fn({ lastAutoRecheck: { newValue: rec } }, 'local'));
              return rec;
            }
            if (msg?.type === 'sync:purgePreview') {
              window.lastPurgePreview = msg;
              return { total: 4, classes: 3, exams: 1 };
            }
            if (msg?.type === 'sync:purge') {
              window.lastPurgeExecute = msg;
              return { deleted: 4 };
            }
            if (msg?.type === 'history:clear') {
              localStorage.removeItem('syncHistory');
              listeners.forEach(fn => fn({ syncHistory: { newValue: undefined } }, 'local'));
              return { cleared: true };
            }
            if (msg?.type === 'sync:cancel') {
              window.syncCancelCalls.push(msg);
              return { cancelled: true };
            }
            return { started: true };
          }
        },
        action: {
          setBadgeText: details => {
            const text = details?.text ?? '';
            window.mockBadgeText = text;
            sessionStorage.setItem('mockBadgeText', text);
            window.badgeTextCalls.push(text);
          },
          getBadgeText: async () => window.mockBadgeText,
          setTitle: () => {}
        },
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
        schemaVersion: 6,
        language: sessionStorage.getItem('collectionLanguage') || 'en',
        uiTheme: sessionStorage.getItem('collectionUiTheme') || 'dark',
        minimalMode: sessionStorage.getItem('collectionMinimalMode') === '1',
        weeksToCollect: Number(sessionStorage.getItem('collectionWeeks')) || 2,
        clientId: '12345-demo.apps.googleusercontent.com',
        upcomingOnly: false,
        autoPortalLogin: sessionStorage.getItem('collectionAutoLogin') === '1',
        showRoomHelper: true,
        freshnessDays: 7,
        defaultViewMode: sessionStorage.getItem('collectionDefaultViewMode') || 'agenda',
        pngTheme: sessionStorage.getItem('collectionPngTheme') || 'dark',
        skippedSessions: [],
        subjects: {
          '501042': { color: 'tomato', name: 'Distributed systems' },
          '502044': { color: 'peacock', name: 'Algorithms' },
          '302053': { color: 'basil', name: 'Database lab' }
        },
        blacklist: [{ type: 'name', match: 'Excluded seminar' }]
      };
      window.collectionSyncHistory = [
        {
          id: 'sync-prev-1',
          ts: Date.now() - 12 * 60 * 1000,
          kind: 'classes',
          action: 'sync',
          calendarId: 'primary',
          counts: { created: 3, updated: 1, unchanged: 0, deleted: 0 },
          state: 'done',
          error: ''
        }
      ];
      window.autoLoginCalls = [];
      window.tabEventLog = [];
      chrome.storage.local.get = async keys => {
        const list = [keys].flat();
        const out = {};
        for (const k of list) {
          if (k === 'settings') out.settings = window.collectionSettings;
          else if (k === 'syncHistory') out.syncHistory = window.collectionSyncHistory;
          else if (k === 'portalVault') out.portalVault = JSON.parse(localStorage.getItem('portalVault') || 'null');
          else out[k] = null;
        }
        return out;
      };
      chrome.storage.local.set = async obj => {
        if (obj.settings) {
          window.collectionSettings = obj.settings;
          listeners.forEach(fn => fn({ settings: { newValue: obj.settings } }, 'local'));
        }
        if (obj.syncHistory) {
          window.collectionSyncHistory = obj.syncHistory;
          listeners.forEach(fn => fn({ syncHistory: { newValue: obj.syncHistory } }, 'local'));
        }
        if ('portalVault' in obj) {
          localStorage.setItem('portalVault', JSON.stringify(obj.portalVault));
          listeners.forEach(fn => fn({ portalVault: { newValue: obj.portalVault } }, 'local'));
        }
      };
      chrome.storage.local.remove = async keys => {
        for (const k of [keys].flat()) {
          localStorage.removeItem(k);
          listeners.forEach(fn => fn({ [k]: { newValue: undefined } }, 'local'));
        }
      };
      window.triggerSettingsUpdate = next => {
        window.collectionSettings = next;
        listeners.forEach(fn => fn({ settings: { newValue: next } }, 'local'));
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
            if (url.endsWith('/xemlichthi.aspx') && examFastSession()) {
              window.tabEventLog.push('create:' + examTab.id + ':' + url);
              return examTab;
            }
            window.tabEventLog.push('create:' + probe.id + ':' + url);
            return probe;
          }
          if (url === 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx' && !active && surveyMode) {
            window.fallbackOpens = (window.fallbackOpens || 0) + 1;
            if (surveyMode === 'wait') fallback.url = surveyUrl;
            return fallback;
          }
          if (url !== 'https://stdportal.tdtu.edu.vn' || (!active && !window.collectionSettings.autoPortalLogin)) {
            throw Error('Expected the portal sign-in tab, got ' + url);
          }
          loginTabOpen = true;
          window.tabEventLog.push('create:' + portal.id + ':' + url);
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
          if (sessionStorage.getItem('slowTabCleanup') === '1') {
            await new Promise(resolve => setTimeout(resolve, 60));
          }
          window.removedTabs.push(id);
          window.tabEventLog.push('remove:' + id);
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
        if (func.name === 'fillAndSubmitPortalLogin') {
          window.autoLoginCalls.push({ allFrames: target.allFrames, tabId: target.tabId, studentId: args[0], hasPassword: Boolean(args[1]) });
          const autoMode = sessionStorage.getItem('autoLoginTestMode') || 'success';
          if (autoMode === 'captcha') {
            return [{ result: { status: 'captcha_or_mfa' } }];
          }
          if (autoMode === 'fail') {
            return [{ result: { status: 'submitted' } }];
          }
          setTimeout(() => {
            portal.url = 'https://stdportal.tdtu.edu.vn/';
            tabUpdatedListeners.forEach(fn => fn(portal.id, { status: 'complete', url: portal.url }));
          }, 25);
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'detectPortalLoginError') {
          return [{ result: sessionStorage.getItem('autoLoginTestMode') === 'fail' }];
        }
        if (func.name === 'useExamTabControl') {
          if (activeExamTab === String(args[0])) return [{ result: 'active' }];
          activeExamTab = String(args[0]);
          return [{ result: 'clicked' }];
        }
        if (func.name === 'scrapeExamSchedule') {
          const todayIso = vietnamDate();
          const midDate = offsetCalendarDate(todayIso, 3);
          const finDate = offsetCalendarDate(todayIso, 12);
          if (activeExamTab === '0') {
            return [{
              result: {
                termId: '136', termName: 'HK1/2026-2027', kind: 'midterm', availableTabs: ['0', '1'],
                exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: `${midDate}T08:00:00`, duration: 60 }]
              }
            }];
          }
          return [{
            result: {
              termId: '136', termName: 'HK1/2026-2027', kind: 'final', availableTabs: ['0', '1'],
              exams: [{ name: 'Database Systems', engName: 'Database Systems', code: '302053', group: 'Nhóm 2', room: 'B305', start: `${finDate}T13:30:00`, duration: 90 }]
            }
          }];
        }
        if (func.name === 'useTimetableControl') {
          if (sessionStorage.getItem('slowClassScrape') === '1' && args[0] === 'next') {
            await new Promise(resolve => setTimeout(resolve, 180));
          }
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
      await page.goto('http://localhost/popup.html');
      await page.evaluate(language => {
        localStorage.setItem('settings', JSON.stringify({
          schemaVersion: 5, language, automaticTimetable: false, upcomingOnly: false,
          showRoomHelper: true, freshnessDays: 7
        }));
        localStorage.removeItem('cachedSchedule');
        localStorage.removeItem('scheduleAlert');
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
            fs.copyFileSync(dlPath, path.join(artifactDir, 'timetable-popup-en.png'));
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

    // Popup Up Next card + Next Exam line + Room Helper + Stale Cache Notice + zero overflow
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
    await page.screenshot({ path: path.join(artifactDir, 'popup-upnext-en.png'), fullPage: true });
    checks++;

    // Popup Task 5: Reopening popup mid-sync restores Cancel sync with active syncJob.jobId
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

    // Popup Task 5: Expandable "Today's remaining classes" strip when >=2 classes remain today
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

    // Popup Task 5: #scheduleLabelText preserves data-i18n across schedule load, clear, and EN->VI switch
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

    // Popup Task 5: D-1/D-0 exam alert banner + personal subject-note badge + .btn-inline-add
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
    await open('en');
    checks++;

    // ─── 2. Options page checks (6-section IA, prefs, search, cached import, skipped restore, create calendar, resume vault, backup/restore) ──
    await page.evaluate(() => {
      const current = JSON.parse(localStorage.getItem('settings') || '{}');
      current.skippedSessions = ['2099-12-09|501042|1|3', '2099-12-10|502044|4|6'];
      localStorage.setItem('settings', JSON.stringify(current));
      localStorage.setItem('syncHistory', JSON.stringify([
        { id: 'h-1', ts: Date.now() - 300000, kind: 'classes', action: 'sync', calendarId: 'primary', counts: { created: 4, updated: 1, unchanged: 2, deleted: 0 }, state: 'done', error: '' },
        { id: 'h-2', ts: Date.now() - 3600000, kind: 'all', action: 'purge', calendarId: 'primary', counts: { created: 0, updated: 0, unchanged: 0, deleted: 2 }, state: 'done', error: '' }
      ]));
    });
    await page.setViewportSize({ width: 1100, height: 850 });
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    assert.deepEqual(
      await page.locator('.settings-nav a').evaluateAll(els => els.map(el => el.getAttribute('href'))),
      ['#appearance', '#colors', '#portal', '#classes', '#calendar', '#backup-section']
    );
    assert.equal(await page.locator('.settings-nav [aria-current=location]').getAttribute('href'), '#appearance');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('.settings-nav [aria-current=location]')?.getAttribute('href') === '#backup-section');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.querySelector('.settings-nav [aria-current=location]')?.getAttribute('href') === '#appearance');

    // Title format + reminders + view/PNG prefs + per-subject reminder & note + 20-week stepper + room helper + freshness save cleanly to Schema v5
    await page.locator('#titleFormat').selectOption('code-vi');
    await page.locator('#classReminder').selectOption('15');
    await page.locator('#examReminder').selectOption('60');
    await page.locator('#defaultViewMode').selectOption('grid');
    await page.locator('#pngTheme').selectOption('light');
    await page.locator('#subjects select.subject-reminder').first().selectOption('30');
    await page.locator('#subjects input.subject-note').first().fill('Dr. Minh · Lab seat 12');
    await page.locator('#automaticTimetable').check();
    await page.locator('#weeksToCollect').fill('16');
    await page.locator('#weeksToCollect').dispatchEvent('input');
    await page.locator('#showRoomHelper').uncheck();
    await page.locator('#freshnessDays').selectOption('3');
    await page.waitForTimeout(450);
    const savedV5 = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')));
    assert.equal(savedV5.schemaVersion, 6);
    assert.equal(savedV5.titleFormat, 'code-vi');
    assert.equal(savedV5.classReminder, '15');
    assert.equal(savedV5.examReminder, '60');
    assert.equal(savedV5.defaultViewMode, 'grid');
    assert.equal(savedV5.pngTheme, 'light');
    assert.equal(savedV5.weeksToCollect, 16);
    assert.equal(savedV5.showRoomHelper, false);
    assert.equal(savedV5.freshnessDays, 3);
    const firstCodeKey = Object.keys(savedV5.subjects)[0];
    assert.equal(savedV5.subjects[firstCodeKey].reminder, '30');
    assert.equal(savedV5.subjects[firstCodeKey].note, 'Dr. Minh · Lab seat 12');
    await page.locator('#showRoomHelper').check();
    await page.locator('#freshnessDays').selectOption('7');
    checks++;

    // Task 7: Autosave must not drop focus while typing in #subjects
    const firstNameInput = page.locator('#subjects input.name').first();
    await firstNameInput.focus();
    await firstNameInput.fill('');
    await firstNameInput.type('Updated Note');
    await page.waitForTimeout(500);
    assert.equal(await firstNameInput.evaluate(el => el === document.activeElement), true, 'autosave must preserve active input focus');
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeKey].name, 'Updated Note');
    checks++;

    // Auto-assign colors & Palette preset preserve subject notes & reminders
    await page.locator('#autoAssignColorsBtn').click();
    await page.locator('#palettePreset').selectOption('calm');
    await page.locator('#applyPresetBtn').click();
    await page.waitForTimeout(450);
    const afterPreset = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')));
    assert.equal(afterPreset.subjects[firstCodeKey].color, 'sage');
    assert.equal(afterPreset.subjects[firstCodeKey].reminder, '30');
    assert.equal(afterPreset.subjects[firstCodeKey].note, 'Dr. Minh · Lab seat 12');
    checks++;

    // Skipped sessions expandable block: per-item restore & restore all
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
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).skippedSessions), []);
    checks++;

    // Sync History panel rendering & Clear History
    await page.locator('#syncHistoryPanel summary').click();
    assert.equal(await page.locator('#syncHistoryPanel').evaluate(el => el.open), true);
    assert.equal(await page.locator('#historyCountBadge').innerText(), '2');
    assert.equal(await page.locator('#syncHistoryList .history-item').count(), 2);
    // Capture options screenshots with Sync History panel expanded!
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await noOverflow();
      await page.screenshot({ path: path.join(artifactDir, `options-v5-en-${width}.png`), fullPage: true });
    }
    await page.locator('#clearHistoryBtn').click();
    await page.waitForFunction(() => document.querySelector('#historyCountBadge').textContent === '0');
    assert.equal(await page.locator('#syncHistoryList .history-item').count(), 0);
    checks++;

    // Case-insensitive duplicate code warning & no silent overwrite of earlier row
    const inputs = page.locator('#subjects input.code');
    const firstCodeVal = await inputs.first().inputValue();
    const firstColorBeforeDup = JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeVal].color;
    await inputs.nth(1).fill(firstCodeVal.toLowerCase());
    assert(await page.locator('#duplicateCodes').isVisible());
    assert.equal(await inputs.first().evaluate(el => el.style.borderColor), '');
    await page.waitForTimeout(500);
    assert.equal(
      JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).subjects[firstCodeVal].color,
      firstColorBeforeDup,
      'duplicate subject code must not overwrite earlier row color'
    );
    await inputs.nth(1).fill('UNIQUE99');
    assert(!(await page.locator('#duplicateCodes').isVisible()));
    await page.waitForTimeout(500);
    const afterUnique = JSON.parse(await page.evaluate(() => localStorage.getItem('settings')));
    assert.equal(afterUnique.subjects[firstCodeVal].color, firstColorBeforeDup);
    assert.equal(afterUnique.subjects.UNIQUE99.color, 'peacock');
    checks++;

    // Task 8: Import subjects from cached schedule + live subject search (>4 subjects)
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

    // Client ID + opt-in Browse calendars picker for main & exam calendars (calendar:list)
    await page.locator('#clientId').fill('invalid');
    assert.equal(await page.locator('#clientId').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#clientIdHint').isVisible(), true);
    assert.equal(await page.locator('#clientIdHint').evaluate(el => el.style.display), '');
    await page.locator('#clientId').fill('12345-demo.apps.googleusercontent.com');
    assert.equal(await page.locator('#clientIdHint').isVisible(), false);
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

    // Two-step Manage synced events (Scan -> Remove synced events)
    page.once('dialog', d => d.accept());
    await page.locator('#scanPurgeBtn').click();
    await page.locator('#executePurgeBtn').waitFor({ state: 'visible' });
    assert.match(await page.locator('#executePurgeBtn').innerText(), /Remove 4 synced events/);
    await page.locator('#executePurgeBtn').click();
    await page.locator('#purgeStatus').filter({ hasText: 'Removed 4 synced event(s)' }).waitFor();
    assert.equal(await page.locator('#executePurgeBtn').isVisible(), false);
    checks++;

    // Settings JSON Export (v5, excludes clientId) & Import
    const exportWait = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#exportSettingsBtn').click();
    const exportDl = await exportWait;
    const exportedJson = JSON.parse(fs.readFileSync(await exportDl.path(), 'utf8'));
    assert.equal(exportedJson.version, 6);
    assert.equal('clientId' in exportedJson.settings, false);
    exportedJson.settings.weeksToCollect = 12;
    const importPath = path.join(artifactDir, 'test-import-v5.json');
    fs.writeFileSync(importPath, JSON.stringify(exportedJson));
    await page.locator('#importSettingsFile').setInputFiles(importPath);
    await page.waitForFunction(() => document.querySelector('#weeksToCollect').value === '12');
    assert.match(await page.locator('#saved').innerText(), /Imported \d+ subject\(s\) and \d+ filter rule\(s\)/);
    assert.match(await page.locator('#backup-section .hint').innerText(), /Portal login/);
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

    // ─── 2b. Settings #portalLoginPanel E2E (Real Web Crypto PIN/Device vault, lock, delete, restore defaults) ──
    await page.locator('#language').selectOption('en');
    await page.setViewportSize({ width: 1100, height: 850 });
    assert.equal(fs.readFileSync(path.join(root, 'options.html'), 'utf8').includes(' style="'), false);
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
    checks++;

    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('4829');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /PIN unlocked/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    // Inputs immediately cleared from DOM & zero plaintext in localStorage.portalVault
    assert.equal(await page.locator('#portalPassword').inputValue(), '');
    assert.equal(await page.locator('#portalPin').inputValue(), '');
    assert.equal(await page.locator('#autoPortalLogin').isChecked(), true);
    const storedPinVaultStr = await page.evaluate(() => localStorage.getItem('portalVault') || '');
    assert(storedPinVaultStr.includes('"mode":"pin"'));
    assert.equal(storedPinVaultStr.includes('52200123'), false);
    assert.equal(storedPinVaultStr.includes('MyTdtuSecret#99'), false);
    // Capture options screenshots with #portalLoginPanel configured at 1100px & 320px
    for (const width of [1100, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await noOverflow();
      await page.screenshot({ path: path.join(artifactDir, `options-portal-vault-${width}.png`), fullPage: true });
    }
    // Lock vault -> PIN locked
    await page.locator('#lockPortalVaultBtn').click();
    await page.waitForFunction(() => /PIN locked/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    // Delete saved login -> Not configured
    page.once('dialog', d => d.accept());
    await page.locator('#clearPortalLoginBtn').click();
    await page.waitForFunction(() => /Not configured/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    // Save in Device mode (no PIN) -> Auto-unlock, zero plaintext, and cancels pending autosave timer cleanly
    await page.locator('#calendarId').fill('tdtu-race@group.calendar.google.com');
    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /Auto-unlock/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    await page.waitForTimeout(450);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('settings'))).calendarId, 'tdtu-race@group.calendar.google.com');
    assert.match(await page.locator('#saved').innerText(), /Student Portal login saved securely/);
    const storedDevVaultStr = await page.evaluate(() => localStorage.getItem('portalVault') || '');
    assert(storedDevVaultStr.includes('"mode":"device"'));
    assert.equal(storedDevVaultStr.includes('52200123'), false);
    assert.equal(storedDevVaultStr.includes('MyTdtuSecret#99'), false);
    // Task 8: When portalVault.failed === true, #resumePortalLoginBtn appears; clicking resets failed = false without clearing vault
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
    assert.equal(resumedVault.failed, false);
    assert.ok(resumedVault.ct);
    assert.match(await page.locator('#saved').innerText(), /Auto sign-in resumed/);
    // Reveal #clientId & #portalPassword, then Restore defaults wipes vault, resets autoPortalLogin, and masks secrets
    await page.locator('#toggleClientId').click();
    assert.equal(await page.locator('#clientId').getAttribute('type'), 'text');
    assert.equal(await page.locator('#toggleClientId').getAttribute('aria-pressed'), 'true');
    await page.locator('#togglePortalPassword').click();
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'text');
    page.once('dialog', d => d.accept());
    await page.locator('#reset').click();
    await page.waitForFunction(() => /Not configured/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('portalVault')), null);
    assert.equal(await page.locator('#autoPortalLogin').isChecked(), false);
    assert.equal(await page.locator('#clientId').getAttribute('type'), 'password');
    assert.equal(await page.locator('#toggleClientId').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#portalPassword').getAttribute('type'), 'password');
    assert.equal(await page.locator('#togglePortalPassword').getAttribute('aria-pressed'), 'false');
    checks++;

    // ─── 3. Standalone Collection Workspace (`collection.html`) ───────────────
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('http://localhost/popup.html?testCollection=1');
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
    // Weekly load summary strip + free-slot chips + room helper + last synced label visible on non-empty class week
    assert(await page.locator('#weekSummaryStrip').isVisible());
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /periods/);
    assert.match(await page.locator('#weekSummaryStrip').innerText(), /active days/);
    assert(await page.locator('#weekSummaryStrip .week-summary-chip.free-slot').count() >= 1);
    assert(await secondWeek.locator('.badge.room-hint').first().isVisible());
    assert.match(await secondWeek.locator('.badge.room-hint').first().innerText(), /Bldg F · Fl 3/);
    await page.locator('#lastSyncedLabel').waitFor({ state: 'visible' });
    assert.match(await page.locator('#lastSyncedLabel').innerText(), /Last synced/);

    // Task 6: Disabled week arrow opacity fix + [ / ] shortcuts + Jump to Today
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

    // Task 6: Quick Search (#scheduleFilterInput) + Conflicts only (#filterConflictsBtn) + 'g' ignored while typing in search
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

    // Task 6: Segmented keyboard nav (.mode-switch, #viewSwitch) & personal subject note badge on Agenda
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

    // v5 Collection: Per-session skip + #skippedSessionsBar restore
    await secondWeek.locator('.agenda-skip-btn').first().click();
    await page.locator('#skippedSessionsBar').waitFor({ state: 'visible' });
    assert.match(await page.locator('#skippedSessionsBar').innerText(), /1 session skipped this week/);
    assert.equal(await secondWeek.locator('.class-card').count(), 2);
    await page.locator('#skippedSessionsBar .btn-restore-skipped').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBar').hidden === true);
    assert.equal(await secondWeek.locator('.class-card').count(), 3);
    checks++;

    // v5 Collection: Agenda <-> Grid toggle ('g' shortcut) + Grid inspect popover + overlap layout + Light/Dark PNG + zero overflow
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.keyboard.press('g');
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true');
    assert(await secondWeek.locator('.timetable-grid').isVisible());
    assert.equal(await secondWeek.locator('.grid-block').count(), 3);
    // Task 6: Clicking a .grid-block opens #gridInspectPopover with full title, room hint, personal note; Escape closes; action buttons work
    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectPopover').waitFor({ state: 'visible' });
    const inspectText = await page.locator('#gridInspectPopover').innerText();
    assert.match(inspectText, /Distributed systems and advanced network architecture for application development/);
    assert.match(inspectText, /Bldg F · Fl 3/);
    assert.match(inspectText, /Bring student ID/);
    await noOverflow();
    await page.screenshot({ path: path.join(artifactDir, 'collection-grid-inspect-1100.png') });
    await page.keyboard.press('Escape');
    await page.locator('#gridInspectPopover').waitFor({ state: 'hidden' });
    // Inspect -> Change color opens #colorPopover; Inspect -> Skip hides session and reveals restore bar
    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectColorBtn').click();
    await page.locator('#colorPopover').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#colorPopover').waitFor({ state: 'hidden' });
    await secondWeek.locator('.grid-block').first().click();
    await page.locator('#gridInspectSkipBtn').click();
    await page.locator('#skippedSessionsBar').waitFor({ state: 'visible' });
    assert.equal(await secondWeek.locator('.grid-block').count(), 2);
    await page.locator('#skippedSessionsBar .btn-restore-skipped').click();
    await page.waitForFunction(() => document.querySelector('#skippedSessionsBar').hidden === true);
    assert.equal(await secondWeek.locator('.grid-block').count(), 3);
    // Inline .agenda-color-btn and .grid-skip-btn on grid blocks must close an open #gridInspectPopover cleanly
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
      await page.screenshot({ path: path.join(artifactDir, `collection-grid-${width}.png`), fullPage: true });
    }
    // Export Dark PNG, then toggle Light PNG in #exportDialog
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
    fs.copyFileSync(await colPng.path(), path.join(artifactDir, 'timetable-week-collection.png'));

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

    // Task 6: defaultViewMode = 'grid' opens collection.html directly in Grid view on reload
    await page.evaluate(() => sessionStorage.setItem('collectionDefaultViewMode', 'grid'));
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Restored schedule from this session' }).waitFor();
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true');
    assert(await page.locator('.review-week-body').nth(1).locator('.timetable-grid').isVisible());
    await page.evaluate(() => sessionStorage.removeItem('collectionDefaultViewMode'));
    await page.locator('#viewAgendaBtn').click();
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');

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

    // v5 Collection: #autoColorBtn appears when a subject lacks an assigned color and assigns it live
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
      await page.screenshot({ path: path.join(artifactDir, `collection-agenda-${width}.png`), fullPage: true });
    }

    // Automatic Exam Collection + Exam D-N countdown pills + Exam ICS/CSV download + unified sync:start (kind: 'exams')
    await page.evaluate(() => sessionStorage.setItem('examSession', '1'));
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    assert.equal(await page.locator('.review-week-item').count(), 2);
    assert(await page.locator('.badge.exam-countdown').first().isVisible());
    assert.match(await page.locator('.badge.exam-countdown').first().innerText(), /^D-3$/);
    assert(await page.locator('.badge.exam-countdown.is-urgent').first().isVisible());
    // Download exams as ICS! Verify PNG & theme toggle are hidden in exam mode and Tab trap skips hidden controls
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
    assert(await page.locator('#exportICS').evaluate(el => el === document.activeElement));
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

    // ─── 4. Collection Auto-Login E2E (PIN unlock dialog, CAPTCHA bail-out, Anti-lockout fuse) ──
    // Seed a real Web Crypto PIN-encrypted vault via options.html, then lock it (clears session key)
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    await page.locator('#portalStudentId').fill('52200123');
    await page.locator('#portalPassword').fill('MyTdtuSecret#99');
    await page.locator('#portalPin').fill('4829');
    await page.locator('#savePortalLoginBtn').click();
    await page.waitForFunction(() => /PIN unlocked/.test(document.querySelector('#portalVaultStatus')?.textContent || '') && !document.querySelector('#savePortalLoginBtn').disabled);
    await page.locator('#lockPortalVaultBtn').click();
    await page.waitForFunction(() => /PIN locked/.test(document.querySelector('#portalVaultStatus')?.textContent || ''));

    // 4a) PIN-locked vault -> #vaultUnlockDialog opens -> wrong PIN error & clear -> right PIN unlocks -> auto-login collects!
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
    // Task 6: Vault dialog Tab trap cycles cleanly within open modal controls
    assert(await page.locator('#vaultUnlockPin').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#vaultUnlockSubmit').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#vaultUnlockManual').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    assert(await page.locator('#vaultUnlockPin').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Shift+Tab');
    assert(await page.locator('#vaultUnlockManual').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Tab');
    await noOverflow();
    await page.screenshot({ path: path.join(artifactDir, 'collection-vault-unlock-1100.png'), fullPage: true });
    // Wrong PIN -> shows error & clears input immediately
    await page.locator('#vaultUnlockPin').fill('0000');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('#vaultUnlockError').waitFor({ state: 'visible' });
    assert.match(await page.locator('#vaultUnlockError').innerText(), /Incorrect PIN/);
    assert.equal(await page.locator('#vaultUnlockPin').inputValue(), '');
    // Correct PIN -> unlocks -> fillAndSubmitPortalLogin called once with allFrames:false -> collects schedule!
    await page.locator('#vaultUnlockPin').fill('4829');
    await page.locator('#vaultUnlockSubmit').click();
    await page.locator('.review-week-body:visible').waitFor();
    const happyCalls = await page.evaluate(() => window.autoLoginCalls);
    assert.equal(happyCalls.length, 1);
    assert.equal(happyCalls[0].allFrames, false);
    assert.equal(happyCalls[0].studentId, '52200123');
    assert.equal(happyCalls[0].hasPassword, true);
    checks++;

    // 4b) CAPTCHA response -> focuses portal tab, displays verification status, does NOT retry or trip failed fuse
    await page.evaluate(() => {
      sessionStorage.removeItem('ext_session_lastCollection');
      sessionStorage.setItem('collectionAutoLogin', '1');
      sessionStorage.setItem('autoLoginTestMode', 'captcha');
    });
    await page.reload();
    await page.getByRole('status').filter({ hasText: /Verification required/ }).waitFor();
    assert.equal(await page.evaluate(() => window.activatedTab), 1);
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('portalVault')).failed), false);
    // Completing manually finishes collection cleanly
    await page.evaluate(() => window.finishPortalLogin());
    await page.locator('.review-week-body:visible').waitFor();
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    checks++;

    // 4c) Failed login (detectPortalLoginError = true) -> trips anti-lockout fuse, focuses portal tab, calls fillAndSubmitPortalLogin at most once!
    await page.evaluate(() => {
      sessionStorage.removeItem('ext_session_lastCollection');
      sessionStorage.setItem('collectionAutoLogin', '1');
      sessionStorage.setItem('autoLoginTestMode', 'fail');
    });
    await page.reload();
    await page.getByRole('status').filter({ hasText: /Auto sign-in failed/ }).waitFor();
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => window.activatedTab), 1);
    assert.equal(await page.evaluate(() => window.autoLoginCalls.length), 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('portalVault')).failed), true);
    checks++;

    // ─── 5. Mid-Collection Mode Switch & Retry Race Regression (#35/#36) ─────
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
    // Wait until Classes collection is actively reading weeks, then switch to Exam schedule mid-flight!
    await page.getByRole('status').filter({ hasText: /Reading week/ }).waitFor();
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    assert.equal(await page.locator('.review-week-item').count(), 2);
    // Verify Run 1's portal tab (id 1) was closed strictly BEFORE Run 2 opened the exam tab (id 7)!
    const tabLog = await page.evaluate(() => window.tabEventLog);
    const removePortalIdx = tabLog.lastIndexOf('remove:1');
    const createExamIdx = tabLog.findIndex(e => e.startsWith('create:7:'));
    assert(removePortalIdx >= 0 && createExamIdx > removePortalIdx, `Expected Run 1 remove:1 before Run 2 create:7, got ${JSON.stringify(tabLog)}`);
    // Switching to Classes (starts slow collect) then immediately back to already-loaded Exams restores cached Exams cleanly!
    await page.locator('#modeClassesBtn').click();
    await page.locator('#workspace[data-phase="collecting"]').waitFor();
    await page.locator('#modeExamsBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    assert.equal(await page.locator('.review-week-item').count(), 2);
    // Cancel mid-collection -> Retry recovers cleanly!
    await page.evaluate(() => sessionStorage.setItem('examSession', '0'));
    await page.locator('#recollectBtn').click();
    await page.locator('#workspace[data-phase="collecting"]').waitFor();
    await page.locator('#cancelCollectBtn').click();
    await page.getByRole('status').filter({ hasText: 'Collection cancelled.' }).waitFor();
    await page.evaluate(() => sessionStorage.setItem('examSession', '1'));
    await page.locator('#retryBtn').click();
    await page.getByRole('status').filter({ hasText: 'Exam schedule ready to sync.' }).waitFor();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert.equal(await page.locator('#retryBtn').isVisible(), false);
    checks++;

    // ─── 6. v7 Task 2: Light/System Theme & Minimal Mode across all 3 pages ───
    await page.setViewportSize({ width: 1100, height: 820 });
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

    // ─── 7. v7 Task 3: Custom Event Title & Description Template Editor ───────
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.goto('http://localhost/options.html');
    await page.locator('#titleFormat').selectOption('custom');
    await page.locator('#titleTemplate').waitFor({ state: 'visible', timeout: 2500 });
    await page.locator('#titleTemplate').fill('{code} · {name} ({room})');
    await page.waitForFunction(() => document.querySelector('#templatePreviewTitle')?.textContent?.includes('501042 · Phương pháp lập trình (F307)'));
    assert.match(await page.locator('#templatePreviewExamTitle').innerText(), /Thi: 501042 · Phương pháp lập trình/);
    // Clicking token chip appends/inserts token with proper space separator (Final Fix I2)
    await page.locator('#titleTemplate').fill('{code}');
    await page.locator('#titleTokenBar button[data-token="{name}"]').click();
    assert.equal(await page.locator('#titleTemplate').inputValue(), '{code} {name}');
    await page.locator('#titleTemplate').fill('{code} · {name} ({room})');
    await page.locator('#titleTokenBar button[data-token="{group}"]').click();
    assert.equal(await page.locator('#titleTemplate').inputValue(), '{code} · {name} ({room}) {group}');
    // Custom description template updates live preview
    await page.locator('#descriptionTemplate').fill('{roomHelper} · {periods}');
    await page.waitForFunction(() => document.querySelector('#templatePreviewDesc')?.textContent?.includes('Bldg F · Fl 3 · P1–P3'));
    await page.waitForTimeout(450);
    const savedT3 = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}'));
    assert.equal(savedT3.titleFormat, 'custom');
    assert.match(savedT3.titleTemplate, /\{group\}/);
    assert.equal(savedT3.descriptionTemplate, '{roomHelper} · {periods}');
    // Clearing titleTemplate while custom is active falls back cleanly to subject name
    await page.locator('#titleTemplate').fill('');
    await page.waitForFunction(() => document.querySelector('#templatePreviewTitle')?.textContent?.trim() === 'Phương pháp lập trình');
    await page.locator('#titleFormat').selectOption('vi');
    await page.locator('#descriptionTemplate').fill('');
    checks++;

    // ─── 8. v7 Task 4: Guided Google OAuth Wizard & Live Connection Test ─────
    await page.locator('#clientId').fill('12345-wizard.apps.googleusercontent.com');
    await page.waitForFunction(() => document.querySelector('#wizardStep3')?.classList.contains('is-done'));
    await page.evaluate(() => { const w = document.querySelector('#oauthWizard'); if (w) w.open = true; });
    await page.locator('#testCalendarConnBtn').click();
    await page.locator('#calendarConnStatus').filter({ hasText: /Connected to “TDTU Schedule” \(Asia\/Ho_Chi_Minh\)/ }).waitFor();
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), true);
    checks++;

    // ─── 9. v7 Task 5: Collection Rail Semester & Start-Week Scope Controls ──
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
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
    await page.goto('http://localhost/collection.html');
    await page.locator('#scopeControls').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#termSelect option').count(), 2);
    assert.equal(await page.locator('#termSelect').inputValue(), '20261');
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '2026-11-16');
    assert.equal(await page.locator('#scopeWeeksInput').inputValue(), '4');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    checks++;

    // ─── 10. v7 Task 6: Auto-Recheck Controls & Popup Changes Banner ─────────
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.goto('http://localhost/options.html');
    await page.locator('#autoRecheckHours').selectOption('12');
    await page.locator('#recheckNowBtn').click();
    await page.locator('#autoRecheckStatus').filter({ hasText: /1 room change/ }).waitFor();
    const savedRecheck = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') || '{}'));
    assert.equal(savedRecheck.autoRecheckHours, 12);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);

    // Popup renders background changes alert cleanly
    await page.evaluate(() => {
      localStorage.setItem('scheduleAlert', JSON.stringify({ kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() }));
    });
    await page.goto('http://localhost/popup.html');
    await page.locator('#staleCacheNotice.is-changes-alert').waitFor({ state: 'visible' });
    assert.match(await page.locator('#staleCacheText').innerText(), /1 room change/);
    assert.match(await page.locator('#staleCacheRefreshBtn').innerText(), /View schedule/);
    await page.evaluate(() => localStorage.removeItem('scheduleAlert'));
    checks++;

    // ─── 11. v7 Final Fix I1 + v8 Task 3: Light theme WCAG AA contrast (>= 4.5:1) & mobile layout across Options, Popup & Collection ──
    const assertContrast = async (selector, bgFallback, minRatio = 4.5) => {
      const info = await page.evaluate(({ sel, fallback }) => {
        const el = document.querySelector(sel);
        if (!el) return { missing: true };
        const parseRgb = str => {
          const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
          if (!m) return null;
          return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
        };
        const lum = ({ r, g, b }) => [r, g, b].map(v => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
        const fg = parseRgb(getComputedStyle(el).color);
        let cur = el;
        let bg = null;
        while (cur) {
          const parsed = parseRgb(getComputedStyle(cur).backgroundColor);
          if (parsed && parsed.a > 0.5) { bg = parsed; break; }
          cur = cur.parentElement;
        }
        if (!bg) bg = parseRgb(fallback);
        const l1 = Math.max(lum(fg), lum(bg));
        const l2 = Math.min(lum(fg), lum(bg));
        return {
          ratio: (l1 + 0.05) / (l2 + 0.05),
          fg: getComputedStyle(el).color,
          bg: `rgb(${bg.r},${bg.g},${bg.b})`,
          bgLum: lum(bg)
        };
      }, { sel: selector, fallback: bgFallback });
      assert(!info.missing, `Contrast target missing: ${selector}`);
      assert(info.ratio >= minRatio, `Contrast failure on ${selector}: ${info.ratio.toFixed(2)}:1 < ${minRatio}:1 (fg=${info.fg}, bg=${info.bg})`);
      return info;
    };

    const assertLightSurface = async (selector, bgFallback = 'rgb(255, 255, 255)') => {
      const info = await assertContrast(selector, bgFallback);
      assert(info.bgLum >= 0.5, `Dark-in-light surface on ${selector}: bg=${info.bg} (lum=${info.bgLum.toFixed(3)})`);
    };

    // Options light contrast & mobile layout (1100px, 600px, 320px)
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

    // Popup light contrast (320px)
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('http://localhost/popup.html');
    await page.evaluate(() => {
      window.popupTabUrl = null;
      localStorage.setItem('settings', JSON.stringify({
        schemaVersion: 6, language: 'en', uiTheme: 'light', minimalMode: false,
        automaticTimetable: false, upcomingOnly: false, showRoomHelper: true, freshnessDays: 7,
        subjects: { '501042': { color: 'tomato', name: 'PPLT', note: 'Lab seat 12' } }
      }));
      localStorage.removeItem('cachedSchedule');
      localStorage.removeItem('scheduleAlert');
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light' && !!document.body.dataset.stage);
    await fetchClasses([base, { ...base, code: '502044', name: 'Tổ chức máy tính', note: 'Bring lab notes', periodEnd: 4 }]);
    if (!(await page.locator('#scheduleContainer').evaluate(el => el.open))) {
      await page.locator('#scheduleLabel').click();
    }
    await noOverflow();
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
    await page.locator('#modeManualBtn').hover();
    await assertContrast('#modeManualBtn', 'rgb(11, 122, 117)');
    await page.evaluate(() => { window.fixture = []; });

    // Collection light contrast (collecting step + 1100px & 320px ready workspace)
    await page.setViewportSize({ width: 1100, height: 820 });
    await page.evaluate(() => {
      sessionStorage.clear();
      sessionStorage.setItem('collectionUiTheme', 'light');
      sessionStorage.setItem('collectionMinimalMode', '0');
    });
    await page.goto('http://localhost/collection.html');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.locator('.review-step-label').first().waitFor({ state: 'visible' });
    await assertLightSurface('.review-step-label', 'rgb(255, 255, 255)');
    await page.locator('#cancelCollectBtn').click();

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

    // ─── 12. v8 Task 2: UI state races, scope reset, wizard reset, recheck busy, Shift+G & live theme ──
    // 12a) options.html: omitted autoRecheckNotify renders unchecked; recheck:now busy shows distinct busy toast;
    //      #calendarPicker and #createCalendarBtn reset #wizardStep4.is-done after #testCalendarConnBtn
    await page.setViewportSize({ width: 1100, height: 850 });
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      delete s.autoRecheckNotify;
      s.clientId = '12345-wizard.apps.googleusercontent.com';
      s.calendarId = 'primary';
      localStorage.setItem('settings', JSON.stringify(s));
    });
    await page.goto('http://localhost/options.html');
    await page.waitForFunction(() => !!document.querySelector('#redirect').value);
    assert.equal(await page.locator('#autoRecheckNotify').isChecked(), false, 'omitted autoRecheckNotify must render unchecked');

    // recheck:now returning { status: 'skipped', reason: 'busy' } shows distinct busy toast
    await page.evaluate(() => { window.mockRecheckResponse = { status: 'skipped', reason: 'busy' }; });
    await page.locator('#recheckNowBtn').click();
    await page.locator('#saved').filter({ hasText: /already running/i }).waitFor();
    await page.evaluate(() => { window.mockRecheckResponse = null; });

    // Verify connection -> #wizardStep4.is-done becomes true -> unrelated external settings update preserves it
    await page.evaluate(() => { const w = document.querySelector('#oauthWizard'); if (w) w.open = true; });
    await page.locator('#testCalendarConnBtn').click();
    await page.waitForFunction(() => document.querySelector('#wizardStep4')?.classList.contains('is-done'));
    await page.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('settings') || '{}');
      await chrome.storage.local.set({ settings: { ...s, uiTheme: s.uiTheme === 'light' ? 'dark' : 'light' } });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), true, 'unrelated external settings update must preserve connectionVerified');

    // Selecting via #calendarPicker resets #wizardStep4.is-done to false
    await page.locator('#browseCalendars').click();
    await page.locator('#calendarPickerRow').waitFor({ state: 'visible' });
    await page.locator('#calendarPicker').selectOption('tdtu-cal@group.calendar.google.com');
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), false, '#calendarPicker selection must reset #wizardStep4.is-done');
    assert.equal(await page.locator('#calendarConnStatus').isVisible(), false);

    // Re-verify -> #createCalendarBtn resets #wizardStep4.is-done to false
    await page.locator('#testCalendarConnBtn').click();
    await page.waitForFunction(() => document.querySelector('#wizardStep4')?.classList.contains('is-done'));
    await page.locator('#createCalendarBtn').click();
    await page.waitForFunction(() => document.querySelector('#calendarId')?.value === 'created-tdtu@group.calendar.google.com');
    assert.equal(await page.locator('#wizardStep4').evaluate(el => el.classList.contains('is-done')), false, '#createCalendarBtn must reset #wizardStep4.is-done');
    assert.equal(await page.locator('#calendarConnStatus').isVisible(), false);
    checks++;

    // 12b) collection.html: changing #termSelect immediately resets #startWeekSelect.value to '';
    //      Shift+G toggles Grid view; live uiTheme applies immediately (even while syncing)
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
    await page.goto('http://localhost/collection.html');
    await page.locator('#scopeControls').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '2026-11-16');
    await page.locator('#termSelect').selectOption('20262');
    assert.equal(await page.locator('#startWeekSelect').inputValue(), '', 'changing #termSelect must immediately reset #startWeekSelect.value to empty');

    // Shift+G toggles Grid view cleanly
    await page.locator('#viewAgendaBtn').click();
    await page.locator('#review-title').click();
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Shift+G');
    assert.equal(await page.locator('#viewGridBtn').getAttribute('aria-pressed'), 'true', 'Shift+G must toggle to Grid view');
    await page.keyboard.press('Shift+G');
    assert.equal(await page.locator('#viewAgendaBtn').getAttribute('aria-pressed'), 'true', 'Shift+G must toggle back to Agenda view');

    // Live uiTheme change applies immediately even while syncing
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

    assert.deepEqual(errors, []);
    console.log(`PASS: ${checks} v5 + Portal Auto-Login + Mode-Switch Race E2E checks (all passed, 0 page errors, 0 overflow). Artifacts: ${artifactDir}`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
