// background.js — MV3 ES-module service worker / event page for TDTU Schedule Exporter (v3 Job Protocol).
import {
  API_TIMEOUT_MS, CALENDAR_ID_RE, CALENDAR_LIST_SCOPE, CLIENT_ID_RE, SCOPE,
  STATUS_THROTTLE_MS, SYNC_JOB_LEASE_MS, TOKEN_EXPIRY_BUFFER_MS
} from './lib/config.mjs';
import { dateCutoff, ext, loadSettings, SETTINGS } from './lib/shared.mjs';
import { tr } from './lib/i18n.mjs';
import {
  applySyncPlan, calendarRequest, formatSyncSummary, mergeContiguousWeeks,
  planClassSync, planExamSync, prepareClassSync, prepareExamSync, validRange
} from './lib/sync-engine.mjs';

let activeJob = null; // { jobId, controller }
let previewInFlight = false;
let lastRunningSyncWrite = 0;
let lastJobProgressWrite = 0;
let memoryAuth = null; // fallback if storage.session is unavailable

ext.runtime?.onInstalled?.addListener(() => {
  console.log('TDTU Schedule Exporter installed');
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
      .then(counts => {
        previewInFlight = false;
        sendResponse({ counts });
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
    if (badge) ext.action.setBadgeText({ text: state === 'done' ? '✓' : state === 'cancelled' ? '' : '!' });
    else if (state === 'running') ext.action.setBadgeText({ text: '' });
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
    if (!Array.isArray(payload.weeks) || !payload.weeks.length || payload.weeks.length > 8) {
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
      units: [{ kind: 'class', indices: [0], rawEvents: payload.events, rawRange: payload.range, prepared }]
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
    return {
      mode: 'exams',
      units: tabs.map((tab, pos) => ({
        kind: 'exam',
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

export async function previewSync(payload) {
  await loadSettings();
  validateCalendarSettings();
  const cutoff = dateCutoff(SETTINGS);
  const { units } = preparePayloadUnits(payload, cutoff);

  const empty = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
  if (units.every(u => u.prepared.skipAll)) return empty;

  return withAuthRetry(async token => {
    // Fresh accumulator per auth attempt so a mid-batch 401 retry never double-counts prior chunks.
    const totals = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
    const apiCall = (method, path, body, signal) =>
      calendarRequest(fetch, SETTINGS.calendarId, token, method, path, body, signal);
    for (const unit of units) {
      const plan = unit.kind === 'exam'
        ? await planExamSync({ rawEvents: unit.rawEvents, cutoff, termId: unit.termId, examKind: unit.examKind, apiCall, prepared: unit.prepared })
        : await planClassSync({ rawEvents: unit.rawEvents, rawRange: unit.rawRange, cutoff, apiCall, prepared: unit.prepared });
      totals.created += plan.counts.created;
      totals.updated += plan.counts.updated;
      totals.unchanged += plan.counts.unchanged;
      totals.deleted += plan.counts.deleted;
    }
    return totals;
  }, { silent: true });
}

export async function runSyncJob(jobId, payload, signal = undefined) {
  await loadSettings();
  const cutoff = dateCutoff(SETTINGS);
  const completedIndices = [];
  const totals = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
  let nextUnitIndex = 0;

  try {
    validateCalendarSettings();
    const { units } = preparePayloadUnits(payload, cutoff);
    writeSyncJob({ jobId, kind: payload.kind, state: 'running', completedIndices: [], msg: tr('sync.checking') });

    if (units.every(u => u.prepared.skipAll)) {
      for (const u of units) completedIndices.push(...u.indices);
      const summary = formatSyncSummary(totals);
      setSync('done', summary, true, true);
      writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices, totals, summary, msg: summary });
      return { completed: completedIndices.length, completedIndices, ...totals, summary };
    }

    await withAuthRetry(async token => {
      const apiCall = (method, path, body, sig) =>
        calendarRequest(fetch, SETTINGS.calendarId, token, method, path, body, sig || signal);

      // Resume from nextUnitIndex on 401 retry so already-completed chunks are never re-run or double-counted.
      for (; nextUnitIndex < units.length; nextUnitIndex++) {
        const unit = units[nextUnitIndex];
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
    return { completed: completedIndices.length, completedIndices, ...totals, cancelled, error: cancelled ? undefined : error.message };
  }

  const summary = formatSyncSummary(totals);
  setSync('done', summary, true, true);
  writeSyncJob({ jobId, kind: payload.kind, state: 'done', completedIndices: [...completedIndices], totals: { ...totals }, summary, msg: summary });
  return { completed: completedIndices.length, completedIndices, ...totals, summary };
}
