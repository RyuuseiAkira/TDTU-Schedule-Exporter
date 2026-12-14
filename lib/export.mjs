// lib/export.mjs — unified CalendarItem model, RFC 5545 ICS (+VTIMEZONE/+VALARM), formula-safe CSV (classes & exams), and Google payloads.
import { PERIOD_TIMES, TZ } from './config.mjs';
import { mondayOfIso, offsetCalendarDate } from './dates.mjs';
import {
  buildDescription, classDateIso, colorForClass, formatEventTitle,
  localDateTime, reminderForItem, SETTINGS
} from './shared.mjs';
import { tr } from './i18n.mjs';

export function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
}

function utf8ByteLen(cp) {
  return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}

export function icsFold(line) {
  let total = 0;
  for (let i = 0; i < line.length; i++) {
    const cp = line.codePointAt(i);
    if (cp > 0xffff) i++;
    total += utf8ByteLen(cp);
  }
  if (total <= 75) return line;
  const out = [];
  let cur = '', curLen = 0;
  for (let j = 0; j < line.length; j++) {
    const code = line.codePointAt(j);
    const ch = code > 0xffff ? line.slice(j, j + 2) : line[j];
    if (code > 0xffff) j++;
    const l = utf8ByteLen(code);
    if (curLen + l > 75) {
      out.push(cur);
      cur = ' ' + ch;
      curLen = 1 + l;
    } else {
      cur += ch;
      curLen += l;
    }
  }
  out.push(cur);
  return out.join('\r\n');
}

const VTIMEZONE_HCM = [
  'BEGIN:VTIMEZONE',
  'TZID:' + TZ,
  'BEGIN:STANDARD',
  'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0700',
  'TZOFFSETTO:+0700',
  'TZNAME:+07',
  'END:STANDARD',
  'END:VTIMEZONE'
];

export function buildGoogleReminders(mode) {
  if (!mode || mode === 'default') return { useDefault: true };
  if (mode === 'none') return { useDefault: false, overrides: [] };
  const mins = Number.parseInt(mode, 10);
  if (Number.isInteger(mins) && mins > 0 && mins <= 1440) {
    return { useDefault: false, overrides: [{ method: 'popup', minutes: mins }] };
  }
  return undefined;
}

// Unified CalendarItem intermediate representation for both weekly classes and exams.
export function toCalendarItem(entry, kind = null, settings = SETTINGS) {
  if (entry && entry._calendarItem === true) return entry;
  const resolvedKind = kind || (typeof entry?.start === 'string' && typeof entry?.end === 'string' ? 'exam' : 'class');
  const col = colorForClass(entry, settings);

  if (resolvedKind === 'exam') {
    const summary = formatEventTitle(entry, settings, true);
    const reminderMode = reminderForItem(entry, true, settings);
    return {
      _calendarItem: true,
      kind: 'exam',
      key: entry.key || [entry.code || '', entry.name || '', entry.group || '', entry.start, entry.end].join('|'),
      subjectKey: [entry.code || '', entry.name || '', entry.group || ''].join('|'),
      code: entry.code || '',
      name: entry.name || '',
      engName: entry.engName || '',
      summary,
      group: entry.group || '',
      room: entry.room || '',
      note: entry.note || '',
      description: buildDescription(entry, settings),
      start: entry.start,
      end: entry.end,
      dateIso: entry.start.slice(0, 10),
      dayOfWeek: new Date(entry.start.slice(0, 10) + 'T00:00:00Z').getUTCDay(),
      periodStart: null,
      periodEnd: null,
      examKind: entry.examKind || '',
      color: col,
      reminderMode,
      reminders: buildGoogleReminders(reminderMode)
    };
  }

  const iso = classDateIso(entry);
  const ts = (PERIOD_TIMES[entry.periodStart] || PERIOD_TIMES[1]).s;
  const te = (PERIOD_TIMES[entry.periodEnd] || PERIOD_TIMES[entry.periodStart] || PERIOD_TIMES[1]).e;
  const start = localDateTime(iso, ts);
  const end = localDateTime(iso, te);
  const summary = formatEventTitle(entry, settings, false);
  const reminderMode = reminderForItem(entry, false, settings);
  return {
    _calendarItem: true,
    kind: 'class',
    key: [entry.code, entry.name, entry.group, start, end].join('|'),
    subjectKey: [entry.code || '', entry.name || '', entry.group || ''].join('|'),
    code: entry.code || '',
    name: entry.name || '',
    engName: entry.engName || '',
    summary,
    group: entry.group || '',
    room: entry.room || '',
    note: entry.note || '',
    description: buildDescription(entry, settings),
    start,
    end,
    dateIso: iso,
    dayOfWeek: entry.dayOfWeek,
    periodStart: entry.periodStart,
    periodEnd: entry.periodEnd,
    examKind: '',
    color: col,
    reminderMode,
    reminders: buildGoogleReminders(reminderMode)
  };
}

function normalizeItems(input, kind = null, settings = SETTINGS) {
  return (Array.isArray(input) ? input : []).map(entry => toCalendarItem(entry, kind, settings));
}

function fmtIcsDateTime(isoDateTime) {
  return isoDateTime.replace(/[-:]/g, '');
}

function stableIcsUid(item, idx) {
  const raw = item.kind === 'exam'
    ? ('exam|' + item.key)
    : [item.code || '', item.name || '', item.group || '', fmtIcsDateTime(item.start), fmtIcsDateTime(item.end)].join('|');
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let k = 0; k < raw.length; k++) {
    const ch = raw.charCodeAt(k);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + k), 0x85ebca6b) >>> 0;
  }
  const slug = String(item.code || idx).replace(/[^A-Za-z0-9]/g, '').toLowerCase() || String(idx);
  const prefix = item.kind === 'exam' ? 'tdtu-exam-' : 'tdtu-';
  return prefix + slug + '-' + fmtIcsDateTime(item.start) + '-' +
    h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + '@tdtu.edu.vn';
}

export function generateICS(data, settings = SETTINGS, kind = null) {
  const items = normalizeItems(data, kind, settings);
  const isExamExport = kind === 'exam' || (items.length > 0 && items.every(i => i.kind === 'exam'));
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TDTU Schedule Exporter//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + (isExamExport ? 'Lich thi TDTU' : 'Lich hoc TDTU'),
    'X-WR-TIMEZONE:' + TZ,
    ...VTIMEZONE_HCM
  ];

  items.forEach((item, i) => {
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + stableIcsUid(item, i),
      'DTSTAMP:' + dtStamp,
      'DTSTART;TZID=' + TZ + ':' + fmtIcsDateTime(item.start),
      'DTEND;TZID=' + TZ + ':' + fmtIcsDateTime(item.end),
      'SUMMARY:' + icsEscape(item.summary)
    );
    if (item.room) lines.push('LOCATION:' + icsEscape(item.room));
    if (item.description) lines.push('DESCRIPTION:' + icsEscape(item.description));
    lines.push('COLOR:' + item.color.css, 'STATUS:CONFIRMED');
    const mins = Number.parseInt(item.reminderMode, 10);
    if (Number.isInteger(mins) && mins > 0) {
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:' + icsEscape(item.summary),
        'TRIGGER:-PT' + mins + 'M',
        'END:VALARM'
      );
    }
    lines.push('END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

export function csvCell(v) {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

export function generateCSV(data, settings = SETTINGS, kind = null) {
  const items = normalizeItems(data, kind, settings);
  const lang = settings?.language || 'en';
  const isExamExport = kind === 'exam' || (items.length > 0 && items.every(i => i.kind === 'exam'));
  const days = [
    tr('day.sunFull', null, lang), tr('day.monFull', null, lang), tr('day.tueFull', null, lang),
    tr('day.wedFull', null, lang), tr('day.thuFull', null, lang), tr('day.friFull', null, lang),
    tr('day.satFull', null, lang)
  ];

  if (isExamExport) {
    const kindLabels = {
      midterm: tr('exam.midterm', null, lang),
      final: tr('exam.final', null, lang),
      'second-final': tr('exam.secondFinal', null, lang)
    };
    const header = [
      tr('csv.examType', null, lang), tr('csv.subjectName', null, lang), tr('csv.englishName', null, lang),
      tr('csv.subjectCode', null, lang), tr('csv.day', null, lang), tr('csv.date', null, lang),
      tr('csv.startTime', null, lang), tr('csv.endTime', null, lang),
      tr('csv.room', null, lang), tr('csv.group', null, lang)
    ];
    const rows = [header];
    items.forEach(item => {
      const [y, m, d] = item.dateIso.split('-');
      rows.push([
        kindLabels[item.examKind] || '',
        item.name, item.engName, item.code,
        days[item.dayOfWeek] || '',
        d + '/' + m + '/' + y,
        item.start.slice(11, 16), item.end.slice(11, 16),
        item.room, item.group
      ]);
    });
    return rows.map(r => r.map(csvCell).join(',')).join('\n');
  }

  const header = [
    tr('csv.subjectName', null, lang), tr('csv.englishName', null, lang), tr('csv.subjectCode', null, lang),
    tr('csv.day', null, lang), tr('csv.date', null, lang),
    tr('csv.startPeriod', null, lang), tr('csv.endPeriod', null, lang),
    tr('csv.startTime', null, lang), tr('csv.endTime', null, lang),
    tr('csv.room', null, lang), tr('csv.group', null, lang), tr('csv.notes', null, lang)
  ];
  const rows = [header];
  items.forEach(item => {
    const [y, m, d] = item.dateIso.split('-');
    rows.push([
      item.name, item.engName, item.code,
      days[item.dayOfWeek] || '',
      d + '/' + m + '/' + y,
      item.periodStart || '', item.periodEnd || '',
      item.start.slice(11, 16), item.end.slice(11, 16),
      item.room, item.group, item.note
    ]);
  });
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

export function weekRange(all) {
  if (!Array.isArray(all) || !all.length) return null;
  const isos = all.map(c => classDateIso(c)).sort();
  const lo = isos[0], hi = isos[isos.length - 1];
  return {
    from: mondayOfIso(lo),
    to: offsetCalendarDate(mondayOfIso(hi), 7)
  };
}

function itemToGooglePayload(item) {
  const body = {
    summary: item.summary,
    location: item.room || undefined,
    description: item.description || undefined,
    start: { dateTime: item.start, timeZone: TZ },
    end: { dateTime: item.end, timeZone: TZ },
    colorId: item.color.id
  };
  if (item.reminders) body.reminders = item.reminders;
  return { key: item.key, subjectKey: item.subjectKey, body };
}

export function buildGoogleEvents(data, settings = SETTINGS) {
  return normalizeItems(data, 'class', settings).map(itemToGooglePayload);
}

export function buildGoogleExamEvents(exams, settings = SETTINGS) {
  return normalizeItems(exams, 'exam', settings).map(itemToGooglePayload);
}

/**
 * Trigger a browser download for an arbitrary Blob and revoke its object URL after 5s.
 */
export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); }, 5000);
}

export function downloadFile(name, content, mime) {
  downloadBlob(name, new Blob([content], { type: mime }));
}

export function buildEinkSnapshot(mode, weeks, examTabs) {
  if (mode === 'exams') {
    if (!examTabs.length || examTabs.some(tab => !tab.complete || tab.termId !== examTabs[0].termId)) return null;
    return { exams: examTabs.flatMap(tab => tab.exams), examTerm: examTabs[0].termName };
  }
  const verified = weeks.filter(week => week.complete !== false);
  if (!verified.length) return null;
  return { classes: verified.flatMap(week => week.classes), weekStarts: verified.map(week => week.range.from) };
}
