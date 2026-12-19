// lib/sync-engine.mjs — v3 two-phase Google Calendar sync engine:
// Phase 1: Pure computeClassSyncPlan / computeExamSyncPlan (diff preview without HTTP mutations).
// Phase 2: applySyncPlan with AbortSignal cancellation, non-destructive PATCH, legacy SHA-1 in-place
// migration, same-week reschedule preservation, and scoped exam stale cleanup.
import {
  API_TIMEOUT_MS, MAX_DELETE, MAX_EVENTS, MAX_PURGE, MAX_RANGE_DAYS, MAX_RETRIES,
  OWN_CLASS_ID_RE, OWN_EXAM_ID_RE, SYNC_CONCURRENCY, TZ
} from './config.mjs';
import { isValidIsoDate, mondayOfIso, vietnamDate } from './dates.mjs';
import { cleanStr, eligibleDate } from './shared.mjs';
import { tr } from './i18n.mjs';

const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/;
const MAX_PRIVATE_PROP_LEN = 500;
const MAX_PRIVATE_PROP_BYTES = 900;
const GOOGLE_API_ORIGIN = 'https://www.googleapis.com/';
const UTF8_ENCODER = new TextEncoder();

function utf8ByteLen(str) {
  return UTF8_ENCODER.encode(String(str ?? '')).byteLength;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', UTF8_ENCODER.encode(String(text ?? '')));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

async function buildDescriptionHashes(items, existingMap, legacyLookups = null) {
  const unique = new Set();
  for (const item of items) unique.add(item.body?.description || '');
  if (existingMap) {
    for (const ev of existingMap.values()) unique.add(ev?.description || '');
  }
  if (legacyLookups) {
    for (const ev of legacyLookups.values()) unique.add(ev?.description || '');
  }
  const hashes = new Map();
  await Promise.all([...unique].map(async text => {
    hashes.set(text, await sha256Hex(text));
  }));
  return hashes;
}

async function buildKeyHashes(items) {
  const hashes = new Map();
  await Promise.all(items.map(async item => {
    if (utf8ByteLen(item.key) > MAX_PRIVATE_PROP_BYTES && !hashes.has(item.key)) {
      hashes.set(item.key, 'v2k:' + await sha256Hex(item.key));
    }
  }));
  return hashes;
}

export function validDateTime(value) {
  if (typeof value !== 'string' || !DT_RE.test(value)) return false;
  const time = Date.parse(value + 'Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value;
}

export function validRange(r) {
  if (!r || !isValidIsoDate(r.from) || !isValidIsoDate(r.to)) return null;
  const a = Date.parse(r.from + 'T00:00:00Z'), b = Date.parse(r.to + 'T00:00:00Z');
  if (!(b > a) || (b - a) / 864e5 > MAX_RANGE_DAYS) return null;
  return { from: r.from, to: r.to };
}

function sanitizeReminders(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  if (raw.useDefault === true) return { useDefault: true };
  if (raw.useDefault === false && Array.isArray(raw.overrides)) {
    const overrides = raw.overrides.slice(0, 5)
      .filter(o => o && o.method === 'popup' && Number.isInteger(o.minutes) && o.minutes >= 0 && o.minutes <= 1440)
      .map(o => ({ method: 'popup', minutes: o.minutes }));
    return { useDefault: false, overrides };
  }
  return undefined;
}

function buildSafeBody(raw, privateProps = null) {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw.start && raw.start.dateTime, e = raw.end && raw.end.dateTime;
  if (typeof s !== 'string' || typeof e !== 'string' || !validDateTime(s) || !validDateTime(e) || e <= s) return null;
  const colorId = String(raw.colorId);
  if (!/^(?:[1-9]|1[01])$/.test(colorId)) return null;
  const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const summary = clip(raw.summary, 200);
  if (!summary) return null;
  const body = { summary, start: { dateTime: s, timeZone: TZ }, end: { dateTime: e, timeZone: TZ }, colorId };
  const loc = clip(raw.location, 200);      if (loc)  body.location = loc;
  const desc = clip(raw.description, 1000); if (desc) body.description = desc;
  const reminders = sanitizeReminders(raw.reminders);
  if (reminders) body.reminders = reminders;
  if (privateProps && typeof privateProps === 'object') {
    const safeProps = {};
    for (const [k, v] of Object.entries(privateProps)) {
      const sv = cleanStr(v, MAX_PRIVATE_PROP_LEN);
      if (sv) safeProps[k] = sv;
    }
    if (Object.keys(safeProps).length) body.extendedProperties = { private: safeProps };
  }
  return body;
}

export async function eventId(key, isExam = false) {
  const prefix = isExam ? 'tdtue' : 'tdtu';
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(prefix + '|' + key));
  return prefix + Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function isOwnEvent(ev, kind = 'class') {
  if (!ev || typeof ev.id !== 'string') return false;
  const priv = ev.extendedProperties?.private;
  if (priv && priv.tdtuApp === 'schedule-exporter') {
    return priv.tdtuKind === kind;
  }
  return kind === 'exam' ? OWN_EXAM_ID_RE.test(ev.id) : OWN_CLASS_ID_RE.test(ev.id);
}

function sameReminders(exRem, wantRem) {
  if (!wantRem) return true; // default/unspecified caller reminders leave existing reminders untouched
  if (wantRem.useDefault === true) {
    if (!exRem) return true;
    return exRem.useDefault === true && (!Array.isArray(exRem.overrides) || exRem.overrides.length === 0);
  }
  if (!exRem) return false;
  if (Boolean(exRem.useDefault) !== Boolean(wantRem.useDefault)) return false;
  const a = Array.isArray(exRem.overrides) ? exRem.overrides : [];
  const b = Array.isArray(wantRem.overrides) ? wantRem.overrides : [];
  if (a.length !== b.length) return false;
  return b.every((ov, i) => a[i] && a[i].method === ov.method && Number(a[i].minutes) === Number(ov.minutes));
}

function isSameEvent(ex, body) {
  if (!ex || ex.status !== 'confirmed') return false;
  if ((ex.summary || '') !== (body.summary || '')) return false;
  if ((ex.location || '') !== (body.location || '')) return false;
  if ((ex.description || '') !== (body.description || '')) return false;
  if (String(ex.colorId || '') !== String(body.colorId || '')) return false;
  const s = ex.start && ex.start.dateTime, e = ex.end && ex.end.dateTime;
  if (typeof s !== 'string' || typeof e !== 'string') return false;
  if (Date.parse(s) !== Date.parse(body.start.dateTime + '+07:00') ||
      Date.parse(e) !== Date.parse(body.end.dateTime + '+07:00')) return false;
  if (!sameReminders(ex.reminders, body.reminders)) return false;
  const wantProps = body.extendedProperties?.private;
  if (wantProps) {
    const haveProps = ex.extendedProperties?.private || {};
    for (const [k, v] of Object.entries(wantProps)) {
      if (String(haveProps[k] || '') !== String(v)) return false;
    }
  }
  return true;
}

export function describeEventDiff(ex, body) {
  const changes = [];
  if (!ex || ex.status !== 'confirmed') {
    return { changes: ['metadata'], prevLocation: '' };
  }
  const exStart = ex.start?.dateTime || '';
  const exEnd = ex.end?.dateTime || '';
  const timeChanged = !exStart || !exEnd ||
    Date.parse(exStart) !== Date.parse(body.start.dateTime + '+07:00') ||
    Date.parse(exEnd) !== Date.parse(body.end.dateTime + '+07:00');
  if (timeChanged) changes.push('time');
  if ((ex.location || '') !== (body.location || '')) changes.push('room');
  if ((ex.summary || '') !== (body.summary || '')) changes.push('title');
  if ((ex.description || '') !== (body.description || '')) changes.push('note');
  if (String(ex.colorId || '') !== String(body.colorId || '')) changes.push('color');
  if (!sameReminders(ex.reminders, body.reminders)) changes.push('reminder');
  if (!changes.length) changes.push('metadata');
  return {
    changes,
    prevLocation: ex.location || ''
  };
}

export function emptyBreakdown() {
  return { time: 0, room: 0, title: 0, note: 0, color: 0, reminder: 0, metadata: 0 };
}

export function formatSyncSummary({ created, updated, unchanged, deleted }, language) {
  const key = unchanged ? 'sync.summaryWithUnchanged' : 'sync.summary';
  return tr(key, { created, updated, unchanged, deleted }, language);
}

export function mergeContiguousWeeks(weeks) {
  const ordered = weeks
    .map((w, pos) => ({ ...w, originalIndex: w.index ?? pos }))
    .sort((a, b) => a.range.from.localeCompare(b.range.from));
  const chunks = [];
  for (const w of ordered) {
    const prev = chunks[chunks.length - 1];
    if (prev && prev.range.to === w.range.from && (prev.complete !== false) === (w.complete !== false)) {
      const spanDays = (Date.parse(w.range.to + 'T00:00:00Z') - Date.parse(prev.range.from + 'T00:00:00Z')) / 864e5;
      if (spanDays <= MAX_RANGE_DAYS && prev.events.length + w.events.length <= MAX_EVENTS) {
        prev.range = { from: prev.range.from, to: w.range.to };
        prev.events.push(...w.events);
        prev.weekIndices.push(w.originalIndex);
        continue;
      }
    }
    chunks.push({
      range: { from: w.range.from, to: w.range.to },
      ...(w.complete === false ? { complete: false } : {}),
      events: [...w.events],
      weekIndices: [w.originalIndex]
    });
  }
  return chunks;
}

function weekMondayOf(dateTime) {
  const raw = String(dateTime || '');
  // Convert timezone-qualified RFC 3339 strings (e.g. '2026-11-08T23:50:00Z') to Vietnam local date
  // so early-Monday UTC+7 classes aren't bucketed into the previous Sunday week.
  let iso;
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)) {
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return '';
    iso = vietnamDate(new Date(ms));
  } else {
    iso = raw.slice(0, 10);
  }
  return mondayOfIso(iso);
}

function subjectSignatureFromEvent(ev) {
  const priv = ev.extendedProperties?.private;
  if (priv?.tdtuSubject) return priv.tdtuSubject;
  const summary = ev.summary || '';
  const desc = ev.description || '';
  const code = desc.match(/Mã:\s*([^|]+)/)?.[1]?.trim() || '';
  const group = desc.match(/^(Nhóm\s+\d+(?:\s*-\s*Tổ\s+\d+)?)/)?.[1]?.trim() || '';
  return [code, summary, group].join('|');
}

export function matchRescheduledEvents(unmatchedIncoming, unmatchedExisting) {
  const inBuckets = Map.groupBy(
    unmatchedIncoming,
    item => weekMondayOf(item.body.start.dateTime) + '||' + item.subjectKey
  );
  const exBuckets = Map.groupBy(
    unmatchedExisting.filter(ev => ev.status === 'confirmed'),
    ev => weekMondayOf(ev.start?.dateTime) + '||' + subjectSignatureFromEvent(ev)
  );
  const matches = new Map();
  for (const [sig, inList] of inBuckets.entries()) {
    const exList = exBuckets.get(sig);
    if (inList.length === 1 && exList && exList.length === 1) {
      matches.set(inList[0], exList[0]);
    }
  }
  return matches;
}

function buildPatchBody(body) {
  const patch = {
    summary: body.summary,
    location: body.location || '',
    description: body.description || '',
    start: body.start,
    end: body.end,
    colorId: body.colorId
  };
  if (body.reminders) patch.reminders = body.reminders;
  if (body.extendedProperties) patch.extendedProperties = body.extendedProperties;
  return patch;
}

// ─── Input Validation (always runs before OAuth / network I/O) ────────────────
export function prepareClassSync({ rawEvents, rawRange, cutoff, complete = true }) {
  if (!Array.isArray(rawEvents)) throw new Error(tr('sync.errData'));
  if (rawEvents.length > MAX_EVENTS) throw new Error(tr('sync.errTooMany', { count: rawEvents.length, max: MAX_EVENTS }));
  let range = rawRange == null ? null : validRange(rawRange);
  if (rawRange != null && !range) throw new Error(tr('sync.errRange'));

  const items = [];
  for (const ev of rawEvents) {
    if (!ev || typeof ev.key !== 'string' || ev.key.length > MAX_PRIVATE_PROP_LEN) throw new Error(tr('sync.errEventFormat'));
    const subjectKey = cleanStr(ev.subjectKey || ev.key.split('|').slice(0, 3).join('|'), 300);
    const body = buildSafeBody(ev.body, {
      tdtuApp: 'schedule-exporter',
      tdtuKind: 'class',
      tdtuKey: ev.key,
      tdtuSubject: subjectKey
    });
    if (!body) throw new Error(tr('sync.errEventFormat'));
    if (range && (body.start.dateTime.slice(0, 10) < range.from || body.end.dateTime > range.to + 'T00:00:00')) {
      throw new Error(tr('sync.errRange'));
    }
    if (eligibleDate(body.start.dateTime.slice(0, 10), cutoff)) {
      items.push({ key: ev.key, subjectKey, body });
    }
  }
  if (range && cutoff) {
    if (range.to <= cutoff) return { items: [], range: null, skipAll: true };
    range = { ...range, from: range.from < cutoff ? cutoff : range.from };
  }
  if (!items.length && !range) throw new Error(tr('sync.errEmpty'));
  return { items, range, skipAll: false, complete };
}

export function prepareExamSync({ rawEvents, cutoff, termId, examKind, complete = false }) {
  if (complete !== true) throw new Error(tr('exam.partialRead'));
  if (!Array.isArray(rawEvents)) throw new Error(tr('sync.errData'));
  if (rawEvents.length > MAX_EVENTS) throw new Error(tr('sync.errTooMany', { count: rawEvents.length, max: MAX_EVENTS }));

  let resolvedTerm = cleanStr(termId, 32);
  let resolvedKind = cleanStr(examKind, 20);
  if ((!resolvedTerm || !resolvedKind) && rawEvents[0]?.key) {
    const parts = String(rawEvents[0].key).split('|');
    if (!resolvedTerm && /^[A-Za-z0-9._-]{1,32}$/.test(parts[0])) resolvedTerm = parts[0];
    if (!resolvedKind && ['midterm', 'final', 'second-final'].includes(parts[1])) resolvedKind = parts[1];
  }

  const items = [];
  for (const ev of rawEvents) {
    if (!ev || typeof ev.key !== 'string' || ev.key.length > MAX_PRIVATE_PROP_LEN) throw new Error(tr('sync.errEventFormat'));
    const body = buildSafeBody(ev.body, {
      tdtuApp: 'schedule-exporter',
      tdtuKind: 'exam',
      tdtuKey: ev.key,
      ...(resolvedTerm ? { tdtuTerm: resolvedTerm } : {}),
      ...(resolvedKind ? { tdtuExamKind: resolvedKind } : {})
    });
    if (!body) throw new Error(tr('sync.errEventFormat'));
    if (eligibleDate(body.start.dateTime.slice(0, 10), cutoff)) {
      items.push({ key: ev.key, body });
    }
  }
  if (cutoff && rawEvents.length && !items.length && !(resolvedTerm && resolvedKind)) {
    return { items: [], resolvedTerm, resolvedKind, complete, skipAll: true };
  }
  if (!items.length && !(resolvedTerm && resolvedKind)) throw new Error(tr('sync.errEmpty'));
  return { items, resolvedTerm, resolvedKind, complete, skipAll: false };
}

// ─── Phase 1: Pure Sync Plan Computation (zero network side effects) ──────────
// Apply the same date limits to matches and deletions, including legacy IDs.
function inSyncWindow(event, cutoff, range) {
  if (!cutoff && !range) return true;
  const start = event.start?.dateTime || (event.start?.date && event.start.date + 'T00:00:00+07:00');
  const ms = Date.parse(start);
  if (!Number.isFinite(ms)) return false;
  const day = vietnamDate(new Date(ms));
  return (!cutoff || day >= cutoff) && (!range || (day >= range.from && day < range.to));
}

export function finalizeSyncPlan({
  items,
  matchForItem,
  existingMap,
  allowDelete = false,
  cutoff = '',
  range = null,
  descriptionHashes = null,
  keyHashes = null
}) {
  const create = [];
  const patch = [];
  const resurrect = [];
  const unchanged = [];
  const keepIds = new Set();
  const breakdown = emptyBreakdown();
  const itemDiffs = {};

  const descMarker = text => {
    const hash = descriptionHashes?.get(text);
    if (hash) return 'v2:' + hash;
    const legacy = 'v1:' + text;
    return utf8ByteLen(legacy) <= MAX_PRIVATE_PROP_BYTES ? legacy : '';
  };
  const matchesMarker = (marker, text) => {
    if (!marker) return false;
    if (marker === 'v1:' + text) return true;
    const hash = descriptionHashes?.get(text);
    return Boolean(hash && marker === 'v2:' + hash);
  };

  items.forEach((item, i) => {
    const match = matchForItem(item, i);
    const ex = match && inSyncWindow(match, cutoff, range) ? match : null;
    const existingDescription = ex?.description || '';
    const wantedDescription = item.body.description || '';
    const generated = ex?.extendedProperties?.private?.tdtuDescription;
    const preserveDescription = ex?.status === 'confirmed' && existingDescription !== wantedDescription &&
      !matchesMarker(generated, existingDescription);
    const descriptionMarker = preserveDescription
      ? generated
      : (existingDescription === wantedDescription && generated === 'v1:' + wantedDescription && utf8ByteLen(generated) <= MAX_PRIVATE_PROP_BYTES
        ? generated
        : descMarker(wantedDescription));
    const body = { ...item.body };
    if (preserveDescription) body.description = existingDescription;
    if (body.extendedProperties?.private) {
      const nextPrivate = { ...body.extendedProperties.private };
      const hashedKey = keyHashes?.get(item.key);
      if (hashedKey) nextPrivate.tdtuKey = hashedKey;
      if (descriptionMarker) nextPrivate.tdtuDescription = descriptionMarker;
      body.extendedProperties = { private: nextPrivate };
    }
    if (ex && ex.status === 'confirmed') {
      keepIds.add(ex.id);
      if (isSameEvent(ex, body)) {
        unchanged.push({ id: ex.id, item });
      } else {
        const diff = describeEventDiff(ex, body);
        const update = buildPatchBody(body);
        if (preserveDescription) delete update.description;
        patch.push({ id: ex.id, body: update, item, diff });
        for (const ch of diff.changes) breakdown[ch] = (breakdown[ch] || 0) + 1;
        itemDiffs[item.key] = { status: 'updated', changes: diff.changes, prevLocation: diff.prevLocation };
      }
    } else if (ex && typeof ex.status === 'string') {
      keepIds.add(ex.id);
      resurrect.push({ id: ex.id, body: Object.assign({ id: ex.id, status: 'confirmed' }, body), item });
      breakdown.metadata += 1;
      itemDiffs[item.key] = { status: 'updated', changes: ['metadata'], prevLocation: '' };
    } else {
      create.push({ body, item });
      itemDiffs[item.key] = { status: 'new', changes: [], prevLocation: '' };
    }
  });

  const remove = [];
  if (allowDelete) {
    for (const [id, ev] of existingMap.entries()) {
      if (ev.status === 'cancelled' || keepIds.has(id) || !inSyncWindow(ev, cutoff, range)) continue;
      remove.push(id);
    }
  }

  return {
    create,
    patch,
    resurrect,
    remove,
    unchanged,
    breakdown,
    itemDiffs,
    counts: {
      created: create.length,
      updated: patch.length + resurrect.length,
      unchanged: unchanged.length,
      deleted: remove.length
    }
  };
}

export function computeClassSyncPlan({
  items, legacyIds, existingMap, allowDelete = true, cutoff = '', range = null, descriptionHashes = null, keyHashes = null
}) {
  const byKey = new Map();
  for (const ev of existingMap.values()) {
    const k = ev.extendedProperties?.private?.tdtuKey;
    if (k && ev.status === 'confirmed' && inSyncWindow(ev, cutoff, range)) byKey.set(k, ev);
  }

  const matched = new Map();
  const usedExistingIds = new Set();
  const unmatchedItems = [];
  items.forEach((item, i) => {
    const hashedKey = keyHashes?.get(item.key);
    const hit = (hashedKey && byKey.get(hashedKey)) || byKey.get(item.key) || existingMap.get(legacyIds[i]) || null;
    if (hit && !usedExistingIds.has(hit.id)) {
      matched.set(item, hit);
      usedExistingIds.add(hit.id);
    } else {
      unmatchedItems.push(item);
    }
  });

  const unmatchedExisting = [...existingMap.values()].filter(ev => !usedExistingIds.has(ev.id) && inSyncWindow(ev, cutoff, range));
  const reschedules = allowDelete ? matchRescheduledEvents(unmatchedItems, unmatchedExisting) : new Map();
  for (const [item, ex] of reschedules.entries()) {
    matched.set(item, ex);
    usedExistingIds.add(ex.id);
  }

  return finalizeSyncPlan({
    items,
    matchForItem: item => matched.get(item) || null,
    existingMap,
    allowDelete,
    cutoff,
    range,
    descriptionHashes,
    keyHashes
  });
}

export function computeExamSyncPlan({
  items, legacyIds, existingMap, legacyLookups = new Map(), allowDelete = false, cutoff = '', descriptionHashes = null, keyHashes = null
}) {
  const byKey = new Map();
  for (const ev of existingMap.values()) {
    const k = ev.extendedProperties?.private?.tdtuKey;
    if (k && inSyncWindow(ev, cutoff)) byKey.set(k, ev);
  }

  return finalizeSyncPlan({
    items,
    matchForItem: (item, i) => {
      const hashedKey = keyHashes?.get(item.key);
      return (hashedKey && byKey.get(hashedKey)) || byKey.get(item.key) || existingMap.get(legacyIds[i]) || legacyLookups.get(legacyIds[i]) || null;
    },
    existingMap,
    allowDelete,
    cutoff,
    descriptionHashes,
    keyHashes
  });
}

// ─── Abortable HTTP & Concurrency Pool ───────────────────────────────────────
function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    }
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function retryDelayMs(res, attempt) {
  const raw = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : null;
  if (raw != null) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(10000, secs * 1000);
  }
  return Math.min(5000, 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
}

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export async function runPool(items, limit, worker, parentSignal = undefined) {
  if (!items.length) return;
  const count = Math.min(limit, items.length);
  const ac = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, ac.signal]) : ac.signal;
  let next = 0;
  let firstErr = null;
  const workers = [];
  for (let w = 0; w < count; w++) {
    workers.push((async () => {
      while (!firstErr && !signal.aborted) {
        const idx = next++;
        if (idx >= items.length) break;
        try {
          await worker(items[idx], idx, signal);
        } catch (err) {
          if (!firstErr) {
            firstErr = err;
            ac.abort();
          }
          break;
        }
      }
    })());
  }
  await Promise.all(workers);
  if (firstErr) throw firstErr;
  if (parentSignal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
}

export async function calendarRequest(fetchImpl, calendarId, token, method, path, body, signal, maxRetries = MAX_RETRIES) {
  const rawRetries = typeof maxRetries === 'object' && maxRetries !== null ? maxRetries.maxRetries : maxRetries;
  const retryLimit = Number.isFinite(rawRetries) ? Math.max(0, Math.trunc(rawRetries)) : MAX_RETRIES;
  const url = typeof path === 'string' && path.startsWith(GOOGLE_API_ORIGIN)
    ? path
    : GOOGLE_API_ORIGIN + 'calendar/v3/calendars/' +
      encodeURIComponent(calendarId || 'primary') + '/events' + path;
  const serialized = body !== undefined ? JSON.stringify(body) : undefined;
  const headers = { Authorization: 'Bearer ' + token };
  if (serialized !== undefined) headers['Content-Type'] = 'application/json';

  for (let attempt = 0; attempt <= retryLimit; attempt++) {
    if (signal && signal.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const timeoutSignal = AbortSignal.timeout(API_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: serialized,
        signal: requestSignal
      });
    } catch (err) {
      const isTimeout = !signal?.aborted && (err?.name === 'TimeoutError' || timeoutSignal.aborted);
      if (isTimeout) {
        if (attempt < retryLimit) {
          await sleepAbortable(250 * Math.pow(2, attempt), signal);
          continue;
        }
        throw new Error('HTTP timeout', { cause: err });
      }
      throw err;
    }

    if (!res.ok) {
      if (isRetryableStatus(res.status) && attempt < retryLimit) {
        res.body?.cancel?.().catch?.(() => {});
        await sleepAbortable(retryDelayMs(res, attempt), signal);
        continue;
      }
      let detail = '';
      try { detail = (await res.json()).error.message; } catch {}
      const err = new Error('HTTP ' + res.status + (detail ? ' – ' + detail : ''));
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }
}

export async function fetchExistingRange(apiCall, range, signal) {
  const byId = new Map();
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      timeMin: range.from + 'T00:00:00+07:00',
      timeMax: range.to + 'T00:00:00+07:00',
      singleEvents: 'true',
      showDeleted: 'true',
      maxResults: '250',
      fields: 'items(id,status,summary,location,description,start,end,colorId,reminders,extendedProperties),nextPageToken'
    });
    if (pageToken) q.set('pageToken', pageToken);
    const res = await apiCall('GET', '?' + q.toString(), undefined, signal);
    for (const ev of (res && res.items || [])) {
      if (isOwnEvent(ev, 'class')) byId.set(ev.id, ev);
    }
    pageToken = (res && res.nextPageToken) || '';
  } while (pageToken);
  return byId;
}

export async function fetchExistingExams(apiCall, termId, examKind, signal) {
  const byId = new Map();
  if (!termId || !examKind) return byId;
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '250',
      fields: 'items(id,status,summary,location,description,start,end,colorId,reminders,extendedProperties),nextPageToken'
    });
    q.append('privateExtendedProperty', 'tdtuApp=schedule-exporter');
    q.append('privateExtendedProperty', 'tdtuKind=exam');
    q.append('privateExtendedProperty', 'tdtuTerm=' + termId);
    q.append('privateExtendedProperty', 'tdtuExamKind=' + examKind);
    if (pageToken) q.set('pageToken', pageToken);
    const res = await apiCall('GET', '?' + q.toString(), undefined, signal);
    for (const ev of (res && res.items || [])) {
      const props = ev?.extendedProperties?.private;
      if (isOwnEvent(ev, 'exam') && props?.tdtuTerm === termId && props?.tdtuExamKind === examKind) {
        byId.set(ev.id, ev);
      }
    }
    pageToken = (res && res.nextPageToken) || '';
  } while (pageToken);
  return byId;
}

// ─── Phase 2: Execute Computed Plan ──────────────────────────────────────────
export async function applySyncPlan(plan, apiCall, { signal, onProgress, counts = null } = {}) {
  if (plan.remove.length > MAX_DELETE) {
    throw new Error(tr('sync.errDeleteGuard', { count: plan.remove.length, max: MAX_DELETE }));
  }
  const writes = [
    ...plan.patch.map(op => ({ type: 'patch', ...op })),
    ...plan.resurrect.map(op => ({ type: 'resurrect', ...op })),
    ...plan.create.map(op => ({ type: 'create', ...op }))
  ];
  const totalOps = writes.length + plan.remove.length;
  const acc = counts || { created: 0, updated: 0, deleted: 0 };
  let completed = 0;

  await runPool(writes, SYNC_CONCURRENCY, async (op, _idx, sig) => {
    if (op.type === 'patch') {
      await apiCall('PATCH', '/' + encodeURIComponent(op.id), op.body, sig);
      acc.updated++;
    } else if (op.type === 'resurrect') {
      await apiCall('PUT', '/' + encodeURIComponent(op.id), op.body, sig);
      acc.updated++;
    } else {
      // Reuse one ID across HTTP retries, even if the first response was lost.
      const id = crypto.randomUUID().replaceAll('-', '');
      try {
        await apiCall('POST', '', { ...op.body, id }, sig);
      } catch (err) {
        if (err.status !== 409) throw err;
        const saved = await apiCall('GET', '/' + id, undefined, sig);
        if (saved?.id !== id || !isSameEvent(saved, op.body)) throw err;
      }
      acc.created++;
    }
    completed++;
    if (onProgress) onProgress(completed, totalOps);
  }, signal);

  await runPool(plan.remove, SYNC_CONCURRENCY, async (id, _idx, sig) => {
    try {
      await apiCall('DELETE', '/' + encodeURIComponent(id), undefined, sig);
      acc.deleted++;
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
    }
    completed++;
    if (onProgress) onProgress(completed, totalOps);
  }, signal);

  return { created: acc.created, updated: acc.updated, unchanged: plan.unchanged.length, deleted: acc.deleted };
}

// ─── Composed Plan & Execute Helpers ─────────────────────────────────────────
export async function planClassSync({ rawEvents, rawRange, cutoff, apiCall, prepared, signal }) {
  const prep = prepared || prepareClassSync({ rawEvents, rawRange, cutoff });
  if (prep.skipAll) {
    return finalizeSyncPlan({ items: [], matchForItem: () => null, existingMap: new Map() });
  }
  const legacyIds = await Promise.all(prep.items.map(item => eventId(item.key, false)));
  const existingMap = prep.range ? await fetchExistingRange(apiCall, prep.range, signal) : new Map();
  const [descriptionHashes, keyHashes] = await Promise.all([
    buildDescriptionHashes(prep.items, existingMap),
    buildKeyHashes(prep.items)
  ]);
  return computeClassSyncPlan({
    items: prep.items,
    legacyIds,
    existingMap,
    allowDelete: Boolean(prep.range) && prep.complete !== false,
    cutoff,
    range: prep.range,
    descriptionHashes,
    keyHashes
  });
}

export async function planExamSync({ rawEvents, cutoff, termId, examKind, complete, apiCall, prepared, signal }) {
  const prep = prepared || prepareExamSync({ rawEvents, cutoff, termId, examKind, complete });
  if (prep.skipAll) {
    return finalizeSyncPlan({ items: [], matchForItem: () => null, existingMap: new Map() });
  }
  const legacyIds = await Promise.all(prep.items.map(item => eventId(item.key, true)));
  const existingMap = (prep.resolvedTerm && prep.resolvedKind)
    ? await fetchExistingExams(apiCall, prep.resolvedTerm, prep.resolvedKind, signal)
    : new Map();
  const keyHashes = await buildKeyHashes(prep.items);

  // Check legacy SHA-1 exam event IDs for any unmatched incoming exam (prevents v1->v3 duplicates).
  const byKey = new Set();
  for (const ev of existingMap.values()) {
    const k = ev.extendedProperties?.private?.tdtuKey;
    if (k) byKey.add(k);
  }
  const missingLegacy = prep.items
    .map((item, i) => ({ item, legacyId: legacyIds[i] }))
    .filter(({ item, legacyId }) => {
      const hashedKey = keyHashes.get(item.key);
      return !byKey.has(item.key) && !(hashedKey && byKey.has(hashedKey)) && !existingMap.has(legacyId);
    });

  const legacyLookups = new Map();
  await runPool(missingLegacy, SYNC_CONCURRENCY, async ({ legacyId }, _idx, sig) => {
    try {
      const ex = await apiCall('GET', '/' + encodeURIComponent(legacyId), undefined, sig);
      if (ex) legacyLookups.set(legacyId, ex);
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
    }
  }, signal);

  const descriptionHashes = await buildDescriptionHashes(prep.items, existingMap, legacyLookups);
  return computeExamSyncPlan({
    items: prep.items,
    legacyIds,
    existingMap,
    legacyLookups,
    allowDelete: Boolean(prep.complete && prep.resolvedTerm && prep.resolvedKind),
    cutoff,
    descriptionHashes,
    keyHashes
  });
}

// ─── Scoped Owned-Event Scan & Purge (never touches personal events) ─────────
export async function scanOwnedEvents(apiCall, { kindFilter = 'all', cutoff = '', signal } = {}) {
  const found = [];
  const seen = new Set();
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '250',
      fields: 'items(id,status,summary,start,extendedProperties),nextPageToken'
    });
    if (cutoff) q.set('timeMin', cutoff + 'T00:00:00+07:00');
    if (pageToken) q.set('pageToken', pageToken);
    const res = await apiCall('GET', '?' + q.toString(), undefined, signal);
    for (const ev of (res && res.items || [])) {
      if (!ev || ev.status === 'cancelled' || !ev.id || seen.has(ev.id)) continue;
      const ownClass = kindFilter !== 'exam' && isOwnEvent(ev, 'class');
      const ownExam = kindFilter !== 'class' && isOwnEvent(ev, 'exam');
      if (!ownClass && !ownExam) continue;
      if (cutoff) {
        const startRaw = ev.start?.dateTime || (ev.start?.date ? ev.start.date + 'T00:00:00+07:00' : '');
        const startMs = Date.parse(startRaw);
        if (!Number.isFinite(startMs) || vietnamDate(new Date(startMs)) < cutoff) continue;
      }
      seen.add(ev.id);
      found.push({
        id: ev.id,
        kind: ownExam ? 'exam' : 'class',
        summary: ev.summary || '',
        start: ev.start?.dateTime || ev.start?.date || ''
      });
    }
    pageToken = (res && res.nextPageToken) || '';
  } while (pageToken);
  return found;
}

export async function purgeOwnedEvents(apiCall, eventIds, { signal, onProgress, onDeleted, onMissing } = {}) {
  if (!Array.isArray(eventIds) || !eventIds.length) return { deleted: 0 };
  if (eventIds.length > MAX_PURGE) {
    throw new Error(tr('sync.errDeleteGuard', { count: eventIds.length, max: MAX_PURGE }));
  }
  let deleted = 0;
  let completed = 0;
  await runPool(eventIds, SYNC_CONCURRENCY, async (id, _idx, sig) => {
    try {
      await apiCall('DELETE', '/' + encodeURIComponent(id), undefined, sig);
      deleted++;
      if (onDeleted) onDeleted(id);
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
      if (onMissing) onMissing(id);
    }
    completed++;
    if (onProgress) onProgress(completed, eventIds.length);
  }, signal);
  return { deleted };
}
