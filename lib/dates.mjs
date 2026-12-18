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

export function semesterPeriod(label) {
  if (typeof label !== 'string') return null;
  const year = label.match(/\b(?:20)?(\d{2})\s*[-–]\s*(?:20)?\d{2}\b/)?.[1];
  if (!year) return null;
  const term = label.match(/(?:HK|Học kỳ)\s*(?:dự thính\s*)?([1-3])\b/i)?.[1];
  const part = term ? Number(term) : /(?:^|\b)(?:HK|Học kỳ)\s*hè(?=\s|\/|$)/i.test(label) ? 3 : 0;
  return { year: Number(year), part };
}

export function regularSemesterOrder(label) {
  const period = semesterPeriod(label);
  return period?.part && !/dự thính/i.test(label) ? period.year * 3 + period.part : null;
}

/**
 * Parse an `HH:MM` clock string into total minutes since midnight.
 */
export function parseHM(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
