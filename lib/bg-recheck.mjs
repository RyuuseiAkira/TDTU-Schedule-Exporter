// lib/bg-recheck.mjs — silent background schedule auto-recheck, diffing, alert persistence, and optional notifications.
import { ext, loadSettings, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { collectWeeks } from './collector.mjs';
import { diffCachedSchedules, loadCachedSchedule, saveCachedSchedule } from './analytics.mjs';

export const AUTO_RECHECK_ALARM_NAME = 'tdtu-auto-recheck';
export const AUTO_RECHECK_NOTIF_ID = 'tdtu-schedule-change';
export const MIN_RECHECK_GAP_MS = 30 * 60 * 1000;
const MAX_SILENT_WEEKS = 4;

let recheckInFlight = false;
let notifClickBound = false;

export function bindNotificationClickHandler(onClearAlert = null) {
  if (notifClickBound || !ext.notifications?.onClicked?.addListener) return false;
  notifClickBound = true;
  ext.notifications.onClicked.addListener(async notifId => {
    if (notifId !== AUTO_RECHECK_NOTIF_ID) return;
    try {
      await ext.notifications?.clear?.(notifId);
      if (typeof onClearAlert === 'function') {
        await onClearAlert();
      } else {
        await ext.storage?.local?.remove?.('scheduleAlert');
      }
      const baseUrl = ext.runtime.getURL('collection.html');
      const existing = await ext.tabs.query({ url: baseUrl + '*' }).catch(() => []);
      if (existing && existing.length) {
        await ext.tabs.update(existing[0].id, { active: true });
      } else {
        await ext.tabs.create({ url: baseUrl });
      }
    } catch {}
  });
  return true;
}

function formatRecheckSummary(diff) {
  if (!diff || !diff.totalChanges) return '';
  const parts = [];
  if (diff.roomChanges?.length) {
    parts.push(tr(diff.roomChanges.length === 1 ? 'collection.changeRooms' : 'collection.changeRoomsPlural', { count: diff.roomChanges.length }));
  }
  if (diff.periodChanges?.length) {
    parts.push(tr('collection.changePeriods', { count: diff.periodChanges.length }));
  }
  if (diff.newlyAbsent?.length) {
    parts.push(tr('collection.changeAbsent', { count: diff.newlyAbsent.length }));
  }
  if (diff.newlyMakeup?.length) {
    parts.push(tr('collection.changeMakeup', { count: diff.newlyMakeup.length }));
  }
  if (diff.added?.length) {
    parts.push(tr('collection.changeAdded', { count: diff.added.length }));
  }
  if (diff.removed?.length) {
    parts.push(tr('collection.changeRemoved', { count: diff.removed.length }));
  }
  return parts.join(', ');
}

export async function syncAutoRecheckAlarm() {
  await loadSettings();
  const hours = Number(SETTINGS.autoRecheckHours) || 0;
  if (!ext.alarms) return { scheduled: false };
  try {
    if (hours > 0) {
      const periodInMinutes = hours * 60;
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
  now = Date.now(),
  timeoutMs = 60000
} = {}) {
  if (recheckInFlight || isBusy()) {
    return { status: 'skipped', reason: 'busy' };
  }
  recheckInFlight = true;
  const createdTabIds = new Set();
  let timer = null;

  try {
    await loadSettings();
    if (!force && !(Number(SETTINGS.autoRecheckHours) > 0)) {
      return { status: 'skipped', reason: 'disabled' };
    }

    if (!force) {
      try {
        const stored = await ext.storage?.local?.get?.('lastAutoRecheck');
        const prevTs = Number(stored?.lastAutoRecheck?.ts) || 0;
        if (prevTs > 0 && now - prevTs < MIN_RECHECK_GAP_MS) {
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
    const diff = diffCachedSchedules(prevCache?.classes || [], nextClasses);
    await saveCachedSchedule({
      classes: nextClasses,
      replaceRanges: weeks.map(w => w.range)
    });

    const summary = formatRecheckSummary(diff);
    const total = Number(diff?.totalChanges) || 0;
    const record = { ts: now, status: 'ok', changesCount: total, summary };
    await ext.storage?.local?.set?.({ lastAutoRecheck: record }).catch?.(() => {});

    if (total > 0) {
      const alert = { kind: 'changes', total, summary, ts: now };
      await ext.storage?.local?.set?.({ scheduleAlert: alert }).catch?.(() => {});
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
    }
    return record;
  } catch (err) {
    const code = err?.code || '';
    const skippedReason = code === 'SILENT_VAULT_LOCKED'
      ? 'vault_locked'
      : code === 'SILENT_INTERACTION_REQUIRED'
        ? 'needs_interaction'
        : code === 'SILENT_AUTH_REQUIRED'
          ? 'auth_required'
          : '';
    const record = skippedReason
      ? { ts: now, status: 'skipped', reason: skippedReason, changesCount: 0, summary: '' }
      : { ts: now, status: 'error', reason: err?.message || 'recheck_failed', changesCount: 0, summary: '' };
    await ext.storage?.local?.set?.({ lastAutoRecheck: record }).catch?.(() => {});
    return record;
  } finally {
    if (timer) clearTimeout(timer);
    for (const tabId of createdTabIds) {
      await ext.tabs?.remove?.(tabId).catch?.(() => {});
    }
    recheckInFlight = false;
  }
}
