// lib/collection-sync.mjs — collection sync controller: pending payload builder, preview diff, re-entry guarded start/cancel sync, and session snapshot persistence.
import { dateCutoff, eligibleDate, ext, isBlacklisted, isExcluded, loadSettings, resolveCalendarId, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { buildGoogleEvents, buildGoogleExamEvents } from './export.mjs';
import { newJobId, recoverExpiredSyncJob } from './schedule-ui.mjs';

export { recoverExpiredSyncJob };

const SESSION_TTL_MS = 60 * 60 * 1000;

function formatBreakdownDetails(breakdown) {
  if (!breakdown || typeof breakdown !== 'object') return '';
  const map = [
    ['room', 'collection.diffDetailRoom'],
    ['time', 'collection.diffDetailTime'],
    ['note', 'collection.diffDetailNote'],
    ['color', 'collection.diffDetailColor'],
    ['title', 'collection.diffDetailTitle'],
    ['reminder', 'collection.diffDetailReminder']
  ];
  const parts = [];
  for (const [key, trKey] of map) {
    if (breakdown[key] > 0) parts.push(tr(trKey, { count: breakdown[key] }));
  }
  return parts.join(', ');
}

function weekPayload(week, cutoff, settings) {
  return {
    calendarId: resolveCalendarId('class', settings),
    range: week.range,
    complete: week.complete === true,
    events: buildGoogleEvents(week.classes.filter(cls => !isExcluded(cls, cutoff, settings)), settings)
  };
}

function examPayload(tab, cutoff, settings) {
  const eligible = tab.exams.filter(ex => eligibleDate(ex.start.slice(0, 10), cutoff) && !isBlacklisted(ex, settings));
  return {
    calendarId: resolveCalendarId('exam', settings),
    termId: tab.termId,
    examKind: tab.kind,
    complete: tab.complete === true,
    events: buildGoogleExamEvents(eligible, settings)
  };
}

export function createCollectionSync({
  getMode,
  getWeeks,
  getExamTabs,
  getScopeSnapshot = () => null,
  getSettings = () => SETTINGS,
  setStatus,
  setPreviewDiffMap,
  refreshCurrentPreviews,
  onRender
}) {
  const syncedClassPayloads = new Map();
  const syncedExamPayloads = new Map();
  let syncing = false;
  let previewing = false;
  let activeJobId = null;
  let activePendingMap = new Map();

  function isWeekSynced(index, cutoff) {
    const week = getWeeks()[index];
    return Boolean(week) && syncedClassPayloads.get(index) === JSON.stringify(weekPayload(week, cutoff, getSettings()));
  }

  function isExamTabSynced(index, cutoff) {
    const tab = getExamTabs()[index];
    return Boolean(tab) && syncedExamPayloads.get(index) === JSON.stringify(examPayload(tab, cutoff, getSettings()));
  }

  async function readSessionSnapshot() {
    if (!ext.storage?.session?.get) return null;
    try {
      const r = await ext.storage.session.get('lastCollection');
      const snap = r?.lastCollection;
      if (!snap || typeof snap.ts !== 'number' || Date.now() - snap.ts > SESSION_TTL_MS) return null;
      return snap;
    } catch {
      return null;
    }
  }

  function persistSession() {
    if (!ext.storage?.session?.set) return;
    const scope = typeof getScopeSnapshot === 'function' ? getScopeSnapshot() : null;
    ext.storage.session.set({
      lastCollection: {
        ts: Date.now(),
        weeks: getWeeks(),
        examTabs: getExamTabs(),
        ...(scope ? { scope } : {}),
        syncedClassPayloads: [...syncedClassPayloads.entries()],
        syncedExamPayloads: [...syncedExamPayloads.entries()]
      }
    }).catch?.(() => {});
  }

  function hydrateSyncedPayloads(snap) {
    syncedClassPayloads.clear();
    syncedExamPayloads.clear();
    for (const [k, v] of (snap?.syncedClassPayloads || [])) syncedClassPayloads.set(k, v);
    for (const [k, v] of (snap?.syncedExamPayloads || [])) syncedExamPayloads.set(k, v);
  }

  function clearSyncedPayloads(kind = 'all') {
    if (kind === 'classes' || kind === 'all') syncedClassPayloads.clear();
    if (kind === 'exams' || kind === 'all') syncedExamPayloads.clear();
  }

  function buildPendingRequest(cutoff) {
    const settings = getSettings();
    if (getMode() === 'exams') {
      const pending = getExamTabs()
        .map((tab, index) => ({ index, payload: examPayload(tab, cutoff, settings) }))
        .filter(({ index, payload }) => payload.complete && syncedExamPayloads.get(index) !== JSON.stringify(payload));
      return {
        pending,
        messageBase: { kind: 'exams', calendarId: resolveCalendarId('exam', settings), tabs: pending.map(({ index, payload }) => ({ index, ...payload })) }
      };
    }
    const pending = getWeeks()
      .map((week, index) => ({ index, payload: weekPayload(week, cutoff, settings) }))
      .filter(({ index, payload }) => syncedClassPayloads.get(index) !== JSON.stringify(payload));
    return {
      pending,
      messageBase: { kind: 'classes', calendarId: resolveCalendarId('class', settings), weeks: pending.map(({ index, payload }) => ({ index, ...payload })) }
    };
  }

  async function previewDiff() {
    if (previewing || syncing) return;
    previewing = true;
    onRender();
    try {
      await loadSettings();
      const settings = getSettings();
      const cutoff = dateCutoff(settings);
      if (!settings.clientId) {
        await ext.runtime.openOptionsPage();
        return;
      }
      const { pending, messageBase } = buildPendingRequest(cutoff);
      if (!pending.length) {
        setStatus('success', tr(getMode() === 'exams' ? 'exam.synced' : 'collection.allSynced'));
        return;
      }
      setStatus('loading', tr('collection.previewing'));
      const res = await ext.runtime.sendMessage({ type: 'sync:preview', ...messageBase });
      if (res?.error) throw new Error(res.error);
      const c = res?.counts || { created: 0, updated: 0, unchanged: 0, deleted: 0 };
      setPreviewDiffMap(res?.itemDiffs && typeof res.itemDiffs === 'object' ? res.itemDiffs : Object.create(null));
      refreshCurrentPreviews(false);
      const totalChanges = c.created + c.updated + c.deleted;
      if (!totalChanges) {
        setStatus('success', tr('collection.previewUpToDate', c));
      } else {
        const summary = tr('collection.previewSummary', c);
        const details = formatBreakdownDetails(res?.breakdown);
        setStatus('success', details ? tr('collection.previewBreakdown', { summary, details }) : summary);
      }
    } catch (error) {
      setStatus('error', tr('common.errorPrefix', { msg: error.message }));
    } finally {
      previewing = false;
      onRender();
    }
  }

  async function startSync() {
    if (syncing || previewing) return;
    syncing = true;
    onRender();
    try {
      await loadSettings();
      const settings = getSettings();
      const cutoff = dateCutoff(settings);
      refreshCurrentPreviews(false);
      if (!settings.clientId) {
        await ext.runtime.openOptionsPage();
        syncing = false;
        onRender();
        return;
      }

      const { pending, messageBase } = buildPendingRequest(cutoff);
      if (!pending.length) {
        setStatus('success', tr(getMode() === 'exams' ? 'exam.synced' : 'collection.allSynced'));
        syncing = false;
        onRender();
        return;
      }

      setStatus('loading', tr('sync.syncing'));
      const jobId = newJobId('job');
      activeJobId = jobId;
      activePendingMap = new Map(pending.map(entry => [entry.index, entry]));
      const result = await ext.runtime.sendMessage({
        type: 'sync:start',
        jobId,
        ...messageBase
      });

      if (result && result.started === true) return;
      if (result && result.started === false) {
        throw new Error(tr(result.reason === 'busy' ? 'sync.alreadyRunning' : 'sync.cannotStart'));
      }
      activeJobId = null;
      syncing = false;
      onRender();
    } catch (error) {
      activeJobId = null;
      syncing = false;
      setStatus('error', tr('common.errorPrefix', { msg: error.message }));
      onRender();
    }
  }

  function cancelSync() {
    if (activeJobId) ext.runtime.sendMessage({ type: 'sync:cancel', jobId: activeJobId }).catch(() => {});
  }

  function handleSyncJobUpdate(job) {
    if (!job || !activeJobId || job.jobId !== activeJobId) return false;
    const targetMap = job.kind === 'exams' ? syncedExamPayloads : syncedClassPayloads;
    for (const idx of (job.completedIndices || [])) {
      const entry = activePendingMap.get(idx);
      if (entry) targetMap.set(idx, JSON.stringify(entry.payload));
    }
    if (job.state === 'running') {
      if (job.msg) setStatus('loading', job.msg);
      onRender();
    } else if (job.state === 'done') {
      activeJobId = null;
      syncing = false;
      setPreviewDiffMap(Object.create(null));
      refreshCurrentPreviews(false);
      persistSession();
      const detail = typeof job.summary === 'string' ? job.summary.replace(/^[^✓]*✓\s*/, '') : '';
      const baseMsg = tr(job.kind === 'exams' ? 'exam.synced' : 'collection.allSynced');
      if (job.kind === 'exams' && getExamTabs().some(tab => !tab.complete)) setStatus('error', tr('exam.partialRead'));
      else setStatus('success', detail ? baseMsg + ' ' + detail : baseMsg);
      onRender();
    } else if (job.state === 'cancelled') {
      activeJobId = null;
      syncing = false;
      persistSession();
      setStatus('idle', tr('sync.cancelled'));
      onRender();
    } else if (job.state === 'error') {
      activeJobId = null;
      syncing = false;
      persistSession();
      setStatus('error', tr('common.errorPrefix', { msg: job.error || job.msg || '' }));
      onRender();
    }
    return true;
  }

  return {
    isSyncing: () => syncing,
    isPreviewing: () => previewing,
    isBusy: () => syncing || previewing,
    isWeekSynced,
    isExamTabSynced,
    readSessionSnapshot,
    persistSession,
    hydrateSyncedPayloads,
    clearSyncedPayloads,
    buildPendingRequest,
    previewDiff,
    startSync,
    cancelSync,
    handleSyncJobUpdate
  };
}
