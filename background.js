// background.js — MV3 ES-module service worker / event page for TDTU Schedule Exporter (v3 Job Protocol + Mobile API Protocol).
import { POPUP_TERM_STATE_KEY } from './lib/config.mjs';
import { ext, loadSettings, saveSettings, SETTINGS } from './lib/shared.mjs';
import { tr } from './lib/i18n.mjs';
import { computeExamCountdown, loadCachedSchedule } from './lib/analytics.mjs';
import { saveCachedSchedule } from './lib/schedule-cache.mjs';
import { readDiagnostics, recordDiagnostic } from './lib/diagnostics.mjs';
import { collectAllExamTabs, collectWeeks } from './lib/collector.mjs';
import {
  apiLogin, apiLogout, apiValidateToken, readApiSession
} from './lib/tdtu-api.mjs';
import { toPublicSession } from './lib/tdtu-session.mjs';
import {
  defaultVaultStatus, getPortalVaultStatus, markPortalLoginFailed, savePortalCredentials
} from './lib/portal-vault.mjs';
import {
  clearCachedToken, createDedicatedCalendar, getToken, listWritableCalendars,
  readCachedAuth, testCalendarConnection, writeCachedAuth
} from './lib/google-auth.mjs';
import {
  AUTO_RECHECK_ALARM_NAME, bindNotificationClickHandler, clearScheduleAlert,
  isRecheckInFlight, runSilentRecheck, syncAutoRecheckAlarm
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

let activeJob = null; // { jobId, controller }
let previewInFlight = false;
let freshnessQueue = Promise.resolve();
const activeApiCollections = new Map(); // requestId -> AbortController

function isSyncBusy() {
  return Boolean(activeJob || previewInFlight || isRecheckInFlight());
}

function abortActiveApiCollections() {
  for (const controller of activeApiCollections.values()) {
    controller.abort();
  }
  activeApiCollections.clear();
}

async function clearStaleRunningSyncJob() {
  if (activeJob) return;
  try {
    const stored = await ext.storage?.local?.get?.('syncJob');
    if (activeJob) return;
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
  if (!force && activeApiCollections.size > 0) {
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
  if (isRecheckInFlight()) return { stale: false, skipped: 'recheck_in_flight' };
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

  await clearScheduleAlert({ cached, now, allowedKinds: ['stale', 'exam-tomorrow'], isBusy: () => Boolean(activeJob) });
  return { stale: false };
}

ext.runtime?.onInstalled?.addListener(() => {
  console.log('TDTU Schedule Exporter installed');
  clearStaleRunningSyncJob().catch(() => {});
  syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
  syncAutoRecheckAlarm().catch(() => {});
});

ext.runtime?.onStartup?.addListener(() => {
  clearStaleRunningSyncJob().catch(() => {});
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
    await ext.tabs.create({ url: baseUrl });
  } catch (err) {
    console.error('open-collection command failed:', err);
  }
});

function isAllowedSender(sender, pages) {
  if (!sender || sender.id !== ext.runtime.id || !sender.url) return false;
  const cleanUrl = sender.url.split(/[?#]/)[0];
  return pages.some(page => cleanUrl === ext.runtime.getURL(page));
}

function runTrackedApiCollection(reqId, runnerFn, fallbackMsg, sendResponse) {
  const prev = activeApiCollections.get(reqId);
  if (prev) prev.abort();
  const controller = new AbortController();
  activeApiCollections.set(reqId, controller);
  (async () => {
    let portalOptions = null;
    const payload = await runnerFn({
      signal: controller.signal,
      onPortalOptions: opts => { portalOptions = opts; }
    });
    const session = toPublicSession(await readApiSession().catch(() => null));
    return { ok: true, ...payload, portalOptions, session };
  })()
    .finally(() => {
      if (activeApiCollections.get(reqId) === controller) {
        activeApiCollections.delete(reqId);
      }
    })
    .then(
      sendResponse,
      error => sendResponse({
        ok: false,
        code: error?.code || (error?.name === 'AbortError' ? 'ABORTED' : 'API_ERROR'),
        ...(typeof error?.status === 'number' ? { status: error.status } : {}),
        error: error?.message || fallbackMsg
      })
    );
}

ext.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (message?.type === 'diagnostics:record') {
    if (!isAllowedSender(sender, ['options.html', 'popup.html', 'collection.html'])) return false;
    recordDiagnostic(message.event, message.count, {
      rawCount: message.rawCount,
      parsedCount: message.parsedCount,
      weekCount: message.weekCount
    }).then(saved => sendResponse({ saved }));
    return true;
  }

  if (message?.type === 'diagnostics:read') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    readDiagnostics().then(entries => sendResponse({ entries }), () => sendResponse({ entries: null }));
    return true;
  }

  if (message?.type === 'tdtu:session') {
    if (!isAllowedSender(sender, ['popup.html', 'collection.html', 'options.html'])) return false;
    (async () => {
      let session = null;
      const existing = await readApiSession().catch(() => null);
      if (existing) {
        if (message.verify === true) {
          try {
            const validated = await apiValidateToken();
            session = validated?.valid ? (validated.session || null) : null;
          } catch {
            const current = await readApiSession().catch(() => null);
            session = toPublicSession(current);
          }
        } else {
          session = toPublicSession(existing);
        }
      }
      const vault = await getPortalVaultStatus().catch(() => defaultVaultStatus());
      return { authenticated: Boolean(session), session, vault };
    })().then(sendResponse, () => sendResponse({ authenticated: false, session: null, vault: defaultVaultStatus() }));
    return true;
  }

  if (message?.type === 'tdtu:login') {
    if (!isAllowedSender(sender, ['popup.html', 'collection.html', 'options.html'])) return false;
    (async () => {
      const prevSession = await readApiSession().catch(() => null);
      const { session } = await apiLogin({
        username: message.username,
        password: message.password
      });
      const switchedAccount = Boolean(prevSession?.mssv && session?.mssv && prevSession.mssv !== session.mssv);
      if (switchedAccount) {
        abortActiveApiCollections();
      }
      if (!prevSession || switchedAccount) {
        const keysToRemove = switchedAccount ? ['lastCollection', POPUP_TERM_STATE_KEY] : [POPUP_TERM_STATE_KEY];
        await Promise.resolve(ext.storage?.session?.remove?.(keysToRemove)).catch(() => {});
      }
      if (message.saveToVault === true) {
        try {
          await savePortalCredentials({
            studentId: typeof message.username === 'string' ? message.username.trim() : '',
            password: message.password,
            pin: typeof message.pin === 'string' ? message.pin : ''
          });
          await markPortalLoginFailed(false).catch(() => {});
          await loadSettings();
          if (!SETTINGS.autoPortalLogin) {
            await saveSettings({ ...SETTINGS, autoPortalLogin: true });
          }
        } catch (vaultError) {
          await apiLogout().catch(() => {});
          throw vaultError;
        }
      }
      const vault = await getPortalVaultStatus().catch(() => defaultVaultStatus());
      return { ok: true, session, vault };
    })().then(
      sendResponse,
      error => sendResponse({
        ok: false,
        code: error?.code || 'API_ERROR',
        ...(typeof error?.status === 'number' ? { status: error.status } : {}),
        error: error?.message || 'Sign-in failed'
      })
    );
    return true;
  }

  if (message?.type === 'tdtu:logout') {
    if (!isAllowedSender(sender, ['popup.html', 'collection.html', 'options.html'])) return false;
    abortActiveApiCollections();
    (async () => {
      await apiLogout().catch(() => {});
      await Promise.resolve(ext.storage?.session?.remove?.(['lastCollection', POPUP_TERM_STATE_KEY])).catch(() => {});
      return { ok: true };
    })().then(sendResponse, () => sendResponse({ ok: true }));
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

  if (message?.type === 'tdtu:collect-weeks') {
    const reqId = String(message.requestId || nextId('collect'));
    runTrackedApiCollection(
      reqId,
      async ({ signal, onPortalOptions }) => {
        await loadSettings();
        return {
          weeks: await collectWeeks({
            count: message.count,
            startIso: message.startIso ?? null,
            termId: message.termId ?? null,
            defaultSemester: SETTINGS.defaultSemester || 'auto',
            onPortalOptions,
            signal,
            silent: false
          })
        };
      },
      tr('collection.readFailed'),
      sendResponse
    );
    return true;
  }

  if (message?.type === 'tdtu:collect-exams') {
    const reqId = String(message.requestId || nextId('exams'));
    runTrackedApiCollection(
      reqId,
      async ({ signal, onPortalOptions }) => {
        await loadSettings();
        return {
          examTabs: await collectAllExamTabs({
            termId: message.termId ?? null,
            preferredTerm: message.preferredTerm ?? null,
            defaultSemester: SETTINGS.defaultSemester || 'auto',
            onPortalOptions,
            signal,
            silent: false
          })
        };
      },
      tr('collection.examReadFailed'),
      sendResponse
    );
    return true;
  }

  if (message?.type === 'tdtu:cancel') {
    const reqId = message.requestId != null ? String(message.requestId) : '';
    if (reqId && activeApiCollections.has(reqId)) {
      const controller = activeApiCollections.get(reqId);
      activeApiCollections.delete(reqId);
      controller.abort();
      sendResponse({ cancelled: true });
    } else if (!reqId && activeApiCollections.size > 0) {
      abortActiveApiCollections();
      sendResponse({ cancelled: true });
    } else {
      sendResponse({ cancelled: false });
    }
    return false;
  }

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
