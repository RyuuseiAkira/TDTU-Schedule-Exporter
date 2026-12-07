// lib/shared.mjs — cross-browser extension Proxy, pure ISO dates, room helper, filters, overlaps, and DOM helpers.
import { PALETTE_PRESETS } from './config.mjs';
import {
  applyRawSettings, autoAssignSubjectColors, cleanStr, colorForClass, createSettingsStore,
  findSubjectEntry, hasOwn, isPlainObj, isSessionSkipped, lookupColor, migrateSettings,
  normalizeColorName, normalizeSubjectCode, reminderForItem, resolveCalendarId, sanitizeSettings,
  sessionSkipKey, setSubjectEntry, SETTINGS, toggleSkippedSession, toStorageSettings
} from './settings.mjs';

export {
  applyRawSettings, autoAssignSubjectColors, cleanStr, colorForClass, createSettingsStore,
  findSubjectEntry, hasOwn, isPlainObj, isSessionSkipped, lookupColor, migrateSettings,
  normalizeColorName, normalizeSubjectCode, PALETTE_PRESETS, reminderForItem, resolveCalendarId,
  sanitizeSettings, sessionSkipKey, setSubjectEntry, SETTINGS, toggleSkippedSession, toStorageSettings
};

// Dynamic Proxy so tests can swap globalThis.chrome/browser freely without stale module refs.
export const ext = new Proxy({}, {
  get(_target, prop) {
    const api = typeof globalThis.browser !== 'undefined' ? globalThis.browser : globalThis.chrome;
    return api ? api[prop] : undefined;
  }
});

export async function loadSettings() {
  const store = createSettingsStore(ext.storage.local);
  return store.load();
}

export async function saveSettings(next) {
  const store = createSettingsStore(ext.storage.local);
  return store.save(next);
}

// ─── Pure ISO 'YYYY-MM-DD' date helpers (timezone-independent) ───────────────
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function offsetCalendarDate(iso, days) {
  const base = Date.parse(iso + 'T00:00:00Z');
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

export function vietnamDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = type => parts.find(entry => entry.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function normalizeExactDate(raw) {
  if (typeof raw === 'string') {
    const s = raw.trim();
    return isValidIsoDate(s) ? s : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 946684800000 && raw < 4102444800000) {
    return vietnamDate(new Date(raw));
  }
  return null;
}

export function sanitizeClass(raw) {
  if (!isPlainObj(raw)) return null;
  const name = cleanStr(raw.name, 200);
  const dow = Number(raw.dayOfWeek);
  const ps = Number(raw.periodStart);
  const pe = Number(raw.periodEnd);
  if (!name || !Number.isInteger(dow) || dow < 0 || dow > 6 ||
      !Number.isInteger(ps) || ps < 1 || ps > 16 ||
      !Number.isInteger(pe) || pe < ps || pe > 16) return null;
  return {
    name,
    engName: cleanStr(raw.engName, 200),
    code: cleanStr(raw.code, 32),
    dayOfWeek: dow,
    periodStart: ps,
    periodEnd: pe,
    room: cleanStr(raw.room, 100),
    group: cleanStr(raw.group, 60),
    note: cleanStr(raw.note, 200),
    absent: !!raw.absent,
    exactDate: normalizeExactDate(raw.exactDate)
  };
}

export function formatEventTitle(item, settings = SETTINGS, isExam = false) {
  const fmt = settings?.titleFormat || 'vi';
  let base = item.name || '';
  if (fmt === 'en' && item.engName) base = item.engName;
  else if (fmt === 'code-vi' && item.code) base = item.code + ' · ' + base;
  return isExam ? 'Thi: ' + base : base;
}

const ONLINE_ROOM_RE = /\b(online|zoom|teams|meet|e-?learning)\b|trực\s*tuyến|truc\s*tuyen/i;
const TDTU_ROOM_RE = /(?:^|[\s,:(/-])([A-Z])[.-]?(\d{3,4})[A-Z]?(?=$|[\s,)/-])/i;

export function parseRoomInfo(room) {
  if (typeof room !== 'string') return null;
  const trimmed = room.trim();
  if (!trimmed) return null;
  if (ONLINE_ROOM_RE.test(trimmed)) {
    return { building: '', floor: '', online: true, label: 'Online' };
  }
  const m = TDTU_ROOM_RE.exec(trimmed);
  if (!m) return null;
  const building = m[1].toUpperCase();
  const digits = m[2];
  const floorRaw = digits.length === 4 ? digits.slice(0, 2) : digits.slice(0, 1);
  const floorNum = Number.parseInt(floorRaw, 10);
  if (!Number.isInteger(floorNum) || floorNum < 0 || floorNum > 15) return null;
  const floor = floorNum === 0 ? 'G' : String(floorNum);
  return { building, floor, online: false, label: `Bldg ${building} · Fl ${floor}` };
}

export function buildDescription(cls, settings = SETTINGS) {
  const d = [];
  if (cls.group)   d.push(cls.group);
  if (cls.code)    d.push('Mã: ' + cls.code);
  if (cls.engName) d.push(cls.engName);
  if (cls.note)    d.push(cls.note);
  const personalNote = findSubjectEntry(cls.code, settings)?.note;
  if (personalNote) d.push(personalNote);
  if (settings?.showRoomHelper && cls.room) {
    const info = parseRoomInfo(cls.room);
    if (info?.label) d.push(info.label);
  }
  return d.join(' | ');
}

export function classDateIso(cls, now = new Date()) {
  const normalized = normalizeExactDate(cls.exactDate);
  if (normalized) return normalized;
  const todayIso = vietnamDate(now);
  const todayDow = new Date(todayIso + 'T00:00:00Z').getUTCDay();
  const monday = offsetCalendarDate(todayIso, -((todayDow + 6) % 7));
  return offsetCalendarDate(monday, (cls.dayOfWeek + 6) % 7);
}

export function classBaseDate(cls, now = new Date()) {
  return new Date(classDateIso(cls, now) + 'T00:00:00Z');
}

export function localDateTime(dateOrIso, hhmm) {
  const iso = typeof dateOrIso === 'string' && isValidIsoDate(dateOrIso)
    ? dateOrIso
    : dateOrIso.toISOString().slice(0, 10);
  return iso + 'T' + hhmm + ':00';
}

export function matchesFilter(cls, rule) {
  const code = String(cls.code || '').trim().toLowerCase();
  const name = String(cls.name || '').toLowerCase();
  const match = String(rule && rule.match || '').trim().toLowerCase();
  if (!match) return false;
  if (rule.type === 'code') return match === code;
  if (rule.type === 'name') return name.includes(match);
  return match === code || (!/^\d+$/.test(match) && name.includes(match));
}

export function isBlacklisted(cls, settings = SETTINGS) {
  return (settings?.blacklist || []).some(rule => matchesFilter(cls, rule));
}

export function eligibleDate(date, cutoff = dateCutoff()) {
  return !cutoff || date >= cutoff;
}

export function dateCutoff(settingsOrNow = SETTINGS, nowArg = new Date()) {
  if (settingsOrNow instanceof Date) {
    return SETTINGS.upcomingOnly ? vietnamDate(settingsOrNow) : '';
  }
  const s = settingsOrNow || SETTINGS;
  return s.upcomingOnly ? vietnamDate(nowArg) : '';
}

export function isExcluded(cls, cutoff = null, settings = SETTINGS) {
  const activeCutoff = cutoff !== null ? cutoff : dateCutoff(settings);
  const date = classDateIso(cls);
  return Boolean(activeCutoff && !cls.exactDate) || !eligibleDate(date, activeCutoff) ||
    isBlacklisted(cls, settings) || (settings.ignoreAbsent && !!cls.absent) ||
    isSessionSkipped(cls, settings);
}

export function findOverlaps(list) {
  const byDay = new Map();
  for (let i = 0; i < list.length; i++) {
    const cls = list[i];
    const key = cls.exactDate || ('dow:' + cls.dayOfWeek);
    let bucket = byDay.get(key);
    if (!bucket) { bucket = []; byDay.set(key, bucket); }
    bucket.push(cls);
  }
  const out = [];
  for (const bucket of byDay.values()) {
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        const a = bucket[i], b = bucket[j];
        const from = Math.max(a.periodStart, b.periodStart);
        const to = Math.min(a.periodEnd, b.periodEnd);
        if (from <= to) out.push({ a, b, from, to });
      }
    }
  }
  return out;
}

export function markUIFeedback(element) {
  element.dataset.feedback = element.dataset.feedback === 'a' ? 'b' : 'a';
}

export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.hostname : '';
  } catch {
    return '';
  }
}

export function isOnPortal(url) { return hostOf(url) === 'stdportal.tdtu.edu.vn'; }
export function isOnSchedule(url) { return hostOf(url) === 'lichhoc-lichthi.tdtu.edu.vn'; }
export function schedulePage(url) {
  if (isOnSchedule(url)) return /^\/xemlichthi\.aspx\/?$/i.test(new URL(url).pathname) ? 'exam' : 'schedule';
  return isOnPortal(url) ? 'portal' : 'outside';
}

export function h(tag, attrs, children) {
  const el = document.createElement(tag);
  Object.keys(attrs || {}).forEach(k => {
    if (k === 'text') el.textContent = attrs[k];
    else if (k === 'style') el.style.cssText = attrs[k];
    else el.setAttribute(k, attrs[k]);
  });
  (children || []).forEach(c => { el.appendChild(c); });
  return el;
}
