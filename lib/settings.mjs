// lib/settings.mjs — Schema v4 settings migration, sanitization, subject registry, calendar routing, and reactive store.
import {
  DEFAULTS, GOOGLE_COLOR_BY_ID, GOOGLE_COLORS, MAX_WEEKS_TO_COLLECT,
  REMINDER_MODES, SETTINGS_SCHEMA_VERSION, TITLE_FORMATS
} from './config.mjs';
import { setCurrentLanguage } from './i18n.mjs';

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

// Deterministic v1/v2/v3 -> v4 migration: collapses parallel subjectColors + subjectNames into subjects[UPPER_CODE].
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

export function sanitizeSettings(raw) {
  const out = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    language: DEFAULTS.language,
    animateMascot: DEFAULTS.animateMascot,
    subjects: defaultSubjectsClone(),
    blacklist: DEFAULTS.blacklist.map(b => ({ ...b })),
    ignoreAbsent: DEFAULTS.ignoreAbsent,
    automaticTimetable: DEFAULTS.automaticTimetable,
    weeksToCollect: DEFAULTS.weeksToCollect,
    upcomingOnly: DEFAULTS.upcomingOnly,
    defaultColor: DEFAULTS.defaultColor,
    titleFormat: DEFAULTS.titleFormat,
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
      subjects[code] = {
        color,
        name: cleanStr(entry.name, 100),
        ...(rem ? { reminder: rem } : {})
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

  if (typeof migrated.animateMascot === 'boolean') out.animateMascot = migrated.animateMascot;
  out.language = migrated.language === 'vi' ? 'vi' : 'en';
  if (typeof migrated.ignoreAbsent === 'boolean') out.ignoreAbsent = migrated.ignoreAbsent;
  if (typeof migrated.automaticTimetable === 'boolean') out.automaticTimetable = migrated.automaticTimetable;
  if (Number.isInteger(migrated.weeksToCollect) && migrated.weeksToCollect >= 1 && migrated.weeksToCollect <= MAX_WEEKS_TO_COLLECT) {
    out.weeksToCollect = migrated.weeksToCollect;
  }
  if (typeof migrated.upcomingOnly === 'boolean') out.upcomingOnly = migrated.upcomingOnly;
  const defCol = normalizeColorName(migrated.defaultColor);
  if (defCol) out.defaultColor = defCol;
  if (TITLE_FORMATS.includes(migrated.titleFormat)) out.titleFormat = migrated.titleFormat;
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

export function setSubjectEntry(settings, code, color, name = '', reminder = undefined) {
  const key = normalizeSubjectCode(code);
  const colorName = normalizeColorName(color);
  if (!key || !colorName) return false;
  const existing = hasOwn(settings.subjects, key) ? settings.subjects[key] : null;
  const resolvedReminder = reminder !== undefined
    ? (REMINDER_MODES.includes(String(reminder || '')) ? String(reminder) : '')
    : (existing?.reminder || '');
  settings.subjects[key] = {
    color: colorName,
    name: cleanStr(name, 100) || existing?.name || '',
    ...(resolvedReminder ? { reminder: resolvedReminder } : {})
  };
  return true;
}

export function buildExportableSettings(current) {
  const clean = sanitizeSettings(current);
  delete clean.clientId;
  clean.subjects = Object.assign({}, clean.subjects);
  return { version: SETTINGS_SCHEMA_VERSION, exportedAt: new Date().toISOString(), settings: clean };
}

export function parseImportedSettings(jsonText, existingClientId = '') {
  const parsed = JSON.parse(jsonText);
  const raw = parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object'
    ? parsed.settings : parsed;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid settings payload');
  const next = sanitizeSettings(raw);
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

export function createSettingsStore(storageArea) {
  return {
    async load() {
      const r = await storageArea.get('settings');
      const raw = r?.settings;
      const sanitized = applyRawSettings(raw);
      if (isPlainObj(raw) && raw.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
        storageArea.set({ settings: toStorageSettings(sanitized) }).catch?.(() => {});
      }
      return sanitized;
    },
    async save(next) {
      const payload = toStorageSettings(next);
      await storageArea.set({ settings: payload });
      return applyRawSettings(payload);
    }
  };
}
