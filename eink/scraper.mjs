// eink/scraper.mjs — headless TDTU auto-login + multi-week & exam collector reusing lib/scrapers.mjs with cookie reuse & safe fallback.
import fs from 'node:fs';
import path from 'node:path';
import { PORTAL_URL, SCHEDULE_URL, SURVEY_HOST } from '../lib/config.mjs';
import {
  detectPortalLoginError, fillAndSubmitPortalLogin,
  sanitizeExamSchedule, sanitizeWeeklyCalendar, scrapeExamSchedule, scrapeWeeklyCalendar,
  useExamTabControl, useTimetableControl
} from '../lib/scrapers.mjs';
import { cleanStr, hostOf, offsetCalendarDate, sanitizeClass, schedulePage, vietnamDate } from '../lib/shared.mjs';
import { withBrowser } from './browser.mjs';
import { atomicWriteJson, readJsonSafe } from './config.mjs';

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

export function loadScheduleStore(dataDir) {
  const existing = readJsonSafe(storePaths(dataDir).schedule, null);
  if (existing && Array.isArray(existing.classes) && Array.isArray(existing.exams)) {
    return { ...existing, exams: existing.exams.map(normalizeExamRoom) };
  }
  return {
    version: 1,
    classes: [],
    exams: [],
    examTerm: '',
    weeks: [],
    lastSuccessAt: '',
    lastAttemptAt: '',
    syncStatus: 'idle',
    lastError: ''
  };
}

export function saveIngestedSchedule(dataDir, payload) {
  const badImport = message => Object.assign(new Error(message), { status: 400 });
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
  const validTime = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value)) return false;
    const ms = Date.parse(value + 'Z');
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
  };
  if (payload.exams?.some(exam => typeof exam?.name !== 'string' || !exam.name.trim() ||
      !validTime(exam.start) || (exam.end != null && (!validTime(exam.end) || exam.end <= exam.start)))) {
    throw badImport('Each exam needs a name and valid local times');
  }
  if (payload.exams?.some(exam => exam.room != null && typeof exam.room !== 'string' && !Number.isFinite(exam.room))) {
    throw badImport('Exam rooms must be text or a room number');
  }
  const nowIso = new Date().toISOString();
  const next = {
    ...prev,
    classes,
    exams: payload.exams?.map(normalizeExamRoom) ?? prev.exams,
    weeks: payload.classes ? [] : prev.weeks,
    examTerm: typeof payload.examTerm === 'string' ? payload.examTerm.slice(0, 80) : prev.examTerm,
    lastSuccessAt: nowIso,
    lastAttemptAt: nowIso,
    syncStatus: 'ok',
    lastError: ''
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

  async function move(days) {
    const expected = offsetCalendarDate(week.from, days);
    const ok = await page.evaluate(useTimetableControl, days > 0 ? 'next' : 'previous').catch(() => false);
    if (!ok) throw new Error(`Failed clicking ${days > 0 ? 'next' : 'previous'} week button`);
    const landed = await waitUntil(async () => {
      const next = await page.evaluate(scrapeWeeklyCalendar, true).catch(() => null);
      return next?.from === expected ? next : null;
    }, Math.min(timeoutMs, 25000));
    if (!landed) throw new Error(`Timed out waiting for week ${expected}`);
    return landed;
  }

  const today = vietnamDate();
  const monday = offsetCalendarDate(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7));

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
    week = await move(week.from < monday ? 7 : -7);
  }

  const weeks = [];
  const allClasses = [];
  for (let i = 0; i < count; i++) {
    const verified = sanitizeWeeklyCalendar(week);
    if (!verified) throw new Error(`Incomplete timetable for week ${week.from}`);
    weeks.push({ from: week.from, last: week.last, count: verified.classes.length });
    allClasses.push(...verified.classes);
    if (i + 1 < count) week = await move(7);
  }
  return { weeks, classes: allClasses };
}

async function scrapeExams(page, timeoutMs) {
  await page.goto(`${SCHEDULE_URL}/xemlichthi.aspx`, { waitUntil: 'load', timeout: timeoutMs });
  const firstRaw = await waitUntil(async () => {
    const r = await page.evaluate(scrapeExamSchedule).catch(() => null);
    return r?.termId && !r.pendingTerm && r.availableTabs?.length ? r : null;
  }, Math.min(timeoutMs, 25000));
  if (!firstRaw) throw new Error('Timed out reading the exam term and tabs');

  const kinds = ['midterm', 'final', 'second-final'];
  const allExams = [];
  let termName = firstRaw.termName || '';

  for (const idx of new Set(firstRaw.availableTabs)) {
    const targetKind = kinds[Number(idx)];
    const status = await page.evaluate(useExamTabControl, idx).catch(() => false);
    let raw = null;
    if (status === 'active') {
      raw = await page.evaluate(scrapeExamSchedule).catch(() => null);
    } else if (status === 'clicked') {
      raw = await waitUntil(async () => {
        const r = await page.evaluate(scrapeExamSchedule).catch(() => null);
        return r?.termId === firstRaw.termId && r.kind === targetKind && !r.pendingTerm ? r : null;
      }, 12000);
    }
    const clean = raw?.termId === firstRaw.termId && raw.kind === targetKind && !raw.pendingTerm
      ? sanitizeExamSchedule(raw)
      : null;
    if (!clean?.complete) {
      throw new Error(`Could not read the ${targetKind} exam tab`);
    }
    if (clean.termName) termName = clean.termName;
    allExams.push(...clean.exams);
  }

  allExams.sort((a, b) => a.start.localeCompare(b.start));
  return { examTerm: termName, exams: allExams };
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
      const hasState = fs.existsSync(paths.authState);
      const context = await browser.newContext({
        ...(hasState ? { storageState: paths.authState } : {}),
        viewport: { width: 1280, height: 900 },
        locale: 'vi-VN',
        timezoneId: config.tz
      });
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
            examData = await scrapeExams(schedPage, config.scrape.timeoutMs);
          } catch (err) {
            examError = String(err?.message || err).slice(0, 300);
          }
        }
        await context.storageState({ path: paths.authState });
        chmodPrivate(paths.authState);
        return { ...weekData, examData, examError, reusedSession: auth.reusedSession };
      } finally {
        await context.close().catch(() => {});
      }
    });

    const latest = loadScheduleStore(config.dataDir);
    const superseded = JSON.stringify(latest) !== startingSchedule;
    const next = {
      version: 1,
      classes: result.classes,
      exams: result.examData?.exams ?? latest.exams,
      examTerm: result.examData?.examTerm ?? latest.examTerm,
      weeks: result.weeks,
      lastSuccessAt: result.examError ? latest.lastSuccessAt : new Date().toISOString(),
      lastAttemptAt: attemptIso,
      syncStatus: result.examError ? 'error' : 'ok',
      lastError: result.examError || ''
    };
    if (!superseded) atomicWriteJson(paths.schedule, next);
    return {
      ok: !result.examError,
      status: result.examError ? 'error' : superseded ? 'superseded' : 'ok',
      error: result.examError || '',
      reusedSession: result.reusedSession,
      store: superseded ? latest : next
    };
  } catch (err) {
    const status = (err?.code === 'SURVEY_BLOCKED' || err?.code === 'CAPTCHA_BLOCKED') ? 'blocked' : 'error';
    const error = String(err?.message || err).slice(0, 300);
    const latest = loadScheduleStore(config.dataDir);
    if (JSON.stringify(latest) !== startingSchedule) {
      return { ok: false, status, error, store: latest };
    }
    const next = {
      ...latest,
      lastAttemptAt: attemptIso,
      syncStatus: status,
      lastError: error
    };
    // Preserve last-known-good classes & exams on scrape failure.
    atomicWriteJson(paths.schedule, next);
    return { ok: false, status, error: next.lastError, store: next };
  }
}
