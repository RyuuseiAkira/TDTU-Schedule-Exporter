// lib/sync-runner.mjs — Google Calendar sync job execution, preview, purge, and history persistence.
import {
  CALENDAR_ID_RE, CLIENT_ID_RE, MAX_PURGE, MAX_SYNC_HISTORY,
  MAX_WEEKS_TO_COLLECT, STATUS_THROTTLE_MS, SYNC_JOB_LEASE_MS
} from './config.mjs';
import {
  dateCutoff, ext, loadSettings, resolveCalendarId, SETTINGS, vietnamDate
} from './shared.mjs';
import { tr } from './i18n.mjs';
import { withAuthRetry } from './google-auth.mjs';
import {
  applySyncPlan, calendarRequest, emptyBreakdown, formatSyncSummary, mergeContiguousWeeks,
  planClassSync, planExamSync, prepareClassSync, prepareExamSync,
  purgeOwnedEvents, scanOwnedEvents, validRange
} from './sync-engine.mjs';

let lastRunningSyncWrite = 0;
let lastJobProgressWrite = 0;
let syncWriteChain = Promise.resolve();
let syncWriteSeq = 0;
let jobWriteChain = Promise.resolve();
let jobWriteSeq = 0;
const terminalJobIds = new Set();

export function nextId(prefix) {
  const uid = globalThis.crypto?.randomUUID?.() || (Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  return `${prefix}-${uid}`;
}

export async function recordSyncHistory(entry) {
  const ts = Number.isFinite(entry?.ts) ? entry.ts : Date.now();
  const record = {
    id: String(entry?.id || nextId(entry?.action || 'sync')),
    ts,
    kind: String(entry?.kind || 'classes'),
    action: entry?.action === 'purge' ? 'purge' : 'sync',
    calendarId: String(entry?.calendarId || ''),
    counts: {
      created: Number(entry?.counts?.created) || 0,
      updated: Number(entry?.counts?.updated) || 0,
      unchanged: Number(entry?.counts?.unchanged) || 0,
      deleted: Number(entry?.counts?.deleted) || 0
    },
    state: String(entry?.state || 'done'),
    error: entry?.error ? String(entry.error) : ''
  };
  try {
    const stored = await ext.storage?.local?.get?.('syncHistory');
    const prev = Array.isArray(stored?.syncHistory) ? stored.syncHistory : [];
    const next = [record, ...prev].slice(0, MAX_SYNC_HISTORY);
    await ext.storage?.local?.set?.({ syncHistory: next });
    return next;
  } catch {
    return [record];
  }
}

function setSync(state, msg, badge, force = false) {
  const now = Date.now();
  if (state === 'running' && !badge && !force && now - lastRunningSyncWrite < STATUS_THROTTLE_MS) {
    return Promise.resolve();
  }
  lastRunningSyncWrite = state === 'running' ? now : 0;
  const seq = ++syncWriteSeq;
  const run = syncWriteChain.then(async () => {
    if (state === 'running' && syncWriteSeq > seq) return;
    if (ext.action && typeof ext.action.setBadgeText === 'function') {
      if (badge) {
        ext.action.setBadgeText({ text: state === 'done' ? '✓' : state === 'cancelled' ? '' : '!' });
      } else if (state === 'running') {
        ext.action.setBadgeText({ text: '' });
      }
    }
    await ext.storage?.local?.set?.({ syncStatus: { state, msg, ts: now } });
  }).catch(() => {});
  syncWriteChain = run;
  return run;
}

function writeSyncJob(job, throttle = false) {
  const now = Date.now();
  if (throttle && job.state === 'running' && now - lastJobProgressWrite < STATUS_THROTTLE_MS) {
    return Promise.resolve();
  }
  if (job.state === 'running' && job.jobId && terminalJobIds.has(job.jobId)) {
    return Promise.resolve();
  }
  if (job.state !== 'running' && job.jobId) {
    terminalJobIds.add(job.jobId);
    if (terminalJobIds.size > 50) {
      terminalJobIds.delete(terminalJobIds.values().next().value);
    }
  }
  lastJobProgressWrite = job.state === 'running' ? now : 0;
  const seq = ++jobWriteSeq;
  const run = jobWriteChain.then(async () => {
    if (job.state === 'running' && (jobWriteSeq > seq || (job.jobId && terminalJobIds.has(job.jobId)))) {
      return;
    }
    await ext.storage?.local?.set?.({
      syncJob: {
        ...job,
        ts: now,
        leaseUntil: job.state === 'running' ? now + SYNC_JOB_LEASE_MS : 0
      }
    });
  }).catch(() => {});
  jobWriteChain = run;
  return run;
}

function validateCalendarSettings() {
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  if (!CALENDAR_ID_RE.test(SETTINGS.calendarId || 'primary')) throw new Error(tr('sync.errCalendarId'));
  if (SETTINGS.examCalendarId && !CALENDAR_ID_RE.test(SETTINGS.examCalendarId)) {
    throw new Error(tr('sync.errCalendarId'));
  }
}

// Validate & normalize incoming sync:start / sync:preview payload into prepared chunks BEFORE OAuth.
function preparePayloadUnits(payload, cutoff) {
  if (!payload || typeof payload !== 'object') throw new Error(tr('sync.errData'));
  const selectedCalendar = resolveCalendarId(payload.kind === 'exams' ? 'exam' : 'class', SETTINGS);
  if (payload.calendarId && payload.calendarId !== selectedCalendar) throw new Error(tr('sync.errCalendarId'));
  if (payload.kind === 'classes') {
    if (!Array.isArray(payload.weeks) || !payload.weeks.length || payload.weeks.length > MAX_WEEKS_TO_COLLECT) {
      throw new Error(tr('sync.errData'));
    }
    // Validate each week's range & events array before mergeContiguousWeeks sorts them.
    for (const w of payload.weeks) {
      if (!w || !validRange(w.range) || !Array.isArray(w.events)) {
        throw new Error(tr('sync.errRange'));
      }
    }
    const chunks = mergeContiguousWeeks(payload.weeks);
    return {
      mode: 'classes',
      units: chunks.map(chunk => ({
        kind: 'class',
        calendarId: selectedCalendar,
        indices: chunk.weekIndices,
        rawEvents: chunk.events,
        rawRange: chunk.range,
        prepared: prepareClassSync({ rawEvents: chunk.events, rawRange: chunk.range, cutoff, complete: chunk.complete })
      }))
    };
  }
  if (payload.kind === 'classWeek') {
    const prepared = prepareClassSync({ rawEvents: payload.events, rawRange: payload.range, cutoff, complete: payload.complete });
    return {
      mode: 'classWeek',
      units: [{
        kind: 'class',
        calendarId: selectedCalendar,
        indices: [0],
        rawEvents: payload.events,
        rawRange: payload.range,
        prepared
      }]
    };
  }
  if (payload.kind === 'exams') {
    const tabs = Array.isArray(payload.tabs) ? payload.tabs : [{
      index: 0,
      termId: payload.termId,
      examKind: payload.examKind,
      complete: payload.complete,
      events: payload.events
    }];
    if (!tabs.length || tabs.length > 6) throw new Error(tr('sync.errData'));
    return {
      mode: 'exams',
      units: tabs.map((tab, pos) => ({
        kind: 'exam',
        calendarId: selectedCalendar,
        indices: [tab?.index ?? pos],
        termId: tab?.termId,
        examKind: tab?.examKind,
        rawEvents: tab?.events,
        prepared: prepareExamSync({ rawEvents: tab?.events, cutoff, termId: tab?.termId, examKind: tab?.examKind, complete: tab?.complete === true })
      }))
    };
  }
  throw new Error(tr('sync.errData'));
}

export async function previewSync(payload) {
  await loadSettings();
  validateCalendarSettings();
  const cutoff = dateCutoff(SETTINGS);
  const { units } = preparePayloadUnits(payload, cutoff);

  const empty = {
    counts: { created: 0, updated: 0, unchanged: 0, deleted: 0 },
    breakdown: emptyBreakdown(),
    itemDiffs: {}
  };
  if (units.every(u => u.prepared.skipAll)) return empty;

  return withAuthRetry(async token => {
    // Fresh accumulators per auth attempt so a mid-batch 401 retry never double-counts prior chunks.
    const counts = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
    const breakdown = emptyBreakdown();
    const itemDiffs = {};
    for (const unit of units) {
      const apiCall = (method, path, body, signal) =>
        calendarRequest(fetch, unit.calendarId, token, method, path, body, signal);
      const plan = unit.kind === 'exam'
        ? await planExamSync({ rawEvents: unit.rawEvents, cutoff, termId: unit.termId, examKind: unit.examKind, apiCall, prepared: unit.prepared })
        : await planClassSync({ rawEvents: unit.rawEvents, rawRange: unit.rawRange, cutoff, apiCall, prepared: unit.prepared });
      counts.created += plan.counts.created;
      counts.updated += plan.counts.updated;
      counts.unchanged += plan.counts.unchanged;
      counts.deleted += plan.counts.deleted;
      if (plan.breakdown) {
        for (const k of Object.keys(breakdown)) breakdown[k] += plan.breakdown[k] || 0;
      }
      if (plan.itemDiffs) Object.assign(itemDiffs, plan.itemDiffs);
    }
    return { counts, breakdown, itemDiffs };
  }, { silent: true });
}

function resolvePurgeTargets(kindFilter) {
  const safeKind = kindFilter === 'class' || kindFilter === 'exam' ? kindFilter : 'all';
  const classCal = resolveCalendarId('class', SETTINGS);
  const examCal = resolveCalendarId('exam', SETTINGS);
  if (safeKind === 'class') return [{ calendarId: classCal, kindFilter: 'class' }];
  if (safeKind === 'exam') return [{ calendarId: examCal, kindFilter: 'exam' }];
  if (classCal === examCal) return [{ calendarId: classCal, kindFilter: 'all' }];
  return [
    { calendarId: classCal, kindFilter: 'class' },
    { calendarId: examCal, kindFilter: 'exam' }
  ];
}

export async function scanSyncedEvents({ scope = 'upcoming', kind = 'all', signal = undefined } = {}) {
  await loadSettings();
  validateCalendarSettings();
  const cutoff = scope === 'all' ? '' : vietnamDate();
  const targets = resolvePurgeTargets(kind);

  return withAuthRetry(async token => {
    let classes = 0;
    let exams = 0;
    const perCalendar = [];
    for (const target of targets) {
      const apiCall = (method, path, body, sig) =>
        calendarRequest(fetch, target.calendarId, token, method, path, body, sig || signal);
      const events = await scanOwnedEvents(apiCall, { kindFilter: target.kindFilter, cutoff, signal });
      for (const ev of events) {
        if (ev.kind === 'exam') exams++;
        else classes++;
      }
      perCalendar.push({ calendarId: target.calendarId, eventIds: events.map(e => e.id) });
    }
    return { total: classes + exams, classes, exams, perCalendar };
  }, { silent: true, signal });
}

export async function executePurgeSyncedEvents({ scope = 'upcoming', kind = 'all', perCalendar, signal = undefined } = {}) {
  await loadSettings();
  const cutoff = scope === 'all' ? '' : vietnamDate();
  const targets = resolvePurgeTargets(kind);
  const historyKind = kind === 'class' || kind === 'exam' ? kind : 'all';
  const calendarId = targets.map(t => t.calendarId).join(', ');

  let deleted = 0;
  try {
    validateCalendarSettings();
    if (!Array.isArray(perCalendar) || perCalendar.length !== targets.length) throw new Error(tr('settings.purgeChanged'));
    const approved = new Map(perCalendar.map(item => [item.calendarId, new Set(item.eventIds)]));
    await withAuthRetry(async token => {
      // Scan every target calendar first so the combined MAX_PURGE safety guard runs before any DELETE.
      const planned = [];
      let totalFound = 0;
      for (const target of targets) {
        const apiCall = (method, path, body, sig) =>
          calendarRequest(fetch, target.calendarId, token, method, path, body, sig || signal);
        const events = await scanOwnedEvents(apiCall, { kindFilter: target.kindFilter, cutoff, signal });
        totalFound += events.length;
        const remaining = approved.get(target.calendarId);
        if (remaining?.size !== events.length || events.some(e => !remaining.has(e.id))) {
          throw new Error(tr('settings.purgeChanged'));
        }
        if (events.length) planned.push({ apiCall, remaining, eventIds: events.map(e => e.id) });
      }
      if (totalFound > MAX_PURGE) {
        throw new Error(tr('sync.errDeleteGuard', { count: totalFound, max: MAX_PURGE }));
      }
      for (const item of planned) {
        await purgeOwnedEvents(item.apiCall, item.eventIds, {
          signal,
          onDeleted: id => { item.remaining.delete(id); deleted++; },
          onMissing: id => { item.remaining.delete(id); }
        });
      }
    }, { silent: true, signal });
  } catch (error) {
    const cancelled = error?.name === 'AbortError' || signal?.aborted;
    if (deleted > 0) {
      try {
        await ext.storage?.local?.set?.({ purgeEpoch: Date.now() });
        await ext.storage?.session?.remove?.('lastCollection');
      } catch {}
    }
    await recordSyncHistory({
      id: nextId('purge'),
      ts: Date.now(),
      kind: historyKind,
      action: 'purge',
      calendarId,
      counts: { created: 0, updated: 0, unchanged: 0, deleted },
      state: cancelled ? 'cancelled' : 'error',
      error: cancelled ? '' : (error?.message || String(error))
    });
    throw error;
  }

  try {
    await Promise.all([syncWriteChain, jobWriteChain]);
    await ext.storage?.local?.remove?.(['syncStatus', 'syncJob']);
    await ext.storage?.local?.set?.({ purgeEpoch: Date.now() });
    await ext.storage?.session?.remove?.('lastCollection');
  } catch {}
  if (ext.action && typeof ext.action.setBadgeText === 'function') {
    ext.action.setBadgeText({ text: '' });
  }
  await recordSyncHistory({
    id: nextId('purge'),
    ts: Date.now(),
    kind: historyKind,
    action: 'purge',
    calendarId,
    counts: { created: 0, updated: 0, unchanged: 0, deleted },
    state: 'done',
    error: ''
  });
  return { deleted };
}

export async function runSyncJob(jobId, payload, signal = undefined) {
  const completedIndices = [];
  const totals = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
  const chunkTotals = new Map();
  let nextUnitIndex = 0;
  let targetCalendarId = '';
  let jobEnded = false;
  terminalJobIds.delete(jobId);

  const throwIfAborted = () => {
    if (!signal?.aborted) return;
    const abortErr = new Error(tr('sync.cancelled'));
    abortErr.name = 'AbortError';
    throw abortErr;
  };

  try {
    throwIfAborted();
    await loadSettings();
    throwIfAborted();
    const cutoff = dateCutoff(SETTINGS);
    targetCalendarId = resolveCalendarId(payload?.kind === 'exams' ? 'exam' : 'class', SETTINGS);
    validateCalendarSettings();
    const { units } = preparePayloadUnits(payload, cutoff);
    if (units[0]?.calendarId) targetCalendarId = units[0].calendarId;
    writeSyncJob({ jobId, kind: payload.kind, state: 'running', completedIndices: [], msg: tr('sync.checking') });

    if (units.every(u => u.prepared.skipAll)) {
      jobEnded = true;
      for (const u of units) completedIndices.push(...u.indices);
      const summary = formatSyncSummary(totals);
      await setSync('done', summary, true, true);
      await writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices, totals, summary, msg: summary });
      await recordSyncHistory({
        id: jobId,
        ts: Date.now(),
        kind: payload.kind,
        action: 'sync',
        calendarId: targetCalendarId,
        counts: { ...totals },
        state: 'done',
        error: ''
      });
      return { completed: completedIndices.length, completedIndices, ...totals, summary };
    }

    await withAuthRetry(async token => {
      // Resume from nextUnitIndex on 401 retry so already-completed chunks are never re-run or double-counted.
      for (; nextUnitIndex < units.length; nextUnitIndex++) {
        const unit = units[nextUnitIndex];
        const apiCall = (method, path, body, sig) =>
          calendarRequest(fetch, unit.calendarId, token, method, path, body, sig || signal);
        throwIfAborted();
        const plan = unit.kind === 'exam'
          ? await planExamSync({ rawEvents: unit.rawEvents, cutoff, termId: unit.termId, examKind: unit.examKind, apiCall, prepared: unit.prepared, signal })
          : await planClassSync({ rawEvents: unit.rawEvents, rawRange: unit.rawRange, cutoff, apiCall, prepared: unit.prepared, signal });

        let chunk = chunkTotals.get(nextUnitIndex);
        if (!chunk) {
          chunk = { created: 0, updated: 0, deleted: 0 };
          chunkTotals.set(nextUnitIndex, chunk);
        }
        const priorWrites = chunk.created + chunk.updated;
        const counts = await applySyncPlan(plan, apiCall, {
          signal,
          counts: chunk,
          onProgress: (done, total) => {
            if (jobEnded || signal?.aborted) return;
            const msg = tr('sync.progress', { done, total });
            setSync('running', msg);
            writeSyncJob({ jobId, kind: payload.kind, state: 'running', completedIndices: [...completedIndices], msg }, true);
          }
        });
        totals.created += chunk.created;
        totals.updated += chunk.updated;
        totals.unchanged += Math.max(0, counts.unchanged - priorWrites);
        totals.deleted += chunk.deleted;
        chunkTotals.delete(nextUnitIndex);
        completedIndices.push(...unit.indices);
        if (!jobEnded && !signal?.aborted) {
          writeSyncJob({
            jobId,
            kind: payload.kind,
            state: 'running',
            completedIndices: [...completedIndices],
            totals: { ...totals },
            msg: tr('sync.syncing')
          });
        }
      }
    }, {
      signal,
      onStatus: key => {
        if (!jobEnded && !signal?.aborted) setSync('running', tr(key), false, true);
      }
    });
  } catch (error) {
    jobEnded = true;
    for (const chunk of chunkTotals.values()) {
      totals.created += chunk.created;
      totals.updated += chunk.updated;
      totals.deleted += chunk.deleted;
    }
    chunkTotals.clear();
    const cancelled = error?.name === 'AbortError' || signal?.aborted;
    const msg = cancelled ? tr('sync.cancelled') : tr('common.errorPrefix', { msg: error.message });
    const state = cancelled ? 'cancelled' : 'error';
    await setSync(state, msg, !cancelled, true);
    await writeSyncJob({
      jobId,
      kind: payload?.kind || 'classes',
      state,
      completedIndices: [...completedIndices],
      totals: { ...totals },
      error: cancelled ? '' : error.message,
      msg
    });
    await recordSyncHistory({
      id: jobId,
      ts: Date.now(),
      kind: payload?.kind || 'classes',
      action: 'sync',
      calendarId: targetCalendarId,
      counts: { ...totals },
      state,
      error: cancelled ? '' : error.message
    });
    return { completed: completedIndices.length, completedIndices, ...totals, cancelled, error: cancelled ? undefined : error.message };
  }

  jobEnded = true;
  const summary = formatSyncSummary(totals);
  await setSync('done', summary, true, true);
  await writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices: [...completedIndices], totals: { ...totals }, summary, msg: summary });
  await recordSyncHistory({
    id: jobId,
    ts: Date.now(),
    kind: payload.kind,
    action: 'sync',
    calendarId: targetCalendarId,
    counts: { ...totals },
    state: 'done',
    error: ''
  });
  return { completed: completedIndices.length, completedIndices, ...totals, summary };
}
