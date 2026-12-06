// lib/analytics.mjs — pure schedule analytics: Up Next session finder, weekly load summary,
// exam-vs-class conflict detection, and persistent local schedule snapshot (zero tokens).
import { PERIOD_TIMES } from './config.mjs';
import {
  classDateIso, ext, isBlacklisted, isExcluded, offsetCalendarDate,
  sanitizeClass, SETTINGS, vietnamDate
} from './shared.mjs';

const MAX_CACHED_ITEMS = 400;

function parseHM(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function vietnamNowParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(now);
  const get = t => parts.find(p => p.type === t)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  const dateIso = `${get('year')}-${get('month')}-${get('day')}`;
  const hm = `${hour}:${get('minute')}`;
  return { dateIso, hm, ms: Date.parse(`${dateIso}T${hm}:00+07:00`) };
}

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

export async function loadCachedSchedule() {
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

export async function saveCachedSchedule({ classes = null, exams = null, now = new Date() } = {}) {
  if (!ext.storage?.local?.set) return;
  try {
    const prev = await loadCachedSchedule();
    const minDate = offsetCalendarDate(vietnamDate(now), -7);

    let nextClasses = prev.classes;
    if (Array.isArray(classes)) {
      const byKey = new Map();
      const merged = [...prev.classes, ...classes.map(sanitizeClass).filter(Boolean)];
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
      const byKey = new Map();
      const merged = [...prev.exams, ...exams.map(sanitizeCachedExam).filter(Boolean)];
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

// Find currently happening or next upcoming class/exam within the next 7 days (Vietnam time).
export function findNextUpcomingSession(cache, settings = SETTINGS, now = new Date()) {
  if (!cache || typeof cache !== 'object') return null;
  const vn = vietnamNowParts(now);
  const horizonDate = offsetCalendarDate(vn.dateIso, 7);
  const tomorrowIso = offsetCalendarDate(vn.dateIso, 1);
  const candidates = [];

  for (const cls of (cache.classes || [])) {
    if (!cls?.exactDate || cls.exactDate < vn.dateIso || cls.exactDate > horizonDate) continue;
    if (isExcluded(cls, '', settings)) continue;
    const ps = PERIOD_TIMES[cls.periodStart];
    const pe = PERIOD_TIMES[cls.periodEnd] || ps;
    if (!ps || !pe) continue;
    const startMs = Date.parse(`${cls.exactDate}T${ps.s}:00+07:00`);
    const endMs = Date.parse(`${cls.exactDate}T${pe.e}:00+07:00`);
    if (endMs <= vn.ms) continue;
    candidates.push({
      kind: 'class',
      code: cls.code || '',
      name: cls.name,
      room: cls.room || '',
      group: cls.group || '',
      dateIso: cls.exactDate,
      startHM: ps.s,
      endHM: pe.e,
      startMs,
      endMs
    });
  }

  for (const ex of (cache.exams || [])) {
    const dateIso = ex?.start?.slice(0, 10);
    if (!dateIso || dateIso < vn.dateIso || dateIso > horizonDate) continue;
    if (isBlacklisted(ex, settings)) continue;
    const startMs = Date.parse(ex.start + '+07:00');
    const endMs = Date.parse(ex.end + '+07:00');
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= vn.ms) continue;
    candidates.push({
      kind: 'exam',
      code: ex.code || '',
      name: ex.name,
      room: ex.room || '',
      group: ex.group || '',
      dateIso,
      startHM: ex.start.slice(11, 16),
      endHM: ex.end.slice(11, 16),
      startMs,
      endMs
    });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.startMs - b.startMs || (a.kind === 'exam' ? -1 : 1));
  const best = candidates[0];
  const happeningNow = best.startMs <= vn.ms && vn.ms < best.endMs;
  return {
    ...best,
    state: happeningNow ? 'now' : 'upcoming',
    minutesLeft: happeningNow ? Math.max(1, Math.round((best.endMs - vn.ms) / 60000)) : 0,
    minutesUntil: happeningNow ? 0 : Math.max(1, Math.round((best.startMs - vn.ms) / 60000)),
    isToday: best.dateIso === vn.dateIso,
    isTomorrow: best.dateIso === tomorrowIso
  };
}

// Pure weekly workload summary for a class week's eligible sessions.
export function computeWeekSummary(eligibleClasses) {
  const list = Array.isArray(eligibleClasses) ? eligibleClasses : [];
  if (!list.length) {
    return { sessionCount: 0, totalPeriods: 0, totalMinutes: 0, totalHours: 0, activeDays: 0, busiestDay: null, breakCount: 0, breakMinutes: 0 };
  }

  const byDay = new Map();
  let totalPeriods = 0;
  let totalMinutes = 0;

  for (const cls of list) {
    const periods = Math.max(1, (cls.periodEnd || cls.periodStart || 1) - (cls.periodStart || 1) + 1);
    const ps = PERIOD_TIMES[cls.periodStart];
    const pe = PERIOD_TIMES[cls.periodEnd] || ps;
    const mins = (ps && pe) ? Math.max(0, parseHM(pe.e) - parseHM(ps.s)) : periods * 50;
    totalPeriods += periods;
    totalMinutes += mins;

    const iso = classDateIso(cls);
    let bucket = byDay.get(iso);
    if (!bucket) {
      bucket = { dateIso: iso, dayOfWeek: cls.dayOfWeek, periods: 0, sessions: 0, intervals: [] };
      byDay.set(iso, bucket);
    }
    bucket.periods += periods;
    bucket.sessions++;
    if (ps && pe) bucket.intervals.push([parseHM(ps.s), parseHM(pe.e)]);
  }

  let busiestDay = null;
  let breakCount = 0;
  let breakMinutes = 0;
  for (const day of byDay.values()) {
    if (!busiestDay || day.periods > busiestDay.periods || (day.periods === busiestDay.periods && day.sessions > busiestDay.sessions)) {
      busiestDay = { dateIso: day.dateIso, dayOfWeek: day.dayOfWeek, periods: day.periods, sessions: day.sessions };
    }
    day.intervals.sort((a, b) => a[0] - b[0]);
    let prevEnd = -1;
    for (const [s, e] of day.intervals) {
      if (prevEnd >= 0 && s - prevEnd >= 45) {
        breakCount++;
        breakMinutes += (s - prevEnd);
      }
      if (e > prevEnd) prevEnd = e;
    }
  }

  return {
    sessionCount: list.length,
    totalPeriods,
    totalMinutes,
    totalHours: Math.round(totalMinutes / 6) / 10,
    activeDays: byDay.size,
    busiestDay,
    breakCount,
    breakMinutes
  };
}

// Detect time overlaps between exam sessions and regular class sessions on the same YYYY-MM-DD date.
export function findExamClassOverlaps(exams, classes) {
  if (!Array.isArray(exams) || !exams.length || !Array.isArray(classes) || !classes.length) return [];
  const classesByDate = new Map();
  for (const cls of classes) {
    if (!cls?.exactDate) continue;
    let list = classesByDate.get(cls.exactDate);
    if (!list) { list = []; classesByDate.set(cls.exactDate, list); }
    list.push(cls);
  }
  const overlaps = [];
  for (const exam of exams) {
    if (!exam?.start || !exam?.end) continue;
    const dateIso = exam.start.slice(0, 10);
    const sameDayClasses = classesByDate.get(dateIso);
    if (!sameDayClasses) continue;
    const exStart = Date.parse(exam.start + '+07:00');
    const exEnd = Date.parse(exam.end + '+07:00');
    if (!Number.isFinite(exStart) || !Number.isFinite(exEnd)) continue;

    for (const cls of sameDayClasses) {
      const ps = PERIOD_TIMES[cls.periodStart];
      const pe = PERIOD_TIMES[cls.periodEnd] || ps;
      if (!ps || !pe) continue;
      const clsStart = Date.parse(`${dateIso}T${ps.s}:00+07:00`);
      const clsEnd = Date.parse(`${dateIso}T${pe.e}:00+07:00`);
      const lo = Math.max(exStart, clsStart);
      const hi = Math.min(exEnd, clsEnd);
      if (lo < hi) {
        const fmt = ms => new Date(ms + 7 * 3600000).toISOString().slice(11, 16);
        overlaps.push({ exam, cls, dateIso, fromHM: fmt(lo), toHM: fmt(hi) });
      }
    }
  }
  return overlaps;
}
