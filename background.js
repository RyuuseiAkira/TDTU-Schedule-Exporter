// background.js — MV3 ES-module service worker / event page for TDTU Schedule Exporter (v3 Job Protocol).
import { ext, loadSettings, schedulePage, SETTINGS } from './lib/shared.mjs';
import { PORTAL_URL, SCHEDULE_URL } from './lib/config.mjs';
import { tr } from './lib/i18n.mjs';
import { computeExamCountdown, loadCachedSchedule } from './lib/analytics.mjs';
import { saveCachedSchedule } from './lib/schedule-cache.mjs';
import { readDiagnostics, recordDiagnostic } from './lib/diagnostics.mjs';
import {
  clearCachedToken, createDedicatedCalendar, getToken, listWritableCalendars,
  readCachedAuth, testCalendarConnection, writeCachedAuth
} from './lib/google-auth.mjs';
import {
  AUTO_RECHECK_ALARM_NAME, bindNotificationClickHandler, clearScheduleAlert,
  isRecheckInFlight, runSilentRecheck, sweepStaleRecheckTabs, syncAutoRecheckAlarm
} from './lib/bg-recheck.mjs';
import {
  executePurgeSyncedEvents, nextId, previewSync, recordSyncHistory,
  runSyncJob, scanSyncedEvents
} from './lib/sync-runner.mjs';

export {
  readCachedAuth, writeCachedAuth, clearCachedToken, getToken,
  listWritableCalendars, createDedicatedCalendar, testCalendarConnection,
  syncAutoRecheckAlarm, runSilentRecheck, isRecheckInFlight,
  runSyncJob, previewSync, scanSyncedEvents, executePurgeSyncedEvents, recordSyncHistory
};

const FRESHNESS_ALARM_NAME = 'tdtu-freshness-check';
const FRESHNESS_PERIOD_MINUTES = 360;
const DAY_MS = 86400000;
const collectionTabPrefix = 'collectionTab:';

async function trackCollectionTab(id, owner) {
  const key = collectionTabPrefix + id;
  await ext.tabs.get(owner);
  await ext.storage.session.set({ [key]: owner });
  try {
    await ext.tabs.get(owner);
  } catch (err) {
    await ext.storage.session.remove(key).catch(() => {});
    throw err;
  }
}

ext.tabs?.onCreated?.addListener(async tab => {
  if (!Number.isInteger(tab.openerTabId)) return;
  const key = collectionTabPrefix + tab.openerTabId;
  const owner = (await ext.storage.session.get(key).catch(() => null))?.[key];
  if (Number.isInteger(owner)) {
    await trackCollectionTab(tab.id, owner).catch(() => ext.tabs.remove(tab.id).catch(() => {}));
  }
});

ext.tabs?.onRemoved?.addListener(async id => {
  const storage = ext.storage.session;
  const records = await storage?.get(null).catch(() => null);
  const children = Object.keys(records || {}).filter(key => key.startsWith(collectionTabPrefix) && records[key] === id);
  await Promise.all(children.map(key => ext.tabs.remove(Number(key.slice(collectionTabPrefix.length))).catch(() => {})));
  await storage?.remove([collectionTabPrefix + id, ...children]).catch(() => {});
});

let activeJob = null; // { jobId, controller }
let previewInFlight = false;
let freshnessQueue = Promise.resolve();

function isSyncBusy() {
  return Boolean(activeJob || previewInFlight || isRecheckInFlight());
}

async function hasActiveCollectionTabs() {
  try {
    const records = await ext.storage?.session?.get?.(null);
    return Boolean(records && typeof records === 'object' &&
      Object.keys(records).some(key => key.startsWith(collectionTabPrefix)));
  } catch {
    return false;
  }
}

async function clearStaleRunningSyncJob() {
  if (activeJob) return;
  try {
    const stored = await ext.storage?.local?.get?.('syncJob');
    const job = stored?.syncJob;
    if (job?.state !== 'running') return;
    const msg = tr('common.errorPrefix', { msg: 'Worker restarted' });
    const now = Date.now();
    await ext.storage?.local?.set?.({
      syncJob: { ...job, state: 'error', error: 'Worker restarted', msg, leaseUntil: 0, ts: now },
      syncStatus: { state: 'error', msg, ts: now }
    });
  } catch {}
}

async function triggerSilentRecheck({ force = false } = {}) {
  if (!force && await hasActiveCollectionTabs()) {
    return { status: 'skipped', reason: 'collection_active' };
  }
  const result = await runSilentRecheck({
    force,
    isBusy: () => Boolean(activeJob || previewInFlight)
  });
  if (!(result?.status === 'ok' && result.changesCount > 0)) {
    checkScheduleFreshness().catch(() => {});
  }
  return result;
}

export async function syncFreshnessAlarm() {
  await loadSettings();
  const days = Number(SETTINGS.freshnessDays) || 0;
  if (!ext.alarms) return { scheduled: false };
  try {
    if (days > 0) {
      const existing = typeof ext.alarms.get === 'function' ? await ext.alarms.get(FRESHNESS_ALARM_NAME) : null;
      if (existing && existing.periodInMinutes === FRESHNESS_PERIOD_MINUTES) {
        return { scheduled: true, periodInMinutes: FRESHNESS_PERIOD_MINUTES };
      }
      if (typeof ext.alarms.create === 'function') {
        await ext.alarms.create(FRESHNESS_ALARM_NAME, { periodInMinutes: FRESHNESS_PERIOD_MINUTES });
      }
      return { scheduled: true, periodInMinutes: FRESHNESS_PERIOD_MINUTES };
    }
    if (typeof ext.alarms.clear === 'function') {
      await ext.alarms.clear(FRESHNESS_ALARM_NAME);
    }
    return { scheduled: false };
  } catch {
    return { scheduled: false };
  }
}

export function checkScheduleFreshness(now = Date.now()) {
  const run = freshnessQueue.then(() => runCheckScheduleFreshness(now));
  freshnessQueue = run.catch(() => {});
  return run;
}

async function runCheckScheduleFreshness(now = Date.now()) {
  await loadSettings();
  const days = Number(SETTINGS.freshnessDays) || 0;
  const cached = await loadCachedSchedule();

  const { nextExam } = computeExamCountdown(cached.exams, SETTINGS, new Date(now));
  if (nextExam && nextExam.daysUntil <= 1) {
    const alert = {
      kind: 'exam-tomorrow',
      name: nextExam.name,
      daysUntil: nextExam.daysUntil,
      dateIso: nextExam.dateIso,
      ts: now
    };
    try {
      await ext.storage?.local?.set?.({ scheduleAlert: alert });
    } catch {}
    if (!activeJob && ext.action && typeof ext.action.setBadgeText === 'function') {
      ext.action.setBadgeText({ text: '!' });
    }
    return { stale: false, ...alert };
  }

  try {
    const storedAlert = await ext.storage?.local?.get?.('scheduleAlert');
    if (storedAlert?.scheduleAlert?.kind === 'changes') {
      return { stale: false, ...storedAlert.scheduleAlert };
    }
  } catch {}

  const updatedAt = Number(cached?.classesUpdatedAt ?? cached?.updatedAt) || 0;
  const ageMs = now - updatedAt;
  if (days > 0 && updatedAt > 0 && ageMs >= days * DAY_MS) {
    const daysOld = Math.floor(ageMs / DAY_MS);
    const alert = { kind: 'stale', daysOld, ts: now };
    try {
      await ext.storage?.local?.set?.({ scheduleAlert: alert });
    } catch {}
    if (!activeJob && ext.action && typeof ext.action.setBadgeText === 'function') {
      ext.action.setBadgeText({ text: '•' });
    }
    return { stale: true, ...alert };
  }

  await clearScheduleAlert({ cached, now, isBusy: () => Boolean(activeJob) });
  return { stale: false };
}

ext.runtime?.onInstalled?.addListener(() => {
  console.log('TDTU Schedule Exporter installed');
  clearStaleRunningSyncJob().catch(() => {});
  sweepStaleRecheckTabs().catch(() => {});
  syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
  syncAutoRecheckAlarm().catch(() => {});
});

ext.runtime?.onStartup?.addListener(() => {
  clearStaleRunningSyncJob().catch(() => {});
  sweepStaleRecheckTabs().catch(() => {});
  syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
  syncAutoRecheckAlarm().catch(() => {});
});

ext.alarms?.onAlarm?.addListener(alarm => {
  if (alarm?.name === FRESHNESS_ALARM_NAME) {
    checkScheduleFreshness().catch(() => {});
  } else if (alarm?.name === AUTO_RECHECK_ALARM_NAME) {
    triggerSilentRecheck({ force: false }).catch(() => {});
  }
});

const handleNotifClear = () => clearScheduleAlert({ allowedKinds: ['changes'], clearUnstoredChangesBadge: true });
bindNotificationClickHandler(handleNotifClear);
ext.permissions?.onAdded?.addListener(perms => {
  if (perms?.permissions?.includes('notifications')) {
    bindNotificationClickHandler(handleNotifClear);
  }
});

ext.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName && areaName !== 'local') return;
  if (changes?.settings) {
    syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
    syncAutoRecheckAlarm().catch(() => {});
  }
  if (changes?.cachedSchedule && !isRecheckInFlight()) {
    checkScheduleFreshness().catch(() => {});
  }
});

ext.commands?.onCommand?.addListener(async command => {
  if (command !== 'open-collection') return;
  try {
    const baseUrl = ext.runtime.getURL('collection.html');
    const existing = await ext.tabs.query({ url: baseUrl + '*', currentWindow: true });
    if (existing && existing.length) {
      await ext.tabs.update(existing[0].id, { active: true });
      return;
    }
    const [activeTab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    const dest = schedulePage(activeTab?.url || '') === 'exam' ? baseUrl + '?mode=exams' : baseUrl;
    await ext.tabs.create({ url: dest });
  } catch (err) {
    console.error('open-collection command failed:', err);
  }
});

function isAllowedSender(sender, pages) {
  if (!sender || sender.id !== ext.runtime.id || !sender.url) return false;
  const cleanUrl = sender.url.split(/[?#]/)[0];
  return pages.some(page => cleanUrl === ext.runtime.getURL(page));
}

ext.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (message?.type === 'diagnostics:record') {
    if (!isAllowedSender(sender, ['options.html', 'popup.html', 'collection.html'])) return false;
    recordDiagnostic(message.event, message.count).then(saved => sendResponse({ saved }));
    return true;
  }

  if (message?.type === 'diagnostics:read') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    readDiagnostics().then(entries => sendResponse({ entries }), () => sendResponse({ entries: null }));
    return true;
  }

  if (message?.type === 'collection:open-tab') {
    if (!isAllowedSender(sender, ['collection.html']) || !Number.isInteger(sender.tab?.id)) return false;
    const { url } = message;
    if (![PORTAL_URL, SCHEDULE_URL + '/tkb2.aspx', SCHEDULE_URL + '/xemlichthi.aspx'].includes(url)) return false;
    (async () => {
      const tab = await ext.tabs.create({ url, active: false, windowId: sender.tab.windowId });
      try {
        await trackCollectionTab(tab.id, sender.tab.id);
        return { tab };
      } catch (error) {
        await ext.tabs.remove(tab.id).catch(() => {});
        throw error;
      }
    })().then(sendResponse, error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'calendar:list') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    listWritableCalendars()
      .then(calendars => sendResponse({ calendars }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'calendar:create') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    createDedicatedCalendar(message.summary)
      .then(calendar => sendResponse({ calendar }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'calendar:test') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    testCalendarConnection(message.calendarId)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'recheck:now') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    triggerSilentRecheck({ force: true })
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ status: 'error', reason: error.message }));
    return true;
  }

  if (message?.type === 'history:clear') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    const clearOp = ext.storage?.local?.remove
      ? ext.storage.local.remove('syncHistory')
      : ext.storage?.local?.set?.({ syncHistory: [] });
    Promise.resolve(clearOp)
      .then(() => sendResponse({ cleared: true }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'sync:purgePreview') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    if (isSyncBusy()) {
      sendResponse({ error: tr('sync.alreadyRunning') });
      return false;
    }
    previewInFlight = true;
    scanSyncedEvents({ scope: message.scope, kind: message.kind })
      .then(result => {
        previewInFlight = false;
        sendResponse(result);
      })
      .catch(error => {
        previewInFlight = false;
        sendResponse({ error: error.message });
      });
    return true;
  }

  if (message?.type === 'sync:purge') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    if (isSyncBusy()) {
      sendResponse({ error: tr('sync.alreadyRunning') });
      return false;
    }
    const jobId = nextId('purge');
    const controller = new AbortController();
    activeJob = { jobId, controller };
    executePurgeSyncedEvents({ scope: message.scope, kind: message.kind, perCalendar: message.perCalendar, signal: controller.signal })
      .then(result => {
        if (activeJob?.jobId === jobId) activeJob = null;
        sendResponse(result);
      })
      .catch(error => {
        if (activeJob?.jobId === jobId) activeJob = null;
        sendResponse({ error: error.message });
      });
    return true;
  }

  if (message?.type === 'sync:cancel') {
    if (!isAllowedSender(sender, ['popup.html', 'collection.html', 'options.html'])) return false;
    if (activeJob && (!message.jobId || activeJob.jobId === message.jobId)) {
      activeJob.controller.abort();
      sendResponse({ cancelled: true, jobId: activeJob.jobId });
    } else {
      sendResponse({ cancelled: false });
    }
    return false;
  }

  if (!isAllowedSender(sender, ['popup.html', 'collection.html'])) return false;

  if (message?.type === 'schedule:cache-save') {
    const { classes, exams, replaceRanges, replaceExamScopes } = message.options || {};
    saveCachedSchedule({ classes, exams, replaceRanges, replaceExamScopes })
      .then(cache => sendResponse({ saved: true, cache }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }

  if (message?.type === 'sync:preview') {
    if (isSyncBusy()) {
      sendResponse({ error: tr('sync.alreadyRunning') });
      return false;
    }
    previewInFlight = true;
    previewSync(message)
      .then(result => {
        previewInFlight = false;
        sendResponse(result);
      })
      .catch(error => {
        previewInFlight = false;
        sendResponse({ error: error.message });
      });
    return true;
  }

  if (message?.type === 'sync:start') {
    if (isSyncBusy()) {
      sendResponse({ started: false, reason: 'busy' });
      return false;
    }
    const jobId = String(message.jobId || nextId('job'));
    const controller = new AbortController();
    activeJob = { jobId, controller };

    if (message.awaitResult) {
      runSyncJob(jobId, message, controller.signal)
        .then(result => {
          if (activeJob?.jobId === jobId) activeJob = null;
          sendResponse(result);
        })
        .catch(error => {
          if (activeJob?.jobId === jobId) activeJob = null;
          sendResponse({ completed: 0, error: error.message });
        });
      return true;
    }

    runSyncJob(jobId, message, controller.signal)
      .finally(() => {
        if (activeJob?.jobId === jobId) activeJob = null;
      });
    sendResponse({ started: true, jobId });
    return false;
  }

  return false;
});
