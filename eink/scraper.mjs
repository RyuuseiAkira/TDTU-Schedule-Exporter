// eink/scraper.mjs — headless TDTU auto-login + multi-week & exam collector reusing lib/scrapers.mjs with cookie reuse & safe fallback.
import fs from 'node:fs';
import path from 'node:path';
import { PORTAL_URL, SCHEDULE_URL, SURVEY_HOST } from '../lib/config.mjs';
import {
  detectPortalLoginError, fillAndSubmitPortalLogin,
  sanitizeExamSchedule, sanitizeWeeklyCalendar, scrapeExamSchedule, scrapeWeeklyCalendar,
  scrapePortalOptions, useExamTabControl, useTimetableControl
} from '../lib/scrapers.mjs';
import { cleanStr, hostOf, offsetCalendarDate, sanitizeClass, schedulePage, vietnamDate } from '../lib/shared.mjs';
import { isValidIsoDate, mondayOfIso, semesterPeriod } from '../lib/dates.mjs';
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
  const classes = payload.classes?.map(sanitizeClass) ?? prev.classes;
  if (payload.classes && classes.some(entry => !entry?.exactDate)) {
    throw badImport('Each class needs a name, valid periods and an exact date');
  }
  if (payload.exams) validateExams(payload.exams);
  const nowIso = new Date().toISOString();
  const next = {
    ...prev,
    classes,
    exams: payload.exams?.map(normalizeExamRoom) ?? prev.exams,
    weeks: payload.classes ? [] : prev.weeks,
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
    if (probed && (probed.view === 'general' || probed.from)) {
      return { reusedSession: true };
    }
  }

  // 2. Fresh login via Student Portal.
  if (!user || !pass) {
    throw Object.assign(new Error('Missing TDTU_USER or TDTU_PASS credentials'), { code: 'NO_CREDENTIALS' });
  }

  await page.goto(PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

  if (hostOf(page.url()) === SURVEY_HOST) {
    throw Object.assign(new Error('Portal redirected to teaching-quality survey gate'), { code: 'SURVEY_BLOCKED' });
  }

  const signInState = await waitUntil(async () => {
    const needsSignIn = await page.evaluate(useTimetableControl, 'signIn').catch(() => null);
    if (needsSignIn === true) return 'login';
    if (needsSignIn === false) return 'ready';
    return null;
  }, timeoutMs);
  if (!signInState) {
    throw Object.assign(new Error('TDTU Student Portal did not finish loading'), { code: 'NAV_FAILED' });
  }
  if (signInState === 'login') {
    if (new URL(page.url()).origin !== PORTAL_URL) {
      throw Object.assign(new Error('TDTU login page origin mismatch'), { code: 'ORIGIN_MISMATCH' });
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

async function scrapeWeeks(page, count, timeoutMs) {
  let selectedWeekly = false;
  let week = await waitUntil(async () => {
    const res = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
    if (res?.view === 'general' && !selectedWeekly) {
      selectedWeekly = await page.evaluate(useTimetableControl, 'weekly').catch(() => false);
    }
    return res?.from ? res : null;
  }, Math.min(timeoutMs, 25000));

  if (!week) throw new Error('Timed out reading initial timetable week');

  async function nextTerm(expected, terms) {
    const order = term => {
      const period = semesterPeriod(term?.label);
      return period?.part ? period.year * 3 + period.part : 0;
    };
    const current = order(terms.find(t => t.selected));
    const next = current && terms.filter(t => !/dự thính/i.test(t.label) && order(t) > current)
      .sort((a, b) => order(a) - order(b))[0];
    if (!next) return null;
    const changed = await evaluateMultiArg(page, useTimetableControl, 'selectTerm', next.value);
    if (!changed) throw new Error('Could not select next semester');
    const options = await waitUntil(async () => {
      const opts = await page.evaluate(scrapePortalOptions).catch(() => null);
      return opts?.terms.some(t => t.selected && t.value === next.value) &&
        opts.weeks.some(w => w.fromIso >= expected) ? opts : null;
    }, Math.min(timeoutMs, 25000));
    if (!options) throw new Error('Could not read next semester weeks');
    const first = options.weeks.map(w => w.fromIso).filter(from => from >= expected).sort()[0];
    await evaluateMultiArg(page, useTimetableControl, 'jump', first);
    return waitForWeek(first);
  }

  async function waitForWeek(expected) {
    const landed = await waitUntil(async () => {
      const next = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
      return next?.from === expected ? next : null;
    }, Math.min(timeoutMs, 25000));
    if (!landed) throw new Error('Timed out waiting for week ' + expected);
    return landed;
  }

  async function move(days) {
    const expected = offsetCalendarDate(week.from, days);
    const opts = days > 0 ? await page.evaluate(scrapePortalOptions).catch(() => null) : null;
    const atEnd = opts?.weeks.some(w => w.fromIso === week.from) &&
      opts.weeks.every(w => w.fromIso && w.fromIso <= week.from);
    if (atEnd) return nextTerm(expected, opts.terms);
    const ok = await page.evaluate(useTimetableControl, days > 0 ? 'next' : 'previous');
    if (!ok && days > 0 && !opts?.weeks.some(w => w.fromIso > week.from)) {
      return nextTerm(expected, opts?.terms || []);
    }
    if (!ok) throw new Error(`Failed clicking ${days > 0 ? 'next' : 'previous'} week button`);
    return waitForWeek(expected);
  }

  const today = vietnamDate();
  const monday = mondayOfIso(today);

  if (week.from !== monday) {
    const jumped = await evaluateMultiArg(page, useTimetableControl, 'jump', monday).catch(() => false);
    if (jumped) {
      const landed = await waitUntil(async () => {
        const next = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
        return next?.from === monday ? next : null;
      }, 8000);
      if (landed) week = landed;
    }
  }

  for (let step = 0; week.from !== monday; step++) {
    if (step >= 60) throw new Error('Exceeded 60-week navigation bound seeking current week');
    const forward = week.from < monday;
    if (!forward) {
      const opts = await page.evaluate(scrapePortalOptions).catch(() => null);
      const atStart = opts?.weeks.some(w => w.fromIso === week.from) &&
        opts.weeks.every(w => !w.fromIso || w.fromIso >= week.from);
      if (atStart) break;
    }
    week = await move(forward ? 7 : -7);
    if (!week) throw new Error('Current timetable week unavailable');
    if (forward && week.from > monday) break;
  }

  const weeks = [];
  const allClasses = [];
  for (let i = 0; i < count; i++) {
    const verified = sanitizeWeeklyCalendar(week);
    if (!verified) throw new Error(`Incomplete timetable for week ${week.from}`);
    weeks.push({ from: week.from, last: week.last, count: verified.classes.length });
    allClasses.push(...verified.classes);
    if (i + 1 < count) {
      try {
        week = await move(7);
      } catch (err) {
        return { weeks, classes: allClasses, weekError: err.message };
      }
      if (!week) break;
    }
  }
  return { weeks, classes: allClasses };
}

async function scrapeExams(page, timeoutMs, prevExams = []) {
  await page.goto(`${SCHEDULE_URL}/xemlichthi.aspx`, { waitUntil: 'load', timeout: timeoutMs });
  const firstRaw = await waitUntil(async () => {
    const r = await page.evaluate(scrapeExamSchedule).catch(() => null);
    return r?.termId && !r.pendingTerm && !r.tablePending && r.availableTabs?.length ? r : null;
  }, Math.min(timeoutMs, 25000));
  if (!firstRaw) throw new Error('Timed out reading the exam term and tabs');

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
        raw = await page.evaluate(scrapeExamSchedule).catch(() => null);
      } else if (status === 'clicked') {
        raw = await waitUntil(async () => {
          const r = await page.evaluate(scrapeExamSchedule).catch(() => null);
          return r?.termId === firstRaw.termId && r.kind === targetKind && !r.pendingTerm && !r.tablePending ? r : null;
        }, 12000);
      }
      clean = raw?.termId === firstRaw.termId && raw.kind === targetKind && !raw.pendingTerm
        ? sanitizeExamSchedule(raw)
        : null;
    }
    if (!clean?.complete) {
      if (targetKind === 'second-final' && readKinds.size > 0) {
        allExams.push(...prevExams.filter(ex => ex?.examKind === 'second-final'));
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
            examData = await scrapeExams(schedPage, config.scrape.timeoutMs, prev.exams);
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
    if (result.weeks.length < config.scrape.weeksToCollect) {
      const last = result.weeks.at(-1).last;
      result.classes.push(...latest.classes.filter(cls => cls.exactDate > last));
      result.weeks.push(...(latest.weeks || []).filter(week => week.from > last));
    }
    const savedAt = new Date().toISOString();
    const next = {
      version: 1,
      classes: result.classes,
      exams: result.examData?.exams ?? latest.exams,
      examTerm: result.examData?.examTerm ?? latest.examTerm,
      weeks: result.weeks,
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
