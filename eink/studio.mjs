import { readFileSync } from 'node:fs';
import { PERIOD_TIMES } from '../lib/config.mjs';
import { mondayOfIso, offsetCalendarDate } from '../lib/dates.mjs';
import { cleanStr } from '../lib/settings.mjs';
import { nowParts } from './schedule-logic.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const fonts = read('./fonts/fonts.css').replace(/url\(([^)]+)\)/g, (_, file) => {
  const font = readFileSync(new URL('./fonts/' + file, import.meta.url));
  return 'url(data:font/woff2;base64,' + font.toString('base64') + ')';
});
const css = read('./studio.css');
const periods = [1, 4, 7, 10, 13];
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

function withoutAccents(name) {
  return name.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').replaceAll('Đ', 'D');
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
    const englishName = cleanStr(event.engName, 200);
    const code = englishName ? '' : cleanStr(event.code, 32);
    const name = englishName || code || withoutAccents(cleanStr(event.name, 200)) || 'Class';
    return {
      ...event,
      title: event.exam ? 'Exam: ' + name : name,
      shortTitle: event.exam ? 'Exam' : code || shortenCourseName(name),
      showCourseCode: Boolean(!event.exam && code),
      session: periods.filter(p => PERIOD_TIMES[p].s <= event.startTime).length || 1
    };
  }).sort((a, b) => a.exactDate.localeCompare(b.exactDate) || a.startMin - b.startMin);
}

function agendaRow(event, active) {
  return `<div class="event${active ? ' active' : ''}">
    <div class="event-time">${escape(event.startTime)} – ${escape(event.endTime || '—')}
      <span>${event.exam ? 'EXAM' : 'SES ' + event.session}${active ? ' · NOW' : ''}</span>
    </div>
    <div class="event-name">${escape(event.title)}</div>
    <span class="event-room">${escape(event.roomShort)}</span>
  </div>`;
}

export function renderStudio(vm, view, tz) {
  const list = events(vm);
  const today = list.filter(event => event.exactDate === vm.todayIso);
  const active = today.find(event => event.startMin <= vm.now.minutesOfDay && vm.now.minutesOfDay < event.endMin);
  const next = list.find(event => event.exactDate > vm.todayIso ||
    event.exactDate === vm.todayIso && event.startMin > vm.now.minutesOfDay);
  const monday = mondayOfIso(vm.todayIso);
  const days = dayNames.map((name, index) => ({ name, iso: offsetCalendarDate(monday, index) }));
  const todayName = days.find(day => day.iso === vm.todayIso).name;
  const tomorrowName = dayNames[(dayNames.indexOf(todayName) + 1) % 7];
  const sunday = days[6].iso;
  const weekTitle = monday.slice(0, 7) === sunday.slice(0, 7)
    ? dayLabel(monday) + '–' + dateNum(sunday) : dayLabel(monday) + '–' + dayLabel(sunday);
  const weekly = view === 'weekly';
  const strip = days.map(({ name, iso }) =>
    `<span${iso === vm.todayIso ? ' class="selected" aria-current="date"' : ''}>${name[0]} ${dateNum(iso)}</span>`
  ).join('');
  const syncDate = new Date(vm.sync.lastSuccessAt);
  const sync = Number.isFinite(syncDate.getTime()) ? 'Sync ' + nowParts(syncDate, tz).hhmm : 'Awaiting sync';

  let content;
  if (weekly) {
    const columns = days.map(({ iso }) => {
      const day = list.filter(event => event.exactDate === iso);
      return `<div class="day-column">${periods.map((_, i) => {
        const matches = day.filter(event => event.session === i + 1);
        if (!matches.length) return '<div></div>';
        const event = matches.includes(active) ? active : matches.includes(next) ? next : matches[0];
        const details = matches.length > 1 ? `<span class="slot-count">+${matches.length - 1}</span>` : '';
        return `<div class="event${event === active ? ' active' : ''}">
          <div class="slot-name"><span class="event-name${event.showCourseCode ? ' course-code' : ''}">${escape(event.shortTitle)}</span>${details}</div>
          <span class="event-room">${escape(event.roomShort)}</span>
        </div>`;
      }).join('')}</div>`;
    }).join('');
    const axis = periods.map((_, i) => `<span class="slot-label">${i + 1}</span>`).join('');
    content = `<section class="week-grid">
      <div class="days"><span class="axis">SES</span>${strip}</div>
      <div class="grid"><div class="day-column">${axis}</div>${columns}</div>
    </section>`;
  } else {
    const tomorrow = list.filter(event => event.exactDate === vm.tomorrowIso);
    const group = (items, title, limit, empty) => {
      const overflow = items.length - limit;
      return `<section class="agenda-group"><div class="group-label"><h2>${title}</h2>
        ${overflow > 0 ? `<b>+${overflow} more</b>` : ''}</div>
        ${items.length ? items.slice(0, limit).map(event => agendaRow(event, event === active)).join('')
          : `<div class="empty">${empty}</div>`}</section>`;
    };
    const ordered = [...today.filter(event => event.endMin > vm.now.minutesOfDay), ...today.filter(event => event.endMin <= vm.now.minutesOfDay)];
    content = `<div class="days">${strip}</div>
      <div class="agenda">
        ${group(ordered, `Today · ${todayName} ${dateNum(vm.todayIso)}`, tomorrow.length ? 3 : 4, 'No classes scheduled')}
        ${group(tomorrow, `Tomorrow · ${tomorrowName} ${dateNum(vm.tomorrowIso)}`, today.length <= 2 ? 2 : 1, 'No classes tomorrow')}
      </div>`;
  }

  const nextLabel = next
    ? `<span>${next.exactDate === vm.todayIso ? '' : dayLabel(next.exactDate) + ' · '}${escape(next.startTime)}</span>
       <span class="next-label">${escape(next.title)}</span>
       <span class="event-room next-room">· ${escape(next.roomShort)}</span>`
    : '<span class="next-label">No upcoming classes</span>';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><style>${fonts}${css}</style>
    <main class="${weekly ? 'weekly' : 'daily'}">
      <header><h1>${weekly ? weekTitle : todayName + ', ' + dayLabel(vm.todayIso)}</h1>
        <div><span>${today.length} ${today.length === 1 ? 'Class' : 'Classes'}</span><b class="badge">TDTU</b></div>
      </header>
      ${content}
      <footer><span class="badge">Next</span><span class="next-summary">${nextLabel}</span><span class="sync">${sync}</span></footer>
    </main></html>`;
}
