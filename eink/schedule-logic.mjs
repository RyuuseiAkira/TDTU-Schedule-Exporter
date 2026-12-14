// eink/schedule-logic.mjs — buttonless display state machine, Vietnam timezone math, exam countdowns, and X-Refresh-After planner.
import { PERIOD_TIMES } from '../lib/config.mjs';
import { parseHM } from '../lib/dates.mjs';
import { matchesFilter, offsetCalendarDate, parseRoomInfo } from '../lib/shared.mjs';

export function formatClockTime(time, clockFormat) {
  if (clockFormat !== 12 || !time) return time;
  return `${Number(time.slice(0, 2)) % 12 || 12}${time.slice(2)}`;
}

export function nowParts(now = new Date(), tz = 'Asia/Ho_Chi_Minh') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const get = type => parts.find(p => p.type === type)?.value || '00';
  const dateIso = `${get('year')}-${get('month')}-${get('day')}`;
  const hour = Number.parseInt(get('hour'), 10);
  const minute = Number.parseInt(get('minute'), 10);
  const seconds = get('second');
  const dow = new Date(dateIso + 'T00:00:00Z').getUTCDay();
  return {
    dateIso,
    hour,
    minute,
    second: Number.parseInt(seconds, 10),
    minutesOfDay: hour * 60 + minute,
    hhmm: `${get('hour')}:${get('minute')}`,
    localTime: `${dateIso}T${get('hour')}:${get('minute')}:${seconds}`,
    dow
  };
}

export function daysBetweenIso(fromIso, toIso) {
  const a = Date.parse(fromIso + 'T00:00:00Z');
  const b = Date.parse(toIso + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

export const sessionStarts = [1, 4, 7, 10, 13].map(p => PERIOD_TIMES[p].s);

export function enrichClass(cls, display) {
  const startTime = (PERIOD_TIMES[cls.periodStart] || PERIOD_TIMES[1]).s;
  const endTime = (PERIOD_TIMES[cls.periodEnd] || PERIOD_TIMES[cls.periodStart] || PERIOD_TIMES[1]).e;
  const titleFormat = display.titleFormat || 'vi';
  let title = cls.name || '';
  if (titleFormat === 'en' && cls.engName) title = cls.engName;
  else if (titleFormat === 'code-vi' && cls.code) title = `${cls.code} · ${cls.name}`;
  const roomInfo = parseRoomInfo(cls.room);
  return {
    ...cls,
    title,
    startTime,
    endTime,
    startMin: parseHM(startTime),
    endMin: parseHM(endTime),
    roomShort: cls.room || (roomInfo?.online ? 'Online' : '—')
  };
}

export function enrichExam(exam, todayIso, display) {
  const dateIso = String(exam.start || '').slice(0, 10);
  const startTime = String(exam.start || '').slice(11, 16);
  const endTime = String(exam.end || '').slice(11, 16);
  const daysLeft = Math.max(0, daysBetweenIso(todayIso, dateIso));
  const titleFormat = display.titleFormat || 'vi';
  let title = exam.name || '';
  if (titleFormat === 'en' && exam.engName) title = exam.engName;
  else if (titleFormat === 'code-vi' && exam.code) title = `${exam.code} · ${exam.name}`;
  return {
    ...exam,
    title,
    dateIso,
    startTime,
    endTime,
    startMin: parseHM(startTime),
    endMin: parseHM(endTime),
    daysLeft
  };
}

function filterClasses(classes, display) {
  const list = Array.isArray(classes) ? classes : [];
  const blacklist = Array.isArray(display.blacklist) ? display.blacklist : [];
  return list
    .filter(cls => {
      if (!cls || !cls.exactDate) return false;
      if (display.ignoreAbsent && cls.absent) return false;
      if (blacklist.some(rule => matchesFilter(cls, rule))) return false;
      return true;
    })
    .map(cls => enrichClass(cls, display))
    .sort((a, b) => a.exactDate.localeCompare(b.exactDate) || a.periodStart - b.periodStart);
}

function filterUpcomingExams(exams, now, display) {
  const list = Array.isArray(exams) ? exams : [];
  return list
    .filter(ex => ex && typeof ex.start === 'string' && ex.start.length >= 16)
    .map(ex => enrichExam(ex, now.dateIso, display))
    .filter(ex => (ex.end || ex.start) > now.localTime)
    .sort((a, b) => a.start.localeCompare(b.start));
}

function isOverrideActive(override, now) {
  if (!override || !override.mode || override.mode === 'auto') return false;
  if (override.expiresAt) {
    const exp = Date.parse(override.expiresAt);
    if (Number.isFinite(exp) && exp <= now.getTime()) return false;
  }
  return true;
}

export function isHourInWindow(hour, start, end) {
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

export function computeRefreshAfterSec(now, config, { activeClasses = [], todayExams = [], upcomingExams = todayExams } = {}) {
  const { sleep, tz } = config;
  const t = nowParts(now, tz);
  const clamp = s => Math.max(sleep.minSec, Math.min(sleep.maxSec, Math.round(s)));

  // Exams can interrupt quiet hours.
  const nowWallMs = Date.parse(t.localTime + 'Z');
  let examWake = Infinity;
  for (const exam of upcomingExams) {
    for (const boundary of [exam.start, exam.end]) {
      const delay = (Date.parse(boundary + 'Z') - nowWallMs) / 1000;
      if (delay > 0) examWake = Math.min(examWake, delay);
    }
  }

  if (isHourInWindow(t.hour, sleep.nightStartHour, sleep.nightEndHour)) {
    const minsUntilWake = (sleep.nightEndHour * 60 - t.minutesOfDay + 1440) % 1440;
    return clamp(Math.min(examWake, minsUntilWake * 60 - t.second + 60));
  }

  const baseSec = todayExams.length > 0 ? sleep.examDayRefreshSec : sleep.dayRefreshSec;

  let wakeSec = Math.min(baseSec, examWake);
  for (const item of [...activeClasses, ...todayExams]) {
    for (const time of sessionStarts) {
      const boundary = parseHM(time);
      if (boundary > t.minutesOfDay && item.startMin < boundary && boundary < item.endMin) {
        wakeSec = Math.min(wakeSec, (boundary - t.minutesOfDay) * 60 - t.second);
      }
    }
  }
  for (const item of activeClasses) {
    if (item.startMin > t.minutesOfDay) {
      wakeSec = Math.min(wakeSec, (item.startMin - t.minutesOfDay) * 60 - t.second);
    }
    if (item.endMin > t.minutesOfDay) {
      wakeSec = Math.min(wakeSec, (item.endMin - t.minutesOfDay) * 60 - t.second);
    }
  }
  return clamp(wakeSec);
}

export function buildViewModel(store, config, now = new Date()) {
  const { display, override, tz } = config;
  const t = nowParts(now, tz);
  const todayIso = t.dateIso;
  const tomorrowIso = offsetCalendarDate(todayIso, 1);

  const classes = filterClasses(store?.classes, display);
  const allUpcomingExams = filterUpcomingExams(store?.exams, t, display);
  const windowExams = allUpcomingExams.filter(ex => ex.daysLeft <= display.examWindowDays);
  const todayExams = windowExams.filter(ex => ex.daysLeft === 0);

  const todayClasses = classes
    .filter(c => c.exactDate === todayIso)
    .map(c => ({
      ...c,
      state: t.minutesOfDay >= c.endMin ? 'done' : t.minutesOfDay >= c.startMin ? 'now' : 'next'
    }));

  const tomorrowClasses = classes
    .filter(c => c.exactDate === tomorrowIso)
    .map(c => ({ ...c, state: 'upcoming' }));

  // Next active class day if both today & tomorrow are empty
  const nextFutureClass = classes.find(c => c.exactDate > tomorrowIso);
  const nextFutureIso = nextFutureClass ? nextFutureClass.exactDate : '';
  const nextFutureClasses = nextFutureIso
    ? classes.filter(c => c.exactDate === nextFutureIso).map(c => ({ ...c, state: 'upcoming' }))
    : [];

  const remainingToday = todayClasses.filter(c => c.state !== 'done');
  const todayAllDone = todayClasses.length > 0 && remainingToday.length === 0;
  const eveningSwitch = t.hour >= display.eveningSwitchHour || todayAllDone;

  const activeOverride = isOverrideActive(override, now) ? override.mode : null;
  let mode = activeOverride || 'auto';
  let resolvedView = 'today';

  if (mode === 'note') {
    resolvedView = 'note';
  } else if (mode === 'exams') {
    resolvedView = 'exams';
  } else if (mode === 'classes') {
    resolvedView = eveningSwitch && tomorrowClasses.length > 0 ? 'tomorrow' : 'today';
  } else {
    // Auto buttonless logic:
    // 1. Exam today -> exam focus view.
    // 2. Evening (or today finished) -> tomorrow prep view (or exam view if exams soon & tomorrow empty).
    // 3. Daytime -> today's classes (+ exam banner if exam within window; if today empty & exam <= 7d -> exam view).
    if (todayExams.length > 0) {
      resolvedView = 'exams';
    } else if (eveningSwitch) {
      if (tomorrowClasses.length > 0) resolvedView = 'tomorrow';
      else if (windowExams.length > 0) resolvedView = 'exams';
      else resolvedView = nextFutureClasses.length > 0 ? 'nextDay' : 'tomorrow';
    } else if (todayClasses.length > 0) {
      resolvedView = 'today';
    } else if (windowExams.length > 0 && windowExams[0].daysLeft <= 7) {
      resolvedView = 'exams';
    } else if (tomorrowClasses.length > 0) {
      resolvedView = 'tomorrow';
    } else {
      resolvedView = nextFutureClasses.length > 0 ? 'nextDay' : 'today';
    }
  }

  const refreshAfterSec = computeRefreshAfterSec(now, config, {
    activeClasses: todayClasses,
    todayExams,
    upcomingExams: allUpcomingExams
  });

  return {
    tz,
    now: t,
    todayIso,
    tomorrowIso,
    nextFutureIso,
    mode,
    resolvedView,
    isOverride: Boolean(activeOverride),
    weeks: Array.isArray(store?.weeks) ? store.weeks : [],
    classes,
    todayClasses,
    tomorrowClasses,
    nextFutureClasses,
    upcomingExams: allUpcomingExams,
    windowExams,
    nextExam: windowExams[0] || allUpcomingExams[0] || null,
    override: {
      noteTitle: override?.noteTitle || '',
      noteBody: override?.noteBody || ''
    },
    sync: {
      lastSuccessAt: store?.lastSavedAt || store?.lastSuccessAt || '',
      status: store?.syncStatus || 'idle',
      error: store?.lastError || ''
    },
    refreshAfterSec
  };
}
