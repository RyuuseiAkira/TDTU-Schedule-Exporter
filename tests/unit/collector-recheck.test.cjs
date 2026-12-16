// tests/unit/collector-recheck.test.cjs — Auto-login collector, semester/startIso, ASP.NET postback wait, exam AJAX escape hatch, silent auto-recheck + mutex + notification click handler.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, getBadgeText, setBadgeText, reset } = installChromeMock();

const modPromise = (async () => {
  const collector = await import('../../lib/collector.mjs');
  const scrapers = await import('../../lib/scrapers.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const shared = await import('../../lib/shared.mjs');
  const bg = await import('../../background.js');
  return { collector, scrapers, vault, shared, bg };
})();

beforeEach(async () => {
  reset();
  const { vault, shared } = await modPromise;
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

afterEach(async () => {
  reset();
  const { vault, shared } = await modPromise;
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

test('auto-login collector reuses the probe and offers manual handoff without activating tabs', async () => {
  const { collector, vault, shared } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  async function runScenario(mode) {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete', openerTabId: 10 };
    const updatedListeners = new Set();
    let loggedIn = false;
    let portalCreated = false;
    let fillCalls = [];
    let focusedTabs = [];
    let statuses = [];
    const handoffs = [];

    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn ? [scheduleTab] : [])
      ],
      create: async ({ url, active }) => {
        assert.match(url, /\/tkb2\.aspx$/);
        assert.equal(active, false);
        portalCreated = true;
        return portalTab;
      },
      get: async id => {
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async (id, opts) => {
        if (opts?.active) focusedTabs.push(id);
        return portalTab;
      },
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const ac = new AbortController();
    mockChrome.scripting = {
      executeScript: async ({ target, func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') return [{ result: !loggedIn }];
          if (args[0] === 'portal') {
            loggedIn = true;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls.push({ allFrames: target.allFrames, tabId: target.tabId });
          if (mode === 'happy') {
            loggedIn = true;
            portalTab.url = 'https://stdportal.tdtu.edu.vn/';
            return [{ result: { status: 'submitted' } }];
          }
          if (mode === 'captcha') {
            setTimeout(() => ac.abort(), 30);
            return [{ result: { status: 'captcha_or_mfa' } }];
          }
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'detectPortalLoginError') {
          setTimeout(() => ac.abort(), 30);
          return [{ result: mode === 'fail' }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: (id, kind) => handoffs.push([id, kind]),
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, fillCalls, focusedTabs, handoffs, statuses, status };
  }

  try {
    // 1) Happy path: allFrames === false, single fill call, returns schedule tab, fuse stays false
    const happy = await runScenario('happy');
    assert.equal(happy.tab?.id, 20);
    assert.equal(happy.fillCalls.length, 1);
    assert.equal(happy.fillCalls[0].allFrames, false);
    assert.equal(happy.status.failed, false);

    // CAPTCHA offers manual continuation and keeps the fuse clear.
    const captcha = await runScenario('captcha');
    assert.equal(captcha.fillCalls.length, 1);
    assert.equal(captcha.fillCalls[0].allFrames, false);
    assert.deepEqual(captcha.focusedTabs, []);
    assert.deepEqual(captcha.handoffs, [[10, 'portal']]);
    assert.equal(captcha.status.failed, false);
    assert(captcha.statuses.some(s => /Verification required/i.test(s.msg)));

    // Failed login trips the fuse after one attempt.
    const failed = await runScenario('fail');
    assert.equal(failed.fillCalls.length, 1);
    assert.equal(failed.fillCalls[0].allFrames, false);
    assert.deepEqual(failed.focusedTabs, []);
    assert.deepEqual(failed.handoffs, [[10, 'portal']]);
    assert.equal(failed.status.failed, true);
    assert(failed.statuses.some(s => s.type === 'error' && /Auto sign-in failed/i.test(s.msg)));
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

test('auto-login review fixes: IndexedDB onblocked rejects cleanly, 10s silent timeout tolerates slow POST, blown fuse shows paused status', async () => {
  const { collector, vault, shared } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  // 1) IndexedDB onblocked rejects instead of hanging
  const prevIndexedDB = globalThis.indexedDB;
  vault.setVaultKeyStoreForTests(null);
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => req.onblocked?.());
      return req;
    }
  };
  try {
    await assert.rejects(
      () => vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' }),
      /Vault IndexedDB upgrade blocked/
    );
    // Device-mode read also settles cleanly instead of hanging when IndexedDB upgrade is blocked
    localData[vault.VAULT_STORAGE_KEY] = {
      v: 1, mode: 'device', iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAA==', studentIdMask: '522•••23', updatedAt: Date.now(), failed: false
    };
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'key_missing' });
    assert.equal((await vault.getPortalVaultStatus()).unlocked, false);
  } finally {
    globalThis.indexedDB = prevIndexedDB;
    delete localData[vault.VAULT_STORAGE_KEY];
  }

  // 2) Slow TDTU POST (>3s, <10s) does NOT false-trip fuse; silent timeout (>10s) DOES trip fuse; blown fuse surfaces paused notice
  assert.equal(collector.AUTO_LOGIN_SILENT_TIMEOUT_MS, 10000);
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const realDateNow = Date.now;

  async function runTimeoutOrPausedScenario(mode) {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    if (mode === 'paused') await vault.markPortalLoginFailed(true);
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete', openerTabId: 10 };
    const probeTab = { id: 9, url: 'about:blank', status: 'complete' };
    const updatedListeners = new Set();
    let loggedIn = false;
    let portalCreated = false;
    let portalCreatedActive = null;
    let fillCalls = 0;
    let detectCalls = 0;
    let focusedTabs = [];
    let statuses = [];
    let nowOffset = 0;
    Date.now = () => realDateNow() + nowOffset;

    const ac = new AbortController();
    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn ? [scheduleTab] : [])
      ],
      create: async ({ url, active }) => {
        if (url.includes('/tkb2.aspx')) return probeTab;
        portalCreated = true;
        portalCreatedActive = active;
        if (mode === 'paused') setTimeout(() => ac.abort(), 20);
        return portalTab;
      },
      get: async id => {
        if (id === probeTab.id) return probeTab;
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async (id, opts) => {
        if (opts?.active) focusedTabs.push(id);
        return portalTab;
      },
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const wakeLoop = () => setTimeout(() => {
      for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete' });
    }, 5);

    mockChrome.scripting = {
      executeScript: async ({ func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') return [{ result: !loggedIn }];
          if (args[0] === 'portal') {
            loggedIn = true;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls++;
          wakeLoop();
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'detectPortalLoginError') {
          detectCalls++;
          if (mode === 'slow-success') {
            if (detectCalls === 1) {
              // 5s elapsed (>3s old threshold, <10s new threshold) — must NOT trip fuse
              nowOffset += 5000;
              wakeLoop();
              return [{ result: false }];
            }
            // Backend finishes login at ~5.5s
            loggedIn = true;
            portalTab.url = 'https://stdportal.tdtu.edu.vn/';
            wakeLoop();
            return [{ result: false }];
          }
          if (mode === 'silent-timeout') {
            if (detectCalls === 1) {
              // 6s elapsed -> still waiting silently, fuse NOT tripped yet
              nowOffset += 6000;
              wakeLoop();
              return [{ result: false }];
            }
            // >10s elapsed -> silent timeout must trip fuse now
            nowOffset += 5000;
            setTimeout(() => ac.abort(), 20);
            return [{ result: false }];
          }
          return [{ result: false }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    } finally {
      Date.now = realDateNow;
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, fillCalls, detectCalls, portalCreatedActive, focusedTabs, statuses, status };
  }

  try {
    // 2a) Slow TDTU login (5s POST) succeeds without tripping fuse
    const slowOk = await runTimeoutOrPausedScenario('slow-success');
    assert.equal(slowOk.tab?.id, 20);
    assert.equal(slowOk.fillCalls, 1);
    assert(slowOk.detectCalls >= 1);
    assert.equal(slowOk.status.failed, false);
    assert.equal(slowOk.statuses.some(s => s.type === 'error'), false);

    // 2b) Silent no-navigation past 10s trips the fuse.
    const silentFail = await runTimeoutOrPausedScenario('silent-timeout');
    assert.equal(silentFail.fillCalls, 1);
    assert.equal(silentFail.detectCalls, 2);
    assert.deepEqual(silentFail.focusedTabs, []);
    assert.equal(silentFail.status.failed, true);
    assert(silentFail.statuses.some(s => s.type === 'error' && /Auto sign-in failed/i.test(s.msg)));

    // 2c) Blown fuse opens portal in the background and reports its paused state.
    const paused = await runTimeoutOrPausedScenario('paused');
    assert.equal(paused.fillCalls, 0);
    assert.equal(paused.portalCreatedActive, false);
    assert.equal(paused.status.failed, true);
    assert(paused.statuses.some(s => s.type === 'loading' && /Auto sign-in is paused/i.test(s.msg)));
  } finally {
    Date.now = realDateNow;
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

test('collector handles portal login redirects, stalled timetable navigation, manual sign-in, and missing vault keys', async () => {
  const { collector, vault, shared } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  async function runCollectorCase(mode) {
    const stalledMenu = mode === 'stalled-menu';
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    if (mode === 'manual-unpause') await vault.markPortalLoginFailed(true);
    if (mode === 'key-missing') keyMap.clear();
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    const userTab = { ...scheduleTab, id: 21 };
    if (!stalledMenu) scheduleTab.openerTabId = 10;
    const probeTab = { id: 9, url: 'about:blank', status: 'complete' };
    const updatedListeners = new Set();
    const realDateNow = Date.now;
    let directOpens = 0;
    let loggedIn = false;
    let portalCreated = false;
    let portalCreatedActive = null;
    let signInChecks = 0;
    let fillCalls = 0;
    const statuses = [];

    const wakeLoop = () => setTimeout(() => {
      for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
    }, 5);

    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn && stalledMenu ? [userTab] : []),
        ...(loggedIn && (!stalledMenu || directOpens) ? [scheduleTab] : [])
      ],
      create: async ({ url, active }) => {
        if (url.includes('/tkb2.aspx')) {
          if (!portalCreated) return probeTab;
          directOpens++;
          assert.equal(url, scheduleTab.url);
          assert.equal(active, false);
          return scheduleTab;
        }
        portalCreated = true;
        portalCreatedActive = active;
        if (mode !== 'root-redirect') portalTab.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
        return portalTab;
      },
      get: async id => {
        if (id === probeTab.id) return probeTab;
        if (id === userTab.id) return userTab;
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async () => portalTab,
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const ac = new AbortController();
    const guardTimer = setTimeout(() => ac.abort(), 1500);
    let scheduledTransition = false;
    mockChrome.scripting = {
      executeScript: async ({ func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signInLink') {
            if (mode !== 'root-redirect' || scheduledTransition) return [{ result: false }];
            scheduledTransition = true;
            portalTab.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
            return [{ result: true }];
          }
          if (args[0] === 'signIn') {
            signInChecks++;
            if ((mode === 'manual-unpause' || mode === 'key-missing') && !scheduledTransition) {
              scheduledTransition = true;
              setTimeout(() => {
                loggedIn = true;
                portalTab.url = 'https://stdportal.tdtu.edu.vn/';
                for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
              }, 10);
              return [{ result: true }];
            }
            return [{ result: portalTab.url.includes('/Login/') }];
          }
          if (args[0] === 'portal') {
            loggedIn = true;
            if (stalledMenu) Date.now = () => realDateNow() + 6000;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls++;
          loggedIn = true;
          portalTab.url = 'https://stdportal.tdtu.edu.vn/';
          wakeLoop();
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    } finally {
      clearTimeout(guardTimer);
      Date.now = realDateNow;
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, directOpens, fillCalls, portalCreatedActive, statuses, status };
  }

  try {
    // 1) Root URL 'https://stdportal.tdtu.edu.vn/' waits for '/Login/Index' without aborting auto-login
    const rootRes = await runCollectorCase('root-redirect');
    assert.equal(rootRes.tab?.id, 20);
    assert.equal(rootRes.fillCalls, 1);
    assert.equal(rootRes.directOpens, 0);

    const stalledRes = await runCollectorCase('stalled-menu');
    assert.equal(stalledRes.tab?.id, 20);
    assert.equal(stalledRes.directOpens, 1);
    assert.equal(stalledRes.fillCalls, 1);

    // 2) Manual login when autoLoginPaused === true clears markPortalLoginFailed(false)
    const unpausedRes = await runCollectorCase('manual-unpause');
    assert.equal(unpausedRes.tab?.id, 20);
    assert.equal(unpausedRes.fillCalls, 0);
    assert.equal(unpausedRes.status.failed, false);

    // 3) Missing device key reports error status before manual fallback
    const keyMissingRes = await runCollectorCase('key-missing');
    assert.equal(keyMissingRes.tab?.id, 20);
    assert.equal(keyMissingRes.fillCalls, 0);
    assert.equal(keyMissingRes.portalCreatedActive, false);
    assert.equal(keyMissingRes.statuses[0]?.type, 'error');
    assert.match(keyMissingRes.statuses[0]?.msg || '', /Auto sign-in failed/i);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

test('v7 Task 5: collectWeeks switches semester without walking back to today and honors startIso; collectAllExamTabs switches termId', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let activeTerm = '20261';
    let currentWeekFrom = '2026-11-09';
    const nextCalls = [];
    const seenPortalOpts = [];

    const weekDataByFrom = {
      '2026-11-09': { from: '2026-11-09', last: '2026-11-15', classes: [{ name: 'T1W1', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] },
      '2026-11-16': { from: '2026-11-16', last: '2026-11-22', classes: [{ name: 'T1W2', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }] },
      '2027-01-11': { from: '2027-01-11', last: '2027-01-17', classes: [{ name: 'T2W1', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2027-01-11' }] },
      '2027-01-18': { from: '2027-01-18', last: '2027-01-24', classes: [{ name: 'T2W2', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2027-01-18' }] }
    };

    const scheduleTab = { id: 50, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => scheduleTab,
      get: async () => scheduleTab,
      update: async () => scheduleTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{ result: weekDataByFrom[currentWeekFrom] }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{
            result: {
              terms: [
                { value: '20261', label: 'HK1/2026-2027', selected: activeTerm === '20261' },
                { value: '20262', label: 'HK2/2026-2027', selected: activeTerm === '20262' }
              ],
              weeks: activeTerm === '20262'
                ? [
                  { value: '1', label: 'W1', fromIso: '2027-01-11', selected: currentWeekFrom === '2027-01-11' },
                  { value: '2', label: 'W2', fromIso: '2027-01-18', selected: currentWeekFrom === '2027-01-18' }
                ]
                : [
                  { value: '1', label: 'W1', fromIso: '2026-11-09', selected: currentWeekFrom === '2026-11-09' },
                  { value: '2', label: 'W2', fromIso: '2026-11-16', selected: currentWeekFrom === '2026-11-16' }
                ]
            }
          }];
        }
        if (func === scrapers.useTimetableControl) {
          const [action, val] = args;
          if (action === 'selectTerm') {
            if (!['20261', '20262'].includes(val)) return [{ result: false }];
            if (activeTerm === val) return [{ result: 'active' }];
            activeTerm = val;
            currentWeekFrom = val === '20262' ? '2027-01-11' : '2026-11-09';
            return [{ result: 'changed' }];
          }
          if (action === 'jump' && weekDataByFrom[val]) {
            currentWeekFrom = val;
            return [{ result: true }];
          }
          if (action === 'next') {
            nextCalls.push(currentWeekFrom);
            if (currentWeekFrom === '2026-11-09') return [{ result: false }];
            currentWeekFrom = currentWeekFrom === '2027-01-11' ? '2027-01-18' : '2026-11-16';
            return [{ result: true }];
          }
          if (action === 'previous') throw new Error('Should not walk backwards across semesters!');
        }
        return [{ result: null }];
      }
    };

    // 1) Switching to semester 20262 with startIso=null reads landed 2027-01-11 + 2027-01-18 without walking to today
    const sem2Weeks = await collector.collectWeeks({
      count: 2,
      termId: '20262',
      startIso: null,
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      onPortalOptions: o => seenPortalOpts.push(o),
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(sem2Weeks.length, 2);
    assert.equal(sem2Weeks.every(w => w.complete === true), true);
    assert.equal(sem2Weeks[0].range.from, '2027-01-11');
    assert.equal(sem2Weeks[1].range.from, '2027-01-18');
    assert(seenPortalOpts.length >= 1 && seenPortalOpts[seenPortalOpts.length - 1].terms.length === 2);
    assert.equal(seenPortalOpts.at(-1).currentTermId, '20261');

    // The last week of semester 1 counts toward the requested total across the break.
    activeTerm = '20261';
    currentWeekFrom = '2026-11-09';
    const rollover = await collector.collectWeeks({
      count: 4, termId: '20261', startIso: '2026-11-09', createdTabIds: new Set(),
      onProgress() {}, onStatus() {}, showSurvey() {},
      onPortalOptions: opts => seenPortalOpts.push(opts)
    });
    assert.deepEqual(rollover.map(w => w.range.from), ['2026-11-09', '2026-11-16', '2027-01-11', '2027-01-18']);
    assert.deepEqual(nextCalls, [], 'Advertised weeks should use the dropdown before trying Next');
    assert.equal(seenPortalOpts.at(-1).terms.find(t => t.selected).value, '20261');

    // 2) Explicit startIso jumps directly to 2026-11-16 in term 20261
    activeTerm = '20261';
    currentWeekFrom = '2026-11-09';
    const jumpedWeeks = await collector.collectWeeks({
      count: 1,
      termId: '20261',
      startIso: '2026-11-18', // Wednesday -> Monday 2026-11-16
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(jumpedWeeks.length, 1);
    assert.equal(jumpedWeeks[0].range.from, '2026-11-16');
    await assert.rejects(collector.collectWeeks({
      count: 1, termId: 'missing', startIso: '2026-11-16', createdTabIds: new Set(),
      onProgress() {}, onStatus() {}, showSurvey() {}
    }), /Could not read the timetable/i);

    // 3) collectAllExamTabs switches to requested termId before reading exam tabs
    let examTerm = '136';
    let examControlChecks = 0;
    let examPortalOptions;
    const examTab = { id: 51, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
    mockChrome.tabs.create = async () => examTab;
    mockChrome.tabs.get = async () => examTab;
    mockChrome.scripting.executeScript = async ({ func, args = [] }) => {
      if (func === scrapers.scrapeExamSchedule) {
        return [{
          result: {
            termId: examTerm,
            termName: examTerm === '137' ? 'HK2/2026-2027' : 'HK1/2026-2027',
            kind: 'midterm',
            availableTabs: ['0'],
            exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', room: 'A707', group: 'Nhóm 1', start: '2027-03-10T08:00:00', duration: 60 }]
          }
        }];
      }
      if (func === scrapers.scrapePortalOptions) {
        return [{ result: { terms: [{ value: '136', label: 'HK1', selected: examTerm === '136' }, { value: '137', label: 'HK2', selected: examTerm === '137' }], weeks: [] } }];
      }
      if (func === scrapers.useExamTermControl) {
        if (examTerm === args[0]) return [{ result: 'active' }];
        examTerm = args[0];
        return [{ result: 'changed' }];
      }
      if (func === scrapers.useExamTabControl) return [{ result: ++examControlChecks > 1 ? 'active' : null }];
      return [{ result: null }];
    };
    const exams = await collector.collectAllExamTabs({
      termId: '137',
      onPortalOptions: opts => { examPortalOptions = opts; },
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(exams.length, 1);
    assert.equal(exams[0].termId, '137');
    assert.equal(examPortalOptions.currentTermId, '136');
    assert.equal(examControlChecks, 2);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('exam collection finds an ongoing final across academic years before the default term has tabs', async t => {
  const { collector, scrapers } = await modPromise;
  const tab = { id: 51, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  const terms = [
    { value: '170', label: 'HK2/2030-2031' },
    { value: '169', label: 'HK1/2030-2031' },
    { value: '168', label: 'HK dự thính 1/2030-2031' },
    { value: '167', label: 'HK hè/2029-2030' }
  ];
  let selected = '169';
  const switches = [];
  t.mock.method(Date, 'now', () => Date.parse('2030-08-19T08:30:00+07:00'));
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => tab);
  t.mock.method(mockChrome.tabs, 'get', async () => tab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) return [{ result: { terms } }];
    if (func === scrapers.scrapeExamSchedule) {
      const summer = selected === '167';
      return [{ result: {
        termId: selected, termName: terms.find(term => term.value === selected)?.label,
        availableTabs: summer ? ['1'] : [], kind: 'final', complete: summer,
        exams: summer ? [{ name: 'Summer final', code: '502044', start: '2030-08-19T08:00:00', duration: 60 }] : []
      } }];
    }
    if (func === scrapers.useExamTermControl) {
      selected = args[0];
      switches.push(selected);
      return [{ result: 'changed' }];
    }
    return [{ result: 'active' }];
  });
  let options;
  const exams = await collector.collectAllExamTabs({
    createdTabIds: new Set(), onProgress() {}, onStatus() {}, showSurvey() {},
    onPortalOptions: value => { options = value; }
  });
  assert.deepEqual(switches, ['167']);
  assert.equal(exams[0].exams[0].name, 'Summer final');
  assert.equal(options.currentTermId, '167');
  assert.equal(options.terms.find(term => term.selected).value, '167');
});

test('collection follows future academic years and skips a summer term without a timetable', async t => {
  const { collector, scrapers, shared } = await modPromise;
  const tab = { id: 51, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
  const terms = [
    { value: 'spring', label: 'Học kỳ 2/2029-2030', dates: ['2029-12-17'] },
    { value: 'audit', label: 'HK dự thính 1/2029-2030', dates: ['2029-08-20'] },
    { value: 'autumn', label: 'HK1/29–30', dates: ['2029-08-27'] },
    { value: 'summer', label: 'HK hè/2028-2029', dates: ['2029-06-25'] },
    { value: 'current', label: 'HK2/2028-2029', dates: ['2029-05-21', '2029-05-28'] }
  ];
  let selected;
  let from;
  let summerPublished;
  let lastWeekEmpty;
  let elapsed = 0;
  const switches = [];
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + elapsed);
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => tab);
  t.mock.method(mockChrome.tabs, 'get', async () => tab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{ result: {
        terms: terms.map(({ value, label }) => ({ value, label, selected: value === selected.value })),
        weeks: (selected.value === 'summer' && !summerPublished ? [] : selected.dates)
          .map(fromIso => ({ value: fromIso, fromIso }))
      } }];
    }
    if (func === scrapers.scrapeWeeklyCalendar) {
      if (selected.value === 'summer' && !summerPublished) {
        elapsed += 26000;
        return [{ result: null }];
      }
      return [{ result: {
        from,
        last: shared.offsetCalendarDate(from, 6),
        classes: lastWeekEmpty && from === '2029-05-28' ? [] : [{
          name: selected.label, code: '502044', exactDate: from, dayOfWeek: 1, periodStart: 1, periodEnd: 2
        }]
      } }];
    }
    if (args[0] === 'selectTerm') {
      selected = terms.find(term => term.value === args[1]);
      switches.push(selected.value);
      from = selected.dates[0];
      return [{ result: 'changed' }];
    }
    if (args[0] === 'selectWeekValue') {
      from = args[1];
      return [{ result: 'changed' }];
    }
    return [{ result: false }];
  });
  for (const [published, empty, expected] of [
    [true, false, ['2029-05-21', '2029-05-28', '2029-06-25', '2029-08-27', '2029-12-17']],
    [false, false, ['2029-05-21', '2029-05-28', '2029-08-27', '2029-12-17']],
    [false, true, ['2029-05-21', '2029-08-27', '2029-12-17']]
  ]) {
    selected = terms.at(-1);
    from = selected.dates[0];
    summerPublished = published;
    lastWeekEmpty = empty;
    switches.length = 0;
    const weeks = await collector.collectWeeks({
      count: expected.length, startIso: from, createdTabIds: new Set(),
      onProgress() {}, onStatus() {}, showSurvey() {}
    });
    assert.deepEqual(weeks.map(week => week.range.from), expected);
    assert.deepEqual(switches, ['summer', 'autumn', 'spring']);
  }
});

test('v7 Task 6: silent auto-recheck aborts quietly on locked vault/CAPTCHA without activating tabs or tripping fuse, and alerts on changes', async () => {
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const { collector, scrapers, vault, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevNotif = mockChrome.notifications;

  const localStore = {};
  const createdNotifs = [];
  const activatedTabs = [];
  const removedTabs = [];
  try {
    mockChrome.storage.local.get = async keys => {
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, localStore[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(localStore, obj); };
    mockChrome.storage.local.remove = async keys => { for (const k of [keys].flat()) delete localStore[k]; };
    mockChrome.storage.session.get = async () => ({});
    mockChrome.notifications = {
      create: async (id, opts) => { createdNotifs.push({ id, opts }); return id; }
    };

    // 1) Locked PIN vault in silent mode -> SILENT_VAULT_LOCKED, no tab activation, failed stays false
    localStore.settings = { autoPortalLogin: true, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 2 };
    localStore[vault.VAULT_STORAGE_KEY] = { v: 1, mode: 'pin', iv: 'AA==', ct: 'AA==', salt: 'AA==', iterations: 310000, studentIdMask: '522•••23', updatedAt: Date.now(), failed: false };
    shared.applyRawSettings(localStore.settings);
    const probeTab = { id: 81, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async opts => { assert.equal(opts.active, false); return probeTab; },
      get: async () => probeTab,
      update: async (id, opts) => { if (opts?.active) activatedTabs.push(id); return probeTab; },
      remove: async id => { removedTabs.push(id); }
    };
    mockChrome.scripting = { executeScript: async () => [{ result: null }] };

    const created1 = new Set();
    await assert.rejects(
      () => collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: scrapers.scrapeWeeklyCalendar,
        probeArgs: [true],
        onStatus: () => {},
        showSurvey: () => {},
        signal: new AbortController().signal,
        createdTabIds: created1,
        silent: true
      }),
      err => err && err.code === 'SILENT_VAULT_LOCKED'
    );
    assert.deepEqual(activatedTabs, []);
    assert.equal(localStore[vault.VAULT_STORAGE_KEY].failed, false);
    assert(created1.has(81), 'Caller must clean up the retained probe');

    // 2) CAPTCHA encountered during silent auto-login -> SILENT_INTERACTION_REQUIRED, no activation, failed stays false
    const surveyTab = { id: 82, url: 'https://teaching-quality-survey.tdtu.edu.vn/choosesurvey.aspx', status: 'complete' };
    localStore.settings = { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 2 };
    shared.applyRawSettings(localStore.settings);
    mockChrome.tabs.create = async opts => { assert.equal(opts.active, false); return surveyTab; };
    mockChrome.tabs.get = async () => surveyTab;
    mockChrome.tabs.query = async () => [surveyTab];
    await assert.rejects(
      () => collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: scrapers.scrapeWeeklyCalendar,
        probeArgs: [true],
        onStatus: () => {},
        showSurvey: () => {},
        signal: new AbortController().signal,
        createdTabIds: new Set(),
        silent: true
      }),
      err => err && err.code === 'SILENT_INTERACTION_REQUIRED'
    );
    assert.deepEqual(activatedTabs, []);
    assert.equal(localStore[vault.VAULT_STORAGE_KEY].failed, false);

    // 3) runSilentRecheck detects room change (F307 -> C201), updates cache + scheduleAlert + badge + notification + cleans up tabs
    const todayMon = shared.offsetCalendarDate(shared.vietnamDate(), 0);
    const mondayIso = (await import('../../lib/dates.mjs')).mondayOfIso(todayMon);
    const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
    localStore.settings = { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 1 };
    localStore.cachedSchedule = {
      updatedAt: Date.now() - 3600000,
      classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      exams: []
    };
    const schedTab = { id: 83, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async opts => { assert.equal(opts.active, false); return schedTab; },
      get: async () => schedTab,
      update: async (id, opts) => { if (opts?.active) activatedTabs.push(id); return schedTab; },
      remove: async id => { removedTabs.push(id); }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{
            result: {
              from: mondayIso,
              last: sundayIso,
              classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'C201', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }]
            }
          }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{ result: { terms: [{ value: '136', label: 'HK1/2026-2027', selected: true }] } }];
        }
        return [{ result: null }];
      }
    };
    setBadgeText('');
    const recheckRes = await bgRecheck.runSilentRecheck({ force: true, isBusy: () => false });
    assert.equal(recheckRes.status, 'ok');
    assert.equal(recheckRes.changesCount, 1);
    assert.equal(localStore.scheduleAlert?.kind, 'changes');
    assert.equal(localStore.scheduleAlert?.total, 1);
    assert.equal(getBadgeText(), '!');
    assert.equal(createdNotifs.length, 1);
    assert.deepEqual(activatedTabs, []);
    assert(removedTabs.includes(83));

    // 4) Cooldown and busy guards skip cleanly when force=false
    const busyRes = await bgRecheck.runSilentRecheck({ force: false, isBusy: () => true });
    assert.equal(busyRes.status, 'skipped');
    assert.equal(busyRes.reason, 'busy');
    const coolRes = await bgRecheck.runSilentRecheck({ force: false, isBusy: () => false });
    assert.equal(coolRes.status, 'skipped');
    assert.equal(coolRes.reason, 'cooldown');

    // 5) recheck:now rejects non-options sender
    let rejectedRes;
    const msgRet = getListeners().messageListener(
      { type: 'recheck:now' },
      { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
      r => { rejectedRes = r; }
    );
    assert.equal(msgRet, false);
    assert.equal(rejectedRes, undefined);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.notifications = prevNotif;
  }
});

test('v7 Final Fix C1: collectWeeks & collectAllExamTabs wait for ASP.NET postback commit instead of reading pre-postback DOM', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let postbackPolls = 0;
    let reloaded = false;
    const scheduleTab = { id: 90, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => scheduleTab,
      get: async () => scheduleTab,
      update: async () => scheduleTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          if (postbackPolls && !reloaded) return [{ result: null }];
          if (!reloaded) {
            return [{ result: { from: '2026-11-09', last: '2026-11-15', classes: [{ name: 'OLD_SEM', code: '100001', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2026-11-09' }] } }];
          }
          return [{ result: { from: '2027-01-11', last: '2027-01-17', classes: [{ name: 'NEW_SEM', code: '200002', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2027-01-11' }] } }];
        }
        if (func === scrapers.scrapePortalOptions) {
          if (postbackPolls > 0 && !reloaded) {
            postbackPolls++;
            if (postbackPolls >= 3) reloaded = true;
          }
          return [{
            result: {
              pendingTerm: reloaded ? '' : (postbackPolls > 0 ? '20262' : ''),
              terms: [
                { value: '20261', label: 'HK1', selected: !postbackPolls },
                { value: '20262', label: 'HK2', selected: postbackPolls > 0 }
              ],
              weeks: reloaded
                ? [{ value: '1', label: 'W1', fromIso: '2027-01-11', selected: true }]
                : [{ value: '1', label: 'W1', fromIso: '2026-11-09', selected: true }]
            }
          }];
        }
        if (func === scrapers.useTimetableControl && args[0] === 'selectTerm') {
          postbackPolls = 1; // Simulates select.value mutated synchronously BEFORE postback reload completes
          return [{ result: 'changed' }];
        }
        return [{ result: null }];
      }
    };

    const weeks = await collector.collectWeeks({
      count: 1,
      termId: '20262',
      startIso: null,
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(weeks[0].range.from, '2027-01-11');
    assert.equal(weeks[0].classes[0].name, 'NEW_SEM');
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('v7 Final Fix I4 & I5: silent mode isolates existing login tab, tracks spawned child tab, and runSilentRecheck mutex blocks concurrent calls', async () => {
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const { collector, scrapers, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;

  try {
    // I4a: Silent mode ignores existing user login tab and tracks newly spawned child candidate tab in createdTabIds
    const userLoginTab = { id: 101, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const childSchedTab = { id: 103, openerTabId: 102, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    const createdTabIds = new Set();
    let createdBgTab = false;
    shared.applyRawSettings({ autoPortalLogin: false });
    mockChrome.tabs = {
      query: async () => [userLoginTab, childSchedTab],
      create: async opts => {
        createdBgTab = true;
        assert.equal(opts.active, false);
        return childSchedTab;
      },
      get: async () => childSchedTab,
      update: async () => { throw new Error('Should never activate tab in silent mode'); },
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{ result: { from: '2026-11-09', last: '2026-11-15', classes: [] } }];
        }
        return [{ result: null }];
      }
    };
    const landed = await collector.openTargetTab({
      targetPath: '/tkb2.aspx',
      targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar,
      probeArgs: [true],
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds,
      silent: true
    });
    assert.equal(createdBgTab, true);
    assert.equal(landed.id, 103);
    assert(createdTabIds.has(103), 'Returned background tab must be tracked in createdTabIds');

    // I5: Two concurrent runSilentRecheck({ force: true }) calls — second must immediately skip as busy (no TOCTOU race)
    const store = { settings: { autoRecheckHours: 6, weeksToCollect: 1, autoPortalLogin: false } };
    mockChrome.storage.local.get = async keys => {
      await new Promise(r => setTimeout(r, 20));
      return Object.fromEntries([keys].flat().map(k => [k, store[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(store, obj); };
    const mondayIso = (await import('../../lib/dates.mjs')).mondayOfIso(shared.vietnamDate());
    const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
    mockChrome.scripting.executeScript = async ({ func }) => {
      if (func === scrapers.scrapeWeeklyCalendar) {
        return [{ result: { from: mondayIso, last: sundayIso, classes: [] } }];
      }
      return [{ result: null }];
    };
    const [r1, r2] = await Promise.all([
      bgRecheck.runSilentRecheck({ force: true, isBusy: () => false }),
      bgRecheck.runSilentRecheck({ force: true, isBusy: () => false })
    ]);
    assert.equal(r1.status, 'ok');
    assert.deepEqual(r2, { status: 'skipped', reason: 'busy' });
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
  }
});

test('v8 Task 1: runSilentRecheck clears stale changes alert on 0 changes and bindNotificationClickHandler clears ! badge with onClearAlert=null', async () => {
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const { scrapers, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevWindows = mockChrome.windows;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevNotif = mockChrome.notifications;

  const mondayIso = (await import('../../lib/dates.mjs')).mondayOfIso(shared.vietnamDate());
  const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
  const localStore = {
    settings: { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: false, weeksToCollect: 1 },
    cachedSchedule: {
      updatedAt: Date.now() - 3600_000,
      classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      exams: []
    },
    scheduleAlert: { kind: 'changes', total: 2, summary: '2 room changes', ts: Date.now() - 60_000 }
  };
  const focusedWindows = [];
  let notifClickListener = null;

  try {
    mockChrome.storage.local.get = async keys => {
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, localStore[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(localStore, obj); };
    mockChrome.storage.local.remove = async keys => { for (const k of [keys].flat()) delete localStore[k]; };
    const schedTab = { id: 95, windowId: 7, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async q => (q?.url?.includes('collection.html') ? [{ id: 96, windowId: 42 }] : []),
      create: async () => schedTab,
      get: async () => schedTab,
      update: async () => ({ id: 96, windowId: 42 }),
      remove: async () => {}
    };
    mockChrome.windows = {
      update: async (id, opts) => { focusedWindows.push({ id, opts }); }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{
            result: {
              from: mondayIso,
              last: sundayIso,
              classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }]
            }
          }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{ result: { terms: [{ value: '136', label: 'HK1/2026-2027', selected: true }] } }];
        }
        return [{ result: null }];
      }
    };

    // 1) Clean run (0 changes) clears prior scheduleAlert (kind: 'changes') and '!' badge
    setBadgeText('!');
    const res = await bgRecheck.runSilentRecheck({ force: true, isBusy: () => false });
    assert.equal(res.status, 'ok');
    assert.equal(res.changesCount, 0);
    assert.equal(localStore.scheduleAlert, undefined);
    assert.equal(getBadgeText(), '');

    // 2) bindNotificationClickHandler(null) clears '!' badge, removes alert, and focuses window
    localStore.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() };
    setBadgeText('!');
    mockChrome.notifications = {
      clear: async () => true,
      onClicked: { addListener(fn) { notifClickListener = fn; } }
    };
    const bound = bgRecheck.bindNotificationClickHandler(null);
    assert.equal(bound, true);
    assert.equal(typeof notifClickListener, 'function');
    await notifClickListener(bgRecheck.AUTO_RECHECK_NOTIF_ID);
    assert.equal(localStore.scheduleAlert, undefined);
    assert.equal(getBadgeText(), '');
    assert.deepEqual(focusedWindows, [{ id: 42, opts: { focused: true } }]);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.windows = prevWindows;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.notifications = prevNotif;
  }
});

test('v8 Task 1: collectAllExamTabs resolves cleanly on AJAX/UpdatePanel update even if pendingTerm remains set', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let examTerm = '136';
    let pollsAfterSwitch = 0;
    const examTab = { id: 97, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => examTab,
      get: async () => examTab,
      update: async () => examTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeExamSchedule) {
          if (examTerm === '137') pollsAfterSwitch++;
          const ajaxUpdated = pollsAfterSwitch >= 2;
          return [{
            result: {
              termId: examTerm,
              termName: ajaxUpdated ? 'HK2/2026-2027' : 'HK1/2026-2027',
              pendingTerm: examTerm === '137' ? '137' : '',
              kind: 'midterm',
              availableTabs: ['0'],
              exams: ajaxUpdated
                ? [{ name: 'Operating Systems', engName: 'OS', code: '503044', room: 'C202', group: 'Nhóm 2', start: '2027-03-15T08:00:00', duration: 60 }]
                : [{ name: 'Algorithms', engName: 'Algo', code: '502044', room: 'A707', group: 'Nhóm 1', start: '2026-11-10T08:00:00', duration: 60 }]
            }
          }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{ result: { terms: [{ value: '136', label: 'HK1', selected: false }, { value: '137', label: 'HK2', selected: true }], weeks: [] } }];
        }
        if (func === scrapers.useExamTermControl) {
          examTerm = args[0];
          return [{ result: 'changed' }];
        }
        if (func === scrapers.useExamTabControl) return [{ result: 'active' }];
        return [{ result: null }];
      }
    };

    const ac = new AbortController();
    const guard = setTimeout(() => ac.abort(), 3000);
    try {
      const exams = await collector.collectAllExamTabs({
        termId: '137',
        onProgress: () => {},
        onStatus: () => {},
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
      assert.equal(exams.length, 1);
      assert.equal(exams[0].termId, '137');
      assert.equal(exams[0].exams[0].code, '503044');
    } finally {
      clearTimeout(guard);
    }
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('a fallback redirected to sign-in retains the timetable navigation deadline', async t => {
  const { collector, shared } = await modPromise;
  shared.applyRawSettings({ autoPortalLogin: false, language: 'en' });
  const portalUrl = 'https://stdportal.tdtu.edu.vn/';
  const timetable = 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx';
  const probe = { id: 1, url: 'about:blank', status: 'complete' };
  const portal = { id: 2, url: portalUrl, status: 'complete' };
  const fallback = { id: 3, url: portalUrl + 'Login/Index', status: 'complete' };
  const realNow = Date.now;
  let elapsed = 0;
  let opened = false;
  let retried = false;
  t.mock.method(Date, 'now', () => realNow() + elapsed);
  t.mock.method(mockChrome.tabs, 'query', async () => [
    ...(opened ? [portal] : []), ...(retried ? [fallback] : [])
  ]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => {
    if (url === timetable) {
      if (!opened) return probe;
      retried = true;
      return fallback;
    }
    opened = true;
    return portal;
  });
  t.mock.method(mockChrome.tabs, 'get', async id => [probe, portal, fallback].find(tab => tab.id === id));
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ target, func, args }) => {
    if (func.name === 'scrapeWeeklyCalendar') {
      elapsed = 31000;
      return [{ result: [] }];
    }
    if (args[0] === 'signIn') return [{ result: target.tabId === fallback.id }];
    if (args[0] !== 'portal') return [{ result: false }];
    portal.url = timetable;
    elapsed = 6000;
    return [{ result: true }];
  });
  await assert.rejects(collector.openTargetTab({
    targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
    probeFn: function scrapeWeeklyCalendar() {}, probeArgs: [true],
    signal: AbortSignal.timeout(2000), onStatus() {}, showSurvey() {}, createdTabIds: new Set()
  }), /Could not read the timetable/);
  assert.equal(retried, true);
});

test('collector rejects an unreadable listed exam tab', async t => {
  const { collector, scrapers } = await modPromise;
  const tab = { id: 1, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  const start = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => start + elapsed);
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => tab);
  t.mock.method(mockChrome.tabs, 'get', async () => tab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args }) => {
    if (func === scrapers.scrapeExamSchedule) return [{ result: { termId: '136', kind: 'midterm', availableTabs: ['0', '1'], exams: [] } }];
    if (func === scrapers.useExamTabControl && args[0] === '0') return [{ result: 'active' }];
    if (func === scrapers.useExamTabControl) elapsed += 6000;
    return [{ result: null }];
  });
  await assert.rejects(collector.collectAllExamTabs({
    onStatus() {}, onProgress() {}, showSurvey() {}, createdTabIds: new Set()
  }), /complete exam schedule/i);
});

test('collector times out when the initial portal document never finishes loading', async t => {
  const { collector, shared } = await modPromise;
  shared.applyRawSettings({ autoPortalLogin: false, language: 'en' });
  const portal = { id: 10, url: 'https://stdportal.tdtu.edu.vn/', status: 'loading' };
  const realNow = Date.now;
  t.mock.method(mockChrome.tabs, 'query', async () => [portal]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => url.includes('/tkb2.aspx') ? null : portal);
  t.mock.method(mockChrome.tabs, 'get', async () => {
    t.mock.method(Date, 'now', () => realNow() + 31000);
    return portal;
  });
  const signal = AbortSignal.timeout(1500);
  await assert.rejects(collector.openTargetTab({
    targetPath: '/tkb2.aspx', targetPageKind: 'schedule', signal,
    onStatus() {}, showSurvey() {}, createdTabIds: new Set()
  }), /Student Portal did not finish loading/i);
});

test('v8 Task 1: collector retries null probe inspectTab during deadline and bounds isPortalRootUrl post-login stall', async () => {
  const { collector, scrapers, vault, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevSessionSet = mockChrome.storage.session.set;
  const prevSessionRemove = mockChrome.storage.session.remove;

  const localData = {};
  const sessionData = {};
  const keyMap = new Map();

  try {
    mockChrome.storage.local = {
      get: async key => ({ [key]: localData[key] }),
      set: async obj => Object.assign(localData, obj),
      remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
    };
    mockChrome.storage.session = {
      get: async key => ({ [key]: sessionData[key] }),
      set: async obj => Object.assign(sessionData, obj),
      remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
    };
    vault.setVaultKeyStoreForTests({
      get: async id => keyMap.get(id) ?? null,
      set: async (id, val) => { keyMap.set(id, val); },
      del: async id => { keyMap.delete(id); }
    });

    // 1) Probe tab returns inspectTab === null on first poll, then valid schedule on second poll
    let probeInspects = 0;
    const probeTab = { id: 201, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    let removedProbe = false;
    mockChrome.tabs = {
      query: async () => [],
      create: async () => probeTab,
      get: async () => probeTab,
      update: async () => probeTab,
      remove: async () => { removedProbe = true; }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          probeInspects++;
          return [{ result: probeInspects >= 2 ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };
    shared.applyRawSettings({ autoPortalLogin: false });
    const landed = await collector.openTargetTab({
      targetPath: '/tkb2.aspx',
      targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar,
      probeArgs: [true],
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set(),
      silent: true
    });
    assert.equal(landed.id, 201);
    assert.equal(probeInspects, 2);
    assert.equal(removedProbe, false);

    // 2) Post-login stall on isPortalRootUrl('/') is bounded by autoLoginSilentTimeoutMs
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });
    const portalTab = { id: 202, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => portalTab,
      get: async () => portalTab,
      update: async () => portalTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.useTimetableControl && args[0] === 'signIn') {
          return [{ result: true }];
        }
        if (func === scrapers.fillAndSubmitPortalLogin) {
          portalTab.url = 'https://stdportal.tdtu.edu.vn/';
          return [{ result: { status: 'submitted' } }];
        }
        return [{ result: null }];
      }
    };
    const ac = new AbortController();
    const guard = setTimeout(() => ac.abort(), 1500);
    try {
      await assert.rejects(
        () => collector.openTargetTab({
          targetPath: '/tkb2.aspx',
          targetPageKind: 'schedule',
          probeFn: scrapers.scrapeWeeklyCalendar,
          probeArgs: [true],
          onStatus: () => {},
          showSurvey: () => {},
          signal: ac.signal,
          createdTabIds: new Set(),
          autoLoginSilentTimeoutMs: 40,
          silent: true
        }),
        err => err && err.code === 'SILENT_AUTH_REQUIRED'
      );
    } finally {
      clearTimeout(guard);
    }
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.storage.session.set = prevSessionSet;
    mockChrome.storage.session.remove = prevSessionRemove;
  }
});

test('a slow exam page releases the single login attempt without pausing the vault', async t => {
  const { collector, scrapers, shared, vault } = await modPromise;
  const store = {};
  const keys = new Map();
  vault.setVaultKeyStoreForTests({
    get: async key => keys.get(key), set: async (key, value) => keys.set(key, value),
    del: async key => keys.delete(key)
  });
  t.after(() => {
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  });
  t.mock.method(mockChrome.storage.local, 'get', async key => ({ [key]: store[key] }));
  t.mock.method(mockChrome.storage.local, 'set', async data => Object.assign(store, data));
  await vault.savePortalCredentials({ studentId: '52200123', password: 'fixture-password' });
  shared.applyRawSettings({ autoPortalLogin: true });

  const portal = { id: 951, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
  const exam = { id: 952, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'loading' };
  let examOpened = false;
  let elapsed = 0;
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + elapsed);
  t.mock.method(mockChrome.tabs, 'query', async () => examOpened ? [portal, exam] : [portal]);
  t.mock.method(mockChrome.tabs, 'get', async id => id === portal.id ? portal : exam);
  t.mock.method(mockChrome.tabs, 'create', async () => {
    examOpened = true;
    elapsed += 11000;
    return exam;
  });
  const submitting = Promise.withResolvers();
  const finishSubmit = Promise.withResolvers();
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args }) => {
    if (func === scrapers.fillAndSubmitPortalLogin) {
      submitting.resolve();
      await finishSubmit.promise;
      portal.url = 'https://stdportal.tdtu.edu.vn/';
      return [{ result: { status: 'submitted' } }];
    }
    if (func === scrapers.useTimetableControl) {
      if (examOpened) exam.status = 'complete';
      return [{ result: args[0] === 'signIn' && portal.url.includes('/Login/') }];
    }
    return [{ result: { termId: '136' } }];
  });
  const running = collector.openTargetTab({
    targetPath: '/xemlichthi.aspx', targetPageKind: 'exam', probeFn: scrapers.scrapeExamSchedule,
    probeArgs: [], onStatus() {}, showSurvey() {}, createdTabIds: new Set(), signal: AbortSignal.timeout(4500)
  });
  await submitting.promise;
  try {
    assert.equal(await vault.reservePortalLogin(), null);
  } finally {
    finishSubmit.resolve();
  }
  assert.equal((await running).id, exam.id);
  assert.equal((await vault.getPortalVaultStatus()).failed, false);
  const release = await vault.reservePortalLogin();
  assert.equal(typeof release, 'function');
  release();
});

test('collectWeeks marks termId weeks complete and tolerates empty adjacent term in cboHocKy', async t => {
  const { collector, scrapers } = await modPromise;
  const tab = { id: 601, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
  let activeTerm = '20261';
  let currentFrom = '2026-11-09';
  const terms = [
    { value: '20261', label: 'HK1/2026-2027' },
    { value: '20262', label: 'HK2/2026-2027' }
  ];
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => tab);
  t.mock.method(mockChrome.tabs, 'get', async () => tab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{
        result: {
          terms: terms.map(tm => ({ ...tm, selected: tm.value === activeTerm })),
          // Adjacent HK2 exists in cboHocKy but has 0 listed weeks yet
          weeks: activeTerm === '20261'
            ? [{ value: '1', label: 'W1', fromIso: '2026-11-09', selected: true }]
            : []
        }
      }];
    }
    if (func === scrapers.scrapeWeeklyCalendar) {
      return [{
        result: {
          from: currentFrom,
          last: activeTerm === '20261' ? '2026-11-15' : '2026-11-15',
          classes: activeTerm === '20261'
            ? [{ name: 'PPLT', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }]
            : []
        }
      }];
    }
    if (func === scrapers.useTimetableControl && args[0] === 'selectTerm') {
      activeTerm = args[1];
      return [{ result: 'changed' }];
    }
    return [{ result: false }];
  });

  // 1) Explicit termId with multi-term dropdown sets complete: true
  const withTermId = await collector.collectWeeks({
    count: 1, termId: '20261', startIso: '2026-11-09',
    onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
  });
  assert.equal(withTermId.length, 1);
  assert.equal(withTermId[0].complete, true);

  // 2) termId = null when adjacent term HK2 has 0 listed weeks still keeps complete: true
  activeTerm = '20261';
  const withEmptyNeighbor = await collector.collectWeeks({
    count: 1, termId: null, startIso: '2026-11-09',
    onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
  });
  assert.equal(withEmptyNeighbor.length, 1);
  assert.equal(withEmptyNeighbor[0].complete, true);
});

test('openTargetTab resets portalLoadDeadline on signIn=false, falls back on root password form, and extends silent slow probe', async t => {
  const { collector, scrapers, shared, vault } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  t.mock.method(mockChrome.storage.local, 'get', async key => ({ [key]: localData[key] }));
  t.mock.method(mockChrome.storage.local, 'set', async obj => Object.assign(localData, obj));
  t.mock.method(mockChrome.storage.local, 'remove', async keys => { for (const k of [keys].flat()) delete localData[k]; });
  t.mock.method(mockChrome.storage.session, 'get', async key => ({ [key]: sessionData[key] }));
  t.mock.method(mockChrome.storage.session, 'set', async obj => Object.assign(sessionData, obj));
  t.mock.method(mockChrome.storage.session, 'remove', async keys => { for (const k of [keys].flat()) delete sessionData[k]; });
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  // 1) Slow portal (18s) then signIn=false then slow schedule (16s -> 34s total) must NOT trigger portalLoadFailed
  const realNow = Date.now;
  let elapsed = 0;
  t.mock.method(Date, 'now', () => realNow() + elapsed);
  shared.applyRawSettings({ autoPortalLogin: false, language: 'en' });
  const portalTab = { id: 701, url: 'https://stdportal.tdtu.edu.vn/', status: 'loading' };
  const schedTab = { id: 702, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'loading', openerTabId: 701 };
  let portalPolls = 0;
  let clickedPortal = false;
  t.mock.method(mockChrome.tabs, 'query', async () => clickedPortal ? [portalTab, schedTab] : [portalTab]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => (url.includes('/tkb2.aspx') ? (clickedPortal ? schedTab : null) : portalTab));
  t.mock.method(mockChrome.tabs, 'get', async id => (id === portalTab.id ? portalTab : schedTab));
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.useTimetableControl) {
      if (args[0] === 'signIn') return [{ result: false }];
      if (args[0] === 'portal') {
        clickedPortal = true;
        elapsed += 16000; // 18s + 16s = 34s total (>30s portalLoadDeadline if not reset!)
        schedTab.status = 'complete';
        return [{ result: true }];
      }
      return [{ result: false }];
    }
    if (func === scrapers.scrapeWeeklyCalendar) {
      return [{ result: clickedPortal ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
    }
    return [{ result: null }];
  });

  const slowNav = await (async () => {
    const origGet = mockChrome.tabs.get;
    mockChrome.tabs.get = async id => {
      if (id === portalTab.id && ++portalPolls === 2) {
        elapsed += 18000;
        portalTab.status = 'complete';
      }
      return origGet(id);
    };
    return collector.openTargetTab({
      targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar, probeArgs: [true],
      onStatus() {}, showSurvey() {}, createdTabIds: new Set(), signal: AbortSignal.timeout(2000)
    });
  })();
  assert.equal(slowNav.id, schedTab.id);

  // 2) atRoot + unlocked vault + signIn=true + missing signInLink -> SILENT_AUTH_REQUIRED (silent) / requirePortal (interactive)
  elapsed = 0;
  await vault.savePortalCredentials({ studentId: '52200123', password: 'pw', pin: '' });
  shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });
  const rootTab = { id: 703, url: 'https://stdportal.tdtu.edu.vn/', status: 'complete' };
  t.mock.method(mockChrome.tabs, 'query', async () => [rootTab]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => (url.includes('/tkb2.aspx') ? null : rootTab));
  t.mock.method(mockChrome.tabs, 'get', async () => rootTab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.useTimetableControl && args[0] === 'signIn') return [{ result: true }];
    if (func === scrapers.useTimetableControl && args[0] === 'signInLink') return [{ result: false }];
    return [{ result: null }];
  });
  await assert.rejects(
    () => collector.openTargetTab({
      targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar, probeArgs: [true],
      onStatus() {}, showSurvey() {}, createdTabIds: new Set(), silent: true
    }),
    err => err && err.code === 'SILENT_AUTH_REQUIRED'
  );

  const handoffs = [];
  const ac = new AbortController();
  await assert.rejects(
    () => collector.openTargetTab({
      targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar, probeArgs: [true],
      onStatus() {},
      showSurvey: (id, kind) => { handoffs.push([id, kind]); ac.abort(); },
      createdTabIds: new Set(), signal: ac.signal
    }),
    err => err && err.name === 'AbortError'
  );
  assert.deepEqual(handoffs, [[703, 'portal']]);

  // 2b) atRoot + unlocked vault + signIn=true + signInLink returns true once without navigating -> SILENT_AUTH_REQUIRED
  let linkClicks = 0;
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.useTimetableControl && args[0] === 'signIn') return [{ result: true }];
    if (func === scrapers.useTimetableControl && args[0] === 'signInLink') {
      linkClicks++;
      return [{ result: true }];
    }
    return [{ result: null }];
  });
  await assert.rejects(
    () => collector.openTargetTab({
      targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar, probeArgs: [true],
      onStatus() {}, showSurvey() {}, createdTabIds: new Set(), silent: true
    }),
    err => err && err.code === 'SILENT_AUTH_REQUIRED'
  );
  assert.equal(linkClicks, 1);

  // 3) Silent slow probe (7s while already on tkb2.aspx with status: 'loading') extends past 5s up to 15s
  elapsed = 0;
  shared.applyRawSettings({ autoPortalLogin: false, language: 'en' });
  const slowProbe = { id: 704, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'loading' };
  let slowProbePolls = 0;
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => slowProbe);
  t.mock.method(mockChrome.tabs, 'get', async () => {
    slowProbePolls++;
    if (slowProbePolls === 2) elapsed += 7000; // >5s, <15s
    if (slowProbePolls === 3) slowProbe.status = 'complete';
    return slowProbe;
  });
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func }) => {
    if (func === scrapers.scrapeWeeklyCalendar) {
      return [{ result: { from: '2026-11-09', last: '2026-11-15', classes: [] } }];
    }
    return [{ result: null }];
  });
  const probed = await collector.openTargetTab({
    targetPath: '/tkb2.aspx', targetPageKind: 'schedule',
    probeFn: scrapers.scrapeWeeklyCalendar, probeArgs: [true],
    onStatus() {}, showSurvey() {}, createdTabIds: new Set(), silent: true
  });
  assert.equal(probed.id, 704);
});

test('waitForCollection aborts immediately when tab closes and readTerm caps empty availableTabs wait to 2.5s', async t => {
  const { collector, scrapers } = await modPromise;

  // 1) Closed tab throws collection.portalClosed immediately instead of waiting 25s
  const removedListeners = new Set();
  const schedTab = { id: 801, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
  let opted = false;
  let waitingStarted = false;
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => schedTab);
  t.mock.method(mockChrome.tabs, 'get', async () => schedTab);
  mockChrome.tabs.onRemoved = {
    addListener: fn => removedListeners.add(fn),
    removeListener: fn => removedListeners.delete(fn)
  };
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func }) => {
    if (func === scrapers.scrapePortalOptions && !opted) {
      opted = true;
      return [{ result: { terms: [{ value: '20261', label: 'HK1', selected: true }], weeks: [] } }];
    }
    if (func === scrapers.scrapePortalOptions) {
      return [{ result: { terms: [], weeks: [] } }];
    }
    if (func === scrapers.scrapeWeeklyCalendar && opted && !waitingStarted) {
      waitingStarted = true;
      setTimeout(() => { for (const fn of removedListeners) fn(801); }, 15);
      return [{ result: null }];
    }
    return [{ result: null }];
  });
  await assert.rejects(
    () => collector.collectWeeks({
      count: 1, startIso: '2026-11-09',
      onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
    }),
    /Student Portal tab was closed/i
  );

  // 2) Empty neighbor exam term (availableTabs: []) fails after ~2,500ms instead of spinning 25,000ms
  const realNow = Date.now;
  let elapsed = 0;
  let emptyPolls = 0;
  t.mock.method(Date, 'now', () => realNow() + elapsed);
  const examTab = { id: 802, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  t.mock.method(mockChrome.tabs, 'create', async () => examTab);
  t.mock.method(mockChrome.tabs, 'get', async () => examTab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{ result: { terms: [{ value: '136', label: 'HK1/2026-2027', selected: true }], weeks: [] } }];
    }
    if (func === scrapers.scrapeExamSchedule) {
      emptyPolls++;
      if (emptyPolls >= 2) elapsed += 1500;
      return [{ result: { termId: '136', termName: 'HK1/2026-2027', pendingTerm: '', kind: 'final', availableTabs: [], exams: [] } }];
    }
    return [{ result: null }];
  });
  await assert.rejects(
    () => collector.collectAllExamTabs({
      termId: '136', onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
    }),
    /complete exam schedule/i
  );
  assert(elapsed < 10000, `Expected <10s grace cap, got ${elapsed}ms`);
});

test('mid-collection portal tab close propagates PORTAL_CLOSED in collectWeeks and collectAllExamTabs', async t => {
  const { collector, scrapers } = await modPromise;
  const removedListeners = new Set();
  mockChrome.tabs.onRemoved = {
    addListener: fn => removedListeners.add(fn),
    removeListener: fn => removedListeners.delete(fn)
  };
  t.after(() => {
    mockChrome.tabs.onRemoved = { addListener() {}, removeListener() {} };
  });

  // 1) Mid-week close inside waitForWeek (during collectWeeks week 2 move) must throw PORTAL_CLOSED instead of returning partial 1-week result
  const schedTab = { id: 901, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
  let movedNext = false;
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => schedTab);
  t.mock.method(mockChrome.tabs, 'get', async () => schedTab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{ result: { terms: [{ value: '20261', label: 'HK1/2026-2027', selected: true }], weeks: [] } }];
    }
    if (func === scrapers.scrapeWeeklyCalendar) {
      return [{
        result: movedNext
          ? null
          : { from: '2026-11-09', last: '2026-11-15', classes: [{ name: 'PPLT', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] }
      }];
    }
    if (func === scrapers.useTimetableControl && args[0] === 'next') {
      movedNext = true;
      setTimeout(() => { for (const fn of removedListeners) fn(schedTab.id); }, 10);
      return [{ result: true }];
    }
    return [{ result: false }];
  });
  await assert.rejects(
    () => collector.collectWeeks({
      count: 2, startIso: '2026-11-09',
      onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
    }),
    err => err && err.code === 'PORTAL_CLOSED' && /Student Portal tab was closed/i.test(err.message)
  );

  // 2) Mid-exam close after midterm tab finishes (during final tab wait in readTerm) must throw PORTAL_CLOSED instead of returning partial exams
  const examTab = { id: 902, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  let activeExamTabIdx = '0';
  let closingFinal = false;
  t.mock.method(mockChrome.tabs, 'create', async () => examTab);
  t.mock.method(mockChrome.tabs, 'get', async () => examTab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{
        result: {
          terms: [
            { value: '136', label: 'HK1/2026-2027', selected: true },
            { value: '137', label: 'HK2/2026-2027', selected: false }
          ],
          weeks: []
        }
      }];
    }
    if (func === scrapers.scrapeExamSchedule) {
      return [{
        result: {
          termId: '136',
          termName: 'HK1/2026-2027',
          kind: activeExamTabIdx === '0' ? 'midterm' : 'final',
          availableTabs: ['0', '1'],
          exams: activeExamTabIdx === '0'
            ? [{ name: 'Algorithms', code: '502044', room: 'A707', group: 'N1', start: '2026-10-10T08:00:00', duration: 60 }]
            : []
        }
      }];
    }
    if (func === scrapers.useExamTabControl) {
      if (args[0] === '0') return [{ result: 'active' }];
      if (args[0] === '1') {
        if (!closingFinal) {
          closingFinal = true;
          setTimeout(() => { for (const fn of removedListeners) fn(examTab.id); }, 10);
        }
        return [{ result: 'clicked' }];
      }
    }
    return [{ result: null }];
  });
  await assert.rejects(
    () => collector.collectAllExamTabs({
      onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
    }),
    err => err && err.code === 'PORTAL_CLOSED' && /Student Portal tab was closed/i.test(err.message)
  );
});

test('readTerm enforces 2.5s emptyTabs grace cap when pendingTerm stays sticky after UpdatePanel commit', async t => {
  const { collector, scrapers } = await modPromise;
  const realNow = Date.now;
  let elapsed = 0;
  let activeTerm = '136';
  let emptyPolls = 0;
  t.mock.method(Date, 'now', () => realNow() + elapsed);

  const examTab = { id: 903, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  t.mock.method(mockChrome.tabs, 'query', async () => []);
  t.mock.method(mockChrome.tabs, 'create', async () => examTab);
  t.mock.method(mockChrome.tabs, 'get', async () => examTab);
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.scrapePortalOptions) {
      return [{
        result: {
          terms: [
            { value: '136', label: 'HK1/2026-2027', selected: activeTerm === '136' },
            { value: '137', label: 'HK2/2026-2027', selected: activeTerm === '137' }
          ],
          weeks: []
        }
      }];
    }
    if (func === scrapers.useExamTermControl) {
      activeTerm = args[0];
      return [{ result: 'changed' }];
    }
    if (func === scrapers.scrapeExamSchedule) {
      if (activeTerm === '136') {
        return [{
          result: {
            termId: '136',
            termName: 'HK1/2026-2027',
            pendingTerm: '',
            kind: 'midterm',
            availableTabs: ['0'],
            exams: [{ name: 'Algorithms', code: '502044', room: 'A707', group: 'N1', start: '2026-10-10T08:00:00', duration: 60 }]
          }
        }];
      }
      // UpdatePanel committed empty neighbor DOM (sig changed vs '136'), while sticky pendingTerm === '137' remains
      emptyPolls++;
      if (emptyPolls >= 2) elapsed += 1500;
      return [{
        result: {
          termId: '137',
          termName: 'HK2/2026-2027',
          pendingTerm: '137',
          kind: 'midterm',
          availableTabs: [],
          exams: []
        }
      }];
    }
    return [{ result: null }];
  });

  await assert.rejects(
    () => collector.collectAllExamTabs({
      termId: '137', onProgress() {}, onStatus() {}, showSurvey() {}, createdTabIds: new Set()
    }),
    /complete exam schedule/i
  );
  assert(elapsed < 10000, `Expected <10s grace cap with sticky pendingTerm, got ${elapsed}ms`);
});

test('openTargetTab waits after signInLink click when signIn is false on root and cleans up orphan child tabs on cancel', async t => {
  const { collector, scrapers, shared, vault } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  t.mock.method(mockChrome.storage.local, 'get', async key => ({ [key]: localData[key] }));
  t.mock.method(mockChrome.storage.local, 'set', async obj => Object.assign(localData, obj));
  t.mock.method(mockChrome.storage.local, 'remove', async keys => { for (const k of [keys].flat()) delete localData[k]; });
  t.mock.method(mockChrome.storage.session, 'get', async key => ({ [key]: sessionData[key] }));
  t.mock.method(mockChrome.storage.session, 'set', async obj => Object.assign(sessionData, obj));
  t.mock.method(mockChrome.storage.session, 'remove', async keys => { for (const k of [keys].flat()) delete sessionData[k]; });
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  t.after(() => {
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
    mockChrome.tabs.onUpdated = { addListener() {}, removeListener() {} };
  });

  // 1) Root landing page with signIn=false and async signInLink redirect waits before opening exam fallback
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
  shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });
  const portalTab = { id: 911, url: 'https://stdportal.tdtu.edu.vn/', status: 'complete' };
  const examTab = { id: 912, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
  const updatedListeners = new Set();
  mockChrome.tabs.onUpdated = {
    addListener: fn => updatedListeners.add(fn),
    removeListener: fn => updatedListeners.delete(fn)
  };
  let loggedIn = false;
  let examCreatedCount = 0;
  let fallbackBeforeLogin = false;
  let fillCalls = 0;
  let portalCreated = false;
  t.mock.method(mockChrome.tabs, 'query', async () => [
    ...(portalCreated ? [portalTab] : []),
    ...(examCreatedCount > 0 ? [examTab] : [])
  ]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => {
    if (url.includes('/xemlichthi.aspx')) {
      if (!portalCreated) return null;
      if (!loggedIn) fallbackBeforeLogin = true;
      examCreatedCount++;
      return examTab;
    }
    portalCreated = true;
    return portalTab;
  });
  t.mock.method(mockChrome.tabs, 'get', async id => (id === portalTab.id ? portalTab : examTab));
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.useTimetableControl) {
      if (args[0] === 'signIn') return [{ result: portalTab.url.includes('/Login/') }];
      if (args[0] === 'signInLink') {
        // Async location.assign() fires after the immediate next loop poll starts waiting
        setTimeout(() => {
          portalTab.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
          for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
        }, 15);
        return [{ result: true }];
      }
      return [{ result: false }];
    }
    if (func === scrapers.fillAndSubmitPortalLogin) {
      fillCalls++;
      loggedIn = true;
      portalTab.url = 'https://stdportal.tdtu.edu.vn/';
      setTimeout(() => {
        for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
      }, 5);
      return [{ result: { status: 'submitted' } }];
    }
    if (func === scrapers.scrapeExamSchedule) {
      return [{ result: loggedIn ? { termId: '136', availableTabs: ['0'], exams: [] } : null }];
    }
    return [{ result: null }];
  });

  const landedExam = await collector.openTargetTab({
    targetPath: '/xemlichthi.aspx',
    targetPageKind: 'exam',
    probeFn: scrapers.scrapeExamSchedule,
    probeArgs: [],
    onStatus() {},
    showSurvey() {},
    createdTabIds: new Set(),
    signal: AbortSignal.timeout(2000)
  });
  assert.equal(landedExam.id, examTab.id);
  assert.equal(fillCalls, 1);
  assert.equal(examCreatedCount, 1);
  assert.equal(fallbackBeforeLogin, false);

  // 2) Child tab spawned right before abort is captured into createdTabIds by openTargetTab finally cleanup
  shared.applyRawSettings({ autoPortalLogin: false, language: 'en' });
  const portal2 = { id: 921, url: 'https://stdportal.tdtu.edu.vn/', status: 'complete' };
  const orphanChild = { id: 922, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'loading', openerTabId: 921 };
  let portal2Created = false;
  let childSpawned = false;
  const ac = new AbortController();
  t.mock.method(mockChrome.tabs, 'query', async () => [
    ...(portal2Created ? [portal2] : []),
    ...(childSpawned ? [orphanChild] : [])
  ]);
  t.mock.method(mockChrome.tabs, 'create', async ({ url }) => {
    if (url.includes('/tkb2.aspx')) return null;
    portal2Created = true;
    return portal2;
  });
  t.mock.method(mockChrome.tabs, 'get', async id => (id === portal2.id ? portal2 : orphanChild));
  t.mock.method(mockChrome.scripting, 'executeScript', async ({ func, args = [] }) => {
    if (func === scrapers.useTimetableControl && args[0] === 'signIn') return [{ result: false }];
    if (func === scrapers.useTimetableControl && args[0] === 'portal') {
      childSpawned = true;
      setTimeout(() => ac.abort(), 15);
      return [{ result: true }];
    }
    return [{ result: null }];
  });

  const createdTabIds = new Set();
  await assert.rejects(
    () => collector.openTargetTab({
      targetPath: '/tkb2.aspx',
      targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar,
      probeArgs: [true],
      onStatus() {},
      showSurvey() {},
      createdTabIds,
      signal: ac.signal
    }),
    err => err && err.name === 'AbortError'
  );
  assert.equal(createdTabIds.has(portal2.id), true);
  assert.equal(createdTabIds.has(orphanChild.id), true);
});

test('v9 Task 1: runSilentRecheck uses AbortSignal.timeout and handles TimeoutError and AbortError cleanly', async t => {
  const { shared } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');

  const localData = {
    settings: { autoRecheckHours: 6, weeksToCollect: 1, language: 'en' }
  };
  const sessionData = {};
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const realAbortTimeout = AbortSignal.timeout;

  t.after(() => {
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    AbortSignal.timeout = realAbortTimeout;
  });

  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  shared.applyRawSettings(localData.settings);

  const timeoutArgs = [];
  AbortSignal.timeout = ms => {
    timeoutArgs.push(ms);
    return realAbortTimeout(ms);
  };

  // 1) Slow tab triggers AbortSignal.timeout -> collectWeeks throws AbortError -> clean 'timeout' record
  const removedTabs = [];
  const slowTab = { id: 981, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'loading' };
  mockChrome.tabs = {
    query: async () => [],
    create: async () => slowTab,
    get: async () => slowTab,
    update: async () => slowTab,
    remove: async id => { removedTabs.push(id); },
    onUpdated: { addListener() {}, removeListener() {} },
    onRemoved: { addListener() {}, removeListener() {} }
  };
  mockChrome.scripting = { executeScript: async () => [{ result: null }] };

  const abortRec = await bgRecheck.runSilentRecheck({ force: true, timeoutMs: 25, now: 1700000000000 });
  assert.deepEqual(timeoutArgs, [25]);
  assert.deepEqual(abortRec, {
    ts: 1700000000000,
    status: 'error',
    reason: 'timeout',
    changesCount: 0,
    summary: ''
  });
  assert.equal(bgRecheck.isRecheckInFlight(), false);
  assert.equal(removedTabs.includes(981), true);

  // 2) Direct DOMException('TimeoutError') is also normalized cleanly to 'timeout'
  mockChrome.tabs.query = async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  const timeoutRec = await bgRecheck.runSilentRecheck({ force: true, timeoutMs: 1200, now: 1700000005000 });
  assert.deepEqual(timeoutArgs, [25, 1200]);
  assert.deepEqual(timeoutRec, {
    ts: 1700000005000,
    status: 'error',
    reason: 'timeout',
    changesCount: 0,
    summary: ''
  });
  assert.equal(bgRecheck.isRecheckInFlight(), false);
});
