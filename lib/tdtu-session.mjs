// lib/tdtu-session.mjs — shared TDTU Mobile API session projection, auth error codes, and student profile normalization.

export const AUTH_ERROR_CODES = Object.freeze([
  'AUTH_REQUIRED',
  'SILENT_AUTH_REQUIRED',
  'VAULT_LOCKED',
  'SILENT_VAULT_LOCKED',
  'VAULT_FAILED',
  'VAULT_KEY_MISSING'
]);

const AUTH_ERROR_CODE_SET = new Set(AUTH_ERROR_CODES);
const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/g;
const API_ERROR_LOCALE_KEYS = Object.freeze({
  TIMEOUT: 'api.errTimeout',
  SERVER_DOWN: 'api.errServerDown',
  RATE_LIMITED: 'api.errRateLimited',
  CAPTIVE_PORTAL: 'api.errCaptivePortal',
  NETWORK_ERROR: 'api.errNetwork'
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isAuthFailureCode(code) {
  return typeof code === 'string' && AUTH_ERROR_CODE_SET.has(code);
}

export function localizeApiError({ code, status, message, fallback } = {}, translate) {
  const key = typeof code === 'string' ? API_ERROR_LOCALE_KEYS[code] : '';
  if (key && typeof translate === 'function') {
    const vars = code === 'SERVER_DOWN'
      ? { status: typeof status === 'number' && status > 0 ? status : '?' }
      : undefined;
    const localized = vars ? translate(key, vars) : translate(key);
    if (typeof localized === 'string' && localized && localized !== key) return localized;
  }
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  return cleanMessage || (typeof fallback === 'string' ? fallback : '');
}

export function stripControlChars(value, max = 200) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CTRL_CHAR_RE, '').trim();
  return Number.isFinite(max) && max >= 0 ? cleaned.slice(0, max) : cleaned;
}

function asText(value, max) {
  if (typeof value === 'string') return stripControlChars(value, max);
  if (typeof value === 'number' && Number.isFinite(value)) return stripControlChars(String(value), max);
  return '';
}

function firstText(values, max) {
  for (const value of values) {
    const text = asText(value, max);
    if (text) return text;
  }
  return '';
}

export function toPublicSession(raw) {
  if (!isPlainObject(raw)) return null;
  const mssv = stripControlChars(raw.mssv, 32);
  const fullName = stripControlChars(raw.fullName, 120);
  if (!mssv && !fullName) return null;
  return {
    mssv,
    fullName,
    email: stripControlChars(raw.email, 120),
    hasSecondMajor: Boolean(raw.hasSecondMajor),
    authenticatedAt: Number.isFinite(raw.authenticatedAt) ? raw.authenticatedAt : 0
  };
}

export function formatAccountLabel(session) {
  if (!isPlainObject(session)) return '';
  const fullName = stripControlChars(session.fullName, 120);
  const mssv = stripControlChars(session.mssv, 32);
  return fullName && mssv ? `${fullName} (${mssv})` : (fullName || mssv || '');
}

export function normalizeStudentProfile(raw) {
  const src = isPlainObject(raw)
    ? (isPlainObject(raw.sinhVien) ? raw.sinhVien : isPlainObject(raw.SinhVien) ? raw.SinhVien : raw)
    : {};
  const fallbackFullName = [asText(src.HoLot, 80), asText(src.Ten, 40)].filter(Boolean).join(' ');
  const secondMajorClass = firstText([src.LopCN2, src.secondMajorClass], 60);

  return {
    mssv: firstText([src.MSSV, src.mssv, src.username], 32),
    fullName: firstText([src.HoTen, src.FullName, src.fullName], 120) || stripControlChars(fallbackFullName, 120),
    email: firstText([src.Email, src.email, src.EmailCaNhan], 120),
    classCode: firstText([src.Lop, src.classCode], 60),
    faculty: firstText([src.Khoa, src.faculty], 120),
    major: firstText([src.Nganh, src.ChuyenNganh, src.major], 120),
    hasSecondMajor: Boolean(secondMajorClass),
    secondMajorClass
  };
}
