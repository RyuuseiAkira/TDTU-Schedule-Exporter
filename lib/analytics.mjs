// lib/analytics.mjs — pure schedule analytics: Up Next session finder, weekly load summary,
// free-slot finder, room parser, exam countdown, cache diffing, exam-vs-class conflict detection,
// and persistent local schedule snapshot (zero tokens).
import { PERIOD_TIMES } from './config.mjs';
import {
  classDateIso, eligibleDate, ext, isBlacklisted, isExcluded, offsetCalendarDate,
  parseRoomInfo, sanitizeClass, SETTINGS, vietnamDate
} from './shared.mjs';

export { parseRoomInfo };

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
  return { dateIso, hm, ms: now.getTime() };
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

export async function saveCachedSchedule({
  classes = null,
  exams = null,
  replaceRanges = null,
  replaceExamKinds = null,
  replaceAllExams = false,
  now = new Date()
} = {}) {
  if (!ext.storage?.local?.set) return;
  try {
    const prev = await loadCachedSchedule();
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
  // Prioritize currently active sessions (exams first if overlapping an active class), then earliest upcoming.
  candidates.sort((a, b) => {
    const aNow = a.startMs <= vn.ms && vn.ms < a.endMs;
    const bNow = b.startMs <= vn.ms && vn.ms < b.endMs;
    if (aNow !== bNow) return aNow ? -1 : 1;
    if (aNow && bNow && a.kind !== b.kind) return a.kind === 'exam' ? -1 : 1;
    return a.startMs - b.startMs || (a.kind === 'exam' ? -1 : 1);
  });
  const best = candidates[0];
  const happeningNow = best.startMs <= vn.ms && vn.ms < best.endMs;
  return {
    ...best,
    state: happeningNow ? 'now' : 'upcoming',
    minutesLeft: happeningNow ? Math.max(1, Math.ceil((best.endMs - vn.ms) / 60000)) : 0,
    minutesUntil: happeningNow ? 0 : Math.max(1, Math.ceil((best.startMs - vn.ms) / 60000)),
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
// When `settings` is provided, skips cancelled/blacklisted/past-cutoff entries so hidden items never trigger warnings.
export function findExamClassOverlaps(exams, classes, settings = null, cutoff = '') {
  if (!Array.isArray(exams) || !exams.length || !Array.isArray(classes) || !classes.length) return [];
  const classesByDate = new Map();
  for (const cls of classes) {
    if (!cls?.exactDate) continue;
    if (settings && isExcluded(cls, cutoff, settings)) continue;
    let list = classesByDate.get(cls.exactDate);
    if (!list) { list = []; classesByDate.set(cls.exactDate, list); }
    list.push(cls);
  }
  const overlaps = [];
  for (const exam of exams) {
    if (!exam?.start || !exam?.end) continue;
    const dateIso = exam.start.slice(0, 10);
    if (settings && (!eligibleDate(dateIso, cutoff) || isBlacklisted(exam, settings))) continue;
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

function formatHM(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const FREE_DAY_START = parseHM('06:50');
const FREE_DAY_END = parseHM('17:55');
const FREE_MIN_GAP = 90;

// Pure daytime free-slot finder across Mon-Sat in `range` ({ from, to } half-open ISO dates).
export function computeFreeSlots(eligibleClasses, range) {
  const list = Array.isArray(eligibleClasses) ? eligibleClasses : [];
  let from = range?.from;
  let to = range?.to;
  if ((!from || !to) && list.length) {
    const isos = list.map(c => classDateIso(c)).sort();
    const loDow = new Date(isos[0] + 'T00:00:00Z').getUTCDay();
    const hiDow = new Date(isos[isos.length - 1] + 'T00:00:00Z').getUTCDay();
    from = offsetCalendarDate(isos[0], -((loDow + 6) % 7));
    to = offsetCalendarDate(isos[isos.length - 1], -((hiDow + 6) % 7) + 7);
  }
  if (!from || !to || from >= to) {
    return { freeDays: 0, freeDates: [], slots: [], longestSlot: null };
  }

  const byDate = new Map();
  for (const cls of list) {
    const iso = classDateIso(cls);
    let bucket = byDate.get(iso);
    if (!bucket) { bucket = []; byDate.set(iso, bucket); }
    bucket.push(cls);
  }

  let freeDays = 0;
  const freeDates = [];
  const slots = [];
  let cursorIso = from;
  for (let guard = 0; guard < 62 && cursorIso < to; guard++, cursorIso = offsetCalendarDate(cursorIso, 1)) {
    const dow = new Date(cursorIso + 'T00:00:00Z').getUTCDay();
    if (dow === 0) continue; // Mon-Sat only
    const dayClasses = byDate.get(cursorIso);
    if (!dayClasses || !dayClasses.length) {
      freeDays++;
      freeDates.push({ dateIso: cursorIso, dayOfWeek: dow });
      continue;
    }

    const rawIntervals = [];
    for (const cls of dayClasses) {
      const ps = PERIOD_TIMES[cls.periodStart];
      const pe = PERIOD_TIMES[cls.periodEnd] || ps;
      if (!ps || !pe) continue;
      const s = Math.max(FREE_DAY_START, parseHM(ps.s));
      const e = Math.min(FREE_DAY_END, parseHM(pe.e));
      if (s < e) rawIntervals.push([s, e]);
    }
    rawIntervals.sort((a, b) => a[0] - b[0]);

    const merged = [];
    for (const [s, e] of rawIntervals) {
      if (merged.length && s <= merged[merged.length - 1][1]) {
        if (e > merged[merged.length - 1][1]) merged[merged.length - 1][1] = e;
      } else {
        merged.push([s, e]);
      }
    }

    let t = FREE_DAY_START;
    for (const [s, e] of merged) {
      if (s - t >= FREE_MIN_GAP) {
        slots.push({ dateIso: cursorIso, dayOfWeek: dow, fromHM: formatHM(t), toHM: formatHM(s), minutes: s - t });
      }
      if (e > t) t = e;
    }
    if (FREE_DAY_END - t >= FREE_MIN_GAP) {
      slots.push({ dateIso: cursorIso, dayOfWeek: dow, fromHM: formatHM(t), toHM: formatHM(FREE_DAY_END), minutes: FREE_DAY_END - t });
    }
  }

  let longestSlot = null;
  for (const slot of slots) {
    if (!longestSlot || slot.minutes > longestSlot.minutes) longestSlot = slot;
  }
  return { freeDays, freeDates, slots, longestSlot };
}

// Compute Vietnam-calendar D-N countdown for all upcoming non-blacklisted exams.
export function computeExamCountdown(exams, settings = SETTINGS, now = new Date()) {
  const byKey = new Map();
  if (!Array.isArray(exams) || !exams.length) return { nextExam: null, byKey };

  const vn = vietnamNowParts(now);
  const todayMs = Date.parse(vn.dateIso + 'T00:00:00Z');
  const upcoming = [];

  for (const ex of exams) {
    if (!ex || typeof ex.start !== 'string' || typeof ex.end !== 'string') continue;
    if (isBlacklisted(ex, settings)) continue;
    const dateIso = ex.start.slice(0, 10);
    if (dateIso < vn.dateIso) continue;
    const startMs = Date.parse(ex.start + '+07:00');
    const endMs = Date.parse(ex.end + '+07:00');
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= vn.ms) continue;
    const examDayMs = Date.parse(dateIso + 'T00:00:00Z');
    if (!Number.isFinite(examDayMs)) continue;
    const daysUntil = Math.max(0, Math.round((examDayMs - todayMs) / 86400000));
    const key = ex.key || [ex.code || '', ex.name || '', ex.group || '', ex.start, ex.end].join('|');
    byKey.set(key, daysUntil);
    upcoming.push({ exam: ex, key, dateIso, startMs, endMs, daysUntil });
  }

  upcoming.sort((a, b) => a.startMs - b.startMs);
  const first = upcoming[0];
  const nextExam = first ? {
    ...first.exam,
    key: first.key,
    dateIso: first.dateIso,
    startHM: first.exam.start.slice(11, 16),
    endHM: first.exam.end.slice(11, 16),
    daysUntil: first.daysUntil
  } : null;

  return { nextExam, byKey };
}

const MAKEUP_NOTE_RE = /dạy\s*bù|day\s*bu|học\s*bù|hoc\s*bu|make[-\s]?up/i;
const ABSENT_NOTE_RE = /báo\s*vắng|bao\s*vang/i;

function isMakeupSession(cls) {
  return MAKEUP_NOTE_RE.test(String(cls?.note || ''));
}

function isAbsentSession(cls) {
  return Boolean(cls?.absent) || ABSENT_NOTE_RE.test(String(cls?.note || ''));
}

function diffSessionKey(cls) {
  const id = String(cls.code || '').trim().toUpperCase() || String(cls.name || '').trim().toLowerCase();
  return `${cls.exactDate}|${id}|${cls.periodStart}|${cls.periodEnd}`;
}

// Pure diff between previous and newly collected classes on overlapping dates.
export function diffCachedSchedules(prevClasses, nextClasses) {
  const prev = Array.isArray(prevClasses) ? prevClasses : [];
  const next = Array.isArray(nextClasses) ? nextClasses : [];
  const prevDates = new Set(prev.map(c => c?.exactDate).filter(Boolean));
  const nextDates = new Set(next.map(c => c?.exactDate).filter(Boolean));
  const overlapDates = new Set([...nextDates].filter(d => prevDates.has(d)));

  const roomChanges = [];
  const newlyAbsent = [];
  const newlyMakeup = [];
  if (!overlapDates.size) {
    return { roomChanges, newlyAbsent, newlyMakeup, totalChanges: 0 };
  }

  const prevByKey = new Map();
  for (const cls of prev) {
    if (!cls?.exactDate || !overlapDates.has(cls.exactDate)) continue;
    prevByKey.set(diffSessionKey(cls), cls);
  }

  for (const cur of next) {
    if (!cur?.exactDate || !overlapDates.has(cur.exactDate)) continue;
    const old = prevByKey.get(diffSessionKey(cur));
    if (old) {
      const oldRoom = String(old.room || '').trim();
      const curRoom = String(cur.room || '').trim();
      if (oldRoom !== curRoom && (oldRoom || curRoom)) {
        roomChanges.push({
          dateIso: cur.exactDate,
          code: cur.code || '',
          name: cur.name || '',
          periodStart: cur.periodStart,
          periodEnd: cur.periodEnd,
          fromRoom: oldRoom,
          toRoom: curRoom,
          cls: cur
        });
      }
      if (!isAbsentSession(old) && isAbsentSession(cur)) {
        newlyAbsent.push({
          dateIso: cur.exactDate,
          code: cur.code || '',
          name: cur.name || '',
          periodStart: cur.periodStart,
          periodEnd: cur.periodEnd,
          room: curRoom,
          note: cur.note || '',
          cls: cur
        });
      }
      if (!isMakeupSession(old) && isMakeupSession(cur)) {
        newlyMakeup.push({
          dateIso: cur.exactDate,
          code: cur.code || '',
          name: cur.name || '',
          periodStart: cur.periodStart,
          periodEnd: cur.periodEnd,
          room: curRoom,
          note: cur.note || '',
          cls: cur
        });
      }
    } else {
      const curRoom = String(cur.room || '').trim();
      if (isAbsentSession(cur)) {
        newlyAbsent.push({
          dateIso: cur.exactDate,
          code: cur.code || '',
          name: cur.name || '',
          periodStart: cur.periodStart,
          periodEnd: cur.periodEnd,
          room: curRoom,
          note: cur.note || '',
          cls: cur
        });
      }
      if (isMakeupSession(cur)) {
        newlyMakeup.push({
          dateIso: cur.exactDate,
          code: cur.code || '',
          name: cur.name || '',
          periodStart: cur.periodStart,
          periodEnd: cur.periodEnd,
          room: curRoom,
          note: cur.note || '',
          cls: cur
        });
      }
    }
  }

  return {
    roomChanges,
    newlyAbsent,
    newlyMakeup,
    totalChanges: roomChanges.length + newlyAbsent.length + newlyMakeup.length
  };
}
