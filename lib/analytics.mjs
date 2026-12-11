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
    from = mondayOfIso(isos[0]);
    to = offsetCalendarDate(mondayOfIso(isos[isos.length - 1]), 7);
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

function examKindOf(ex) {
  return String(ex?.examKind || '').trim();
}

function examExactKey(ex) {
  const k = String(ex?.key || '').trim();
  return k ? `${examKindOf(ex)}|${k}` : '';
}

function examSubjectKey(ex) {
  const id = String(ex?.code || '').trim().toUpperCase() || String(ex?.name || '').trim().toLowerCase();
  if (!id) return '';
  const group = String(ex?.group || '').trim().toLowerCase();
  return `${examKindOf(ex)}|${id}|${group}`;
}

function makeExamDiffEntry(ex) {
  return {
    examKind: examKindOf(ex),
    dateIso: String(ex?.start || '').slice(0, 10),
    code: ex?.code || '',
    name: ex?.name || '',
    start: String(ex?.start || '').trim(),
    end: String(ex?.end || '').trim(),
    room: String(ex?.room || '').trim(),
    exam: ex
  };
}

// Pure diff between previous and newly collected exams within overlapping examKinds.
export function diffCachedExams(prevExams, nextExams) {
  const prev = Array.isArray(prevExams) ? prevExams.filter(e => e && typeof e === 'object') : [];
  const next = Array.isArray(nextExams) ? nextExams.filter(e => e && typeof e === 'object') : [];
  const prevKinds = new Set(prev.map(examKindOf));
  const nextKinds = new Set(next.map(examKindOf));
  const overlapKinds = new Set([...nextKinds].filter(k => prevKinds.has(k)));

  const roomChanges = [];
  const timeChanges = [];
  const added = [];
  const removed = [];
  if (!overlapKinds.size) {
    return { roomChanges, timeChanges, added, removed, totalChanges: 0 };
  }

  const prevPool = prev.filter(ex => overlapKinds.has(examKindOf(ex)));
  const nextPool = next.filter(ex => overlapKinds.has(examKindOf(ex)));

  const { pairs, unmatchedPrev, unmatchedNext } = matchItemsInPools(
    prevPool,
    nextPool,
    examExactKey,
    examSubjectKey,
    (oldEx, curEx) => (oldEx.start === curEx.start ? 2 : 0) +
      (String(oldEx.room || '').trim() === String(curEx.room || '').trim() ? 1 : 0)
  );

  for (const { prev: oldEx, next: curEx } of pairs) {
    const oldRoom = String(oldEx.room || '').trim();
    const curRoom = String(curEx.room || '').trim();
    const oldStart = String(oldEx.start || '').trim();
    const oldEnd = String(oldEx.end || '').trim();
    const curStart = String(curEx.start || '').trim();
    const curEnd = String(curEx.end || '').trim();

    if (oldRoom !== curRoom && (oldRoom || curRoom)) {
      roomChanges.push({
        examKind: examKindOf(curEx),
        dateIso: curStart.slice(0, 10),
        code: curEx.code || '',
        name: curEx.name || '',
        fromRoom: oldRoom,
        toRoom: curRoom,
        exam: curEx
      });
    }
    if (oldStart !== curStart || oldEnd !== curEnd) {
      timeChanges.push({
        examKind: examKindOf(curEx),
        dateIso: curStart.slice(0, 10),
        code: curEx.code || '',
        name: curEx.name || '',
        fromStart: oldStart,
        fromEnd: oldEnd,
        toStart: curStart,
        toEnd: curEnd,
        room: curRoom,
        exam: curEx
      });
    }
  }

  for (const curEx of unmatchedNext) added.push(makeExamDiffEntry(curEx));
  for (const oldEx of unmatchedPrev) removed.push(makeExamDiffEntry(oldEx));

  return {
    roomChanges,
    timeChanges,
    added,
    removed,
    totalChanges: roomChanges.length + timeChanges.length + added.length + removed.length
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
