// lib/bg-recheck.mjs — silent background schedule auto-recheck, diffing, alert persistence, and optional notifications.
import { ext, loadSettings, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { collectWeeks } from './collector.mjs';
import {
  computeExamCountdown, diffCachedSchedules, formatScheduleDiffDetails, loadCachedSchedule, saveCachedSchedule
} from './analytics.mjs';

export const AUTO_RECHECK_ALARM_NAME = 'tdtu-auto-recheck';
export const AUTO_RECHECK_NOTIF_ID = 'tdtu-schedule-change';
export const MIN_RECHECK_GAP_MS = 30 * 60 * 1000;
const MAX_SILENT_WEEKS = 4;
const RECHECK_TABS_KEY = 'recheckTabIds';

let recheckInFlight = false;
let boundNotifTarget = null;
let recheckTabPersistQueue = Promise.resolve();

export function isRecheckInFlight() {
  return recheckInFlight;
}

function enqueueRecheckTabSync(ids) {
  const snapshot = [...ids];
  recheckTabPersistQueue = recheckTabPersistQueue.then(async () => {
    if (!ext.storage?.session) return;
    if (snapshot.length) {
      await ext.storage.session.set?.({ [RECHECK_TABS_KEY]: snapshot });
    } else {
      await ext.storage.session.remove?.(RECHECK_TABS_KEY);
    }
  }).catch(() => {});
  return recheckTabPersistQueue;
}

export async function sweepStaleRecheckTabs() {
  try {
    const stored = await ext.storage?.session?.get?.(RECHECK_TABS_KEY);
    const staleIds = Array.isArray(stored?.[RECHECK_TABS_KEY])
      ? stored[RECHECK_TABS_KEY].filter(id => Number.isInteger(id))
      : [];
    for (const tabId of staleIds) {
      await ext.tabs?.remove?.(tabId).catch?.(() => {});
    }
    if (staleIds.length || stored?.[RECHECK_TABS_KEY] !== undefined) {
      await ext.storage?.session?.remove?.(RECHECK_TABS_KEY).catch?.(() => {});
    }
  } catch {}
}

export async function clearScheduleAlert({
  allowedKinds = null,
  cached = null,
  now = Date.now(),
  isBusy = () => false,
  clearUnstoredChangesBadge = false
} = {}) {
  let prevAlert = null;
  try {
    const stored = await ext.storage?.local?.get?.('scheduleAlert');
    prevAlert = stored?.scheduleAlert || null;
  } catch {}
  if (Array.isArray(allowedKinds)) {
    if (prevAlert && !allowedKinds.includes(prevAlert.kind)) return;
    if (!prevAlert && !clearUnstoredChangesBadge) return;
  }
  if (prevAlert) {
    try {
      await ext.storage?.local?.remove?.('scheduleAlert');
    } catch {}
  }
  if (isBusy() || !ext.action || typeof ext.action.setBadgeText !== 'function') return;

  let schedule = cached;
  if (!schedule) {
    try {
      await loadSettings();
      schedule = await loadCachedSchedule();
    } catch {
      schedule = { exams: [] };
    }
  }
  const { nextExam } = computeExamCountdown(schedule?.exams || [], SETTINGS, new Date(now));
  if (nextExam && nextExam.daysUntil <= 1) return;

  const canClearBang = prevAlert?.kind === 'exam-tomorrow' || prevAlert?.kind === 'changes' ||
    (!prevAlert && clearUnstoredChangesBadge);
  if (typeof ext.action.getBadgeText === 'function') {
    try {
      const current = await ext.action.getBadgeText({});
      if (current === '•' || (current === '!' && canClearBang)) {
        ext.action.setBadgeText({ text: '' });
      }
      return;
    } catch {}
  }
  if (canClearBang || prevAlert?.kind === 'stale') {
    ext.action.setBadgeText({ text: '' });
  }
}

export function bindNotificationClickHandler(onClearAlert = null) {
  const onClicked = ext.notifications?.onClicked;
  if (!onClicked?.addListener || boundNotifTarget === onClicked) return false;
  boundNotifTarget = onClicked;
  onClicked.addListener(async notifId => {
    if (notifId !== AUTO_RECHECK_NOTIF_ID) return;
    try {
      await ext.notifications?.clear?.(notifId);
      if (typeof onClearAlert === 'function') {
        await onClearAlert();
      } else {
        await clearScheduleAlert({ allowedKinds: ['changes'], clearUnstoredChangesBadge: true });
      }
      const baseUrl = ext.runtime.getURL('collection.html');
      const existing = await ext.tabs.query({ url: baseUrl + '*' }).catch(() => []);
      if (existing && existing.length) {
        await ext.tabs.update(existing[0].id, { active: true });
        if (existing[0].windowId != null && typeof ext.windows?.update === 'function') {
          await ext.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
        }
      } else {
        const created = await ext.tabs.create({ url: baseUrl });
        if (created?.windowId != null && typeof ext.windows?.update === 'function') {
          await ext.windows.update(created.windowId, { focused: true }).catch(() => {});
        }
      }
    } catch {}
  });
  return true;
}

export async function getAlarmCompat(name) {
  if (typeof ext.alarms?.get !== 'function') return null;
  let res;
  try {
    res = ext.alarms.get(name);
  } catch {
    try {
      return await new Promise(resolve => {
        ext.alarms.get(name, alarm => resolve(alarm || null));
      });
    } catch {
      return null;
    }
  }
  try {
    return (await res) || null;
  } catch {
    return null;
  }
}

export async function syncAutoRecheckAlarm() {
  await loadSettings();
  const hours = Number(SETTINGS.autoRecheckHours) || 0;
  if (!ext.alarms) return { scheduled: false };
  try {
    if (hours > 0) {
      const periodInMinutes = hours * 60;
      const existing = await getAlarmCompat(AUTO_RECHECK_ALARM_NAME);
      if (existing && existing.periodInMinutes === periodInMinutes) {
        return { scheduled: true, periodInMinutes };
      }
      if (typeof ext.alarms.create === 'function') {
        await ext.alarms.create(AUTO_RECHECK_ALARM_NAME, { periodInMinutes });
      }
      return { scheduled: true, periodInMinutes };
    }
    if (typeof ext.alarms.clear === 'function') {
      await ext.alarms.clear(AUTO_RECHECK_ALARM_NAME);
    }
    return { scheduled: false };
  } catch {
    return { scheduled: false };
  }
}

export async function runSilentRecheck({
  force = false,
  isBusy = () => false,
  now = undefined,
  timeoutMs = 60000
} = {}) {
  if (recheckInFlight || isBusy()) {
    return { status: 'skipped', reason: 'busy' };
  }
  recheckInFlight = true;
  const startedAt = Number.isFinite(now) ? now : Date.now();
  const trackedTabIds = new Set();
  const createdTabIds = {
    add(id) {
      if (Number.isInteger(id) && !trackedTabIds.has(id)) {
        trackedTabIds.add(id);
        enqueueRecheckTabSync(trackedTabIds);
      }
      return this;
    },
    delete(id) {
      const removed = trackedTabIds.delete(id);
      if (removed) enqueueRecheckTabSync(trackedTabIds);
      return removed;
    },
    has(id) { return trackedTabIds.has(id); },
    get size() { return trackedTabIds.size; },
    [Symbol.iterator]() { return trackedTabIds[Symbol.iterator](); }
  };
  let timer = null;

  try {
    await sweepStaleRecheckTabs();
    await loadSettings();
    if (!force && !(Number(SETTINGS.autoRecheckHours) > 0)) {
      return { status: 'skipped', reason: 'disabled' };
    }

    if (!force) {
      try {
        const stored = await ext.storage?.local?.get?.('lastAutoRecheck');
        const prevTs = Number(stored?.lastAutoRecheck?.ts) || 0;
        if (prevTs > 0 && startedAt - prevTs < MIN_RECHECK_GAP_MS) {
          return { status: 'skipped', reason: 'cooldown' };
        }
      } catch {}
    }

    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);

    const prevCache = await loadCachedSchedule();
    const count = Math.max(1, Math.min(Number(SETTINGS.weeksToCollect) || 2, MAX_SILENT_WEEKS));
    const weeks = await collectWeeks({
      count,
      silent: true,
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: controller.signal,
      createdTabIds
    });

    const nextClasses = weeks.flatMap(w => w.classes);
    const verifiedWeeks = weeks.filter(w => w.complete === true);
    const replaceRanges = verifiedWeeks.map(w => w.range);
    const diff = diffCachedSchedules(prevCache.classes,
      verifiedWeeks.flatMap(w => w.classes), prevCache.classRanges, replaceRanges);
    const summary = formatScheduleDiffDetails(diff, tr);
    const total = Number(diff?.totalChanges) || 0;
    const completedAt = Number.isFinite(now) ? now : Date.now();

    let prevAlert = null;
    if (total > 0) {
      try {
        prevAlert = (await ext.storage?.local?.get?.('scheduleAlert'))?.scheduleAlert || null;
      } catch {}
      const alert = { kind: 'changes', total, summary, ts: completedAt };
      await ext.storage?.local?.set?.({ scheduleAlert: alert }).catch?.(() => {});
    }

    try {
      await saveCachedSchedule({
        classes: nextClasses,
        replaceRanges
      });
    } catch (saveErr) {
      if (total > 0) {
        if (prevAlert) await ext.storage?.local?.set?.({ scheduleAlert: prevAlert }).catch?.(() => {});
        else await ext.storage?.local?.remove?.('scheduleAlert').catch?.(() => {});
      }
      throw saveErr;
    }

    const record = { ts: completedAt, status: 'ok', changesCount: total, summary };
    await ext.storage?.local?.set?.({ lastAutoRecheck: record }).catch?.(() => {});

    if (total > 0) {
      if (!isBusy() && ext.action && typeof ext.action.setBadgeText === 'function') {
        ext.action.setBadgeText({ text: '!' });
      }
      if (SETTINGS.autoRecheckNotify && ext.notifications && typeof ext.notifications.create === 'function') {
        bindNotificationClickHandler();
        try {
          await ext.notifications.create(AUTO_RECHECK_NOTIF_ID, {
            type: 'basic',
            iconUrl: ext.runtime?.getURL?.('icons/icon128.png') || 'icons/icon128.png',
            title: tr('recheck.notifTitle'),
            message: tr('recheck.notifBody', { details: summary || String(total) })
          });
        } catch {}
      }
    } else if (verifiedWeeks.length === weeks.length) {
      await clearScheduleAlert({
        allowedKinds: ['changes'],
        cached: prevCache,
        now: completedAt,
        isBusy
      });
    }
    return record;
  } catch (err) {
    const completedAt = Number.isFinite(now) ? now : Date.now();
    const code = err?.code || '';
    const skippedReason = code === 'SILENT_VAULT_LOCKED'
      ? 'vault_locked'
      : code === 'SILENT_INTERACTION_REQUIRED'
        ? 'needs_interaction'
        : code === 'SILENT_AUTH_REQUIRED'
          ? 'auth_required'
          : '';
    const record = skippedReason
      ? { ts: completedAt, status: 'skipped', reason: skippedReason, changesCount: 0, summary: '' }
      : { ts: completedAt, status: 'error', reason: err?.message || 'recheck_failed', changesCount: 0, summary: '' };
    await ext.storage?.local?.set?.({ lastAutoRecheck: record }).catch?.(() => {});
    return record;
  } finally {
    if (timer) clearTimeout(timer);
    for (const tabId of [...trackedTabIds]) {
      await ext.tabs?.remove?.(tabId).catch?.(() => {});
      trackedTabIds.delete(tabId);
    }
    await enqueueRecheckTabSync(trackedTabIds);
    recheckInFlight = false;
  }
}
