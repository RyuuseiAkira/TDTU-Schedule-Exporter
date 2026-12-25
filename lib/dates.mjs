// lib/dates.mjs — zero-dependency pure ISO 'YYYY-MM-DD' and Vietnam (Asia/Ho_Chi_Minh) date helpers.

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Return true if `value` is a valid calendar date formatted as `YYYY-MM-DD`.
 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/**
 * Shift a `YYYY-MM-DD` calendar date by `days` days without local timezone drift.
 */
export function offsetCalendarDate(iso, days) {
  const base = Date.parse(iso + 'T00:00:00Z');
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
});

const VN_NOW_PARTS_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
});

/**
 * Return today's (or `now`'s) `YYYY-MM-DD` calendar date in Vietnam (`Asia/Ho_Chi_Minh`).
 */
export function vietnamDate(now = new Date()) {
  const parts = VN_DATE_FMT.formatToParts(now);
  const part = type => parts.find(entry => entry.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * Return `{ dateIso, hm, ms }` for `now` in Vietnam (`Asia/Ho_Chi_Minh`).
 */
export function vietnamNowParts(now = new Date()) {
  const parts = VN_NOW_PARTS_FMT.formatToParts(now);
  const get = t => parts.find(p => p.type === t)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  const dateIso = `${get('year')}-${get('month')}-${get('day')}`;
  const hm = `${hour}:${get('minute')}`;
  return { dateIso, hm, ms: now.getTime() };
}

/**
 * Return the Monday `YYYY-MM-DD` of the ISO week (Mon–Sun) containing `iso`.
 */
export function mondayOfIso(iso) {
  if (!isValidIsoDate(iso)) return '';
  const dow = new Date(iso + 'T00:00:00Z').getUTCDay();
  return offsetCalendarDate(iso, -((dow + 6) % 7));
}

export function foldDiacritics(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Map a TDTU period number (1–16) to its 5-shift index (Ca 1–Ca 5), or -1 if out of range.
 */
export function shiftForPeriod(period) {
  if (!Number.isInteger(period) || period < 1 || period > 16) return -1;
  if (period <= 3) return 1;
  if (period <= 6) return 2;
  if (period <= 9) return 3;
  if (period <= 12) return 4;
  return 5;
}

/**
 * Return `{ startShift, endShift }` for a class with `periodStart`/`periodEnd`, or `null` if invalid.
 */
export function shiftRangeForClass(cls) {
  const startShift = shiftForPeriod(cls?.periodStart);
  if (startShift < 1) return null;
  const endShift = cls?.periodEnd == null ? startShift : shiftForPeriod(cls.periodEnd);
  if (endShift < startShift) return null;
  return { startShift, endShift };
}

/**
 * Canonical language-independent shift label (`'Ca 1'` or `'Ca 1–2'`) for event templates.
 */
export function formatShiftCanonical(startShift, endShift = startShift) {
  if (!Number.isInteger(startShift) || startShift < 1 || startShift > 5) return '';
  const end = Number.isInteger(endShift) && endShift >= startShift && endShift <= 5 ? endShift : startShift;
  return startShift === end ? `Ca ${startShift}` : `Ca ${startShift}–${end}`;
}

function extractSemesterYear(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  const match =
    text.match(/(?:^|[^0-9])(?:20)?(\d{2})\s*[-–]\s*(?:20)?\d{2}(?=$|[^0-9])/) ||
    text.match(/(?:^|[^0-9])20(\d{2})\s*\/\s*20\d{2}(?=$|[^0-9])/) ||
    text.match(/(?:^|[^0-9])20(\d{2})(?=$|[^0-9])/);
  return match ? Number(match[1]) : null;
}

function extractSemesterPart(label) {
  const folded = foldDiacritics(label);
  const term = folded.match(/(?:^|[^A-Za-z0-9])(?:HK|Hoc\s*ky)\s*(?:du\s*thinh\s*)?0?([1-3])(?=$|[^0-9])/i)?.[1];
  if (term) return Number(term);
  return /(?:^|[^A-Za-z0-9])(?:HK|Hoc\s*ky)\s*he(?=$|[^A-Za-z0-9])/i.test(folded) ? 3 : 0;
}

/**
 * Infer the TDTU academic start year (e.g. `2026-03-15` -> `2025`, `2026-12-20` -> `2026`).
 * Academic years start in August (`month >= 8`). Returns `null` for invalid dates.
 */
export function inferAcademicStartYear(isoDate) {
  if (!isValidIsoDate(isoDate)) return null;
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  return month >= 8 ? year : year - 1;
}

/**
 * Infer the expected TDTU academic semester part (1 = HK1 Aug–Dec, 2 = HK2 Jan–May, 3 = HK Hè Jun–Jul).
 * Returns `0` for invalid dates.
 */
export function inferExpectedAcademicPart(isoDate) {
  if (!isValidIsoDate(isoDate)) return 0;
  const month = Number(isoDate.slice(5, 7));
  return month >= 8 ? 1 : month <= 5 ? 2 : 3;
}

/**
 * Return true if `label` denotes an audit ("dự thính") semester.
 */
export function isAuditTermLabel(label) {
  return /du\s*thinh/i.test(foldDiacritics(label));
}

export function semesterPeriod(label) {
  if (typeof label !== 'string') return null;
  const year = extractSemesterYear(label);
  if (year === null) return null;
  return { year, part: extractSemesterPart(label) };
}

export function regularSemesterOrder(label) {
  const period = semesterPeriod(label);
  return period?.part && !isAuditTermLabel(label) ? period.year * 3 + period.part : null;
}

/**
 * Return monotonic chronological TDTU semester index (`year * 3 + part`) where
 * HK1 -> HK2 -> HK hè -> next year HK1 increments by +1, excluding audit terms.
 */
export function termSemesterOrder(termOrLabel) {
  if (typeof termOrLabel === 'string') return regularSemesterOrder(termOrLabel);
  if (!termOrLabel || typeof termOrLabel !== 'object') return null;

  const label = typeof termOrLabel.label === 'string' && termOrLabel.label.trim()
    ? termOrLabel.label
    : typeof termOrLabel.DisplayName === 'string'
      ? termOrLabel.DisplayName
      : '';
  if (isAuditTermLabel(label) || isAuditTermLabel(termOrLabel.DisplayName)) return null;

  const fromLabel = regularSemesterOrder(label);
  if (fromLabel !== null) return fromLabel;

  const rawSem = termOrLabel.semester == null ? '' : foldDiacritics(String(termOrLabel.semester)).trim();
  const semDigit = rawSem.match(/^0?([1-3])$/)?.[1];
  const part = semDigit
    ? Number(semDigit)
    : /(?:^|[^A-Za-z0-9])he(?=$|[^A-Za-z0-9])/i.test(rawSem)
      ? 3
      : extractSemesterPart(label);
  const year = extractSemesterYear(termOrLabel.strYear) ?? extractSemesterYear(termOrLabel.year);
  return year !== null && part >= 1 && part <= 3 ? year * 3 + part : null;
}

/**
 * Parse an `HH:MM` clock string into total minutes since midnight.
 */
export function parseHM(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
