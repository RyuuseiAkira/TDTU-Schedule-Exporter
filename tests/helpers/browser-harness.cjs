// tests/helpers/browser-harness.cjs — shared Playwright browser launcher, cross-platform Chromium detection, and isolated extension page harness.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const DEFAULT_ARTIFACT_DIR = path.join(os.tmpdir(), 'tdtu-design-audit');

function resolveChromiumPath() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  const localChrome = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
    : '';
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localChrome,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/lib/chromium/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable'
  ];
  return candidates.find(candidate => candidate && fs.existsSync(candidate)) || undefined;
}

async function launchBrowser(options = {}) {
  const executablePath = resolveChromiumPath();
  return chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    ...options
  });
}

function getMimeType(name) {
  if (name.endsWith('.css')) return 'text/css';
  if (name.endsWith('.js') || name.endsWith('.mjs')) return 'application/javascript';
  if (name.endsWith('.svg')) return 'image/svg+xml';
  if (name.endsWith('.png')) return 'image/png';
  return 'text/html';
}

function installChromeExtensionMock() {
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
        get: async keys => {
          const names = [keys].flat();
          if (sessionStorage.getItem('failSettingsRead') && names.includes('settings')) throw Error('Settings read failed');
          return Object.fromEntries(names.map(key => [key, JSON.parse(localStorage.getItem(key) || 'null')]));
        },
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
        if (msg?.type === 'diagnostics:record') {
          const { recordDiagnostic } = await import('/lib/diagnostics.mjs');
          return { saved: await recordDiagnostic(msg.event, msg.count) };
        }
        if (msg?.type === 'diagnostics:read') {
          const { readDiagnostics } = await import('/lib/diagnostics.mjs');
          return { entries: await readDiagnostics() };
        }
        if (msg?.type === 'collection:open-tab') {
          if (sessionStorage.getItem('missingCollectionWorker')) return undefined;
          return { tab: await chrome.tabs.create({ url: msg.url, active: msg.active }) };
        }
        if (window.failMessage) throw Error('No worker');
        if (msg?.type === 'schedule:cache-save') {
          const cacheReply = sessionStorage.getItem('cacheReply');
          if (cacheReply === 'missing') return undefined;
          if (cacheReply === 'pending') return new Promise(() => {});
          const { saveCachedSchedule } = await import('/lib/schedule-cache.mjs');
          const cache = await saveCachedSchedule(msg.options);
          return { saved: true, cache };
        }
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
      executeScript: async ({ args }) => {
        if (window.mode === 'slow') await new Promise(resolve => setTimeout(resolve, 500));
        if (window.mode === 'error') throw Error('Test failure');
        if (window.mode === 'general') return [{ result: { view: 'general' } }];
        if (args?.[0] === 'manual' && Array.isArray(window.fixture)) {
          const classes = window.fixture;
          if (window.mode === 'partial' || !classes.length) return [{ result: { classes } }];
          const { weekRange } = await import('/lib/export.mjs');
          const { offsetCalendarDate } = await import('/lib/dates.mjs');
          const { from, to } = weekRange(classes);
          return [{ result: { classes, from, last: offsetCalendarDate(to, -1) } }];
        }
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
  const getLocal = chrome.storage.local.get;
  const setLocal = chrome.storage.local.set;
  chrome.storage.local.get = async keys => {
    const list = [keys].flat();
    const out = await getLocal(keys);
    if (list.includes('settings')) out.settings = window.collectionSettings;
    if (list.includes('syncHistory')) out.syncHistory = window.collectionSyncHistory;
    return out;
  };
  chrome.storage.local.set = async ({ settings, syncHistory, ...stored }) => {
    if (settings) {
      window.collectionSettings = settings;
      listeners.forEach(fn => fn({ settings: { newValue: settings } }, 'local'));
    }
    if (syncHistory) {
      window.collectionSyncHistory = syncHistory;
      listeners.forEach(fn => fn({ syncHistory: { newValue: syncHistory } }, 'local'));
    }
    await setLocal(stored);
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
  const timetable = { id: 2, openerTabId: portal.id, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
  const examTab = { id: 7, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  const stale = { ...timetable, id: 5 };
  const fallback = { ...timetable, id: 6 };
  const probe = { id: 8, url: 'about:blank', status: 'complete' };
  const surveyUrl = 'https://teaching-quality-survey.tdtu.edu.vn/choosesurvey.aspx';
  const surveyMode = sessionStorage.getItem('surveyMode');
  const examFastSession = () => ['1', 'partial'].includes(sessionStorage.getItem('examSession'));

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
      if (url !== 'https://stdportal.tdtu.edu.vn' || active) {
        throw Error('Expected the portal sign-in tab, got ' + url);
      }
      if (sessionStorage.getItem('examSession') === '0') portal.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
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
      if (sessionStorage.getItem('examSession') === 'partial') {
        return [{
          result: {
            termId: '136', termName: 'HK1/2026-2027', kind: 'midterm', availableTabs: ['0'], complete: false,
            exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: `${midDate}T08:00:00`, duration: 60 }]
          }
        }];
      }
      if (activeExamTab === '0') {
        return [{
          result: {
            termId: '136', termName: 'HK1/2026-2027', kind: 'midterm', availableTabs: ['0', '1'], complete: true,
            exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 5', room: 'A707', start: `${midDate}T08:00:00`, duration: 60 }]
          }
        }];
      }
      return [{
        result: {
          termId: '136', termName: 'HK1/2026-2027', kind: 'final', availableTabs: ['0', '1'], complete: true,
          exams: [{ name: 'Database Systems', engName: 'Database Systems', code: '302053', group: 'Nhóm 2', room: 'B305', start: `${finDate}T13:30:00`, duration: 90 }]
        }
      }];
    }
    if (func.name === 'useTimetableControl') {
      if (sessionStorage.getItem('slowClassScrape') === '1' && args[0] === 'next') {
        await new Promise(resolve => setTimeout(resolve, 180));
      }
      if (args[0] === 'signIn') return [{ result: portal.url.includes('/Login/') }];
      if (args[0] === 'signInLink') return [{ result: false }];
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

  const sendMessage = chrome.runtime.sendMessage;
  let pendingSyncTimer = null;
  chrome.runtime.sendMessage = async message => {
    if (['schedule:cache-save', 'collection:open-tab', 'diagnostics:record'].includes(message.type)) return sendMessage(message);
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
      if (pendingSyncTimer) { clearTimeout(pendingSyncTimer); pendingSyncTimer = null; }
      if (window.holdSyncForCancel) {
        pendingSyncTimer = setTimeout(() => {
          pendingSyncTimer = null;
        }, 30000);
        return { started: true, jobId };
      }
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
      }, 20);
      return { started: true, jobId };
    }
    return { started: true };
  };
}

async function createExtensionPage(browser, { viewport = { width: 320, height: 640 }, artifactDir } = {}) {
  const outDir = artifactDir || process.env.UI_ARTIFACT_DIR || DEFAULT_ARTIFACT_DIR;
  fs.mkdirSync(outDir, { recursive: true });

  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.route('http://localhost/**', route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ body: fs.readFileSync(file), contentType: getMimeType(name) });
  });

  await page.addInitScript(installChromeExtensionMock);

  async function noOverflow() {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal page overflow');
    const overflowing = await page.evaluate(() => [...document.querySelectorAll('.workflow h2,.class-name,.badge,.status-banner,.destination-description')]
      .filter(el => el.getBoundingClientRect().width && el.scrollWidth > el.clientWidth + 2)
      .map(el => el.className));
    assert.deepEqual(overflowing, [], 'clipped text');
  }

  async function assertContrast(selector, bgFallback, minRatio = 4.5) {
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
  }

  async function assertLightSurface(selector, expectedRgb = 'rgb(255, 255, 255)') {
    const info = await assertContrast(selector, expectedRgb);
    assert(info.bgLum >= 0.5, `Dark-in-light surface on ${selector}: bg=${info.bg} (lum=${info.bgLum.toFixed(3)})`);
    return info;
  }

  return { context, page, errors, noOverflow, assertContrast, assertLightSurface, artifactDir: outDir };
}

module.exports = {
  ROOT,
  DEFAULT_ARTIFACT_DIR,
  resolveChromiumPath,
  launchBrowser,
  createExtensionPage
};
