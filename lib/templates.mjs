// lib/templates.mjs — pure single-pass event title/description template renderer and TDTU room parser.
import { PERIOD_TIMES } from './config.mjs';
import { formatShiftCanonical, shiftRangeForClass } from './dates.mjs';
import { findSubjectEntry, hasOwn, SETTINGS } from './settings.mjs';

export const TITLE_TOKENS = ['{code}', '{name}', '{engName}', '{room}', '{group}', '{building}', '{floor}', '{shift}'];
export const DESCRIPTION_TOKENS = [
  '{code}', '{name}', '{engName}', '{room}', '{group}',
  '{note}', '{personalNote}', '{roomHelper}', '{periods}', '{shift}', '{time}'
];

const ONLINE_ROOM_RE = /\b(online|zoom|teams|meet|e-?learning)\b|trực\s*tuyến|truc\s*tuyen/i;
const TDTU_ROOM_RE = /(?:^|[\s,:(/-])([A-Z])[.-]?(\d{3,4})[A-Z]?(?=$|[\s,)/-])/i;

export function parseRoomInfo(room) {
  if (typeof room !== 'string') return null;
  const trimmed = room.trim();
  if (!trimmed) return null;
  if (ONLINE_ROOM_RE.test(trimmed)) {
    return { building: '', floor: '', online: true, label: 'Online', labelEn: 'Online', labelVi: 'Online' };
  }
  const m = TDTU_ROOM_RE.exec(trimmed);
  if (!m) return null;
  const building = m[1].toUpperCase();
  const digits = m[2];
  const floorRaw = digits.length === 4 ? digits.slice(0, 2) : digits.slice(0, 1);
  const floorNum = Number.parseInt(floorRaw, 10);
  if (!Number.isInteger(floorNum) || floorNum < 0 || floorNum > 15) return null;
  const floor = floorNum === 0 ? 'G' : String(floorNum);
  const labelEn = `Bldg ${building} · Fl ${floor}`;
  const labelVi = floor === 'G' ? `Tòa ${building} · Trệt` : `Tòa ${building} · Tầng ${floor}`;
  return { building, floor, online: false, label: labelEn, labelEn, labelVi };
}

function formatPeriods(item) {
  if (!Number.isInteger(item?.periodStart)) return '';
  const ps = item.periodStart;
  const pe = Number.isInteger(item.periodEnd) && item.periodEnd >= ps ? item.periodEnd : ps;
  return ps === pe ? `P${ps}` : `P${ps}–P${pe}`;
}

function formatTimeRange(item) {
  if (typeof item?.start === 'string' && typeof item?.end === 'string' && item.start.length >= 16 && item.end.length >= 16) {
    return `${item.start.slice(11, 16)}–${item.end.slice(11, 16)}`;
  }
  if (!Number.isInteger(item?.periodStart)) return '';
  const ts = (PERIOD_TIMES[item.periodStart] || PERIOD_TIMES[1]).s;
  const te = (PERIOD_TIMES[item.periodEnd] || PERIOD_TIMES[item.periodStart] || PERIOD_TIMES[1]).e;
  return `${ts}–${te}`;
}

export function buildTemplateVars(item, settings = SETTINGS) {
  const room = String(item?.room || '').trim();
  const info = parseRoomInfo(room);
  const personalNote = findSubjectEntry(item?.code, settings)?.note || '';
  const shiftRange = shiftRangeForClass(item);
  return {
    code: String(item?.code || '').trim(),
    name: String(item?.name || '').trim(),
    engName: String(item?.engName || '').trim(),
    room,
    group: String(item?.group || '').trim(),
    building: info?.building || '',
    floor: info?.floor || '',
    shift: shiftRange ? formatShiftCanonical(shiftRange.startShift, shiftRange.endShift) : '',
    note: String(item?.note || '').trim(),
    personalNote: String(personalNote).trim(),
    roomHelper: settings?.showRoomHelper !== false && info?.label ? info.label : '',
    periods: formatPeriods(item),
    time: formatTimeRange(item)
  };
}

function cleanRenderedLine(line) {
  let out = line.replace(/[ \t]{2,}/g, ' ');
  for (let i = 0; i < 4; i++) {
    const next = out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/(?:^|\s)([-–—·|,/:])\s*(?:[-–—·|,/:]\s*)+/g, ' $1 ')
      .replace(/\(\s*(?:[-–—·|,/:]+\s*)*\)/g, '')
      .replace(/\[\s*(?:[-–—·|,/:]+\s*)*\]/g, '')
      .replace(/\(\s*[-–—·|,/:]+\s*/g, '(')
      .replace(/\s*[-–—·|,/:]+\s*\)/g, ')')
      .replace(/\[\s*[-–—·|,/:]+\s*/g, '[')
      .replace(/\s*[-–—·|,/:]+\s*\]/g, ']');
    if (next === out) break;
    out = next;
  }
  out = out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[\s\-–—·|,/:]+/, '')
    .replace(/[\s\-–—·|,/:]+$/, '')
    .replace(/\s+([,.)\]])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .trim();
  return out;
}

function truncateCodePoints(str, maxLen) {
  if (!Number.isFinite(maxLen) || maxLen < 0) return str;
  const chars = Array.from(str);
  return chars.length <= maxLen ? str : chars.slice(0, maxLen).join('');
}

export function renderTemplate(template, vars, { maxLen = 180, multiline = false } = {}) {
  if (typeof template !== 'string' || !template.trim()) return '';
  const safeVars = vars && typeof vars === 'object' ? vars : {};
  // Single-pass token replacement: values containing "{token}" are never re-expanded.
  const expanded = template.replace(/\{([a-zA-Z]+)\}/g, (match, key) => {
    if (!hasOwn(safeVars, key)) return '';
    return String(safeVars[key] ?? '');
  });

  if (multiline) {
    const lines = expanded
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(cleanRenderedLine)
      .filter(Boolean);
    return truncateCodePoints(lines.join('\n'), maxLen).trim();
  }
  return truncateCodePoints(cleanRenderedLine(expanded.replace(/[\r\n]+/g, ' ')), maxLen).trim();
}
