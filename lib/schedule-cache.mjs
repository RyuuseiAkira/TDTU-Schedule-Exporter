// lib/schedule-cache.mjs — serialized local storage cache queue for classes and exams.
import { offsetCalendarDate, vietnamDate } from './dates.mjs';
import { ext, sanitizeClass } from './shared.mjs';

const MAX_CACHED_ITEMS = 400;
let writeChain = Promise.resolve();

function sanitizeCachedExam(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.name !== 'string' || typeof raw.start !== 'string' || typeof raw.end !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(raw.start) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(raw.end)) return null;
  return {
    key: String(raw.key || ''),
    name: raw.name.slice(0, 195),
    engName: typeof raw.engName === 'string' ? raw.engName.slice(0, 200) : '',
    code: typeof raw.code === 'string' ? raw.code.slice(0, 16) : '',
    group: typeof raw.group === 'string' ? raw.group.slice(0, 60) : '',
    room: typeof raw.room === 'string' ? raw.room.slice(0, 100) : '',
    start: raw.start,
    end: raw.end,
    examKind: typeof raw.examKind === 'string' ? raw.examKind : ''
  };
}

async function readCachedScheduleRaw() {
  if (!ext.storage?.local?.get) return { updatedAt: 0, classes: [], exams: [] };
  try {
    const r = await ext.storage.local.get('cachedSchedule');
    const c = r?.cachedSchedule;
    if (!c || typeof c !== 'object') return { updatedAt: 0, classes: [], exams: [] };
    return {
      updatedAt: Number(c.updatedAt) || 0,
      classes: Array.isArray(c.classes) ? c.classes.map(sanitizeClass).filter(Boolean) : [],
      exams: Array.isArray(c.exams) ? c.exams.map(sanitizeCachedExam).filter(Boolean) : []
    };
  } catch {
    return { updatedAt: 0, classes: [], exams: [] };
  }
}

/**
 * Load the sanitized cached classes/exams snapshot after any pending cache writes settle.
 */
export async function loadCachedSchedule() {
  await writeChain;
  return readCachedScheduleRaw();
}

async function writeCachedScheduleInternal({
  classes = null,
  exams = null,
  replaceRanges = null,
  replaceExamKinds = null,
  replaceAllExams = false,
  now = new Date()
} = {}) {
  if (!ext.storage?.local?.set) return;
  try {
    const prev = await readCachedScheduleRaw();
    const minDate = offsetCalendarDate(vietnamDate(now), -7);

    let nextClasses = prev.classes;
    if (Array.isArray(classes)) {
      const ranges = Array.isArray(replaceRanges)
        ? replaceRanges.filter(r => r && typeof r.from === 'string' && typeof r.to === 'string')
        : [];
      const inReplacedRange = iso => ranges.some(r => iso >= r.from && iso < r.to);
      const retained = ranges.length
        ? prev.classes.filter(cls => cls.exactDate && !inReplacedRange(cls.exactDate))
        : prev.classes;
      const byKey = new Map();
      const merged = [...retained, ...classes.map(sanitizeClass).filter(Boolean)];
      for (const cls of merged) {
        if (!cls.exactDate || cls.exactDate < minDate) continue;
        const k = [cls.exactDate, cls.code, cls.name, cls.periodStart, cls.periodEnd].join('|');
        byKey.set(k, cls);
      }
      nextClasses = [...byKey.values()]
        .sort((a, b) => a.exactDate.localeCompare(b.exactDate) || a.periodStart - b.periodStart)
        .slice(0, MAX_CACHED_ITEMS);
    }

    let nextExams = prev.exams;
    if (Array.isArray(exams)) {
      const kindSet = Array.isArray(replaceExamKinds) && replaceExamKinds.length ? new Set(replaceExamKinds) : null;
      const retained = replaceAllExams
        ? []
        : kindSet
          ? prev.exams.filter(ex => !kindSet.has(ex.examKind))
          : prev.exams;
      const byKey = new Map();
      const merged = [...retained, ...exams.map(sanitizeCachedExam).filter(Boolean)];
      for (const ex of merged) {
        if (ex.start.slice(0, 10) < minDate) continue;
        const k = ex.key || [ex.start, ex.code, ex.name].join('|');
        byKey.set(k, ex);
      }
      nextExams = [...byKey.values()]
        .sort((a, b) => a.start.localeCompare(b.start))
        .slice(0, MAX_CACHED_ITEMS);
    }

    await ext.storage.local.set({
      cachedSchedule: { updatedAt: now.getTime(), classes: nextClasses, exams: nextExams }
    });
  } catch {}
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
