// eink/scraper.mjs — headless TDTU auto-login + multi-week & exam collector reusing lib/scrapers.mjs with cookie reuse & safe fallback.
import fs from 'node:fs';
import path from 'node:path';
import { PORTAL_URL, SCHEDULE_URL, SURVEY_HOST } from '../lib/config.mjs';
import {
  detectPortalLoginError, fillAndSubmitPortalLogin,
  sanitizeExamSchedule, sanitizeWeeklyCalendar, scrapeExamSchedule, scrapeWeeklyCalendar,
  scrapePortalOptions, useExamTabControl, useExamTermControl, useTimetableControl
} from '../lib/scrapers.mjs';
import { cleanStr, hostOf, offsetCalendarDate, sanitizeClass, schedulePage, vietnamDate } from '../lib/shared.mjs';
import { isValidIsoDate, mondayOfIso, regularSemesterOrder } from '../lib/dates.mjs';
import { withBrowser } from './browser.mjs';
import { atomicWriteJson } from './config.mjs';

const PORTAL_HOST = hostOf(PORTAL_URL);
const multiArgWrappers = new WeakMap();

function evaluateMultiArg(page, fn, ...args) {
  let wrapper = multiArgWrappers.get(fn);
  if (!wrapper) {
    wrapper = new Function('__args', `return (${fn.toString()})(...__args);`);
    multiArgWrappers.set(fn, wrapper);
  }
  return page.evaluate(wrapper, args);
}

function chmodPrivate(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms/filesystems (e.g., Windows) where POSIX chmod bits are unsupported.
  }
}

async function saveDebugScreenshot(page, debugPng) {
  fs.mkdirSync(path.dirname(debugPng), { recursive: true });
  await page.screenshot({ path: debugPng, fullPage: true }).catch(() => {});
  if (fs.existsSync(debugPng)) chmodPrivate(debugPng);
}

function loadAuthState(authStatePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(authStatePath, 'utf8'));
    if (raw && typeof raw === 'object' && Array.isArray(raw.cookies) &&
        (raw.origins === undefined || Array.isArray(raw.origins))) return raw;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
  }
  try { fs.unlinkSync(authStatePath); } catch {}
  return null;
}

export function storePaths(dataDir) {
  return {
    schedule: path.join(dataDir, 'schedule.json'),
    authState: path.join(dataDir, 'auth-state.json'),
    debugPng: path.join(dataDir, 'debug-login.png')
  };
}

function normalizeExamRoom(exam) {
  if (exam?.room == null) return exam;
  const room = typeof exam.room === 'number' ? String(exam.room) : exam.room;
  return { ...exam, room: cleanStr(room, 100) };
}

function badImport(message) {
  return Object.assign(new Error(message), { status: 400, code: 'BAD_IMPORT' });
}

function validateExams(exams) {
  const validTime = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value)) return false;
    const ms = Date.parse(value + 'Z');
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
  };
  if (exams.some(exam => typeof exam?.name !== 'string' || !exam.name.trim() ||
      !validTime(exam.start) || (exam.end != null && (!validTime(exam.end) || Date.parse(exam.end + 'Z') <= Date.parse(exam.start + 'Z'))))) {
    throw badImport('Each exam needs a name and valid local times');
  }
  if (exams.some(exam => exam.room != null && typeof exam.room !== 'string' && !Number.isFinite(exam.room))) {
    throw badImport('Exam rooms must be text or a room number');
  }
}

export function loadScheduleStore(dataDir) {
  try {
    const existing = JSON.parse(fs.readFileSync(storePaths(dataDir).schedule, 'utf8'));
    const classes = existing?.classes?.map(sanitizeClass);
    const weeks = existing?.weeks ?? [];
    if (!classes || classes.some(cls => !cls?.exactDate) || !Array.isArray(existing.exams) ||
        !Array.isArray(weeks) || weeks.some(week => !isValidIsoDate(week?.from) ||
          mondayOfIso(week.from) !== week.from || week.last !== offsetCalendarDate(week.from, 6))) {
      throw new Error('Invalid schedule');
    }
    validateExams(existing.exams);
    const lastSavedAt = existing.lastSavedAt ?? (existing.lastSuccessAt || (weeks.length ? existing.lastAttemptAt : '') || '');
    return { ...existing, lastSavedAt, classes, weeks, exams: existing.exams.map(normalizeExamRoom) };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw Object.assign(new Error('Cannot read saved schedule'), { status: 503, code: 'STORE_CORRUPT', cause: err });
    }
  }
  return {
    version: 1,
    classes: [],
    exams: [],
    examTerm: '',
    weeks: [],
    lastSavedAt: '',
    lastSuccessAt: '',
    lastAttemptAt: '',
    syncStatus: 'idle',
    lastError: '',
    lastErrorCode: ''
  };
}

export function saveIngestedSchedule(dataDir, payload) {
  if (!payload || (!Array.isArray(payload.classes) && !Array.isArray(payload.exams))) {
    throw badImport('Supply a classes or exams array');
  }
  for (const [field, limit] of [['classes', 1000], ['exams', 300]]) {
    if (Object.hasOwn(payload, field) && (!Array.isArray(payload[field]) || payload[field].length > limit)) {
      throw badImport(`Invalid ${field} array`);
    }
  }
  const prev = loadScheduleStore(dataDir);
  let classes = payload.classes?.map(sanitizeClass) ?? prev.classes;
  if (payload.classes && classes.some(entry => !entry?.exactDate)) {
    throw badImport('Each class needs a name, valid periods and an exact date');
  }
  let weeks = payload.classes ? [] : prev.weeks;
  if (Object.hasOwn(payload, 'weekStarts')) {
    const dates = payload.weekStarts;
    if (!Array.isArray(payload.classes) || !Array.isArray(dates) || !dates.length || dates.length > 20 ||
        dates.some(from => !isValidIsoDate(from) || mondayOfIso(from) !== from) ||
        new Set(dates).size !== dates.length) {
      throw badImport('Supply unique Monday dates for the imported classes');
    }
    const counts = new Map(dates.map(from => [from, 0]));
    for (const cls of classes) {
      const from = mondayOfIso(cls.exactDate);
      if (!counts.has(from)) throw badImport('An imported class is outside the supplied weeks');
      counts.set(from, counts.get(from) + 1);
    }
    classes = [...prev.classes.filter(cls => !counts.has(mondayOfIso(cls.exactDate))), ...classes];
    weeks = [
      ...prev.weeks.filter(week => !counts.has(week.from)),
      ...dates.map(from => ({ from, last: offsetCalendarDate(from, 6), count: counts.get(from), state: 'verified' }))
    ].sort((a, b) => a.from.localeCompare(b.from));
  }
  if (payload.exams) validateExams(payload.exams);
  const nowIso = new Date().toISOString();
  const next = {
    ...prev,
    classes,
    exams: payload.exams?.map(normalizeExamRoom) ?? prev.exams,
    weeks,
    examTerm: typeof payload.examTerm === 'string' ? payload.examTerm.slice(0, 80) : prev.examTerm,
    lastSavedAt: nowIso,
    lastSuccessAt: nowIso,
    lastAttemptAt: nowIso,
    syncStatus: 'ok',
    lastError: '',
    lastErrorCode: ''
  };
  atomicWriteJson(storePaths(dataDir).schedule, next);
  return next;
}

async function waitUntil(checkFn, timeoutMs, intervalMs = 300) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await checkFn();
    if (res) return res;
    await new Promise(r => setTimeout(r, Math.min(intervalMs, Math.max(50, deadline - Date.now()))));
  }
  return null;
}

export async function ensureAuthenticated(context, page, { user, pass, selectors, timeoutMs, debugPng }) {
  // 1. Cookie reuse probe: hit tkb2.aspx directly first.
  await page.goto(`${SCHEDULE_URL}/tkb2.aspx`, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});

  const probedUrl = page.url();
  if (hostOf(probedUrl) === SURVEY_HOST) {
    throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
  }
  if (schedulePage(probedUrl) === 'schedule') {
    const probed = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
    const options = probed ? null : await page.evaluate(scrapePortalOptions).catch(() => null);
    if (probed?.view === 'general' || probed?.from || options?.terms?.some(term => term.selected && term.value)) {
      return { reusedSession: true };
    }
  }

  // 2. Fresh login via Student Portal.
  await page.goto(PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

  if (hostOf(page.url()) === SURVEY_HOST) {
    throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
  }

  let followedSignIn = false;
  const signInState = await waitUntil(async () => {
    const url = new URL(page.url());
    if (url.hostname === SURVEY_HOST && url.protocol === 'https:') {
      throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
    }
    if (!followedSignIn && url.origin === PORTAL_URL && url.pathname === '/') {
      followedSignIn = await page.evaluate(useTimetableControl, 'signInLink').catch(() => false);
      if (followedSignIn) return null;
    }
    if (followedSignIn && url.origin === PORTAL_URL && url.pathname === '/') return null;
    const needsSignIn = await page.evaluate(useTimetableControl, 'signIn').catch(() => null);
    if (needsSignIn === true) return 'login';
    if (needsSignIn === false) return 'ready';
    return null;
  }, timeoutMs);
  if (!signInState) {
    throw Object.assign(new Error('TDTU Student Portal did not finish loading'), { code: 'NAV_FAILED' });
  }
  if (signInState === 'login') {
    const url = new URL(page.url());
    if (url.origin !== PORTAL_URL || !/^\/login(?:\/|$)/i.test(url.pathname)) {
      throw Object.assign(new Error('TDTU login page origin mismatch'), { code: 'ORIGIN_MISMATCH' });
    }
    if (!user || !pass) {
      throw Object.assign(new Error('Missing TDTU_USER or TDTU_PASS credentials'), { code: 'NO_CREDENTIALS' });
    }
    const loginRes = await waitUntil(async () => {
      const result = await evaluateMultiArg(page, fillAndSubmitPortalLogin, user, pass, selectors);
      return result?.status === 'form_not_found' ? null : result;
    }, Math.min(timeoutMs, 15000));
    const loginStatus = loginRes?.status || 'form_not_found';

    if (loginStatus === 'captcha_or_mfa') {
      throw Object.assign(
        new Error('TDTU login requires CAPTCHA or MFA challenge; auto-login aborted'),
        { code: 'CAPTCHA_BLOCKED' }
      );
    }
    if (loginStatus === 'origin_mismatch') {
      throw Object.assign(
        new Error(`TDTU login origin or form action mismatch (url=${page.url()})`),
        { code: 'ORIGIN_MISMATCH' }
      );
    }

    if (loginStatus === 'submitted') {
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    } else {
      await saveDebugScreenshot(page, debugPng);
      throw Object.assign(
        new Error(`TDTU login form unavailable (${loginStatus}; screenshot saved)`),
        { code: 'LOGIN_FAILED' }
      );
    }

    await page.waitForTimeout(1500);
    if (hostOf(page.url()) === SURVEY_HOST) {
      throw Object.assign(new Error('Portal redirected to teaching-quality survey gate after login'), { code: 'SURVEY_BLOCKED' });
    }

    const hasLoginError = await page.evaluate(detectPortalLoginError).catch(() => false);
    const stillOnLogin = await page.evaluate(useTimetableControl, 'signIn').catch(() => false);
    if (hasLoginError || stillOnLogin) {
      await saveDebugScreenshot(page, debugPng);
      throw Object.assign(
        new Error(
          hasLoginError
            ? 'TDTU portal rejected credentials (login error displayed; screenshot saved)'
            : 'TDTU login did not complete (check credentials, CAPTCHA, or loginSelectors; screenshot saved)'
        ),
        { code: 'LOGIN_FAILED' }
      );
    }
  }

  // 3. Open timetable through portal SSO link if direct URL requires portal token handshake.
  await page.goto(`${SCHEDULE_URL}/tkb2.aspx`, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});

  if (hostOf(page.url()) === SURVEY_HOST) {
    throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
  }
  if (schedulePage(page.url()) !== 'schedule') {
    await page.goto(PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

    let clicked = false;
    let expanded = false;
    const targetPage = await waitUntil(async () => {
      const pages = context.pages();
      const schedule = pages.find(tab => schedulePage(tab.url()) === 'schedule');
      const survey = pages.find(tab => hostOf(tab.url()) === SURVEY_HOST);
      if (schedule || survey) return schedule || survey;
      if (!clicked && hostOf(page.url()) === PORTAL_HOST) {
        clicked = await page.evaluate(useTimetableControl, 'portal').catch(() => false);
        if (!clicked && !expanded) {
          expanded = await page.evaluate(useTimetableControl, 'training').catch(() => false);
        }
      }
      return null;
    }, timeoutMs);

    if (!targetPage) {
      await saveDebugScreenshot(page, debugPng);
      const message = clicked
        ? 'TDTU timetable link did not open the schedule'
        : 'Could not find the timetable link on the TDTU Student Portal';
      throw Object.assign(new Error(message), { code: 'NAV_FAILED' });
    }
    if (hostOf(targetPage.url()) === SURVEY_HOST) {
      throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
    }
    return { reusedSession: false, schedulePageHandle: targetPage };
  }

  return { reusedSession: false, schedulePageHandle: page };
}

function regularTerms(options) {
  return (options?.terms || []).map(term => ({ ...term, order: regularSemesterOrder(term.label) }))
    .filter(term => term.order !== null).sort((a, b) => a.order - b.order);
}

function neighboringTerms(terms, order) {
  if (order === null || order === undefined) return [];
  const nearby = terms.filter(term => Math.abs(term.order - order) <= 3);
  return [nearby.findLast(term => term.order < order), nearby.find(term => term.order > order)].filter(Boolean);
}

function classIdentity(cls) {
  return JSON.stringify([cls.exactDate, cls.code, cls.name, cls.group, cls.periodStart, cls.periodEnd]);
}

async function scrapeWeeks(page, count, timeoutMs) {
  const timeout = Math.min(timeoutMs, 25000);
  const readOptions = () => page.evaluate(scrapePortalOptions).catch(() => null);
  const selectedTerm = options => options?.terms?.find(term => term.selected)?.value;
  const listedWeeks = options => (options?.weeks || []).filter(week => week.fromIso && mondayOfIso(week.fromIso) === week.fromIso)
    .sort((a, b) => a.fromIso.localeCompare(b.fromIso));
  let selectedWeekly = false;
  async function readWeek() {
    const result = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
    if (result?.view === 'general' && !selectedWeekly) {
      selectedWeekly = await page.evaluate(useTimetableControl, 'weekly').catch(() => false);
    }
    return result?.from ? result : null;
  }

  let options = await readOptions();
  let week = await readWeek();
  if (!week && (selectedWeekly || !selectedTerm(options))) {
    week = await waitUntil(readWeek, timeout);
    options = await readOptions();
  }
  const terms = regularTerms(options);
  const termWeeks = new Map();
  // A term can open on a week the portal won't let us revisit.
  const observed = new Map();
  const observedKey = (id, date) => JSON.stringify([id, date]);
  function rememberWeeks() {
    const listed = listedWeeks(options);
    const id = selectedTerm(options);
    const verified = id && sanitizeWeeklyCalendar(week);
    if (verified) observed.set(observedKey(id, week.from), verified.classes);
    if (id && listed.length && listed.length === options.weeks.length) {
      termWeeks.set(id, new Set(listed.map(item => item.fromIso)));
    }
  }
  rememberWeeks();

  async function selectTerm(id) {
    if (selectedTerm(options) === id && !options.pendingTerm) return;
    const status = await evaluateMultiArg(page, useTimetableControl, 'selectTerm', id);
    if (status !== 'changed' && status !== 'active') throw new Error('Could not select semester ' + id);
    options = null;
    week = null;
    selectedWeekly = false;
    const landed = await waitUntil(async () => {
      const next = await readWeek();
      const current = await readOptions();
      return selectedTerm(current) === id && !current.pendingTerm && (next || !selectedWeekly)
        ? { current, next } : null;
    }, timeout);
    if (!landed) throw new Error('Timed out reading semester ' + id);
    ({ current: options, next: week } = landed);
    rememberWeeks();
  }

  async function readDate(date, direction) {
    if (week?.from === date) return week;
    const option = listedWeeks(options).find(item => item.fromIso === date);
    const status = option?.value && await evaluateMultiArg(page, useTimetableControl, 'selectWeekValue', option.value);
    const moved = status === 'active' || status === 'changed' ||
      await evaluateMultiArg(page, useTimetableControl, 'jump', date) ||
      (week && direction && await page.evaluate(useTimetableControl, direction));
    if (!moved) return null;
    const landed = await waitUntil(async () => {
      const next = await readWeek();
      return next?.from === date ? next : null;
    }, timeout);
    if (!landed) throw new Error('Timed out reading week ' + date);
    options = await readOptions() || options;
    week = landed;
    rememberWeeks();
    return landed;
  }

  async function firstWeek(from) {
    const listed = listedWeeks(options).find(item => item.fromIso >= from);
    if (week?.from >= from && (!listed || week.from <= listed.fromIso)) return week;
    if (listed) {
      const next = await readDate(listed.fromIso, week?.from < listed.fromIso ? 'next' : 'previous');
      if (!next) throw new Error('Could not read week ' + listed.fromIso);
      return next;
    }
    if (listedWeeks(options).length || !week) return null;
    for (let step = 0; step < 60 && week.from < from; step++) {
      const date = offsetCalendarDate(week.from, 7);
      const next = await readDate(date, 'next');
      if (!next) return null;
      week = next;
    }
    if (week.from < from) throw new Error('Exceeded 60-week navigation bound seeking current week');
    return week;
  }

  let activeTerm = selectedTerm(options);
  let from = mondayOfIso(vietnamDate());
  const collected = [];
  const deferred = new Map();
  const incompleteWeeks = new Set();
  const failedTerms = new Set();
  const earliest = () => [...deferred].sort((a, b) =>
    a[1].from.localeCompare(b[1].from) || Number(!a[1].classes.length) - Number(!b[1].classes.length))[0];
  let weekError = '';
  try {
    while (collected.length < count) {
      for (const [id, candidate] of deferred) {
        if (candidate.from < from) deferred.delete(id);
      }
      if (!deferred.has(activeTerm)) {
        if (activeTerm) await selectTerm(activeTerm);
        const candidate = await firstWeek(from);
        if (candidate) deferred.set(selectedTerm(options), candidate);
      }
      const primary = earliest();
      const order = terms.find(term => term.value === (primary?.[0] ?? activeTerm))?.order;
      if (!primary || primary[1].from > from || !primary[1].classes.length) {
        for (const term of terms) {
          if (order === undefined || term.order === order) continue;
          if (term.order < order && ![...(termWeeks.get(term.value) || [])]
            .some(date => date >= from && (!primary || date < primary[1].from))) continue;
          if (deferred.has(term.value)) break;
          try {
            await selectTerm(term.value);
            const candidate = await firstWeek(from);
            if (!candidate) continue;
            deferred.set(term.value, candidate);
            break;
          } catch (err) {
            weekError ||= err.message;
            failedTerms.add(term.value);
            incompleteWeeks.add(from);
            if (primary && !primary[1].classes.length) incompleteWeeks.add(primary[1].from);
            break;
          }
        }
      }
      const chosen = earliest();
      if (!chosen) break;
      const [term, next] = chosen;
      const verified = sanitizeWeeklyCalendar(next);
      if (!verified) throw new Error('Incomplete timetable for week ' + next.from);
      activeTerm = term;
      collected.push({ from: next.from, last: next.last, classes: verified.classes, term });
      if (incompleteWeeks.has(from)) break;
      from = offsetCalendarDate(next.from, 7);
    }
  } catch (err) {
    weekError = err.message;
  }
  if (!collected.length) {
    const error = new Error(weekError || 'Current timetable week unavailable');
    if (incompleteWeeks.size) error.code = 'WEEK_INCOMPLETE';
    throw error;
  }

  const checks = new Map();
  for (const item of collected) {
    const order = terms.find(term => term.value === item.term)?.order;
    for (const neighbor of neighboringTerms(terms, order)) {
      if (!observed.has(observedKey(neighbor.value, item.from)) &&
          termWeeks.get(neighbor.value)?.has(item.from) === false) continue;
      if (!checks.has(neighbor.value)) checks.set(neighbor.value, []);
      checks.get(neighbor.value).push(item);
    }
  }
  function merge(item, classes) {
    item.classes = [...new Map([...classes, ...item.classes].map(cls => [classIdentity(cls), cls])).values()];
  }
  for (const [id, items] of checks) {
    const missing = [];
    for (const item of items) {
      const classes = observed.get(observedKey(id, item.from));
      if (classes) merge(item, classes);
      else missing.push(item);
    }
    if (!missing.length) continue;
    if (failedTerms.has(id)) {
      for (const item of missing) incompleteWeeks.add(item.from);
      continue;
    }
    try {
      await selectTerm(id);
    } catch (err) {
      weekError ||= err.message;
      for (const item of missing) incompleteWeeks.add(item.from);
      continue;
    }
    for (const item of missing) {
      if (week?.from !== item.from && termWeeks.get(id)?.has(item.from) === false) continue;
      try {
        const verified = sanitizeWeeklyCalendar(await readDate(item.from));
        if (!verified) throw new Error('Could not verify semester overlap for week ' + item.from);
        merge(item, verified.classes);
      } catch (err) {
        weekError ||= err.message;
        incompleteWeeks.add(item.from);
      }
    }
  }
  return {
    weeks: collected.map(item => ({ from: item.from, last: item.last, count: item.classes.length })),
    classes: collected.flatMap(item => item.classes), incompleteWeeks, weekError
  };
}

async function scrapeExams(page, timeoutMs, previous) {
  await page.goto(`${SCHEDULE_URL}/xemlichthi.aspx`, { waitUntil: 'load', timeout: timeoutMs });
  const read = () => page.evaluate(scrapeExamSchedule).catch(() => null);
  const ready = raw => raw?.termId && !raw.tablePending && raw.availableTabs?.length;
  const initial = await waitUntil(async () => {
    const raw = await read();
    return ready(raw) && !raw.pendingTerm ? raw : null;
  }, Math.min(timeoutMs, 25000));
  if (!initial) throw new Error('Timed out reading the exam term and tabs');

  const options = await page.evaluate(scrapePortalOptions, 'exam').catch(() => null);
  const terms = regularTerms(options);
  const order = terms.find(term => term.value === initial.termId)?.order ?? regularSemesterOrder(initial.termName);
  const neighbors = neighboringTerms(terms, order);
  const candidates = [
    neighbors.find(term => term.order < order)?.value,
    initial.termId,
    neighbors.find(term => term.order > order)?.value
  ].filter(Boolean);
  const snapshot = raw => JSON.stringify([raw?.kind, raw?.availableTabs, raw?.exams, raw?.complete]);
  const now = Date.now();
  let fallback, firstError;
  for (const id of candidates) {
    try {
      const before = await read();
      const status = before?.termId === id && !before.pendingTerm
        ? 'active' : await page.evaluate(useExamTermControl, id);
      if (status !== 'active' && status !== 'changed') throw new Error('Could not select exam semester ' + id);
      const first = await waitUntil(async () => {
        const raw = await read();
        if (!ready(raw) || raw.termId !== id) return null;
        // ponytail: identical in-place exam data needs a fresh document or a portal completion signal.
        return raw.pendingTerm === id && snapshot(before) === snapshot(raw) ? null : raw;
      }, Math.min(timeoutMs, 25000));
      if (!first) throw new Error('Timed out reading exam semester ' + id);
      const result = await readExamTabs(page, read, first, previous);
      if (result.exams.some(exam => Date.parse(exam.end + '+07:00') > now)) return result;
      if (!fallback || id === initial.termId) fallback = result;
    } catch (err) {
      firstError ??= err;
    }
  }
  if (fallback) return fallback;
  throw firstError;
}

async function readExamTabs(page, read, firstRaw, previous) {
  const kinds = ['midterm', 'final', 'second-final'];
  const allExams = [];
  const readKinds = new Set();
  let examWarning = '';
  let termName = firstRaw.termName || '';

  for (const idx of new Set(firstRaw.availableTabs)) {
    const targetKind = kinds[Number(idx)];
    let clean = null;
    for (let attempt = 0; attempt < 2 && !clean?.complete; attempt++) {
      const status = await page.evaluate(useExamTabControl, idx).catch(() => false);
      let raw = null;
      if (status === 'active') {
        raw = await read();
      } else if (status === 'clicked') {
        raw = await waitUntil(async () => {
          const r = await read();
          return r?.termId === firstRaw.termId && r.kind === targetKind && !r.tablePending ? r : null;
        }, 12000);
      }
      clean = raw?.termId === firstRaw.termId && raw.kind === targetKind && !raw.tablePending
        ? sanitizeExamSchedule(raw)
        : null;
    }
    if (!clean?.complete) {
      if (targetKind === 'second-final' && readKinds.size > 0) {
        allExams.push(...previous.exams.filter(ex => ex.examKind === 'second-final' &&
          (typeof ex.key === 'string' ? ex.key.startsWith(firstRaw.termId + '|') : previous.examTerm === firstRaw.termName)));
        examWarning = 'Could not read the second-final exam tab';
        continue;
      }
      throw new Error(`Could not read the ${targetKind} exam tab`);
    }
    readKinds.add(targetKind);
    if (clean.termName) termName = clean.termName;
    allExams.push(...clean.exams);
  }

  allExams.sort((a, b) => a.start.localeCompare(b.start));
  return { examTerm: termName, exams: allExams, examWarning };
}

export async function runPortalSync({ config, secrets, openBrowser = withBrowser }) {
  const paths = storePaths(config.dataDir);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const prev = loadScheduleStore(config.dataDir);
  const startingSchedule = JSON.stringify(prev);
  const attemptIso = new Date().toISOString();

  try {
    const result = await openBrowser({
      executablePath: secrets.chromiumPath,
      headless: config.scrape.headless,
      timeoutMs: config.scrape.timeoutMs
    }, async browser => {
      const savedAuth = loadAuthState(paths.authState);
      const options = {
        viewport: { width: 1280, height: 900 },
        locale: 'vi-VN',
        timezoneId: config.tz
      };
      const context = savedAuth
        ? await browser.newContext({ ...options, storageState: savedAuth }).catch(error => {
            if (!/^browser\.newContext: (?:storageState\b|Cookie should have\b)/.test(error.message)) throw error;
            try { fs.unlinkSync(paths.authState); } catch {}
            return browser.newContext(options);
          })
        : await browser.newContext(options);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(config.scrape.timeoutMs);

        const auth = await ensureAuthenticated(context, page, {
          user: secrets.tdtuUser,
          pass: secrets.tdtuPass,
          selectors: config.scrape.loginSelectors,
          timeoutMs: config.scrape.timeoutMs,
          debugPng: paths.debugPng
        });
        const schedPage = auth.schedulePageHandle || page;

        const weekData = await scrapeWeeks(schedPage, config.scrape.weeksToCollect, config.scrape.timeoutMs);
        let examData, examError;
        if (config.scrape.collectExams) {
          try {
            examData = await scrapeExams(schedPage, config.scrape.timeoutMs, prev);
          } catch (err) {
            examError = String(err?.message || err).slice(0, 300);
          }
        }
        const authState = await context.storageState();
        if (authState) atomicWriteJson(paths.authState, authState);
        return { ...weekData, examData, examError, reusedSession: auth.reusedSession };
      } finally {
        await context.close().catch(() => {});
      }
    });

    const latest = loadScheduleStore(config.dataDir);
    const superseded = JSON.stringify(latest) !== startingSchedule;
    const error = result.weekError || result.examError || '';
    const errorCode = result.weekError ? 'WEEK_INCOMPLETE' : result.examError ? 'EXAM_FAILED' : '';
    const first = result.weeks[0].from;
    const last = result.weeks.at(-1).last;
    const covered = new Set(result.weeks.map(week => week.from));
    const short = result.weeks.length < config.scrape.weeksToCollect;
    const uncovered = from => !covered.has(from) && from >= first && (from <= last || short);
    const retained = latest.classes.filter(cls => {
      const from = mondayOfIso(cls.exactDate);
      return uncovered(from) || result.incompleteWeeks.has(from);
    });
    const classes = [...new Map([...retained, ...result.classes].map(cls => [classIdentity(cls), cls])).values()];
    const counts = new Map();
    for (const cls of classes) {
      const from = mondayOfIso(cls.exactDate);
      counts.set(from, (counts.get(from) || 0) + 1);
    }
    const retainedWeeks = latest.weeks.filter(week => !covered.has(week.from) &&
      (uncovered(week.from) || result.incompleteWeeks.has(week.from)));
    const weeks = [...result.weeks, ...retainedWeeks]
      .map(week => ({
        ...week, count: counts.get(week.from) || 0,
        state: covered.has(week.from) && !result.incompleteWeeks.has(week.from) ? 'verified' : 'cached'
      }))
      .sort((a, b) => a.from.localeCompare(b.from));
    const savedAt = new Date().toISOString();
    const next = {
      version: 1,
      classes,
      exams: result.examData?.exams ?? latest.exams,
      examTerm: result.examData?.examTerm ?? latest.examTerm,
      weeks,
      lastSavedAt: savedAt,
      lastSuccessAt: error ? latest.lastSuccessAt : savedAt,
      lastAttemptAt: attemptIso,
      syncStatus: error ? 'error' : 'ok',
      lastError: error,
      lastErrorCode: errorCode
    };
    if (!superseded) atomicWriteJson(paths.schedule, next);
    if (result.examData?.examWarning) {
      console.warn(`[sync] warning: ${result.examData.examWarning}`);
    }
    return {
      ok: !error,
      status: error ? 'error' : superseded ? 'superseded' : 'ok',
      error,
      code: errorCode,
      reusedSession: result.reusedSession,
      store: superseded ? latest : next
    };
  } catch (err) {
    const status = (err?.code === 'SURVEY_BLOCKED' || err?.code === 'CAPTCHA_BLOCKED') ? 'blocked' : 'error';
    const error = String(err?.message || err).slice(0, 300);
    const errorCode = err?.code || 'SCRAPE_ERROR';
    const latest = loadScheduleStore(config.dataDir);
    if (JSON.stringify(latest) !== startingSchedule) {
      return { ok: false, status, error, code: errorCode, store: latest };
    }
    const next = {
      ...latest,
      weeks: latest.weeks.map(week => ({ ...week, state: 'cached' })),
      lastAttemptAt: attemptIso,
      syncStatus: status,
      lastError: error,
      lastErrorCode: errorCode
    };
    // Preserve last-known-good classes & exams on scrape failure.
    atomicWriteJson(paths.schedule, next);
    return { ok: false, status, error: next.lastError, code: next.lastErrorCode, store: next };
  }
}
