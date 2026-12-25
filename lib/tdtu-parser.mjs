// lib/tdtu-parser.mjs — pure TDTU Student Mobile API JSON parser and normalizer.
import { MAX_WEEKS_TO_COLLECT } from './config.mjs';
import {
  isValidIsoDate, mondayOfIso, offsetCalendarDate, semesterPeriod, vietnamDate
} from './dates.mjs';
import { cleanStr, isPlainObj } from './settings.mjs';
import { sanitizeClass } from './shared.mjs';

const SENTINEL_ISO_RE = /^0001-01-01(?:$|[T\sZ+-])/;
const SENTINEL_DMY_RE = /^0?1[/-]0?1[/-]0001(?:$|\s)/;
const SENTINEL_YMD_SLASH_RE = /^0001\/0?1\/0?1(?:$|[T\s])/;
const ISO_TZ_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})$/i;
const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:$|[T\sZ+-])/;
const DMY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|\s)/;
const DMY_DASH_RE = /^(\d{1,2})-(\d{1,2})-(\d{4})(?:$|\s)/;
const YMD_SLASH_RE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:$|[T\s])/;
const ASPNET_DATE_RE = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/;
const EXAM_TIME_RE = /(?:^|[^\d])(\d{1,2})(?::(\d{2})(?!\d)(?::\d{2})?|(?<!\.\d{1,2})\.(\d{2})(?!\d|\.\d)|\s*[gGhH]\s*(\d{2})(?!\d)|\s*[gGhH](?!\s*\d))/;
const EXAM_TERM_ID_RE = /^[A-Za-z0-9._-]{1,32}$/;
const EXAM_CODE_RE = /^[A-Za-z0-9._-]{1,24}$/;
const EXAM_KINDS = ['midterm', 'final', 'second-final'];

const MAX_TERMS = 200;
const MAX_WEEKS_TABLE = 500;
const MAX_RAW_ITEMS = 1000;
const MAX_TUAN_LEN = 120;
const MAX_EXPANDED_CLASSES = 5000;

const STANDALONE_MAKEUP_TYPE_RE = /^P$/i;
const ABSENT_RE = /(?:^|[^\p{L}\p{N}])(?:gv\s*)?b[aá]o\s*v[aắ]ng(?:$|[^\p{L}\p{N}])|\bbaovang\b|\babsent\b/iu;
const ABSENT_ASCII_RE = /\b(?:gv\s*)?bao\s*vang\b|\bbaovang\b|\babsent\b/i;
const MAKEUP_RE = /(?:^|[^\p{L}\p{N}])(?:(?:gv\s*)?d[aạ]y\s*b[uù]|h[oọ]c\s*b[uù])(?:$|[^\p{L}\p{N}])|\bdaybu\b|\bhocbu\b|\bmake[-\s]?up\b/iu;
const MAKEUP_ASCII_RE = /\b(?:gv\s*)?(?:day|hoc)\s*bu\b|\bdaybu\b|\bhocbu\b|\bmake[-\s]?up\b/i;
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

function firstPositiveText(values, max = 32) {
  for (const value of values) {
    const text = asText(value, max);
    if (!text) continue;
    if (/^-?\d+$/.test(text) && Number.parseInt(text, 10) <= 0) continue;
    return text;
  }
  return '';
}

export function stripDiacritics(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function safeOffsetCalendarDate(iso, days) {
  if (!isValidIsoDate(iso) || !Number.isFinite(days)) return null;
  let shifted;
  try {
    shifted = offsetCalendarDate(iso, days);
  } catch {
    return null;
  }
  if (!isValidIsoDate(shifted)) return null;
  const year = Number.parseInt(shifted.slice(0, 4), 10);
  return year >= 1900 && year <= 9999 ? shifted : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseAcademicYearKey(value) {
  const s = asText(value, 80);
  if (!s) return null;
  const fullM = /(?:^|\D)((?:19|20)\d{2})\s*[-–/]\s*((?:19|20)\d{2})(?:\D|$)/.exec(s);
  if (fullM) return { full: `${fullM[1]}-${fullM[2]}`, start: fullM[1] };
  const shortM = /(?:^|\D)(\d{2})\s*[-–/]\s*(\d{2})(?:\D|$)/.exec(s);
  if (shortM) return { full: `20${shortM[1]}-20${shortM[2]}`, start: `20${shortM[1]}` };
  const singleM = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/.exec(s);
  if (singleM) return { full: '', start: singleM[1] };
  return null;
}

function yearsMatch(a, b) {
  if (!a || !b) return false;
  if (a.full && b.full) return a.full === b.full;
  return a.start === b.start;
}

function extractTermYearKey(term) {
  if (!isPlainObj(term)) return null;
  const fromStrYear = parseAcademicYearKey(term.strYear);
  if (fromStrYear?.full) return fromStrYear;
  const fromYear = parseAcademicYearKey(term.year ?? term.Year);
  if (fromYear?.full) return fromYear;
  const fromLabel = parseAcademicYearKey(term.label);
  const base = fromStrYear || fromYear;
  if (fromLabel?.full && (!base || fromLabel.start === base.start)) return fromLabel;
  return base || fromLabel;
}

function normalizeHocKyToken(value) {
  const raw = asText(value, 64);
  if (!raw) return '';
  const plain = stripDiacritics(raw);
  if (/(?:^|[\s/._-])(?:hk|hoc ky)?\s*he(?=$|[\s/._-])/.test(plain)) return '3';
  const prefixed = plain.match(/(?:^|[\s/._-])(?:hk|hoc ky)\s*0*([1-3])(?=$|[\s/._-])/)?.[1];
  if (prefixed) return prefixed;
  const exactDigit = plain.match(/^0*([1-3])$/)?.[1];
  if (exactDigit) return exactDigit;
  const roman = plain.match(/(?:^|[\s/._-])(?:(?:hk|hoc ky)\s*)?(iii|ii|i)(?=$|[\s/._-])/)?.[1];
  if (roman === 'iii') return '3';
  if (roman === 'ii') return '2';
  if (roman === 'i') return '1';
  const standalone = plain.match(/\b0*([1-3])\b/)?.[1];
  return standalone || plain;
}

function extractTermSemesterDigit(term) {
  if (!isPlainObj(term)) return '';
  const fromSemester = normalizeHocKyToken(term.semester);
  if (/^[1-3]$/.test(fromSemester)) return fromSemester;
  const fromLabel = semesterPeriod(asText(term.label, 80));
  if (fromLabel?.part) return String(fromLabel.part);
  const fromLabelToken = normalizeHocKyToken(term.label);
  if (/^[1-3]$/.test(fromLabelToken)) return fromLabelToken;
  for (const candidate of [asText(term.termId, 32), asText(term.value, 32)]) {
    const m = /^(?:19|20)\d{2}([1-3])$/.exec(candidate);
    if (m) return m[1];
  }
  return '';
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

function sortWeeks(weeks) {
  return weeks.toSorted((a, b) => {
    const aHas = a.order > 0;
    const bHas = b.order > 0;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas) return (a.order - b.order) || a.fromIso.localeCompare(b.fromIso);
    return a.fromIso.localeCompare(b.fromIso);
  });
}

export function isSentinelDate(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  if (SENTINEL_ISO_RE.test(s) || SENTINEL_DMY_RE.test(s) || SENTINEL_YMD_SLASH_RE.test(s)) return true;
  const isoM = ISO_PREFIX_RE.exec(s);
  if (isoM && Number.parseInt(isoM[1].slice(0, 4), 10) < 1900) return true;
  const ymdM = YMD_SLASH_RE.exec(s);
  if (ymdM && Number.parseInt(ymdM[1], 10) < 1900) return true;
  const dmyM = DMY_RE.exec(s) || DMY_DASH_RE.exec(s);
  if (dmyM && Number.parseInt(dmyM[3], 10) < 1900) return true;
  const aspM = ASPNET_DATE_RE.exec(s);
  if (aspM) {
    const ms = Number(aspM[1]);
    if (!Number.isFinite(ms)) return false;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) && d.getUTCFullYear() < 1900;
  }
  return false;
}

export function parseApiDate(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || isSentinelDate(s)) return null;

  const isoTzM = ISO_TZ_DATETIME_RE.exec(s);
  if (isoTzM) {
    const datePrefix = isoTzM[1];
    if (!isValidIsoDate(datePrefix)) return null;
    const rawTz = isoTzM[3].toUpperCase();
    const tz = rawTz.length === 5 ? `${rawTz.slice(0, 3)}:${rawTz.slice(3)}` : rawTz;
    const ms = Date.parse(`${datePrefix}T${isoTzM[2]}${tz}`);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const utcYear = d.getUTCFullYear();
    if (!Number.isFinite(utcYear) || utcYear < 1900 || utcYear > 9999) return null;
    const iso = vietnamDate(d);
    if (!isValidIsoDate(iso)) return null;
    const vnYear = Number.parseInt(iso.slice(0, 4), 10);
    return vnYear >= 1900 && vnYear <= 9999 ? iso : null;
  }

  const isoM = ISO_PREFIX_RE.exec(s);
  if (isoM) {
    const iso = isoM[1];
    return isValidIsoDate(iso) ? iso : null;
  }

  const ymdM = YMD_SLASH_RE.exec(s);
  if (ymdM) {
    const year = Number.parseInt(ymdM[1], 10);
    const month = Number.parseInt(ymdM[2], 10);
    const day = Number.parseInt(ymdM[3], 10);
    if (year < 1900) return null;
    const iso = `${year}-${pad2(month)}-${pad2(day)}`;
    return isValidIsoDate(iso) ? iso : null;
  }

  const dmyM = DMY_RE.exec(s) || DMY_DASH_RE.exec(s);
  if (dmyM) {
    const day = Number.parseInt(dmyM[1], 10);
    const month = Number.parseInt(dmyM[2], 10);
    const year = Number.parseInt(dmyM[3], 10);
    if (year < 1900) return null;
    const iso = `${year}-${pad2(month)}-${pad2(day)}`;
    return isValidIsoDate(iso) ? iso : null;
  }

  const aspM = ASPNET_DATE_RE.exec(s);
  if (aspM) {
    const ms = Number(aspM[1]);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime()) || d.getUTCFullYear() < 1900 || d.getUTCFullYear() > 9999) return null;
    const iso = vietnamDate(d);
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

function buildColorLegendIndex(colorLegend) {
  const index = new Map();
  if (!Array.isArray(colorLegend)) return index;
  for (const item of colorLegend) {
    if (!isPlainObj(item)) continue;
    const color = asText(item.ColorCode, 32).toLowerCase();
    if (!color) continue;
    let bucket = index.get(color);
    if (!bucket) {
      bucket = { typeTokens: [], texts: [] };
      index.set(color, bucket);
    }
    const st1 = asText(item.ScheduldeType, 200);
    if (st1) {
      bucket.typeTokens.push(st1);
      bucket.texts.push(st1);
    }
    const st2 = asText(item.ScheduleType, 200);
    if (st2) {
      bucket.typeTokens.push(st2);
      bucket.texts.push(st2);
    }
    const name = asText(item.Name, 200);
    if (name) bucket.texts.push(name);
  }
  return index;
}

export function classifyScheduleEntry(entry, colorLegend = []) {
  if (!isPlainObj(entry)) return { absent: false, makeup: false, note: '' };

  const typeTokens = [
    asText(entry.ScheduldeType, 200),
    asText(entry.ScheduleType, 200)
  ].filter(Boolean);

  const texts = [
    ...typeTokens,
    asText(entry.TenMonHoc, 200),
    asText(entry.TenMH, 200),
    asText(entry.TrangThai, 200),
    asText(entry.GhiChu, 200),
    asText(entry.GhiChuMon, 200)
  ].filter(Boolean);

  const entryColor = asText(entry.ColorCode, 32).toLowerCase();
  if (entryColor) {
    if (colorLegend instanceof Map) {
      const bucket = colorLegend.get(entryColor);
      if (bucket) {
        typeTokens.push(...bucket.typeTokens);
        texts.push(...bucket.texts);
      }
    } else if (Array.isArray(colorLegend)) {
      for (const item of colorLegend) {
        if (!isPlainObj(item)) continue;
        if (asText(item.ColorCode, 32).toLowerCase() === entryColor) {
          const st1 = asText(item.ScheduldeType, 200);
          if (st1) {
            typeTokens.push(st1);
            texts.push(st1);
          }
          const st2 = asText(item.ScheduleType, 200);
          if (st2) {
            typeTokens.push(st2);
            texts.push(st2);
          }
          const name = asText(item.Name, 200);
          if (name) texts.push(name);
        }
      }
    }
  }

  const combinedRaw = texts.join(' ');
  const combinedPlain = stripDiacritics(combinedRaw);
  const rawBaoVang = typeof entry.BaoVang === 'string' ? stripDiacritics(entry.BaoVang) : entry.BaoVang;
  const baoVangFlag = rawBaoVang === true || rawBaoVang === 1 ||
    rawBaoVang === 'true' || rawBaoVang === '1' || rawBaoVang === 'yes' || rawBaoVang === 'co';

  const absent = baoVangFlag || ABSENT_RE.test(combinedRaw) || ABSENT_ASCII_RE.test(combinedPlain);
  const makeup = typeTokens.some(t => STANDALONE_MAKEUP_TYPE_RE.test(t)) ||
    MAKEUP_RE.test(combinedRaw) ||
    MAKEUP_ASCII_RE.test(combinedPlain);

  const notes = [];
  if (absent) notes.push('GV báo vắng');
  if (makeup) notes.push('GV dạy bù');
  return { absent, makeup, note: notes.join(', ') };
}

export function parseExamStartEnd(dateIso, gioThi, thoiLuong) {
  if (!isValidIsoDate(dateIso)) return null;
  const rawTime = asText(gioThi, 48);
  const m = EXAM_TIME_RE.exec(rawTime);
  if (!m) return null;
  const hh = Number.parseInt(m[1], 10);
  const minRaw = m[2] ?? m[3] ?? m[4];
  const mm = minRaw !== undefined ? Number.parseInt(minRaw, 10) : 0;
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

function mapExamKind(loaiKyThi, loaiKyThiStr) {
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
      ? toArray(
          raw.terms ?? raw.Terms ?? raw.lstTerm ?? raw.LstTerm ?? raw.listHocKy ??
          raw.data?.terms ?? raw.data?.Terms
        )
      : [];

  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (out.length >= MAX_TERMS) break;
    if (!isPlainObj(item)) continue;
    const id = firstPositiveText([item.ID, item.id, item.TermID, item.intTermID, item.NHHK, item.value], 32);
    const value = id;
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const termId = firstPositiveText([item.TermID, item.termId, item.intTermID, item.ID, item.NHHK, item.value], 32);
    const intTermId = firstPositiveText([item.intTermID, item.intTermId, item.TermID, item.ID, item.NHHK, item.value], 32);
    const semester = firstPositiveText([item.Semester, item.semester], 16);
    const strYear = firstPositiveText([item.strYear, item.Year, item.NamHoc, item.year], 32);
    const year = strYear;
    const label = firstText([item.DisplayName, item.TenDayDu, item.label], 80) || value;
    const selected = Boolean(item.selected ?? item.Selected ?? item.isCurrent ?? item.IsCurrent);
    out.push({ value, id, termId, intTermId, semester, strYear, year, label, selected });
  }
  return out;
}

export function normalizeWeeksTable(raw) {
  const list = Array.isArray(raw)
    ? raw
    : isPlainObj(raw)
      ? toArray(
          raw.lstTuanHoc ?? raw.LstTuanHoc ?? raw.weeks ?? raw.Weeks ??
          raw.data?.lstTuanHoc ?? raw.data?.LstTuanHoc
        )
      : [];

  const out = [];
  for (const item of list) {
    if (out.length >= MAX_WEEKS_TABLE) break;
    if (!isPlainObj(item)) continue;
    const rawFrom = parseApiDate(item.NgayBatDau) ||
      parseApiDate(item.NgayBatDauStr) ||
      parseApiDate(item.fromIso);
    if (!rawFrom) continue;
    const fromIso = mondayOfIso(rawFrom);
    if (!fromIso) continue;
    const parsedTo = parseApiDate(item.NgayKetThuc) ||
      parseApiDate(item.NgayKetThucStr) ||
      parseApiDate(item.toIso);
    const toIso = parsedTo && parsedTo >= fromIso ? parsedTo : (safeOffsetCalendarDate(fromIso, 6) || fromIso);
    const rawOrder = parseFiniteNumber(item.ThuTuTheoNamHoc) ?? parseFiniteNumber(item.order);
    const order = rawOrder !== null && Number.isInteger(rawOrder) ? rawOrder : 0;
    out.push({
      order,
      fromIso,
      toIso,
      label: firstText([item.TuanStr, item.label], 100),
      hocKy: firstText([item.HocKy, item.hocKy], 16),
      namHoc: firstText([item.NamHoc, item.namHoc], 32)
    });
  }

  return sortWeeks(out);
}

export function filterWeeksForTerm(weeksTable, term, { allowYearFallback = true } = {}) {
  const valid = toArray(weeksTable).filter(w => isPlainObj(w) && isValidIsoDate(w.fromIso));
  if (!valid.length) return [];
  const hasMetadata = valid.some(w => Boolean(asText(w.hocKy, 16) || asText(w.namHoc, 32)));
  if (!hasMetadata || !isPlainObj(term)) {
    return sortWeeks(valid);
  }

  // Tier 1: Exact libapp.so (+0x3c3748) HocKy == intTermID && NamHoc == strYear match
  const targetIntTermId = firstText([term.intTermId, term.intTermID, term.termId, term.TermID, term.value], 32);
  const targetStrYear = firstText([term.strYear, term.year, term.Year], 32);
  if (targetIntTermId && targetStrYear) {
    const primary = valid.filter(w =>
      asText(w.hocKy, 16) === targetIntTermId && asText(w.namHoc, 32) === targetStrYear
    );
    if (primary.length) return sortWeeks(primary);
  }

  // Tier 2: Secondary normalized academic year + semester match
  const targetYearKey = extractTermYearKey(term);
  const targetHocKy = extractTermSemesterDigit(term);
  const hasYearMeta = valid.some(w => Boolean(asText(w.namHoc, 32)));
  const hasHocKyMeta = valid.some(w => Boolean(asText(w.hocKy, 16)));
  const requireYear = Boolean(targetYearKey && hasYearMeta);
  const requireHocKy = Boolean(targetHocKy && hasHocKyMeta);

  if (!requireYear && !requireHocKy) {
    return sortWeeks(valid);
  }

  const secondary = valid.filter(w => {
    if (requireYear) {
      const wYearKey = parseAcademicYearKey(w.namHoc);
      if (!wYearKey || !yearsMatch(wYearKey, targetYearKey)) return false;
    }
    if (requireHocKy) {
      const wHocKyRaw = asText(w.hocKy, 16);
      if (!wHocKyRaw) return false;
      const wHocKyNorm = normalizeHocKyToken(wHocKyRaw);
      if (wHocKyNorm !== targetHocKy && (!targetIntTermId || wHocKyRaw !== targetIntTermId)) return false;
    }
    return true;
  });
  if (secondary.length) return sortWeeks(secondary);

  // Tier 3: Safe year-only fallback when explicitly allowed
  if (allowYearFallback && targetYearKey) {
    return sortWeeks(valid.filter(w => {
      const wYearKey = parseAcademicYearKey(w.namHoc);
      return Boolean(wYearKey && yearsMatch(wYearKey, targetYearKey));
    }));
  }

  return [];
}

export function expandTimetableClasses({ items, colorLegend = [], weeksTable = [], term = null } = {}) {
  const rawItems = toArray(items).slice(0, MAX_RAW_ITEMS);
  if (!rawItems.length) return [];
  const legendIndex = buildColorLegendIndex(toArray(colorLegend));
  const weeks = term
    ? filterWeeksForTerm(weeksTable, term)
    : sortWeeks(toArray(weeksTable).filter(w => isPlainObj(w) && isValidIsoDate(w.fromIso)));

  const results = [];
  for (const entry of rawItems) {
    if (results.length >= MAX_EXPANDED_CLASSES) break;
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
    const { absent, note } = classifyScheduleEntry(entry, legendIndex);

    const tuan = typeof entry.Tuan === 'string'
      ? entry.Tuan
      : (typeof entry.Tuan === 'number' && Number.isFinite(entry.Tuan) ? String(entry.Tuan) : '');
    const firstActive = tuan.search(/[^\s-]/);
    const hasActiveTuan = firstActive >= 0;
    const beginDate = parseApiDate(entry.BeginDate) || parseApiDate(entry.BeginDateStr);

    if (hasActiveTuan) {
      const dayOfWeek = mapThuToDayOfWeek(entry.Thu);
      if (dayOfWeek === null) continue;
      if (beginDate) {
        const trimmed = tuan.slice(firstActive, firstActive + MAX_TUAN_LEN);
        const beginDow = new Date(beginDate + 'T00:00:00Z').getUTCDay();
        const beginWeekday = beginDow === 0 ? 7 : beginDow;
        const targetWeekday = dayOfWeek === 0 ? 7 : dayOfWeek;
        for (let i = 0; i < trimmed.length; i++) {
          if (results.length >= MAX_EXPANDED_CLASSES) break;
          const ch = trimmed[i];
          if (ch === '-' || /\s/.test(ch)) continue;
          const exactDate = safeOffsetCalendarDate(beginDate, (targetWeekday - beginWeekday) + i * 7);
          if (!exactDate) continue;
          const cls = sanitizeClass({
            name, engName, code, dayOfWeek, periodStart, periodEnd, room, group, note, absent, exactDate
          });
          if (cls) results.push(cls);
        }
        continue;
      }
      // Fallback when BeginDate is absent or sentinel (0001-01-01): index raw tuan[i] into weeks[i]
      const dayOffset = (dayOfWeek + 6) % 7;
      const limit = Math.min(tuan.length, MAX_TUAN_LEN);
      for (let i = 0; i < limit; i++) {
        if (results.length >= MAX_EXPANDED_CLASSES) break;
        if (i >= weeks.length) break;
        const ch = tuan[i];
        if (ch === '-' || /\s/.test(ch)) continue;
        const exactDate = safeOffsetCalendarDate(weeks[i].fromIso, dayOffset);
        if (!exactDate) continue;
        const cls = sanitizeClass({
          name, engName, code, dayOfWeek, periodStart, periodEnd, room, group, note, absent, exactDate
        });
        if (cls) results.push(cls);
      }
      continue;
    }

    if (!beginDate) continue;
    const dayOfWeek = new Date(beginDate + 'T00:00:00Z').getUTCDay();
    const cls = sanitizeClass({
      name, engName, code, dayOfWeek, periodStart, periodEnd, room, group, note, absent, exactDate: beginDate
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

export function groupClassesIntoWeeks({ classes = [], weeksTable = [], startIso = null, count = 1, complete = true } = {}) {
  const parsedCount = parseFiniteNumber(count);
  const rawCount = parsedCount !== null ? Math.trunc(parsedCount) : 1;
  if (rawCount <= 0) return [];
  const safeCount = Math.min(rawCount, MAX_WEEKS_TO_COLLECT);
  const isComplete = Boolean(complete);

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
    const from = safeOffsetCalendarDate(baseMonday, i * 7);
    if (!from) break;
    if (maxMonday && from > maxMonday) break;
    const to = safeOffsetCalendarDate(from, 7);
    if (!to) break;
    const weekClasses = validClasses.filter(cls => cls.exactDate >= from && cls.exactDate < to);
    weeks.push({
      range: { from, to },
      classes: weekClasses,
      complete: isComplete
    });
  }

  return weeks;
}

export function normalizeExams({ items, termId, termName } = {}) {
  const cleanTermId = asText(termId, 32);
  if (!EXAM_TERM_ID_RE.test(cleanTermId)) return [];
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
    const code = firstText([entry.MonHocID, entry.MaMH, entry.code], 24);
    const name = firstText([entry.TenMonHoc, entry.TenMH, entry.TenMon, entry.name], 195);
    const engName = firstText([entry.TenMonHocEn, entry.TenMonEn, entry.engName], 200);
    const group = formatGroupLabel(
      firstText([entry.NhomThi, entry.Nhom], 40),
      firstText([entry.ToThi, entry.ToTH], 40)
    );
    const room = firstText([entry.Phong, entry.PhongThi, entry.Room, entry.room], 100);
    const note = firstText([entry.GhiChu, entry.note], 200);
    const seat = firstText([entry.STT, entry.Stt, entry.SoBaoDanh], 24);
    const dateIso = parseApiDate(entry.NgayThi) || parseApiDate(entry.NgayThiStr);
    const slot = dateIso
      ? parseExamStartEnd(
          dateIso,
          firstText([entry.GioThi, entry.GioBatDau], 48),
          firstText([entry.ThoiLuong, entry.Duration], 16)
        )
      : null;

    if (!name || !EXAM_CODE_RE.test(code) || !slot || !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(slot.start)) {
      bucket.dropped = true;
      continue;
    }

    const dedupKey = [code, group, slot.start, slot.end].join('|');
    const existing = bucket.seen.get(dedupKey);
    if (existing) {
      if (!existing.room && room) existing.room = room;
      if (!existing.note && note) existing.note = note;
      if (!existing.seat && seat) existing.seat = seat;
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
      seat,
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
