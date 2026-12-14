import { readFileSync } from 'node:fs';
import { mondayOfIso, offsetCalendarDate } from '../lib/dates.mjs';
import { cleanStr } from '../lib/settings.mjs';
import { formatClockTime, nowParts, sessionStarts } from './schedule-logic.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
let cachedStyles = '';
function studioStyles() {
  if (!cachedStyles) {
    const fonts = read('./fonts/fonts.css').replace(/url\(([^)]+)\)/g, (_, file) => {
      const font = readFileSync(new URL('./fonts/' + file, import.meta.url));
      return 'url(data:font/woff2;base64,' + font.toString('base64') + ')';
    });
    cachedStyles = fonts + read('./studio.css');
  }
  return cachedStyles;
}
const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const date = iso => new Date(iso + 'T00:00:00Z');
const dayLabel = iso => monthDay.format(date(iso));
const dateNum = iso => date(iso).getUTCDate();
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const connectingWords = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'the', 'to', 'with']);
const conventionalShortNames = new Map([['database management systems', 'DBMS']]);

export function withoutAccents(name) {
  return name.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').replaceAll('Đ', 'D');
}

function withoutLabMarker(name) {
  return name
    .replace(/^Thực\s+hành(?=$|[\s:–—-])\s*[:–—-]?\s*/iu, '')
    .replace(/\s*(?:\((?:TH|Thực\s+hành)\)|\[(?:TH|Thực\s+hành)\]|[-–—]\s+(?:TH|Thực\s+hành))\s*$/iu, '');
}

function shortenCourseName(name) {
  const words = withoutAccents(name).match(/[a-z0-9]+(?:\+\+|#)?/gi) || [];
  const conventional = conventionalShortNames.get(words.join(' ').toLowerCase());
  if (conventional) return conventional;

  const terms = words.filter(word => !connectingWords.has(word.toLowerCase()));
  const level = terms.length > 1 && /^(?:\d{1,2}|[IVX]{1,4})$/.test(terms.at(-1)) ? terms.pop() : '';
  if (terms.length === 1) return level ? `${terms[0].slice(0, 4)} ${level}` : terms[0].slice(0, 5);
  const initials = terms.map(word => /^(?:[A-Z]{2,3}|[A-Za-z](?:\+\+|#))$/.test(word) ? word : word[0].toUpperCase()).join('');
  return initials ? initials.slice(0, 5 - level.length) + level : name.slice(0, 5);
}

function events(vm) {
  const exams = vm.upcomingExams.map(exam => ({
    ...exam,
    exactDate: exam.dateIso,
    roomShort: exam.room || '—',
    exam: true
  }));
  return [...vm.classes, ...exams].map(event => {
    const rawEnglish = cleanStr(event.engName, 200).normalize('NFC');
    const rawName = cleanStr(event.name, 200).normalize('NFC');
    const englishName = event.exam ? rawEnglish : withoutLabMarker(rawEnglish);
    const localName = event.exam ? rawName : withoutLabMarker(rawName);
    const preferredName = englishName || (event.exam ? withoutAccents(localName) : '');
    const code = preferredName ? '' : cleanStr(event.code, 32);
    const name = preferredName || code || withoutAccents(localName) || 'Class';
    const lab = event.lab === true || englishName !== rawEnglish || localName !== rawName;
    const session = sessionStarts.filter(time => time <= event.startTime).length || 1;
    const endSession = Math.max(session, event.endTime ? sessionStarts.filter(time => time < event.endTime).length : session);
    return {
      ...event,
      start: event.exam ? event.start : `${event.exactDate}T${event.startTime}:00`,
      end: event.exam ? event.end || event.start : `${event.exactDate}T${event.endTime}:00`,
      title: name,
      shortTitle: code || shortenCourseName(name),
      showCourseCode: Boolean(code),
      badge: event.exam ? 'E' : lab ? 'L' : '',
      session,
      endSession
    };
  }).sort((a, b) => a.start.localeCompare(b.start));
}

function eventBadge(badge) {
  if (!badge) return '';
  const type = badge === 'E' ? 'Exam' : 'Lab';
  return `<span class="badge event-badge" role="img" aria-label="${type}">${badge}</span>`;
}

const AGENDA_BODY_HEIGHT = 192;
const AGENDA_MAX_DAYS = 5;
const AGENDA_MAX_ROWS = 7;

export function roomyAgendaLayout(days, rows) {
  if (days < 1 || days > AGENDA_MAX_DAYS || rows < days || rows > AGENDA_MAX_ROWS) return null;
  const headerH = 15;
  const rowGap = 5;
  // Keep the taller next-day pill and the preview footer clear.
  const free = 188 - days * headerH - 5 - (rows - days) * rowGap;
  const rowH = Math.min(44, Math.floor((free - (days - 1) * 8) / rows));
  if (rowH < 33) return null;
  const groupGap = days > 1 ? Math.min(16, Math.floor((free - rows * rowH) / (days - 1))) : 0;
  return { headerH, rowH, rowGap, groupGap };
}

export function agendaLayout(days, rows, emptyGroups = 0) {
  if (days < 1 || days > AGENDA_MAX_DAYS || rows < 0 || rows > AGENDA_MAX_ROWS ||
      emptyGroups < 0 || emptyGroups > days || (rows > 0 && days - emptyGroups <= 0)) {
    return { fits: false };
  }
  if (rows === 0) {
    return {
      fits: true,
      compact: false,
      headerH: 15,
      rowH: 36,
      rowGap: 3,
      groupGap: days > 1 ? 14 : 0,
      inlineEmpty: false
    };
  }
  const inlineEmpty = days === 2 && rows === 4 && emptyGroups === 1;
  const occupiedDays = days - emptyGroups;
  const extraEmptyH = emptyGroups * (inlineEmpty ? 0 : 24);
  const fixedA = days * 15 + extraEmptyH + Math.max(0, rows - occupiedDays) * 3 + (days - 1) * 4;
  const availA = Math.floor((AGENDA_BODY_HEIGHT - fixedA) / rows);
  if (availA >= 30) {
    const rowH = Math.min(36, availA);
    const used = fixedA - (days - 1) * 4 + rows * rowH;
    const spare = Math.max(0, AGENDA_BODY_HEIGHT - used);
    const groupGap = days > 1 ? Math.min(16, Math.floor(spare / (days - 1))) : 0;
    return { fits: true, compact: false, headerH: 15, rowH, rowGap: 3, groupGap, inlineEmpty };
  }
  if (emptyGroups === 0) {
    const fixedB = days * 13 + Math.max(0, rows - days) * 2 + (days - 1) * 4;
    const availB = Math.floor((AGENDA_BODY_HEIGHT - fixedB) / rows);
    if (availB >= 20) {
      const rowH = Math.min(26, availB);
      const used = fixedB - (days - 1) * 4 + rows * rowH;
      const spare = Math.max(0, AGENDA_BODY_HEIGHT - used);
      const groupGap = days > 1 ? Math.min(14, Math.floor(spare / (days - 1))) : 0;
      return { fits: true, compact: true, headerH: 13, rowH, rowGap: 2, groupGap, inlineEmpty: false };
    }
  }
  return { fits: false };
}

function agendaRow(event, compact = false) {
  const session = event.badge === 'E' ? (event.active ? 'NOW' : '')
    : event.session + (event.active ? ' · NOW' : '');
  const time = compact
    ? (event.end && event.end !== '—' ? `${escape(event.start)}–${escape(event.end)}` : escape(event.start))
    : `${escape(event.start)} – ${escape(event.end)}
      <span>${session}</span>`;
  return `<div class="event${event.active ? ' active' : ''}">
    <div class="event-time">${time}</div>
    <div class="agenda-name">${eventBadge(event.badge)}<div class="event-name">${escape(event.title)}</div></div>
    <span class="event-room">${escape(event.room)}</span>
  </div>`;
}

function weeklySlot(event) {
  if (!event) return '<div></div>';
  const count = event.overflow ? `<span class="slot-count">+${event.overflow}</span>` : '';
  return `<div class="event${event.active ? ' active' : ''}">
    <div class="slot-name">${eventBadge(event.badge)}<span class="event-name${event.code ? ' course-code' : ''}">${escape(event.title)}</span>${event.badge ? '' : count}</div>
    <div class="slot-room"><span class="event-room">${escape(event.room)}</span>${event.badge ? count : ''}</div>
  </div>`;
}

export function buildStudioView(vm, view, tz, { weekOffset = 0, agendaMode = 'dynamic', clockFormat = 24 } = {}) {
  const clock = time => formatClockTime(time, clockFormat);
  const list = events(vm);
  const today = list.filter(event => event.exactDate === vm.todayIso ||
    (event.exactDate < vm.todayIso && event.end > vm.now.localTime));
  const ongoing = today.filter(event => event.start <= vm.now.localTime && event.end > vm.now.localTime);
  const active = ongoing.find(event => event.exam) || ongoing[0];
  const next = list.find(event => event.start > vm.now.localTime);
  const weekly = view === 'weekly';
  const shiftDays = weekly && weekOffset > 0 ? weekOffset * 7 : 0;
  const monday = offsetCalendarDate(mondayOfIso(vm.todayIso), shiftDays);
  const days = dayNames.map((name, index) => ({ name, iso: offsetCalendarDate(monday, index) }));
  const todayName = dayNames[(date(vm.todayIso).getUTCDay() + 6) % 7];
  const tomorrowName = dayNames[(dayNames.indexOf(todayName) + 1) % 7];
  const sunday = days[6].iso;
  const weekTitle = monday.slice(0, 7) === sunday.slice(0, 7)
    ? dayLabel(monday) + '–' + dateNum(sunday) : dayLabel(monday) + '–' + dayLabel(sunday);
  const syncDate = new Date(vm.sync.lastSuccessAt);
  const sync = Number.isFinite(syncDate.getTime()) ? 'Sync ' + clock(nowParts(syncDate, tz).hhmm) : 'Awaiting sync';
  const hasWeekData = !weekly || vm.weeks.some(week => week?.from === monday && week.last === sunday) ||
    list.some(event => event.exactDate >= monday && event.exactDate <= sunday);
  const count = !hasWeekData ? 'No week data' : shiftDays > 0
    ? (weekOffset === 1 ? 'Next Week' : `+${weekOffset} Weeks`)
    : today.length + (today.length === 1 ? ' Class' : ' Classes');
  const displayEvent = (event, title = event.title) => ({
    title, room: event.roomShort, ...(event.badge ? { badge: event.badge } : {})
  });
  const model = {
    title: weekly ? weekTitle : todayName + ', ' + dayLabel(vm.todayIso),
    count,
    days: days.map(({ name, iso }) => `${name[0]} ${dateNum(iso)}`),
    selectedDay: days.findIndex(day => day.iso === vm.todayIso),
    sync,
    next: next ? {
      ...displayEvent(next),
      time: (next.exactDate === vm.todayIso ? '' : dayLabel(next.exactDate) + ' · ') + clock(next.startTime)
    } : null
  };

  if (weekly) {
    const activeSlot = shiftDays === 0 && active
      ? Math.min(Math.max(sessionStarts.filter(time => time <= vm.now.hhmm).length || 1, active.session), active.endSession)
      : 0;
    model.columns = days.map(({ iso }) => {
      const day = list.filter(event => event.exactDate === iso);
      return sessionStarts.map((_, i) => {
        const slot = i + 1;
        const matches = day.filter(event => event.session <= slot && slot <= event.endSession);
        if (!matches.length) return null;
        const event = matches.includes(active) ? active : matches.includes(next) ? next : matches[0];
        const isActive = shiftDays === 0 && event === active && slot === activeSlot;
        return { ...displayEvent(event, event.shortTitle), active: isActive, code: event.showCourseCode, overflow: matches.length - 1 };
      });
    });
  } else {
    const mode = agendaMode;
    const maxDays = mode === 'legacy' ? 2 : mode === '4' ? 4 : AGENDA_MAX_DAYS;
    const byDate = new Map();
    for (const event of list) {
      if (event.end <= vm.now.localTime) continue;
      const iso = event.exactDate < vm.todayIso ? vm.todayIso : event.exactDate;
      if (!byDate.has(iso)) {
        if (byDate.size === maxDays) break;
        byDate.set(iso, []);
      }
      const rows = byDate.get(iso);
      if (event === active) rows.unshift(event);
      else rows.push(event);
    }
    model.count = today.length + ' Today';
    const heading = iso => {
      if (iso === vm.todayIso) return `Today · ${todayName} ${dateNum(iso)}`;
      if (iso === vm.tomorrowIso) return `Tomorrow · ${tomorrowName} ${dateNum(iso)}`;
      return dayNames[(date(iso).getUTCDay() + 6) % 7] + ' · ' + dayLabel(iso);
    };
    const group = (items, title, limit, empty = 'No classes scheduled', isNext = false) => ({
      title, empty, ...(isNext && limit > 0 ? { next: true } : {}), overflow: Math.max(0, items.length - limit),
      rows: items.slice(0, limit).map(event => ({
        ...displayEvent(event),
        active: event === active,
        start: clock(event.startTime),
        end: clock(event.endTime) || '—',
        session: event.exam ? 'EXAM' : event.endSession > event.session
          ? `SHFT ${event.session}-${event.endSession}`
          : 'SHFT ' + event.session
      }))
    });
    model.groups = [];
    if (mode === 'dynamic') {
      let totalRows = 0;
      for (const [iso, dayEvents] of byDate) {
        const nextDays = model.groups.length + 1;
        if (!roomyAgendaLayout(nextDays, totalRows + 1)) break;
        let limit = 1;
        while (limit < dayEvents.length && roomyAgendaLayout(nextDays, totalRows + limit + 1)) {
          limit++;
        }
        model.groups.push(group(dayEvents, heading(iso), limit, undefined, iso === next?.exactDate));
        totalRows += limit;
      }
    } else {
      let remaining = 4;
      for (const [iso, dayEvents] of byDate) {
        if (!remaining) break;
        const limit = mode === 'legacy' && byDate.size === 2
          ? Math.min(remaining, model.groups.length ? 2 : 3)
          : remaining;
        const section = group(dayEvents, heading(iso), limit, undefined, iso === next?.exactDate);
        model.groups.push(section);
        remaining -= section.rows.length;
      }
    }
    if (!model.groups.length) {
      model.groups.push(group([], heading(vm.todayIso), 0, today.length ? 'No more classes today' : 'No classes scheduled'));
    }
    if (model.groups.length === 1 && (mode === 'legacy' || !byDate.size)) {
      model.groups.push(byDate.size && !byDate.has(vm.todayIso)
        ? group([], 'Later', 0, 'No later dates')
        : group([], heading(vm.tomorrowIso), 0, 'No classes tomorrow'));
    }
  }
  return model;
}

export function buildStudioPayload(vm, view, tz, opts = {}) {
  const model = buildStudioView(vm, view, tz, opts);
  // The panel fonts cover printable ASCII. Keep English names and readable fallbacks.
  return JSON.stringify({ version: 1, view, ...model }, (key, value) => typeof value === 'string'
    ? withoutAccents(value).replace(/[–—]/g, '-').replaceAll('·', '.').replace(/[^ -~]/gu, '?').slice(0, key === 'room' ? 40 : 200)
    : value);
}

export function renderStudio(vm, view, tz, opts = {}) {
  const { title, count, days, selectedDay, sync, next, columns, groups } = buildStudioView(vm, view, tz, opts);
  const strip = days.map((label, i) =>
    `<span${i === selectedDay ? ' class="selected" aria-current="date"' : ''}>${label}</span>`
  ).join('');
  const weekly = view === 'weekly';
  const totalRows = weekly ? 0 : groups.reduce((n, g) => n + g.rows.length, 0);
  const emptyGroups = weekly ? 0 : groups.filter(g => g.rows.length === 0).length;
  const layout = weekly ? null : agendaLayout(groups.length, totalRows, emptyGroups);
  const roomy = weekly || emptyGroups ? null : roomyAgendaLayout(groups.length, totalRows);
  const spaced = roomy
    ? ` data-spaced style="--row-h:${roomy.rowH}px;--row-gap:${roomy.rowGap}px;--group-gap:${roomy.groupGap}px"`
    : '';
  const compact = !roomy && Boolean(layout?.compact);
  const content = weekly ? `<section class="week-grid">
    <div class="days"><span class="axis">SHFT</span>${strip}</div>
    <div class="grid">
      <div class="day-column">${sessionStarts.map((_, i) => `<span class="slot-label">${i + 1}</span>`).join('')}</div>
      ${columns.map(day => `<div class="day-column">${day.map(weeklySlot).join('')}</div>`).join('')}
    </div>
  </section>` : `<div class="days">${strip}</div>
    <div class="agenda" data-days="${groups.length}" data-rows="${totalRows}" data-density="${compact ? 'compact' : 'roomy'}"${spaced}>${groups.map(group =>
      `<section class="agenda-group"><div class="group-label"><h2${group.next ? ' class="badge next-group"' : ''}>${group.title}</h2>
        ${group.overflow ? `<b>+${group.overflow} more</b>` : ''}</div>
        ${group.rows.length ? group.rows.map(row => agendaRow(row, compact)).join('') : `<div class="empty">${group.empty}</div>`}
      </section>`).join('')}</div>`;

  const nextLabel = next
    ? `<span>${escape(next.time)}</span>
       ${eventBadge(next.badge)}<span class="next-label">${escape(next.title)}</span>
       <span class="event-room next-room">· ${escape(next.room)}</span>`
    : '<span class="next-label">No upcoming classes</span>';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><style>${studioStyles()}</style>
    <main class="${weekly ? 'weekly' : 'daily'}">
      <header><h1>${title}</h1>
        <div><span>${count}</span><b class="badge">TDTU</b></div>
      </header>
      ${content}
      <footer><span class="badge">Next</span><span class="next-summary">${nextLabel}</span><span class="sync">${sync}</span></footer>
    </main></html>`;
}
