// lib/settings.mjs — Schema v6 settings migration, sanitization, subject registry, skipped sessions, auto-palette, calendar routing, and reactive store.
import {
  AUTO_RECHECK_HOURS_OPTIONS, DEFAULTS, FRESHNESS_DAYS_OPTIONS, GOOGLE_COLOR_BY_ID, GOOGLE_COLORS,
  MAX_SKIPPED_SESSIONS, MAX_WEEKS_TO_COLLECT, PALETTE_PRESETS, PNG_THEMES, REMINDER_MODES,
  SETTINGS_SCHEMA_VERSION, TITLE_FORMATS, UI_THEMES, VIEW_MODES
} from './config.mjs';
import { isValidIsoDate, offsetCalendarDate, vietnamDate } from './dates.mjs';
import { setCurrentLanguage } from './i18n.mjs';

const SKIP_KEY_RE = /^(\d{4}-\d{2}-\d{2})\|([A-Za-z0-9_-]{0,32})\|(\d{1,2})\|(\d{1,2})$/;

function skipPruneCutoffIso(now = new Date()) {
  return offsetCalendarDate(vietnamDate(now), -30);
}

export const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export const isPlainObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
export const cleanStr = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function normalizeSubjectCode(code) {
  return cleanStr(code, 32).toUpperCase();
}

export function lookupColor(v) {
  if (v === null || v === undefined) return null;
  const k = String(v).trim().toLowerCase();
  if (hasOwn(GOOGLE_COLORS, k)) return GOOGLE_COLORS[k];
  if (hasOwn(GOOGLE_COLOR_BY_ID, k)) return GOOGLE_COLOR_BY_ID[k];
  return null;
}

export function normalizeColorName(v) {
  const found = lookupColor(v);
  if (!found) return null;
  for (const key in GOOGLE_COLORS) {
    if (hasOwn(GOOGLE_COLORS, key) && GOOGLE_COLORS[key].id === found.id) return key;
  }
  return null;
}

function defaultSubjectsClone() {
  const out = Object.create(null);
  for (const [code, entry] of Object.entries(DEFAULTS.subjects)) {
    out[normalizeSubjectCode(code)] = { color: entry.color, name: entry.name };
  }
  return out;
}

// Deterministic v1/v2/v3/v4 -> v5 migration: collapses parallel subjectColors + subjectNames into subjects[UPPER_CODE].
export function migrateSettings(raw) {
  if (!isPlainObj(raw)) return null;
  const out = { ...raw };
  if (!isPlainObj(raw.subjects) && (isPlainObj(raw.subjectColors) || isPlainObj(raw.subjectNames))) {
    const merged = Object.create(null);
    const colors = isPlainObj(raw.subjectColors) ? raw.subjectColors : {};
    const names = isPlainObj(raw.subjectNames) ? raw.subjectNames : {};
    for (const k of Object.keys(colors)) {
      const code = normalizeSubjectCode(k);
      const color = normalizeColorName(colors[k]);
      if (!code || !color) continue;
      merged[code] = { color, name: cleanStr(names[k], 100) };
    }
    for (const k of Object.keys(names)) {
      const code = normalizeSubjectCode(k);
      if (code && merged[code] && !merged[code].name) {
        merged[code].name = cleanStr(names[k], 100);
      }
    }
    out.subjects = merged;
  }
  out.schemaVersion = SETTINGS_SCHEMA_VERSION;
  return out;
}

export function sanitizeSettings(raw, now = new Date()) {
  const out = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    language: DEFAULTS.language,
    uiTheme: DEFAULTS.uiTheme,
    minimalMode: DEFAULTS.minimalMode,
    animateMascot: DEFAULTS.animateMascot,
    subjects: defaultSubjectsClone(),
    blacklist: DEFAULTS.blacklist.map(b => ({ ...b })),
    skippedSessions: [],
    ignoreAbsent: DEFAULTS.ignoreAbsent,
    automaticTimetable: DEFAULTS.automaticTimetable,
    autoPortalLogin: DEFAULTS.autoPortalLogin,
    weeksToCollect: DEFAULTS.weeksToCollect,
    upcomingOnly: DEFAULTS.upcomingOnly,
    freshnessDays: DEFAULTS.freshnessDays,
    autoRecheckHours: DEFAULTS.autoRecheckHours,
    autoRecheckNotify: DEFAULTS.autoRecheckNotify,
    showRoomHelper: DEFAULTS.showRoomHelper,
    defaultViewMode: DEFAULTS.defaultViewMode,
    pngTheme: DEFAULTS.pngTheme,
    defaultColor: DEFAULTS.defaultColor,
    titleFormat: DEFAULTS.titleFormat,
    titleTemplate: DEFAULTS.titleTemplate,
    descriptionTemplate: DEFAULTS.descriptionTemplate,
    classReminder: DEFAULTS.classReminder,
    examReminder: DEFAULTS.examReminder,
    clientId: DEFAULTS.clientId,
    calendarId: DEFAULTS.calendarId,
    examCalendarId: DEFAULTS.examCalendarId
  };
  const migrated = migrateSettings(raw);
  if (!migrated) return out;

  if (isPlainObj(migrated.subjects)) {
    const subjects = Object.create(null);
    let count = 0;
    for (const k of Object.keys(migrated.subjects)) {
      if (count >= 100) break;
      const entry = migrated.subjects[k];
      const code = normalizeSubjectCode(k);
      if (!code || !isPlainObj(entry)) continue;
      const color = normalizeColorName(entry.color);
      if (!color) continue;
      const rem = REMINDER_MODES.includes(String(entry.reminder || '')) ? String(entry.reminder) : '';
      const note = cleanStr(entry.note, 160);
      subjects[code] = {
        color,
        name: cleanStr(entry.name, 100),
        ...(rem ? { reminder: rem } : {}),
        ...(note ? { note } : {})
      };
      count++;
    }
    out.subjects = subjects;
  }

  if (Array.isArray(migrated.blacklist)) {
    out.blacklist = migrated.blacklist.slice(0, 100).filter(isPlainObj)
      .map(b => ({
        match: cleanStr(b.match, 100),
        name: cleanStr(b.name, 100),
        ...(b.type === 'code' || b.type === 'name' ? { type: b.type } : {})
      }))
      .filter(b => b.match);
  }

  if (Array.isArray(migrated.skippedSessions)) {
    const refNow = now instanceof Date ? now : new Date();
    const cutoff = skipPruneCutoffIso(refNow);
    const seen = new Set();
    const cleaned = [];
    for (const rawKey of migrated.skippedSessions) {
      if (cleaned.length >= MAX_SKIPPED_SESSIONS) break;
      if (typeof rawKey !== 'string') continue;
      const m = SKIP_KEY_RE.exec(rawKey.trim());
      if (!m) continue;
      const dateIso = m[1];
      const code = m[2].toUpperCase();
      const ps = Number(m[3]);
      const pe = Number(m[4]);
      if (!isValidIsoDate(dateIso) || dateIso < cutoff) continue;
      if (!Number.isInteger(ps) || ps < 1 || ps > 16 || !Number.isInteger(pe) || pe < ps || pe > 16) continue;
      const canonical = `${dateIso}|${code}|${ps}|${pe}`;
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      cleaned.push(canonical);
    }
    out.skippedSessions = cleaned;
  }

  if (typeof migrated.animateMascot === 'boolean') out.animateMascot = migrated.animateMascot;
  out.language = migrated.language === 'vi' ? 'vi' : 'en';
  if (UI_THEMES.includes(migrated.uiTheme)) out.uiTheme = migrated.uiTheme;
  if (typeof migrated.minimalMode === 'boolean') out.minimalMode = migrated.minimalMode;
  if (typeof migrated.ignoreAbsent === 'boolean') out.ignoreAbsent = migrated.ignoreAbsent;
  if (typeof migrated.automaticTimetable === 'boolean') out.automaticTimetable = migrated.automaticTimetable;
  if (typeof migrated.autoPortalLogin === 'boolean') out.autoPortalLogin = migrated.autoPortalLogin;
  if (Number.isInteger(migrated.weeksToCollect) && migrated.weeksToCollect >= 1 && migrated.weeksToCollect <= MAX_WEEKS_TO_COLLECT) {
    out.weeksToCollect = migrated.weeksToCollect;
  }
  if (typeof migrated.upcomingOnly === 'boolean') out.upcomingOnly = migrated.upcomingOnly;
  const freshness = Number(migrated.freshnessDays);
  if (Number.isInteger(freshness) && FRESHNESS_DAYS_OPTIONS.includes(freshness)) {
    out.freshnessDays = freshness;
  }
  const recheckHours = Number(migrated.autoRecheckHours);
  if (Number.isInteger(recheckHours) && AUTO_RECHECK_HOURS_OPTIONS.includes(recheckHours)) {
    out.autoRecheckHours = recheckHours;
  }
  if (typeof migrated.autoRecheckNotify === 'boolean') out.autoRecheckNotify = migrated.autoRecheckNotify;
  if (typeof migrated.showRoomHelper === 'boolean') out.showRoomHelper = migrated.showRoomHelper;
  if (VIEW_MODES.includes(migrated.defaultViewMode)) out.defaultViewMode = migrated.defaultViewMode;
  if (PNG_THEMES.includes(migrated.pngTheme)) out.pngTheme = migrated.pngTheme;
  const defCol = normalizeColorName(migrated.defaultColor);
  if (defCol) out.defaultColor = defCol;
  if (TITLE_FORMATS.includes(migrated.titleFormat)) out.titleFormat = migrated.titleFormat;
  if (typeof migrated.titleTemplate === 'string') out.titleTemplate = cleanStr(migrated.titleTemplate, 120);
  if (typeof migrated.descriptionTemplate === 'string') out.descriptionTemplate = cleanStr(migrated.descriptionTemplate, 240);
  if (REMINDER_MODES.includes(String(migrated.classReminder || ''))) out.classReminder = String(migrated.classReminder);
  if (REMINDER_MODES.includes(String(migrated.examReminder || ''))) out.examReminder = String(migrated.examReminder);
  if (typeof migrated.clientId === 'string') out.clientId = cleanStr(migrated.clientId, 120);
  if (typeof migrated.calendarId === 'string') out.calendarId = cleanStr(migrated.calendarId, 255) || 'primary';
  if (typeof migrated.examCalendarId === 'string') out.examCalendarId = cleanStr(migrated.examCalendarId, 255);
  return out;
}

export function findSubjectEntry(code, settings) {
  const key = normalizeSubjectCode(code);
  if (!key || !settings?.subjects) return null;
  return hasOwn(settings.subjects, key) ? settings.subjects[key] : null;
}

export function colorForClass(cls, settings = SETTINGS) {
  const entry = findSubjectEntry(cls?.code, settings);
  const found = entry ? lookupColor(entry.color) : null;
  if (found) return Object.assign({ assigned: true }, found);
  const def = lookupColor(settings?.defaultColor) || GOOGLE_COLORS.graphite;
  return Object.assign({ assigned: false }, def);
}

export function reminderForItem(item, isExam = false, settings = SETTINGS) {
  const entry = findSubjectEntry(item?.code, settings);
  if (entry?.reminder && REMINDER_MODES.includes(entry.reminder)) return entry.reminder;
  return (isExam ? settings?.examReminder : settings?.classReminder) || 'default';
}

export function resolveCalendarId(kind, settings = SETTINGS) {
  if (kind === 'exam' && settings?.examCalendarId) return settings.examCalendarId;
  return settings?.calendarId || 'primary';
}

export function setSubjectEntry(settings, code, color, name = '', reminder = undefined, note = undefined) {
  const key = normalizeSubjectCode(code);
  const colorName = normalizeColorName(color);
  if (!key || !colorName) return false;
  if (!isPlainObj(settings.subjects)) settings.subjects = Object.create(null);
  const existing = hasOwn(settings.subjects, key) ? settings.subjects[key] : null;
  const resolvedReminder = reminder !== undefined
    ? (REMINDER_MODES.includes(String(reminder || '')) ? String(reminder) : '')
    : (existing?.reminder || '');
  const resolvedNote = note !== undefined
    ? cleanStr(note, 160)
    : (existing?.note || '');
  settings.subjects[key] = {
    color: colorName,
    name: cleanStr(name, 100) || existing?.name || '',
    ...(resolvedReminder ? { reminder: resolvedReminder } : {}),
    ...(resolvedNote ? { note: resolvedNote } : {})
  };
  return true;
}

export function sessionSkipKey(cls) {
  if (!cls || typeof cls.exactDate !== 'string') return '';
  const dateIso = cls.exactDate.trim();
  if (!isValidIsoDate(dateIso)) return '';
  const ps = Number(cls.periodStart);
  const pe = Number(cls.periodEnd);
  if (!Number.isInteger(ps) || ps < 1 || ps > 16 || !Number.isInteger(pe) || pe < ps || pe > 16) return '';
  const code = normalizeSubjectCode(cls.code).replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  return `${dateIso}|${code}|${ps}|${pe}`;
}

export function isSessionSkipped(cls, settings = SETTINGS) {
  const list = settings?.skippedSessions;
  if (!Array.isArray(list) || !list.length) return false;
  const key = sessionSkipKey(cls);
  return !!key && list.includes(key);
}

export function toggleSkippedSession(settings, cls) {
  const key = sessionSkipKey(cls);
  if (!settings || !key) return false;
  const current = Array.isArray(settings.skippedSessions) ? settings.skippedSessions.slice() : [];
  const idx = current.indexOf(key);
  if (idx >= 0) {
    current.splice(idx, 1);
    settings.skippedSessions = current;
    return false;
  }
  current.push(key);
  settings.skippedSessions = current.slice(-MAX_SKIPPED_SESSIONS);
  return true;
}

export function autoAssignSubjectColors(settings, subjectsList, presetName = 'distinct', { recolorAll = false } = {}) {
  if (!isPlainObj(settings)) return 0;
  if (!isPlainObj(settings.subjects)) settings.subjects = Object.create(null);
  const palette = hasOwn(PALETTE_PRESETS, presetName) ? PALETTE_PRESETS[presetName] : PALETTE_PRESETS.distinct;

  const targets = new Map();
  if (Array.isArray(subjectsList) && subjectsList.length) {
    for (const item of subjectsList) {
      const code = normalizeSubjectCode(typeof item === 'string' ? item : item?.code);
      if (!code || targets.has(code)) continue;
      targets.set(code, typeof item === 'string' ? '' : cleanStr(item?.name, 100));
    }
  } else if (recolorAll) {
    for (const code of Object.keys(settings.subjects)) {
      const norm = normalizeSubjectCode(code);
      if (norm && !targets.has(norm)) targets.set(norm, settings.subjects[code]?.name || '');
    }
  }
  if (!targets.size) return 0;

  const usage = new Map(palette.map(c => [c, 0]));
  if (!recolorAll) {
    for (const code of Object.keys(settings.subjects)) {
      const col = normalizeColorName(settings.subjects[code]?.color);
      if (col && usage.has(col)) usage.set(col, usage.get(col) + 1);
    }
  }

  let assigned = 0;
  for (const [code, name] of targets.entries()) {
    if (!recolorAll && hasOwn(settings.subjects, code)) continue;
    let bestColor = palette[0];
    let bestUsage = Infinity;
    for (const col of palette) {
      const count = usage.get(col) || 0;
      if (count < bestUsage) {
        bestUsage = count;
        bestColor = col;
        if (count === 0) break;
      }
    }
    if (setSubjectEntry(settings, code, bestColor, name)) {
      usage.set(bestColor, (usage.get(bestColor) || 0) + 1);
      assigned++;
    }
  }
  return assigned;
}

export function buildExportableSettings(current) {
  const clean = sanitizeSettings(current);
  delete clean.clientId;
  clean.autoPortalLogin = false;
  clean.subjects = Object.assign({}, clean.subjects);
  return { version: SETTINGS_SCHEMA_VERSION, exportedAt: new Date().toISOString(), settings: clean };
}

export function parseImportedSettings(jsonText, existingClientId = '') {
  const parsed = JSON.parse(jsonText);
  const raw = parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object'
    ? parsed.settings : parsed;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid settings payload');
  const next = sanitizeSettings(raw);
  next.autoPortalLogin = false;
  if (!next.clientId && existingClientId) next.clientId = cleanStr(existingClientId, 120);
  return next;
}

export function toStorageSettings(settings) {
  const clean = sanitizeSettings(settings);
  return { ...clean, subjects: Object.assign({}, clean.subjects) };
}

export const SETTINGS = sanitizeSettings(null);

export function applyRawSettings(raw) {
  const next = sanitizeSettings(raw);
  for (const key of Object.keys(SETTINGS)) delete SETTINGS[key];
  Object.assign(SETTINGS, next);
  setCurrentLanguage(SETTINGS.language);
  return SETTINGS;
}

function mergeSettingsChanges(base, next, latest) {
  const result = Object.assign(Object.create(null), latest);
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (JSON.stringify(base[key]) === JSON.stringify(next[key])) continue;
    if (!hasOwn(next, key)) delete result[key];
    else if (key === 'skippedSessions') {
      const removed = new Set(base[key].filter(value => !next[key].includes(value)));
      result[key] = [...new Set([
        ...latest[key].filter(value => !removed.has(value)),
        ...next[key].filter(value => !base[key].includes(value))
      ])];
    } else if (isPlainObj(next[key]) && isPlainObj(latest[key])) {
      result[key] = mergeSettingsChanges(base[key] ?? {}, next[key], latest[key]);
    } else {
      result[key] = next[key];
    }
  }
  return result;
}

export function createSettingsStore(storageArea) {
  const settingsLock = work => globalThis.navigator?.locks
    ? navigator.locks.request('tdtu-settings', work)
    : work();
  return {
    async load() {
      const r = await storageArea.get('settings');
      if (!isPlainObj(r?.settings) || r.settings.schemaVersion === SETTINGS_SCHEMA_VERSION) {
        return applyRawSettings(r?.settings);
      }
      return settingsLock(async () => {
        const { settings } = await storageArea.get('settings') || {};
        const sanitized = applyRawSettings(settings);
        if (isPlainObj(settings) && settings.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
          await storageArea.set({ settings: toStorageSettings(sanitized) }).catch(() => {});
        }
        return sanitized;
      });
    },
    save(next, base) {
      const draft = toStorageSettings(next);
      return settingsLock(async () => {
        const latest = base ? toStorageSettings((await storageArea.get('settings'))?.settings) : null;
        const payload = base ? toStorageSettings(mergeSettingsChanges(base, draft, latest)) : draft;
        await storageArea.set({ settings: payload });
        return applyRawSettings(payload);
      });
    },
    reset: () => settingsLock(() => storageArea.remove('settings'))
  };
}
