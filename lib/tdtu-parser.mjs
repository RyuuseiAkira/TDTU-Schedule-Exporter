// lib/tdtu-parser.mjs — pure TDTU Student Mobile API JSON parser and normalizer.
import {
  isValidIsoDate, mondayOfIso, offsetCalendarDate, semesterPeriod, vietnamDate
} from './dates.mjs';
import { cleanStr, isPlainObj } from './settings.mjs';
import { sanitizeClass } from './shared.mjs';

const SENTINEL_ISO_RE = /^0001-01-01(?:$|[T\s])/;
const SENTINEL_DMY_RE = /^0?1\/0?1\/0001(?:$|\s)/;
const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/;
const DMY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|\s)/;
const EXAM_TIME_RE = /^(\d{1,2})\s*[:gh]\s*(\d{2})(?!\d)(?::\d{2})?/i;
const EXAM_CODE_RE = /^[A-Za-z0-9]{1,16}$/;
const EXAM_KINDS = ['midterm', 'final', 'second-final'];

const ABSENT_RE = /(?:gv\s*)?b[aá]o\s*v[aắ]ng|baovang|\babsent\b/i;
const ABSENT_ASCII_RE = /(?:gv\s*)?bao\s*vang|baovang|\babsent\b/i;
const MAKEUP_RE = /(?:gv\s*)?d[aạ]y\s*b[uù]|h[oọ]c\s*b[uù]|daybu|hocbu|make[-\s]?up/i;
const MAKEUP_ASCII_RE = /(?:gv\s*)?(?:day|hoc)\s*bu|daybu|hocbu|make[-\s]?up/i;
const EMBEDDED_STATUS_SUFFIX_RE = /\s*\(\s*(?:gv\s*)?(?:d[aạ]y\s*b[uù]|h[oọ]c\s*b[uù]|b[aá]o\s*v[aắ]ng)\s*\)\s*$/i;

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function parseFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asText(value, max = 200) {
  if (typeof value === 'string') return cleanStr(value, max);
  if (typeof value === 'number' && Number.isFinite(value)) return cleanStr(String(value), max);
  return '';
}

function firstText(values, max = 200) {
  for (const value of values) {
    const text = asText(value, max);
    if (text) return text;
  }
  return '';
}

function stripDiacritics(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizeAcademicYear(value) {
  const m = String(value || '').match(/\b(\d{4})\s*[-–]\s*(\d{4})\b/);
  return m ? `${m[1]}-${m[2]}` : '';
}

function normalizeHocKyToken(value) {
  const raw = asText(value, 32);
  if (!raw) return '';
  const plain = stripDiacritics(raw);
  if (/(?:^|\b)(?:hk|hoc ky)?\s*he(?:\b|$)/.test(plain)) return '3';
  const digit = plain.match(/\b([1-3])\b/)?.[1] || plain.match(/(?:hk|hoc ky)\s*([1-3])\b/)?.[1];
  return digit || plain;
}

function extractTermSemesterDigit(term) {
  if (!isPlainObj(term)) return '';
  const fromLabel = semesterPeriod(asText(term.label, 80));
  if (fromLabel?.part) return String(fromLabel.part);
  const val = asText(term.value, 32);
  const trailing = val.match(/([1-3])$/)?.[1];
  return trailing || '';
}

function normalizeGroupToken(raw, prefixRe) {
  let token = asText(raw, 40);
  if (!token) return '';
  if (prefixRe) token = token.replace(prefixRe, '').trim();
  if (!token) return '';
  if (/^\d+$/.test(token)) {
    const n = Number.parseInt(token, 10);
    return n > 0 ? String(n) : '';
  }
  return token;
}

function compareClasses(a, b) {
  return (a.exactDate || '').localeCompare(b.exactDate || '') ||
    (a.periodStart || 0) - (b.periodStart || 0) ||
    (a.periodEnd || 0) - (b.periodEnd || 0) ||
    (a.code || '').localeCompare(b.code || '') ||
    (a.name || '').localeCompare(b.name || '');
}

function sortWeeksChronologically(weeks) {
  return weeks.toSorted((a, b) => a.fromIso.localeCompare(b.fromIso) || (a.order || 0) - (b.order || 0));
}

export function isSentinelDate(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  if (SENTINEL_ISO_RE.test(s) || SENTINEL_DMY_RE.test(s)) return true;
  const isoM = ISO_PREFIX_RE.exec(s);
  if (isoM && Number.parseInt(isoM[1].slice(0, 4), 10) < 1900) return true;
  const dmyM = DMY_RE.exec(s);
  if (dmyM && Number.parseInt(dmyM[3], 10) < 1900) return true;
  return false;
}

export function parseApiDate(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || isSentinelDate(s)) return null;

  const isoM = ISO_PREFIX_RE.exec(s);
  if (isoM) {
    const iso = isoM[1];
    return isValidIsoDate(iso) ? iso : null;
  }

  const dmyM = DMY_RE.exec(s);
  if (dmyM) {
    const day = Number.parseInt(dmyM[1], 10);
    const month = Number.parseInt(dmyM[2], 10);
    const year = Number.parseInt(dmyM[3], 10);
    if (year < 1900) return null;
    const iso = `${year}-${pad2(month)}-${pad2(day)}`;
    return isValidIsoDate(iso) ? iso : null;
  }

  return null;
}

export function mapThuToDayOfWeek(thu) {
  if (typeof thu === 'number') {
    if (!Number.isInteger(thu) || thu < 2 || thu > 8) return null;
    return thu === 8 ? 0 : thu - 1;
  }
  if (typeof thu !== 'string') return null;
  const trimmed = thu.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    if (n < 2 || n > 8) return null;
    return n === 8 ? 0 : n - 1;
  }
  const plain = stripDiacritics(trimmed);
  if (/^(?:cn|chu\s*nhat|sun(?:day)?)$/.test(plain)) return 0;
  const m = plain.match(/^(?:thu\s*|t)([2-8])$/);
  if (m) {
    const n = Number.parseInt(m[1], 10);
    return n === 8 ? 0 : n - 1;
  }
  return null;
}

export function formatGroupLabel(nhom, toTH) {
  const group = normalizeGroupToken(nhom, /^nh[oó]m\s*/i);
  const subGroup = normalizeGroupToken(toTH, /^t[oổ]\s*/i);
  const parts = [];
  if (group) parts.push('Nhóm ' + group);
  if (subGroup) parts.push('Tổ ' + subGroup);
  return cleanStr(parts.join(' - '), 60);
}

export function classifyScheduleEntry(entry, colorLegend = []) {
  if (!isPlainObj(entry)) return { absent: false, makeup: false, note: '' };

  const texts = [
    entry.ScheduldeType,
    entry.ScheduleType,
    entry.TenMonHoc,
    entry.TenMH
  ].filter(v => typeof v === 'string' && v.trim());

  const entryColor = asText(entry.ColorCode, 32).toLowerCase();
  if (entryColor && Array.isArray(colorLegend)) {
    for (const item of colorLegend) {
      if (!isPlainObj(item)) continue;
      if (asText(item.ColorCode, 32).toLowerCase() === entryColor) {
        if (typeof item.ScheduldeType === 'string' && item.ScheduldeType.trim()) texts.push(item.ScheduldeType);
        if (typeof item.ScheduleType === 'string' && item.ScheduleType.trim()) texts.push(item.ScheduleType);
        if (typeof item.Name === 'string' && item.Name.trim()) texts.push(item.Name);
      }
    }
  }

  const combinedRaw = texts.join(' ');
  const combinedPlain = stripDiacritics(combinedRaw);
  const baoVangFlag = entry.BaoVang === true || entry.BaoVang === 1 ||
    (typeof entry.BaoVang === 'string' && entry.BaoVang.trim().toLowerCase() === 'true');

  const absent = baoVangFlag || ABSENT_RE.test(combinedRaw) || ABSENT_ASCII_RE.test(combinedPlain);
  const makeup = MAKEUP_RE.test(combinedRaw) || MAKEUP_ASCII_RE.test(combinedPlain);

  const notes = [];
  if (absent) notes.push('GV báo vắng');
  if (makeup) notes.push('GV dạy bù');
  return { absent, makeup, note: notes.join(', ') };
}

export function parseExamStartEnd(dateIso, gioThi, thoiLuong) {
  if (!isValidIsoDate(dateIso)) return null;
  const rawTime = asText(gioThi, 32);
  const m = EXAM_TIME_RE.exec(rawTime);
  if (!m) return null;
  const hh = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;

  const parsedDuration = Number.parseInt(asText(thoiLuong, 16), 10);
  const duration = Number.isInteger(parsedDuration) && parsedDuration > 0 && parsedDuration <= 1440
    ? parsedDuration
    : 60;

  const startMins = hh * 60 + mm;
  const endMins = Math.min(23 * 60 + 59, startMins + duration);
  if (endMins <= startMins) return null;

  const endH = Math.floor(endMins / 60);
  const endM = endMins % 60;
  return {
    start: `${dateIso}T${pad2(hh)}:${pad2(mm)}:00`,
    end: `${dateIso}T${pad2(endH)}:${pad2(endM)}:00`,
    duration
  };
}

export function mapExamKind(loaiKyThi, loaiKyThiStr) {
  const code = stripDiacritics(asText(loaiKyThi, 40));
  const label = stripDiacritics(asText(loaiKyThiStr, 80));
  const combined = [code, label].filter(Boolean).join(' ');

  if (/^(?:ck\s*2|ckl2|second[-_\s]?final|lan\s*2|thi\s*lai)$/.test(code) ||
      /(?:cuoi\s*ky\s*(?:lan\s*)?2|second[-\s]?final|\bck\s*2\b|\bckl2\b|\blan\s*2\b|\bthi\s*lai\b)/.test(combined)) {
    return 'second-final';
  }
  if (/^(?:gk|giua\s*ky|midterm|mid)$/.test(code) ||
      /(?:giua\s*ky|\bmid[-\s]?term\b|\bgk\b)/.test(combined)) {
    return 'midterm';
  }
  return 'final';
}

export function normalizeTerms(raw) {
  const list = Array.isArray(raw)
    ? raw
    : isPlainObj(raw)
      ? toArray(raw.terms ?? raw.lstTerm ?? raw.listHocKy ?? raw.Terms)
      : [];

  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!isPlainObj(item)) continue;
    const value = firstText([item.TermID, item.intTermID, item.NHHK, item.value], 32);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = firstText([item.DisplayName, item.TenDayDu, item.label], 80) || value;
    const year = firstText([item.strYear, item.Year, item.NamHoc, item.year], 32);
    const selected = Boolean(item.selected ?? item.Selected ?? item.isCurrent ?? item.IsCurrent);
    out.push({ value, label, year, selected });
  }
  return out;
}

export function normalizeWeeksTable(raw) {
  const list = Array.isArray(raw)
    ? raw
    : isPlainObj(raw)
      ? toArray(raw.lstTuanHoc ?? raw.weeks ?? raw.Weeks)
      : [];

  const out = [];
  list.forEach((item, index) => {
    if (!isPlainObj(item)) return;
    const rawFrom = parseApiDate(item.NgayBatDau) ||
      parseApiDate(item.NgayBatDauStr) ||
      parseApiDate(item.fromIso);
    if (!rawFrom) return;
    const fromIso = mondayOfIso(rawFrom);
    if (!fromIso) return;
    const parsedTo = parseApiDate(item.NgayKetThuc) ||
      parseApiDate(item.NgayKetThucStr) ||
      parseApiDate(item.toIso);
    const toIso = parsedTo && parsedTo >= fromIso ? parsedTo : offsetCalendarDate(fromIso, 6);
    const rawOrder = parseFiniteNumber(item.ThuTuTheoNamHoc) ?? parseFiniteNumber(item.order);
    const order = rawOrder !== null && Number.isInteger(rawOrder) ? rawOrder : index + 1;
    out.push({
      order,
      fromIso,
      toIso,
      label: firstText([item.TuanStr, item.label], 100),
      hocKy: firstText([item.HocKy, item.hocKy], 16),
      namHoc: firstText([item.NamHoc, item.namHoc], 32)
    });
  });

  return sortWeeksChronologically(out);
}

export function filterWeeksForTerm(weeksTable, term) {
  const valid = toArray(weeksTable).filter(w => isPlainObj(w) && isValidIsoDate(w.fromIso));
  if (!valid.length) return [];
  const hasMetadata = valid.some(w => Boolean(asText(w.hocKy, 16) || asText(w.namHoc, 32)));
  if (!hasMetadata || !isPlainObj(term)) {
    return sortWeeksChronologically(valid);
  }

  const targetYear = normalizeAcademicYear(term.year) || normalizeAcademicYear(term.label);
  const targetHocKy = extractTermSemesterDigit(term);
  if (!targetYear && !targetHocKy) {
    return sortWeeksChronologically(valid);
  }

  const filtered = valid.filter(w => {
    const wYear = normalizeAcademicYear(w.namHoc);
    const wHocKy = normalizeHocKyToken(w.hocKy);
    if (targetYear && wYear && wYear !== targetYear) return false;
    if (targetHocKy && wHocKy && wHocKy !== targetHocKy) return false;
    return true;
  });

  return sortWeeksChronologically(filtered);
}

export function expandTimetableClasses({ items, colorLegend = [], weeksTable = [], term = null } = {}) {
  const rawItems = toArray(items);
  if (!rawItems.length) return [];
  const legend = toArray(colorLegend);
  const weeks = term
    ? filterWeeksForTerm(weeksTable, term)
    : sortWeeksChronologically(toArray(weeksTable).filter(w => isPlainObj(w) && isValidIsoDate(w.fromIso)));

  const results = [];
  for (const entry of rawItems) {
    if (!isPlainObj(entry)) continue;

    const rawPeriodStart = parseFiniteNumber(entry.TietBatDau);
    if (rawPeriodStart === null) continue;
    const periodStart = Math.min(16, Math.max(1, Math.trunc(rawPeriodStart)));
    const rawSpan = parseFiniteNumber(entry.SoTiet);
    const span = rawSpan !== null ? Math.max(1, Math.trunc(rawSpan)) : 1;
    const periodEnd = Math.min(16, periodStart + span - 1);

    const code = firstText([entry.MaMH, entry.MonHocID, entry.code], 32);
    const rawName = firstText([entry.TenMonHoc, entry.TenMH, entry.TenMon, entry.TenMonEn, entry.MaMH], 200);
    let name = rawName;
    while (EMBEDDED_STATUS_SUFFIX_RE.test(name)) {
      name = name.replace(EMBEDDED_STATUS_SUFFIX_RE, '').trim();
    }
    if (!name) name = rawName || code;
    if (!name) continue;

    const engName = firstText([entry.TenMonHocEn, entry.TenMonEn, entry.engName], 200);
    const group = formatGroupLabel(entry.Nhom, entry.ToTH);
    const room = firstText([entry.Phong, entry.room], 100);
    const { absent, note } = classifyScheduleEntry(entry, legend);

    const tuan = typeof entry.Tuan === 'string' ? entry.Tuan : '';
    const hasActiveTuan = /[^\s-]/.test(tuan);

    if (hasActiveTuan) {
      const dayOfWeek = mapThuToDayOfWeek(entry.Thu);
      if (dayOfWeek === null) continue;
      const dayOffset = (dayOfWeek + 6) % 7;
      for (let i = 0; i < tuan.length; i++) {
        const ch = tuan[i];
        if (ch === '-' || /\s/.test(ch)) continue;
        if (i >= weeks.length) continue;
        const exactDate = offsetCalendarDate(weeks[i].fromIso, dayOffset);
        const cls = sanitizeClass({
          name, engName, code, dayOfWeek, periodStart, periodEnd, room, group, note, absent, exactDate
        });
        if (cls) results.push(cls);
      }
      continue;
    }

    const exactDate = parseApiDate(entry.BeginDate) || parseApiDate(entry.BeginDateStr);
    if (!exactDate) continue;
    const dayOfWeek = new Date(exactDate + 'T00:00:00Z').getUTCDay();
    const cls = sanitizeClass({
      name, engName, code, dayOfWeek, periodStart, periodEnd, room, group, note, absent, exactDate
    });
    if (cls) results.push(cls);
  }

  return results.toSorted(compareClasses);
}

export function dedupeClasses(classes) {
  const byKey = new Map();
  for (const raw of toArray(classes)) {
    const cls = sanitizeClass(raw);
    if (!cls) continue;
    const key = [cls.exactDate || '', cls.code, cls.name, cls.group, cls.periodStart, cls.periodEnd].join('|');
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, cls);
      continue;
    }
    byKey.set(key, {
      ...prev,
      engName: prev.engName || cls.engName,
      room: prev.room || cls.room,
      note: prev.note || cls.note,
      absent: prev.absent || cls.absent
    });
  }
  return [...byKey.values()].toSorted(compareClasses);
}

export function groupClassesIntoWeeks({ classes = [], weeksTable = [], startIso = null, count = 1 } = {}) {
  const parsedCount = parseFiniteNumber(count);
  const safeCount = parsedCount !== null ? Math.trunc(parsedCount) : 1;
  if (safeCount <= 0) return [];

  const validClasses = toArray(classes)
    .map(sanitizeClass)
    .filter(cls => cls && isValidIsoDate(cls.exactDate))
    .toSorted(compareClasses);

  const tableMondays = [...new Set(
    toArray(weeksTable)
      .filter(w => isPlainObj(w) && isValidIsoDate(w.fromIso))
      .map(w => mondayOfIso(w.fromIso))
      .filter(Boolean)
  )].sort();

  const baseMonday = isValidIsoDate(startIso)
    ? mondayOfIso(startIso)
    : tableMondays[0] ||
      (validClasses.length ? mondayOfIso(validClasses[0].exactDate) : '') ||
      mondayOfIso(vietnamDate());

  const maxMonday = tableMondays.length ? tableMondays[tableMondays.length - 1] : null;

  const weeks = [];
  for (let i = 0; i < safeCount; i++) {
    const from = offsetCalendarDate(baseMonday, i * 7);
    if (maxMonday && from > maxMonday) break;
    const to = offsetCalendarDate(from, 7);
    const weekClasses = validClasses.filter(cls => cls.exactDate >= from && cls.exactDate < to);
    weeks.push({
      range: { from, to },
      classes: weekClasses,
      complete: true
    });
  }

  return weeks;
}

export function normalizeExams({ items, termId, termName } = {}) {
  const cleanTermId = asText(termId, 16);
  if (!/^\d+$/.test(cleanTermId)) return [];
  const cleanTermName = asText(termName, 80);
  const rawItems = toArray(items);
  if (!rawItems.length) return [];

  const buckets = new Map(
    EXAM_KINDS.map(kind => [kind, { dropped: false, seen: new Map(), exams: [] }])
  );

  for (const entry of rawItems) {
    const kind = isPlainObj(entry) ? mapExamKind(entry.LoaiKyThi, entry.LoaiKyThiStr) : 'final';
    const bucket = buckets.get(kind);
    if (!isPlainObj(entry)) {
      bucket.dropped = true;
      continue;
    }
    const code = firstText([entry.MonHocID, entry.MaMH, entry.code], 16);
    const name = firstText([entry.TenMonHoc, entry.TenMH, entry.name], 195);
    const engName = firstText([entry.TenMonHocEn, entry.TenMonEn, entry.engName], 200);
    const group = formatGroupLabel(
      firstText([entry.NhomThi, entry.Nhom], 40),
      firstText([entry.ToThi, entry.ToTH], 40)
    );
    const room = firstText([entry.Phong, entry.room], 100);
    const note = firstText([entry.GhiChu, entry.note], 200);
    const dateIso = parseApiDate(entry.NgayThi) || parseApiDate(entry.NgayThiStr);
    const slot = dateIso ? parseExamStartEnd(dateIso, entry.GioThi, entry.ThoiLuong) : null;

    if (!name || !EXAM_CODE_RE.test(code) || !slot || !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(slot.start)) {
      bucket.dropped = true;
      continue;
    }

    const dedupKey = [code, group, slot.start, slot.end].join('|');
    const existing = bucket.seen.get(dedupKey);
    if (existing) {
      if (!existing.room && room) existing.room = room;
      if (!existing.note && note) existing.note = note;
      if (!existing.engName && engName) existing.engName = engName;
      continue;
    }

    if (bucket.exams.length >= 300) {
      bucket.dropped = true;
      continue;
    }

    const exam = {
      termId: cleanTermId,
      name,
      engName,
      code,
      group,
      room,
      note,
      start: slot.start,
      end: slot.end,
      examKind: kind
    };
    bucket.seen.set(dedupKey, exam);
    bucket.exams.push(exam);
  }

  const tabs = [];
  for (const kind of EXAM_KINDS) {
    const bucket = buckets.get(kind);
    if (!bucket.exams.length && !bucket.dropped) continue;
    bucket.exams.sort((a, b) =>
      a.start.localeCompare(b.start) ||
      a.end.localeCompare(b.end) ||
      a.code.localeCompare(b.code) ||
      a.group.localeCompare(b.group)
    );
    const occurrences = new Map();
    for (const exam of bucket.exams) {
      const subject = [exam.code, exam.group].join('|');
      const occurrence = (occurrences.get(subject) || 0) + 1;
      occurrences.set(subject, occurrence);
      exam.key = [cleanTermId, kind, exam.code, exam.group, occurrence].join('|');
    }
    tabs.push({
      termId: cleanTermId,
      termName: cleanTermName,
      kind,
      exams: bucket.exams,
      complete: !bucket.dropped
    });
  }

  return tabs;
}

export function normalizeStudentProfile(raw) {
  const src = isPlainObj(raw)
    ? (isPlainObj(raw.sinhVien) ? raw.sinhVien : raw)
    : {};
  const fallbackFullName = [asText(src.HoLot, 80), asText(src.Ten, 40)].filter(Boolean).join(' ');
  const secondMajorClass = firstText([src.LopCN2, src.secondMajorClass], 60);

  return {
    mssv: firstText([src.MSSV, src.mssv, src.username], 32),
    fullName: firstText([src.HoTen, src.FullName, src.fullName], 120) || cleanStr(fallbackFullName, 120),
    email: firstText([src.Email, src.email, src.EmailCaNhan], 120),
    classCode: firstText([src.Lop, src.classCode], 60),
    faculty: firstText([src.Khoa, src.faculty], 120),
    major: firstText([src.Nganh, src.ChuyenNganh, src.major], 120),
    hasSecondMajor: Boolean(secondMajorClass),
    secondMajorClass
  };
}
