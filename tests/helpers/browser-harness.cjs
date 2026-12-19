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
  window.failSave = false;
  window.failMessage = false;
  window.syncCancelCalls = [];
  window.badgeTextCalls = [];
  window.createdTabs = [];
  window.tdtuRequests = [];
  window.tdtuCancelCalls = [];
  window.tdtuLogoutCalls = 0;
  window.vaultReloginCalls = [];
  window.mockBadgeText = sessionStorage.getItem('mockBadgeText') || '';

  const persistedApiState = (() => {
    try {
      return JSON.parse(sessionStorage.getItem('mockApiState') || 'null');
    } catch {
      return null;
    }
  })();

  window.mockApiState = {
    authenticated: false,
    session: null,
    weeks: null,
    examTabs: null,
    portalOptions: null,
    failCode: '',
    failError: '',
    failOnce: false,
    evictSessionOnFail: false,
    slow: false,
    loginFail: false,
    loginNetworkFail: false,
    loginFullName: 'Nguyen Van A',
    loginHasSecondMajor: false,
    autoLoginFail: false,
    ...(persistedApiState || {})
  };

  window.setMockApiState = patch => {
    Object.assign(window.mockApiState, patch || {});
    sessionStorage.setItem('mockApiState', JSON.stringify(window.mockApiState));
    return window.mockApiState;
  };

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
    get: async keys => Object.fromEntries(
      [keys].flat().map(k => [k, JSON.parse(sessionStorage.getItem('ext_session_' + k) || 'null')])
    ),
    set: async obj => {
      for (const k in obj) {
        const oldValue = JSON.parse(sessionStorage.getItem('ext_session_' + k) || 'null');
        sessionStorage.setItem('ext_session_' + k, JSON.stringify(obj[k]));
        listeners.forEach(fn => fn({ [k]: { oldValue: oldValue ?? undefined, newValue: obj[k] } }, 'session'));
      }
    },
    remove: async keys => {
      for (const k of [keys].flat()) {
        const oldValue = JSON.parse(sessionStorage.getItem('ext_session_' + k) || 'null');
        sessionStorage.removeItem('ext_session_' + k);
        listeners.forEach(fn => fn({ [k]: { oldValue: oldValue ?? undefined, newValue: undefined } }, 'session'));
      }
    }
  };

  const pendingRequests = new Map(); // requestId -> cancel callback

  async function buildDefaultWeeks(count = 2) {
    const { mondayOfIso, offsetCalendarDate, vietnamDate } = await import('/lib/dates.mjs');
    const today = vietnamDate();
    const monday = mondayOfIso(today);
    const makeCourse = (from, name, dayOffset, periodStart, periodEnd, code = '') => ({
      name,
      engName: name,
      code,
      room: 'F307',
      group: 'Nhóm 5',
      note: 'Bring lab notes',
      dayOfWeek: dayOffset === 6 ? 0 : dayOffset + 1,
      exactDate: offsetCalendarDate(from, dayOffset),
      periodStart,
      periodEnd
    });

    const total = Math.max(1, Math.trunc(Number(count) || 2));
    const weeks = [];
    for (let i = 0; i < total; i++) {
      const from = offsetCalendarDate(monday, i * 7);
      const to = offsetCalendarDate(from, 7);
      let classes = [];
      if (i === 1) {
        classes = [
          makeCourse(from, 'Distributed systems and advanced network architecture for application development', 1, 1, 3, '501042'),
          makeCourse(from, 'Algorithms', 1, 2, 4, '502044'),
          makeCourse(from, 'Database lab', 2, 1, 2, '302053')
        ];
      } else if (i === 2) {
        classes = [makeCourse(from, 'Excluded seminar', 1, 1, 2, '999999')];
      }
      weeks.push({ range: { from, to }, classes, complete: true });
    }
    return {
      weeks,
      portalOptions: {
        terms: [
          { value: '20261', label: 'HK1/2026-2027', selected: true },
          { value: '20262', label: 'HK2/2026-2027', selected: false }
        ],
        currentTermId: '20261',
        weeks: weeks.map((w, idx) => ({
          value: String(idx + 1),
          label: `Week ${idx + 1} (${w.range.from})`,
          fromIso: w.range.from,
          selected: idx === 0
        }))
      }
    };
  }

  async function buildDefaultExamTabs() {
    const { offsetCalendarDate, vietnamDate } = await import('/lib/dates.mjs');
    const todayIso = vietnamDate();
    const midDate = offsetCalendarDate(todayIso, 3);
    const finDate = offsetCalendarDate(todayIso, 12);
    return {
      examTabs: [
        {
          termId: '136',
          termName: 'HK1/2026-2027',
          kind: 'midterm',
          complete: true,
          exams: [{
            key: '136|midterm|502044|Nhóm 5|1',
            termId: '136',
            name: 'Algorithms',
            engName: 'Algorithms',
            code: '502044',
            group: 'Nhóm 5',
            room: 'A707',
            note: '',
            start: `${midDate}T08:00:00`,
            end: `${midDate}T09:00:00`,
            examKind: 'midterm'
          }]
        },
        {
          termId: '136',
          termName: 'HK1/2026-2027',
          kind: 'final',
          complete: true,
          exams: [{
            key: '136|final|302053|Nhóm 2|1',
            termId: '136',
            name: 'Database Systems',
            engName: 'Database Systems',
            code: '302053',
            group: 'Nhóm 2',
            room: 'B305',
            note: '',
            start: `${finDate}T13:30:00`,
            end: `${finDate}T15:00:00`,
            examKind: 'final'
          }]
        }
      ],
      portalOptions: {
        terms: [
          { value: '136', label: 'HK1/2026-2027', selected: true },
          { value: '137', label: 'HK2/2026-2027', selected: false }
        ],
        currentTermId: '136'
      }
    };
  }

  async function ensureApiAuthenticated() {
    const state = window.mockApiState;
    if (state.authenticated && state.session) return { ok: true, session: state.session };

    const storedSession = (await sessionStore.get('tdtuApiSession')).tdtuApiSession;
    if (storedSession && (storedSession.mssv || storedSession.fullName)) {
      state.authenticated = true;
      state.session = {
        mssv: storedSession.mssv || '',
        fullName: storedSession.fullName || '',
        email: storedSession.email || '',
        hasSecondMajor: Boolean(storedSession.hasSecondMajor),
        authenticatedAt: storedSession.authenticatedAt || Date.now()
      };
      return { ok: true, session: state.session };
    }

    const storedSettings = (await chrome.storage.local.get('settings')).settings || {};
    if (storedSettings.autoPortalLogin) {
      const { readPortalCredentials, markPortalLoginFailed } = await import('/lib/portal-vault.mjs');
      const creds = await readPortalCredentials();
      if (!creds.ok) {
        if (creds.reason === 'locked') return { ok: false, code: 'VAULT_LOCKED', error: 'Credential vault is locked' };
        if (creds.reason === 'failed') return { ok: false, code: 'VAULT_FAILED', error: 'Saved vault credentials previously failed' };
        if (creds.reason === 'key_missing') return { ok: false, code: 'VAULT_KEY_MISSING', error: 'Vault device key is missing' };
        return { ok: false, code: 'AUTH_REQUIRED', error: 'Authentication required' };
      }
      window.vaultReloginCalls.push({ studentId: creds.studentId, hasPassword: Boolean(creds.password) });
      if (state.autoLoginFail) {
        await markPortalLoginFailed(true, creds.revision);
        return { ok: false, code: 'VAULT_FAILED', error: 'Saved vault credentials were rejected' };
      }
      const nextSession = {
        mssv: creds.studentId,
        fullName: state.loginFullName || 'Nguyen Van A',
        email: `${creds.studentId}@student.tdtu.edu.vn`,
        hasSecondMajor: Boolean(state.loginHasSecondMajor),
        authenticatedAt: Date.now()
      };
      state.authenticated = true;
      state.session = nextSession;
      await sessionStore.set({ tdtuApiSession: { token: 'mock-vault-token', ...nextSession } });
      return { ok: true, session: nextSession };
    }

    return { ok: false, code: 'AUTH_REQUIRED', error: 'Authentication required' };
  }

  async function waitWithCancel(requestId, delayMs) {
    return new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        if (requestId) pendingRequests.delete(requestId);
        resolve(false);
      }, delayMs);
      if (requestId) {
        pendingRequests.set(requestId, () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          pendingRequests.delete(requestId);
          resolve(true);
        });
      }
    });
  }

  let pendingSyncTimer = null;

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
            const oldValue = JSON.parse(localStorage.getItem(key) || 'null');
            localStorage.setItem(key, JSON.stringify(object[key]));
            listeners.forEach(fn => fn({ [key]: { oldValue: oldValue ?? undefined, newValue: object[key] } }, 'local'));
          }
        },
        remove: async keys => {
          for (const key of [keys].flat()) {
            const oldValue = JSON.parse(localStorage.getItem(key) || 'null');
            localStorage.removeItem(key);
            listeners.forEach(fn => fn({ [key]: { oldValue: oldValue ?? undefined, newValue: undefined } }, 'local'));
          }
        }
      },
      session: sessionStore,
      onChanged: { addListener: fn => listeners.push(fn) }
    },
    tabs: {
      query: async () => [],
      create: async opts => {
        window.createdTabs.push(opts);
        if (window.navigateOnTabCreate && opts?.url) {
          location.assign(opts.url);
        }
        return { id: 99, url: opts?.url || '' };
      },
      getCurrent: async () => ({ id: 4 }),
      update: async (id, props) => ({ id, ...(props || {}) })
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
          if (location.pathname !== '/options.html') return undefined;
          const { readDiagnostics } = await import('/lib/diagnostics.mjs');
          return { entries: await readDiagnostics() };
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

        if (msg?.type === 'tdtu:session') {
          const { getPortalVaultStatus } = await import('/lib/portal-vault.mjs');
          const vault = await getPortalVaultStatus().catch(() => ({
            configured: false, mode: 'none', unlocked: false, studentIdMask: '', failed: false, updatedAt: 0
          }));
          const stored = (await sessionStore.get('tdtuApiSession')).tdtuApiSession;
          if (stored && !window.mockApiState.authenticated) {
            window.mockApiState.authenticated = true;
            window.mockApiState.session = {
              mssv: stored.mssv || '',
              fullName: stored.fullName || '',
              email: stored.email || '',
              hasSecondMajor: Boolean(stored.hasSecondMajor),
              authenticatedAt: stored.authenticatedAt || Date.now()
            };
          }
          const authenticated = Boolean(window.mockApiState.authenticated && window.mockApiState.session);
          return {
            authenticated,
            session: authenticated ? window.mockApiState.session : null,
            vault
          };
        }

        if (msg?.type === 'tdtu:login') {
          window.tdtuRequests.push({ type: 'tdtu:login', username: msg.username, saveToVault: Boolean(msg.saveToVault) });
          if (window.mockApiState.slow) {
            await new Promise(resolve => setTimeout(resolve, typeof window.mockApiState.slow === 'number' ? window.mockApiState.slow : 150));
          }
          if (window.mockApiState.loginNetworkFail) {
            return { ok: false, code: 'NETWORK_ERROR', error: 'Could not reach TDTU server.' };
          }
          if (window.mockApiState.loginFail || msg.password === 'wrong') {
            return { ok: false, code: 'INVALID_CREDENTIALS', error: 'Invalid Student ID or password.' };
          }
          const username = String(msg.username || '').trim();
          const session = {
            mssv: username,
            fullName: window.mockApiState.loginFullName || 'Nguyen Van A',
            email: `${username}@student.tdtu.edu.vn`,
            hasSecondMajor: Boolean(window.mockApiState.loginHasSecondMajor),
            authenticatedAt: Date.now()
          };
          window.mockApiState.authenticated = true;
          window.mockApiState.session = session;
          sessionStorage.setItem('mockApiState', JSON.stringify(window.mockApiState));
          await sessionStore.set({ tdtuApiSession: { token: 'mock-token-' + Date.now(), ...session } });

          const { getPortalVaultStatus, savePortalCredentials, markPortalLoginFailed } = await import('/lib/portal-vault.mjs');
          if (msg.saveToVault === true) {
            await savePortalCredentials({ studentId: username, password: msg.password, pin: msg.pin || '' });
            await markPortalLoginFailed(false).catch(() => {});
            const currentSettings = (await chrome.storage.local.get('settings')).settings || {};
            if (!currentSettings.autoPortalLogin) {
              await chrome.storage.local.set({ settings: { ...currentSettings, autoPortalLogin: true } });
            }
          }
          const vault = await getPortalVaultStatus().catch(() => ({
            configured: false, mode: 'none', unlocked: false, studentIdMask: '', failed: false, updatedAt: 0
          }));
          return { ok: true, session, vault };
        }

        if (msg?.type === 'tdtu:logout') {
          window.tdtuLogoutCalls++;
          for (const cancelFn of [...pendingRequests.values()]) cancelFn();
          pendingRequests.clear();
          window.mockApiState.authenticated = false;
          window.mockApiState.session = null;
          sessionStorage.setItem('mockApiState', JSON.stringify(window.mockApiState));
          await sessionStore.remove(['tdtuApiSession', 'lastCollection', 'popupTermState']);
          return { ok: true };
        }

        if (msg?.type === 'tdtu:cancel') {
          window.tdtuCancelCalls.push(msg);
          const reqId = msg.requestId ? String(msg.requestId) : '';
          if (reqId && pendingRequests.has(reqId)) {
            pendingRequests.get(reqId)();
            return { cancelled: true };
          }
          if (!reqId && pendingRequests.size > 0) {
            for (const cancelFn of [...pendingRequests.values()]) cancelFn();
            pendingRequests.clear();
            return { cancelled: true };
          }
          return { cancelled: false };
        }

        if (msg?.type === 'tdtu:collect-weeks') {
          window.tdtuRequests.push(msg);
          if (sessionStorage.getItem('missingWorker') === '1') return undefined;
          const reqId = msg.requestId ? String(msg.requestId) : '';
          if (window.mockApiState.slow) {
            const delay = typeof window.mockApiState.slow === 'number' ? window.mockApiState.slow : 300;
            const aborted = await waitWithCancel(reqId, delay);
            if (aborted) return { ok: false, code: 'ABORTED', error: 'Collection cancelled.' };
          }
          if (window.mockApiState.failCode) {
            const code = window.mockApiState.failCode;
            const error = window.mockApiState.failError || 'Mock API error';
            const evictSession = Boolean(window.mockApiState.evictSessionOnFail);
            if (window.mockApiState.failOnce) {
              window.mockApiState.failCode = '';
              window.mockApiState.failError = '';
              window.mockApiState.failOnce = false;
              window.mockApiState.evictSessionOnFail = false;
            }
            if (evictSession) {
              window.mockApiState.authenticated = false;
              window.mockApiState.session = null;
              sessionStorage.setItem('mockApiState', JSON.stringify(window.mockApiState));
              await sessionStore.remove('tdtuApiSession');
            }
            return { ok: false, code, error };
          }
          const auth = await ensureApiAuthenticated();
          if (!auth.ok) return auth;

          const defaults = await buildDefaultWeeks(msg.count || 2);
          const weeks = Array.isArray(window.mockApiState.weeks) ? window.mockApiState.weeks : defaults.weeks;
          const baseOpts = window.mockApiState.portalOptions?.classes || defaults.portalOptions;
          const reqTerm = msg.termId != null && msg.termId !== '' ? String(msg.termId) : '';
          const portalOptions = (reqTerm && Array.isArray(baseOpts?.terms) && baseOpts.terms.some(t => t?.value === reqTerm))
            ? { ...baseOpts, terms: baseOpts.terms.map(t => ({ ...t, selected: t.value === reqTerm })) }
            : baseOpts;
          return { ok: true, weeks, portalOptions, session: auth.session };
        }

        if (msg?.type === 'tdtu:collect-exams') {
          window.tdtuRequests.push(msg);
          if (sessionStorage.getItem('missingWorker') === '1') return undefined;
          const reqId = msg.requestId ? String(msg.requestId) : '';
          if (window.mockApiState.slow) {
            const delay = typeof window.mockApiState.slow === 'number' ? window.mockApiState.slow : 300;
            const aborted = await waitWithCancel(reqId, delay);
            if (aborted) return { ok: false, code: 'ABORTED', error: 'Collection cancelled.' };
          }
          if (window.mockApiState.failCode) {
            const code = window.mockApiState.failCode;
            const error = window.mockApiState.failError || 'Mock API error';
            const evictSession = Boolean(window.mockApiState.evictSessionOnFail);
            if (window.mockApiState.failOnce) {
              window.mockApiState.failCode = '';
              window.mockApiState.failError = '';
              window.mockApiState.failOnce = false;
              window.mockApiState.evictSessionOnFail = false;
            }
            if (evictSession) {
              window.mockApiState.authenticated = false;
              window.mockApiState.session = null;
              sessionStorage.setItem('mockApiState', JSON.stringify(window.mockApiState));
              await sessionStore.remove('tdtuApiSession');
            }
            return { ok: false, code, error };
          }
          const auth = await ensureApiAuthenticated();
          if (!auth.ok) return auth;

          const defaults = await buildDefaultExamTabs();
          const examTabs = Array.isArray(window.mockApiState.examTabs) ? window.mockApiState.examTabs : defaults.examTabs;
          const baseOpts = window.mockApiState.portalOptions?.exams || defaults.portalOptions;
          const reqTerm = msg.termId != null && msg.termId !== '' ? String(msg.termId) : '';
          const portalOptions = (reqTerm && Array.isArray(baseOpts?.terms) && baseOpts.terms.some(t => t?.value === reqTerm))
            ? { ...baseOpts, terms: baseOpts.terms.map(t => ({ ...t, selected: t.value === reqTerm })) }
            : baseOpts;
          return { ok: true, examTabs, portalOptions, session: auth.session };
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
          if (pendingSyncTimer) { clearTimeout(pendingSyncTimer); pendingSyncTimer = null; }
          listeners.forEach(fn => fn({
            syncJob: { newValue: { jobId: msg.jobId, kind: 'classes', state: 'cancelled', completedIndices: [] } }
          }, 'local'));
          return { cancelled: true };
        }
        if (msg?.type === 'sync:preview') {
          window.batch = msg;
          const allEvs = (msg.weeks || []).flatMap(w => w.events || []);
          const itemDiffs = {};
          if (allEvs[0]) itemDiffs[allEvs[0].key] = { status: 'updated', changes: ['room'], prevLocation: 'F301' };
          if (allEvs[1]) itemDiffs[allEvs[1].key] = { status: 'new', changes: [], prevLocation: '' };
          return {
            counts: { created: 2, updated: 1, unchanged: 0, deleted: 0 },
            breakdown: { time: 0, room: 1, title: 0, note: 0, color: 0, reminder: 0, metadata: 0 },
            itemDiffs
          };
        }
        if (msg?.type === 'sync:start') {
          window.batch = msg;
          const jobId = msg.jobId;
          if (pendingSyncTimer) { clearTimeout(pendingSyncTimer); pendingSyncTimer = null; }
          if (window.holdSyncForCancel) {
            pendingSyncTimer = setTimeout(() => { pendingSyncTimer = null; }, 30000);
            return { started: true, jobId };
          }
          if (location.pathname === '/collection.html') {
            pendingSyncTimer = setTimeout(() => {
              pendingSyncTimer = null;
              if (msg.kind === 'classes' && msg.weeks.length === 2) {
                listeners.forEach(fn => fn({
                  syncJob: {
                    newValue: {
                      jobId, kind: 'classes', state: 'error',
                      completedIndices: [msg.weeks[0].index],
                      error: 'Simulated partial failure'
                    }
                  }
                }, 'local'));
              } else {
                const indices = msg.kind === 'exams' ? msg.tabs.map(t => t.index) : msg.weeks.map(w => w.index);
                listeners.forEach(fn => fn({
                  syncJob: {
                    newValue: {
                      jobId, kind: msg.kind, state: 'done',
                      completedIndices: indices,
                      summary: 'Done ✓ Created 3, updated 0, deleted 0 events'
                    }
                  }
                }, 'local'));
              }
            }, 20);
          }
          return { started: true, jobId };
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
    identity: { getRedirectURL: () => 'https://demo.chromiumapp.org/' }
  };

  if (location.pathname === '/collection.html') {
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
    window.triggerSettingsUpdate = next => {
      window.collectionSettings = next;
      listeners.forEach(fn => fn({ settings: { newValue: next } }, 'local'));
    };
  }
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
