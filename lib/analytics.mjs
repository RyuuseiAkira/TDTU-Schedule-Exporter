// lib/analytics.mjs — pure schedule analytics: Up Next session finder, weekly load summary,
// free-slot finder, room parser, exam countdown, cache diffing, exam-vs-class conflict detection,
// and persistent local schedule snapshot re-exports (zero tokens).
import { PERIOD_TIMES } from './config.mjs';
import { mondayOfIso, offsetCalendarDate, parseHM, vietnamNowParts } from './dates.mjs';
import {
  classDateIso, eligibleDate, isBlacklisted, isExcluded,
  parseRoomInfo, SETTINGS
} from './shared.mjs';

export { parseRoomInfo };
export { loadCachedSchedule, saveCachedSchedule } from './schedule-cache.mjs';
export { shiftForPeriod, shiftRangeForClass, formatShiftCanonical } from './dates.mjs';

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
      periodStart: cls.periodStart,
      periodEnd: cls.periodEnd,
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
      if (prevEnd >= 0 && s - prevEnd >= 60) {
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

export function indexExamClassOverlaps(overlaps) {
  const byClass = new Map();
  const byExam = new Map();
  for (const ov of (overlaps || [])) {
    if (ov?.cls && !byClass.has(ov.cls)) byClass.set(ov.cls, ov);
    if (ov?.exam && !byExam.has(ov.exam)) byExam.set(ov.exam, ov);
  }
  return { byClass, byExam };
}

// Detect time overlaps between exam sessions and regular class sessions on the same YYYY-MM-DD date.
// When `settings` is provided, skips cancelled/blacklisted/past-cutoff entries so hidden items never trigger warnings.
export function findExamClassOverlaps(exams, classes, settings = null, cutoff = '') {
  if (!Array.isArray(exams) || !exams.length || !Array.isArray(classes) || !classes.length) return [];
  const classesByDate = Map.groupBy(
    classes.filter(cls => cls?.exactDate && !(settings && isExcluded(cls, cutoff, settings))),
    cls => cls.exactDate
  );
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

export function indexExamOverlaps(overlaps) {
  const clashing = new Set();
  for (const ov of (overlaps || [])) {
    if (ov?.a) clashing.add(ov.a);
    if (ov?.b) clashing.add(ov.b);
  }
  return clashing;
}

// Detect time overlaps between exam sessions on the same YYYY-MM-DD date.
// Adjacent exams (e.g. 07:30–09:00 vs 09:00–10:30) satisfy lo === hi and do NOT overlap.
// When `settings` is provided, skips blacklisted/past-cutoff entries so hidden items never trigger warnings.
export function findExamOverlaps(exams, settings = null, cutoff = '') {
  if (!Array.isArray(exams) || exams.length < 2) return [];
  const valid = [];
  for (const exam of exams) {
    if (!exam?.start || !exam?.end) continue;
    const dateIso = exam.start.slice(0, 10);
    if (settings && (!eligibleDate(dateIso, cutoff) || isBlacklisted(exam, settings))) continue;
    const startMs = Date.parse(exam.start + '+07:00');
    const endMs = Date.parse(exam.end + '+07:00');
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    valid.push({ exam, dateIso, startMs, endMs });
  }
  const byDate = Map.groupBy(valid, item => item.dateIso);
  const overlaps = [];
  const fmt = ms => new Date(ms + 7 * 3600000).toISOString().slice(11, 16);
  for (const [dateIso, dayExams] of byDate) {
    if (dayExams.length < 2) continue;
    dayExams.sort((x, y) => x.startMs - y.startMs || x.endMs - y.endMs);
    for (let i = 0; i < dayExams.length; i++) {
      const a = dayExams[i];
      for (let j = i + 1; j < dayExams.length; j++) {
        const b = dayExams[j];
        if (b.startMs >= a.endMs) break;
        const lo = Math.max(a.startMs, b.startMs);
        const hi = Math.min(a.endMs, b.endMs);
        if (lo < hi) {
          overlaps.push({ a: a.exam, b: b.exam, dateIso, fromHM: fmt(lo), toHM: fmt(hi) });
        }
      }
    }
  }
  return overlaps.sort((x, y) =>
    x.dateIso.localeCompare(y.dateIso) ||
    x.fromHM.localeCompare(y.fromHM) ||
    x.toHM.localeCompare(y.toHM)
  );
}

const EXAM_GRID_MIN_HOUR = 6;
const EXAM_GRID_MAX_HOUR = 22;
const EXAM_GRID_MIN_SPAN = 4;
const EXAM_GRID_DEFAULT_START = 7;
const EXAM_GRID_DEFAULT_END = 18;

// Group dated exams by ISO Monday (`YYYY-MM-DD`), sorted chronologically.
export function groupExamsByWeek(exams) {
  if (!Array.isArray(exams) || !exams.length) return [];
  const byWeek = new Map();
  for (const exam of exams) {
    const dateIso = typeof exam?.start === 'string' ? exam.start.slice(0, 10) : '';
    const mondayIso = mondayOfIso(dateIso);
    if (!mondayIso) continue;
    let bucket = byWeek.get(mondayIso);
    if (!bucket) {
      bucket = [];
      byWeek.set(mondayIso, bucket);
    }
    bucket.push(exam);
  }
  return Array.from(byWeek.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([mondayIso, list]) => ({
      mondayIso,
      exams: list.sort((x, y) =>
        String(x.start || '').localeCompare(String(y.start || '')) ||
        String(x.end || '').localeCompare(String(y.end || ''))
      )
    }));
}

// Pure minute-accurate weekly exam clock-time grid solver with greedy overlap lane splitting.
// Adjacent exams (e.g. 07:30-09:00 and 09:00-10:30) satisfy startMin === clusterMaxEnd and stay subCols === 1.
export function computeExamGridLayout(exams, weekMondayIso) {
  const list = Array.isArray(exams) ? exams : [];
  let mondayIso = typeof weekMondayIso === 'string' && mondayOfIso(weekMondayIso) === weekMondayIso
    ? weekMondayIso
    : '';
  if (!mondayIso) {
    for (const exam of list) {
      const m = mondayOfIso(typeof exam?.start === 'string' ? exam.start.slice(0, 10) : '');
      if (m && (!mondayIso || m < mondayIso)) mondayIso = m;
    }
  }
  const days = mondayIso
    ? Array.from({ length: 7 }, (_, i) => offsetCalendarDate(mondayIso, i))
    : [];
  const dayIndexByIso = new Map(days.map((iso, idx) => [iso, idx]));

  const entriesByDay = new Map();
  let minStartMin = Infinity;
  let maxEndMin = -Infinity;

  for (const exam of list) {
    if (typeof exam?.start !== 'string' || typeof exam?.end !== 'string') continue;
    const dateIso = exam.start.slice(0, 10);
    const dayIndex = dayIndexByIso.get(dateIso);
    if (dayIndex === undefined) continue;
    const startHM = exam.start.slice(11, 16);
    const sameDay = exam.end.slice(0, 10) === dateIso;
    const endHM = sameDay ? exam.end.slice(11, 16) : '24:00';
    const startMin = parseHM(startHM);
    const endMin = endHM === '24:00' ? 1440 : parseHM(endHM);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) continue;
    if (startMin < minStartMin) minStartMin = startMin;
    if (endMin > maxEndMin) maxEndMin = endMin;
    let bucket = entriesByDay.get(dayIndex);
    if (!bucket) {
      bucket = [];
      entriesByDay.set(dayIndex, bucket);
    }
    bucket.push({ exam, dayIndex, dateIso, startMin, endMin, subCol: 0, subCols: 1 });
  }

  let startHour = EXAM_GRID_DEFAULT_START;
  let endHour = EXAM_GRID_DEFAULT_END;
  if (minStartMin < maxEndMin) {
    const rawStart = Math.floor(minStartMin / 60);
    const rawEnd = Math.ceil(maxEndMin / 60);
    startHour = Math.max(EXAM_GRID_MIN_HOUR, Math.min(EXAM_GRID_MAX_HOUR - EXAM_GRID_MIN_SPAN, rawStart));
    endHour = Math.min(EXAM_GRID_MAX_HOUR, Math.max(startHour + EXAM_GRID_MIN_SPAN, rawEnd));
  }

  const blocks = [];
  for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
    const dayEntries = entriesByDay.get(dayIndex);
    if (!dayEntries || !dayEntries.length) continue;
    dayEntries.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

    let cluster = [];
    let clusterMaxEnd = -1;
    let laneEnds = [];

    const flushCluster = () => {
      if (!cluster.length) return;
      const total = Math.max(1, laneEnds.length);
      for (const item of cluster) {
        item.subCols = total;
        blocks.push(item);
      }
      cluster = [];
      laneEnds = [];
      clusterMaxEnd = -1;
    };

    for (const entry of dayEntries) {
      if (cluster.length && entry.startMin >= clusterMaxEnd) {
        flushCluster();
      }
      let lane = -1;
      for (let i = 0; i < laneEnds.length; i++) {
        if (entry.startMin >= laneEnds[i]) {
          lane = i;
          break;
        }
      }
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(entry.endMin);
      } else {
        laneEnds[lane] = entry.endMin;
      }
      entry.subCol = lane;
      cluster.push(entry);
      if (entry.endMin > clusterMaxEnd) clusterMaxEnd = entry.endMin;
    }
    flushCluster();
  }

  return { days, startHour, endHour, blocks };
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
    from = mondayOfIso(isos[0]);
    to = offsetCalendarDate(mondayOfIso(isos[isos.length - 1]), 7);
  }
  if (!from || !to || from >= to) {
    return { freeDays: 0, freeDates: [], slots: [], longestSlot: null };
  }

  const byDate = Map.groupBy(list, cls => classDateIso(cls));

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

function classSubjectId(cls) {
  return String(cls?.code || '').trim().toUpperCase() || String(cls?.name || '').trim().toLowerCase();
}

function diffSessionKey(cls) {
  const id = classSubjectId(cls);
  return id ? `${cls.exactDate}|${id}|${cls.periodStart}|${cls.periodEnd}` : '';
}

function diffSubjectDateKey(cls) {
  const id = classSubjectId(cls);
  return id ? `${cls.exactDate}|${id}` : '';
}

function makeClassDiffEntry(cls) {
  return {
    dateIso: cls.exactDate,
    code: cls.code || '',
    name: cls.name || '',
    periodStart: cls.periodStart,
    periodEnd: cls.periodEnd,
    room: String(cls.room || '').trim(),
    note: cls.note || '',
    cls
  };
}

function matchItemsInPools(prevList, nextList, exactKeyFn, fallbackKeyFn, scoreFn) {
  const prevMatched = new Array(prevList.length).fill(false);
  const nextMatched = new Array(nextList.length).fill(false);
  const pairs = [];

  const runPass = (keyFn, isFallback) => {
    for (let ni = 0; ni < nextList.length; ni++) {
      if (nextMatched[ni]) continue;
      const nk = keyFn(nextList[ni]);
      if (!nk) continue;
      let bestPi = -1;
      let bestScore = -Infinity;
      for (let pi = 0; pi < prevList.length; pi++) {
        if (prevMatched[pi]) continue;
        if (keyFn(prevList[pi]) !== nk) continue;
        const score = isFallback ? scoreFn(prevList[pi], nextList[ni]) : 0;
        if (bestPi === -1 || score > bestScore) {
          bestPi = pi;
          bestScore = score;
          if (!isFallback) break;
        }
      }
      if (bestPi !== -1) {
        prevMatched[bestPi] = true;
        nextMatched[ni] = true;
        pairs.push({ prev: prevList[bestPi], next: nextList[ni], isFallback });
      }
    }
  };

  runPass(exactKeyFn, false);
  runPass(fallbackKeyFn, true);

  return {
    pairs,
    unmatchedPrev: prevList.filter((_, i) => !prevMatched[i]),
    unmatchedNext: nextList.filter((_, i) => !nextMatched[i])
  };
}

// Pure diff between previous and newly collected classes on overlapping dates.
export function diffCachedSchedules(prevClasses, nextClasses, prevRanges = [], nextRanges = []) {
  const prev = Array.isArray(prevClasses) ? prevClasses : [];
  const next = Array.isArray(nextClasses) ? nextClasses : [];
  const prevDates = new Set(prev.map(c => c?.exactDate).filter(Boolean));
  const nextDates = new Set(next.map(c => c?.exactDate).filter(Boolean));
  const isCovered = (date, dates, ranges) => dates.has(date) || ranges.some(r => date >= r.from && date < r.to);
  const overlapDates = new Set([...prevDates, ...nextDates].filter(date =>
    isCovered(date, prevDates, prevRanges) && isCovered(date, nextDates, nextRanges)));

  const roomChanges = [];
  const periodChanges = [];
  const added = [];
  const removed = [];
  const newlyAbsent = [];
  const newlyMakeup = [];
  if (!overlapDates.size) {
    return { roomChanges, periodChanges, added, removed, newlyAbsent, newlyMakeup, totalChanges: 0 };
  }

  const prevPool = prev.filter(cls => cls?.exactDate && overlapDates.has(cls.exactDate));
  const nextPool = next.filter(cls => cls?.exactDate && overlapDates.has(cls.exactDate));

  const { pairs, unmatchedPrev, unmatchedNext } = matchItemsInPools(
    prevPool,
    nextPool,
    diffSessionKey,
    diffSubjectDateKey,
    (oldCls, curCls) => {
      const sameGroup = String(oldCls.group || '').trim() === String(curCls.group || '').trim() ? 4 : 0;
      const sameRoom = String(oldCls.room || '').trim() === String(curCls.room || '').trim() ? 2 : 0;
      return sameGroup + sameRoom - Math.abs((oldCls.periodStart || 0) - (curCls.periodStart || 0)) * 0.01;
    }
  );

  for (const { prev: old, next: cur, isFallback } of pairs) {
    const oldRoom = String(old.room || '').trim();
    const curRoom = String(cur.room || '').trim();
    if (isFallback && (old.periodStart !== cur.periodStart || old.periodEnd !== cur.periodEnd)) {
      periodChanges.push({
        dateIso: cur.exactDate,
        code: cur.code || '',
        name: cur.name || '',
        fromPeriodStart: old.periodStart,
        fromPeriodEnd: old.periodEnd,
        toPeriodStart: cur.periodStart,
        toPeriodEnd: cur.periodEnd,
        periodStart: cur.periodStart,
        periodEnd: cur.periodEnd,
        room: curRoom,
        cls: cur
      });
    }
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
    if (!isAbsentSession(old) && isAbsentSession(cur)) newlyAbsent.push(makeClassDiffEntry(cur));
    if (!isMakeupSession(old) && isMakeupSession(cur)) newlyMakeup.push(makeClassDiffEntry(cur));
  }

  for (const cur of unmatchedNext) {
    const absent = isAbsentSession(cur);
    const makeup = isMakeupSession(cur);
    if (absent) newlyAbsent.push(makeClassDiffEntry(cur));
    if (makeup) newlyMakeup.push(makeClassDiffEntry(cur));
    if (!absent && !makeup) added.push(makeClassDiffEntry(cur));
  }

  for (const old of unmatchedPrev) {
    removed.push(makeClassDiffEntry(old));
  }

  return {
    roomChanges,
    periodChanges,
    added,
    removed,
    newlyAbsent,
    newlyMakeup,
    totalChanges: roomChanges.length + periodChanges.length + added.length + removed.length + newlyAbsent.length + newlyMakeup.length
  };
}

// Pure DOM-free formatter for schedule diff summaries (shared by collection UI and background recheck).
export function formatScheduleDiffDetails(diff, trFn) {
  if (!diff || !diff.totalChanges || typeof trFn !== 'function') return '';
  const parts = [];
  if (diff.roomChanges?.length) {
    parts.push(trFn(diff.roomChanges.length === 1 ? 'collection.changeRooms' : 'collection.changeRoomsPlural', { count: diff.roomChanges.length }));
  }
  if (diff.periodChanges?.length) {
    parts.push(trFn('collection.changePeriods', { count: diff.periodChanges.length }));
  }
  if (diff.newlyAbsent?.length) {
    parts.push(trFn('collection.changeAbsent', { count: diff.newlyAbsent.length }));
  }
  if (diff.newlyMakeup?.length) {
    parts.push(trFn('collection.changeMakeup', { count: diff.newlyMakeup.length }));
  }
  if (diff.added?.length) {
    parts.push(trFn('collection.changeAdded', { count: diff.added.length }));
  }
  if (diff.removed?.length) {
    parts.push(trFn('collection.changeRemoved', { count: diff.removed.length }));
  }
  return parts.join(', ');
}

// Compute class diff summary and verified replace ranges from newly collected weeks.
export function summarizeCollectedWeeksDiff(prevCache, weeks, trFn) {
  const list = Array.isArray(weeks) ? weeks : [];
  const nextClasses = list.flatMap(w => w?.classes || []);
  const verifiedWeeks = list.filter(w => w?.complete === true);
  const replaceRanges = verifiedWeeks.map(w => w.range).filter(Boolean);
  const diff = diffCachedSchedules(
    prevCache?.classes,
    verifiedWeeks.flatMap(w => w.classes || []),
    prevCache?.classRanges,
    replaceRanges
  );
  const summary = formatScheduleDiffDetails(diff, trFn);
  const total = Number(diff?.totalChanges) || 0;
  return { nextClasses, verifiedWeeks, replaceRanges, diff, summary, total };
}
