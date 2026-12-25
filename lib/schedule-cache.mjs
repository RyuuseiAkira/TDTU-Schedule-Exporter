// lib/schedule-cache.mjs — serialized local storage cache queue for classes and exams.
import { isValidIsoDate, offsetCalendarDate, vietnamDate } from './dates.mjs';
import { ext, sanitizeClass } from './shared.mjs';

const MAX_CACHED_ITEMS = 400;
let writeChain = Promise.resolve();

function validRanges(ranges) {
  return Array.isArray(ranges)
    ? ranges.filter(r => isValidIsoDate(r?.from) && isValidIsoDate(r?.to) && r.from < r.to)
    : [];
}

function sanitizeCachedExam(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.name !== 'string' || typeof raw.start !== 'string' || typeof raw.end !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(raw.start) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(raw.end)) return null;
  return {
    key: String(raw.key || ''),
    termId: /^[A-Za-z0-9._-]{1,32}$/.test(raw.termId || '')
      ? String(raw.termId)
      : /^[A-Za-z0-9._-]{1,32}(?=\|)/.exec(raw.key || '')?.[0] || '',
    name: raw.name.slice(0, 195),
    engName: typeof raw.engName === 'string' ? raw.engName.slice(0, 200) : '',
    code: typeof raw.code === 'string' ? raw.code.slice(0, 24) : '',
    group: typeof raw.group === 'string' ? raw.group.slice(0, 60) : '',
    room: typeof raw.room === 'string' ? raw.room.slice(0, 100) : '',
    note: typeof raw.note === 'string' ? raw.note.slice(0, 200) : '',
    seat: typeof raw.seat === 'string' ? raw.seat.slice(0, 24) : '',
    start: raw.start,
    end: raw.end,
    examKind: typeof raw.examKind === 'string' ? raw.examKind : ''
  };
}

async function readCachedScheduleRaw() {
  if (!ext.storage?.local?.get) return { updatedAt: 0, classes: [], exams: [] };
  const r = await ext.storage.local.get('cachedSchedule');
  const c = r?.cachedSchedule;
  if (!c || typeof c !== 'object') return { updatedAt: 0, classes: [], exams: [] };
  return {
    updatedAt: Number(c.updatedAt) || 0,
    classesUpdatedAt: Number(c.classesUpdatedAt ?? c.updatedAt) || 0,
    classes: Array.isArray(c.classes) ? c.classes.map(sanitizeClass).filter(Boolean) : [],
    classRanges: validRanges(c.classRanges),
    exams: Array.isArray(c.exams) ? c.exams.map(sanitizeCachedExam).filter(Boolean) : []
  };
}

/**
 * Load the sanitized cached classes/exams snapshot after any pending cache writes settle.
 */
export async function loadCachedSchedule() {
  await writeChain;
  return readCachedScheduleRaw().catch(() => ({ updatedAt: 0, classes: [], exams: [] }));
}

export function coversToday(ranges, now = new Date()) {
  const today = vietnamDate(now);
  return validRanges(ranges).some(r => r.from <= today && today < r.to);
}

async function writeCachedScheduleInternal({
  classes = null,
  exams = null,
  replaceRanges = null,
  replaceExamScopes = [],
  now = new Date()
} = {}) {
  if (!ext.storage?.local?.get || !ext.storage?.local?.set) throw new Error('Schedule storage unavailable');
  try {
    const prev = await readCachedScheduleRaw();
    const minDate = offsetCalendarDate(vietnamDate(now), -7);

    let nextClasses = prev.classes;
    let classRanges = prev.classRanges || [];
    if (Array.isArray(classes)) {
      const ranges = validRanges(replaceRanges);
      const inReplacedRange = iso => ranges.some(r => iso >= r.from && iso < r.to);
      const retained = ranges.length
        ? prev.classes.filter(cls => cls.exactDate && !inReplacedRange(cls.exactDate))
        : prev.classes;
      const byKey = new Map();
      const merged = [...retained, ...classes.map(sanitizeClass).filter(Boolean)];
      for (const cls of merged) {
        if (!cls.exactDate || cls.exactDate < minDate) continue;
        const k = [cls.exactDate, cls.code, cls.name, cls.group, cls.periodStart, cls.periodEnd].join('|');
        byKey.set(k, cls);
      }
      const ordered = [...byKey.values()]
        .toSorted((a, b) => a.exactDate.localeCompare(b.exactDate) || a.periodStart - b.periodStart);
      nextClasses = ordered.slice(0, MAX_CACHED_ITEMS);
      const firstOmittedDate = ordered[MAX_CACHED_ITEMS]?.exactDate;
      const covered = [...classRanges, ...ranges].toSorted((a, b) => a.from.localeCompare(b.from));
      classRanges = [];
      for (const range of covered) {
        const from = range.from < minDate ? minDate : range.from;
        const to = firstOmittedDate && firstOmittedDate < range.to ? firstOmittedDate : range.to;
        if (from >= to) continue;
        const last = classRanges.at(-1);
        if (!last || from > last.to) classRanges.push({ from, to });
        else if (to > last.to) last.to = to;
      }
    }

    let nextExams = prev.exams;
    if (Array.isArray(exams)) {
      const scopes = Array.isArray(replaceExamScopes) ? replaceExamScopes : [];
      const retained = prev.exams.filter(ex => !ex.termId || !scopes.some(scope =>
        scope?.termId === ex.termId && scope.kind === ex.examKind));
      const byKey = new Map();
      const merged = [...retained, ...exams.map(sanitizeCachedExam).filter(Boolean)];
      for (const ex of merged) {
        if (ex.start.slice(0, 10) < minDate) continue;
        const k = ex.key || [ex.start, ex.code, ex.name].join('|');
        byKey.set(k, ex);
      }
      nextExams = [...byKey.values()]
        .toSorted((a, b) => a.start.localeCompare(b.start))
        .slice(0, MAX_CACHED_ITEMS);
    }

    const cachedSchedule = {
      updatedAt: now.getTime(),
      classesUpdatedAt: Array.isArray(classes) && coversToday(replaceRanges, now) ? now.getTime() : (prev.classesUpdatedAt || 0),
      classes: nextClasses, classRanges, exams: nextExams
    };
    await ext.storage.local.set({ cachedSchedule });
    return cachedSchedule;
  } catch (error) {
    throw new Error('Schedule cache update failed', { cause: error });
  }
}

/**
 * Serialize a partial or full schedule cache update so concurrent writers never clobber each other.
 */
export function saveCachedSchedule(opts = {}) {
  const run = () => writeCachedScheduleInternal(opts);
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => {});
  return next;
}

export async function requestCachedScheduleSave(options) {
  let timer;
  try {
    const response = await Promise.race([
      ext.runtime.sendMessage({ type: 'schedule:cache-save', options }),
      new Promise(resolve => { timer = setTimeout(resolve, 2000); })
    ]);
    return response?.cache ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
