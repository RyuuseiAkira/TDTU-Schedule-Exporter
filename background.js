// background.js — MV3 ES-module service worker / event page for TDTU Schedule Exporter (v3 Job Protocol).
import {
  API_TIMEOUT_MS, CALENDAR_ID_RE, CALENDAR_LIST_SCOPE, CLIENT_ID_RE, MAX_PURGE,
  MAX_SYNC_HISTORY, MAX_WEEKS_TO_COLLECT, SCOPE, STATUS_THROTTLE_MS, SYNC_JOB_LEASE_MS,
  TOKEN_EXPIRY_BUFFER_MS
} from './lib/config.mjs';
import {
  dateCutoff, ext, loadSettings, resolveCalendarId, schedulePage, SETTINGS, vietnamDate
} from './lib/shared.mjs';
import { tr } from './lib/i18n.mjs';
import {
  applySyncPlan, calendarRequest, formatSyncSummary, mergeContiguousWeeks,
  planClassSync, planExamSync, prepareClassSync, prepareExamSync,
  purgeOwnedEvents, scanOwnedEvents, validRange
} from './lib/sync-engine.mjs';

const FRESHNESS_ALARM_NAME = 'tdtu-freshness-check';
const FRESHNESS_PERIOD_MINUTES = 360;
const DAY_MS = 86400000;

let activeJob = null; // { jobId, controller }
let previewInFlight = false;
let lastRunningSyncWrite = 0;
let lastJobProgressWrite = 0;
let memoryAuth = null; // fallback if storage.session is unavailable
let staleBadgeActive = false;

async function clearStaleBadge() {
  if (!ext.action || typeof ext.action.setBadgeText !== 'function') return;
  if (typeof ext.action.getBadgeText === 'function') {
    try {
      const current = await ext.action.getBadgeText({});
      if (current === '•') ext.action.setBadgeText({ text: '' });
      staleBadgeActive = false;
      return;
    } catch {}
  }
  if (staleBadgeActive) {
    ext.action.setBadgeText({ text: '' });
    staleBadgeActive = false;
  }
}

export async function syncFreshnessAlarm() {
  await loadSettings();
  const days = Number(SETTINGS.freshnessDays) || 0;
  if (!ext.alarms) return { scheduled: false };
  try {
    if (days > 0) {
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

export async function checkScheduleFreshness(now = Date.now()) {
  await loadSettings();
  const days = Number(SETTINGS.freshnessDays) || 0;
  let cached = null;
  try {
    const stored = await ext.storage?.local?.get?.('cachedSchedule');
    cached = stored?.cachedSchedule || null;
  } catch {}

  const updatedAt = Number(cached?.updatedAt) || 0;
  const ageMs = now - updatedAt;
  if (days > 0 && updatedAt > 0 && ageMs >= days * DAY_MS) {
    const daysOld = Math.floor(ageMs / DAY_MS);
    const alert = { kind: 'stale', daysOld, ts: now };
    try {
      await ext.storage?.local?.set?.({ scheduleAlert: alert });
    } catch {}
    if (!activeJob && ext.action && typeof ext.action.setBadgeText === 'function') {
      ext.action.setBadgeText({ text: '•' });
      staleBadgeActive = true;
    }
    return { stale: true, ...alert };
  }

  try {
    await ext.storage?.local?.remove?.('scheduleAlert');
  } catch {}
  await clearStaleBadge();
  return { stale: false };
}

export async function recordSyncHistory(entry) {
  const ts = Number.isFinite(entry?.ts) ? entry.ts : Date.now();
  const record = {
    id: String(entry?.id || `${entry?.action || 'sync'}-${ts}`),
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

ext.runtime?.onInstalled?.addListener(() => {
  console.log('TDTU Schedule Exporter installed');
  syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
});

ext.runtime?.onStartup?.addListener(() => {
  syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
});

ext.alarms?.onAlarm?.addListener(alarm => {
  if (alarm?.name === FRESHNESS_ALARM_NAME) {
    checkScheduleFreshness().catch(() => {});
  }
});

ext.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName && areaName !== 'local') return;
  if (changes?.settings) {
    syncFreshnessAlarm().then(() => checkScheduleFreshness()).catch(() => {});
  }
  if (changes?.cachedSchedule) {
    Promise.resolve(ext.storage?.local?.remove?.('scheduleAlert')).catch(() => {});
    clearStaleBadge().catch(() => {});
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
  if (message?.type === 'calendar:list') {
    if (!isAllowedSender(sender, ['options.html'])) return false;
    listWritableCalendars()
      .then(calendars => sendResponse({ calendars }))
      .catch(error => sendResponse({ error: error.message }));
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
    if (activeJob || previewInFlight) {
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
    if (activeJob || previewInFlight) {
      sendResponse({ error: tr('sync.alreadyRunning') });
      return false;
    }
    const jobId = 'purge-' + Date.now();
    const controller = new AbortController();
    activeJob = { jobId, controller };
    executePurgeSyncedEvents({ scope: message.scope, kind: message.kind, signal: controller.signal })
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

  if (!isAllowedSender(sender, ['popup.html', 'collection.html'])) return false;

  if (message?.type === 'sync:cancel') {
    if (activeJob && (!message.jobId || activeJob.jobId === message.jobId)) {
      activeJob.controller.abort();
      sendResponse({ cancelled: true, jobId: activeJob.jobId });
    } else {
      sendResponse({ cancelled: false });
    }
    return false;
  }

  if (message?.type === 'sync:preview') {
    if (activeJob || previewInFlight) {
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
    if (activeJob || previewInFlight) {
      sendResponse({ started: false, reason: 'busy' });
      return false;
    }
    const jobId = String(message.jobId || ('job-' + Date.now()));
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

function setSync(state, msg, badge, force = false) {
  const now = Date.now();
  if (state === 'running' && !badge && !force && now - lastRunningSyncWrite < STATUS_THROTTLE_MS) {
    return;
  }
  lastRunningSyncWrite = state === 'running' ? now : 0;
  Promise.resolve(ext.storage.local.set({ syncStatus: { state, msg, ts: now } })).catch(() => {});
  if (ext.action && typeof ext.action.setBadgeText === 'function') {
    if (badge) {
      ext.action.setBadgeText({ text: state === 'done' ? '✓' : state === 'cancelled' ? '' : '!' });
      staleBadgeActive = false;
    } else if (state === 'running') {
      ext.action.setBadgeText({ text: '' });
      staleBadgeActive = false;
    }
  }
}

function writeSyncJob(job, throttle = false) {
  const now = Date.now();
  if (throttle && job.state === 'running' && now - lastJobProgressWrite < STATUS_THROTTLE_MS) {
    return;
  }
  lastJobProgressWrite = job.state === 'running' ? now : 0;
  Promise.resolve(ext.storage.local.set({
    syncJob: {
      ...job,
      ts: now,
      leaseUntil: job.state === 'running' ? now + SYNC_JOB_LEASE_MS : 0
    }
  })).catch(() => {});
}

// ── OAuth Token Caching (RAM-only chrome.storage.session surviving MV3 worker sleep) ──
function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function hasRequiredScopes(grantedList, requiredScopes) {
  const set = new Set(grantedList || []);
  return requiredScopes.every(s => set.has(s));
}

export async function readCachedAuth(clientId, requiredScopes = [SCOPE]) {
  let stored = memoryAuth;
  if (ext.storage?.session?.get) {
    try {
      const r = await ext.storage.session.get('cachedAuth');
      if (r && r.cachedAuth) stored = r.cachedAuth;
    } catch {}
  }
  if (!stored || stored.clientId !== clientId || Date.now() >= stored.expiresAt ||
      !hasRequiredScopes(stored.scopes, requiredScopes)) {
    return null;
  }
  memoryAuth = stored;
  return stored.token;
}

export async function writeCachedAuth(entry) {
  memoryAuth = entry;
  if (ext.storage?.session?.set) {
    try {
      if (entry) await ext.storage.session.set({ cachedAuth: entry });
      else await ext.storage.session.remove('cachedAuth');
    } catch {}
  }
}

export async function clearCachedToken() {
  await writeCachedAuth(null);
}

export async function getToken(forceInteractive = false, requiredScopes = [SCOPE]) {
  if (!forceInteractive) {
    const reusable = await readCachedAuth(SETTINGS.clientId, requiredScopes);
    if (reusable) return reusable;
  }
  const redirect = ext.identity.getRedirectURL();
  const state = randomState();
  const scopeStr = requiredScopes.join(' ');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: SETTINGS.clientId,
    response_type: 'token',
    redirect_uri: redirect,
    scope: scopeStr,
    state
  });
  const res = await ext.identity.launchWebAuthFlow({ url, interactive: true });
  if (!res || !res.startsWith(redirect)) throw new Error(tr('sync.errInvalidAuth'));

  const params = new URLSearchParams(new URL(res).hash.replace(/^#/, ''));
  if (params.get('error')) throw new Error(tr('sync.errDenied', { reason: params.get('error') }));
  if (params.get('state') !== state) throw new Error(tr('sync.errState'));
  const token = params.get('access_token');
  if (!token) throw new Error(tr('sync.errNoToken'));
  if ((params.get('token_type') || 'Bearer').toLowerCase() !== 'bearer') throw new Error(tr('sync.errTokenType'));
  const granted = (params.get('scope') || '').split(/\s+/).filter(Boolean);
  if (!hasRequiredScopes(granted, requiredScopes)) throw new Error(tr('sync.errScope'));
  const parsedExpiry = Number.parseInt(params.get('expires_in') || '', 10);
  const expiresInSec = Number.isFinite(parsedExpiry) ? Math.min(86400, Math.max(60, parsedExpiry)) : 3600;
  const ttlMs = expiresInSec * 1000 - TOKEN_EXPIRY_BUFFER_MS;
  if (ttlMs > 0) {
    await writeCachedAuth({ token, expiresAt: Date.now() + ttlMs, clientId: SETTINGS.clientId, scopes: granted });
  } else {
    await writeCachedAuth(null);
  }
  return token;
}

async function withAuthRetry(work, { requiredScopes = [SCOPE], silent = false } = {}) {
  let usedCache = Boolean(await readCachedAuth(SETTINGS.clientId, requiredScopes));
  if (!silent) setSync('running', tr(usedCache ? 'sync.checking' : 'sync.signingIn'), false, true);
  let token = await getToken(false, requiredScopes);
  try {
    return await work(token);
  } catch (err) {
    if (err && err.status === 401 && usedCache) {
      await clearCachedToken();
      usedCache = false;
      if (!silent) setSync('running', tr('sync.signingIn'), false, true);
      token = await getToken(true, requiredScopes);
      return await work(token);
    }
    throw err;
  }
}

function validateCalendarSettings() {
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  if (!CALENDAR_ID_RE.test(SETTINGS.calendarId || 'primary')) throw new Error(tr('sync.errCalendarId'));
  if (SETTINGS.examCalendarId && !CALENDAR_ID_RE.test(SETTINGS.examCalendarId)) {
    throw new Error(tr('sync.errCalendarId'));
  }
}

export async function listWritableCalendars() {
  await loadSettings();
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  const scopes = [SCOPE, CALENDAR_LIST_SCOPE];
  const data = await withAuthRetry(async token => {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), API_TIMEOUT_MS) : null;
    try {
      const res = await fetch(
        'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer&fields=items(id,summary,primary,backgroundColor,accessRole)',
        { headers: { Authorization: 'Bearer ' + token }, signal: ac?.signal }
      );
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return res.json();
    } catch (err) {
      if (ac?.signal.aborted) throw new Error('HTTP timeout');
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }, { requiredScopes: scopes, silent: true });

  return (data.items || []).map(item => ({
    id: item.primary ? 'primary' : item.id,
    summary: item.summary || item.id,
    primary: Boolean(item.primary),
    backgroundColor: item.backgroundColor || ''
  }));
}

// Validate & normalize incoming sync:start / sync:preview payload into prepared chunks BEFORE OAuth.
function preparePayloadUnits(payload, cutoff) {
  if (!payload || typeof payload !== 'object') throw new Error(tr('sync.errData'));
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
    const calId = resolveCalendarId('class', SETTINGS);
    return {
      mode: 'classes',
      units: chunks.map(chunk => ({
        kind: 'class',
        calendarId: calId,
        indices: chunk.weekIndices,
        rawEvents: chunk.events,
        rawRange: chunk.range,
        prepared: prepareClassSync({ rawEvents: chunk.events, rawRange: chunk.range, cutoff })
      }))
    };
  }
  if (payload.kind === 'classWeek') {
    const prepared = prepareClassSync({ rawEvents: payload.events, rawRange: payload.range, cutoff });
    return {
      mode: 'classWeek',
      units: [{
        kind: 'class',
        calendarId: resolveCalendarId('class', SETTINGS),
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
      events: payload.events
    }];
    if (!tabs.length || tabs.length > 6) throw new Error(tr('sync.errData'));
    const calId = resolveCalendarId('exam', SETTINGS);
    return {
      mode: 'exams',
      units: tabs.map((tab, pos) => ({
        kind: 'exam',
        calendarId: calId,
        indices: [tab?.index ?? pos],
        termId: tab?.termId,
        examKind: tab?.examKind,
        rawEvents: tab?.events,
        prepared: prepareExamSync({ rawEvents: tab?.events, cutoff, termId: tab?.termId, examKind: tab?.examKind })
      }))
    };
  }
  throw new Error(tr('sync.errData'));
}

function emptyDiffBreakdown() {
  return { time: 0, room: 0, title: 0, note: 0, color: 0, reminder: 0, metadata: 0 };
}

export async function previewSync(payload) {
  await loadSettings();
  validateCalendarSettings();
  const cutoff = dateCutoff(SETTINGS);
  const { units } = preparePayloadUnits(payload, cutoff);

  const empty = {
    counts: { created: 0, updated: 0, unchanged: 0, deleted: 0 },
    breakdown: emptyDiffBreakdown(),
    itemDiffs: {}
  };
  if (units.every(u => u.prepared.skipAll)) return empty;

  return withAuthRetry(async token => {
    // Fresh accumulators per auth attempt so a mid-batch 401 retry never double-counts prior chunks.
    const counts = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
    const breakdown = emptyDiffBreakdown();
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
  }, { silent: true });
}

export async function executePurgeSyncedEvents({ scope = 'upcoming', kind = 'all', signal = undefined } = {}) {
  await loadSettings();
  validateCalendarSettings();
  const cutoff = scope === 'all' ? '' : vietnamDate();
  const targets = resolvePurgeTargets(kind);

  let deleted = 0;
  await withAuthRetry(async token => {
    deleted = 0;
    // Scan every target calendar first so the combined MAX_PURGE safety guard runs before any DELETE.
    const planned = [];
    let totalFound = 0;
    for (const target of targets) {
      const apiCall = (method, path, body, sig) =>
        calendarRequest(fetch, target.calendarId, token, method, path, body, sig || signal);
      const events = await scanOwnedEvents(apiCall, { kindFilter: target.kindFilter, cutoff, signal });
      totalFound += events.length;
      if (events.length) planned.push({ apiCall, eventIds: events.map(e => e.id) });
    }
    if (totalFound > MAX_PURGE) {
      throw new Error(tr('sync.errDeleteGuard', { count: totalFound, max: MAX_PURGE }));
    }
    for (const item of planned) {
      const res = await purgeOwnedEvents(item.apiCall, item.eventIds, { signal });
      deleted += res.deleted;
    }
  }, { silent: true });

  try {
    await ext.storage?.local?.remove?.(['syncStatus', 'syncJob']);
    await ext.storage?.local?.set?.({ purgeEpoch: Date.now() });
    await ext.storage?.session?.remove?.('lastCollection');
  } catch {}
  if (ext.action && typeof ext.action.setBadgeText === 'function') {
    ext.action.setBadgeText({ text: '' });
    staleBadgeActive = false;
  }
  const historyKind = kind === 'class' || kind === 'exam' ? kind : 'all';
  await recordSyncHistory({
    id: 'purge-' + Date.now(),
    ts: Date.now(),
    kind: historyKind,
    action: 'purge',
    calendarId: targets.map(t => t.calendarId).join(', '),
    counts: { created: 0, updated: 0, unchanged: 0, deleted },
    state: 'done',
    error: ''
  });
  return { deleted };
}

export async function runSyncJob(jobId, payload, signal = undefined) {
  await loadSettings();
  const cutoff = dateCutoff(SETTINGS);
  const completedIndices = [];
  const totals = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
  let nextUnitIndex = 0;
  let targetCalendarId = resolveCalendarId(payload?.kind === 'exams' ? 'exam' : 'class', SETTINGS);

  try {
    validateCalendarSettings();
    const { units } = preparePayloadUnits(payload, cutoff);
    if (units[0]?.calendarId) targetCalendarId = units[0].calendarId;
    writeSyncJob({ jobId, kind: payload.kind, state: 'running', completedIndices: [], msg: tr('sync.checking') });

    if (units.every(u => u.prepared.skipAll)) {
      for (const u of units) completedIndices.push(...u.indices);
      const summary = formatSyncSummary(totals);
      setSync('done', summary, true, true);
      writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices, totals, summary, msg: summary });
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
        if (signal?.aborted) {
          const abortErr = new Error(tr('sync.cancelled'));
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const plan = unit.kind === 'exam'
          ? await planExamSync({ rawEvents: unit.rawEvents, cutoff, termId: unit.termId, examKind: unit.examKind, apiCall, prepared: unit.prepared, signal })
          : await planClassSync({ rawEvents: unit.rawEvents, rawRange: unit.rawRange, cutoff, apiCall, prepared: unit.prepared, signal });

        const counts = await applySyncPlan(plan, apiCall, {
          signal,
          onProgress: (done, total) => {
            const msg = tr('sync.progress', { done, total });
            setSync('running', msg);
            writeSyncJob({ jobId, kind: payload.kind, state: 'running', completedIndices: [...completedIndices], msg }, true);
          }
        });
        totals.created += counts.created;
        totals.updated += counts.updated;
        totals.unchanged += counts.unchanged;
        totals.deleted += counts.deleted;
        completedIndices.push(...unit.indices);
        writeSyncJob({
          jobId,
          kind: payload.kind,
          state: 'running',
          completedIndices: [...completedIndices],
          totals: { ...totals },
          msg: tr('sync.syncing')
        });
      }
    });
  } catch (error) {
    const cancelled = error?.name === 'AbortError' || signal?.aborted;
    const msg = cancelled ? tr('sync.cancelled') : tr('common.errorPrefix', { msg: error.message });
    const state = cancelled ? 'cancelled' : 'error';
    setSync(state, msg, !cancelled, true);
    writeSyncJob({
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

  const summary = formatSyncSummary(totals);
  setSync('done', summary, true, true);
  writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices: [...completedIndices], totals: { ...totals }, summary, msg: summary });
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
