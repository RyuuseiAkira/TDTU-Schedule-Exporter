// lib/collector.mjs — event-driven TDTU portal, weekly timetable, and exam tab collector.
import { PORTAL_URL, SCHEDULE_URL, SURVEY_HOST } from './config.mjs';
import { mondayOfIso, offsetCalendarDate, vietnamDate } from './dates.mjs';
import { ext, hostOf, isOnPortal, sanitizeClass, schedulePage, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import {
  detectPortalLoginError, fillAndSubmitPortalLogin, sanitizeExamSchedule, scrapeExamSchedule,
  scrapePortalOptions, scrapeWeeklyCalendar, useExamTabControl, useExamTermControl, useTimetableControl
} from './scrapers.mjs';
import {
  isExactPortalLoginUrl, markPortalLoginFailed, readPortalCredentials
} from './portal-vault.mjs';

export const AUTO_LOGIN_SILENT_TIMEOUT_MS = 10000;

export function checkAbort(signal) {
  if (signal?.aborted) {
    const err = new Error(tr('collection.cancelled'));
    err.name = 'AbortError';
    throw err;
  }
}

// Wait for either a browser tab update/removal event or a safety interval, cancellable via AbortSignal.
export function waitForTabOrDelay(ms, signal, tabIds = null) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const onUpdated = ext.tabs?.onUpdated;
    const onRemoved = ext.tabs?.onRemoved;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (onUpdated?.removeListener) onUpdated.removeListener(handleUpdate);
      if (onRemoved?.removeListener) onRemoved.removeListener(handleRemove);
    };
    const done = reason => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(reason);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error(tr('collection.cancelled'));
      err.name = 'AbortError';
      reject(err);
    };
    const handleUpdate = (tabId, changeInfo) => {
      if (tabIds && !tabIds.has(tabId)) return;
      if (changeInfo?.status === 'complete' || changeInfo?.url) done('updated');
    };
    const handleRemove = tabId => {
      if (tabIds && !tabIds.has(tabId)) return;
      done('removed');
    };

    const timer = setTimeout(() => done('timeout'), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (onUpdated?.addListener) onUpdated.addListener(handleUpdate);
    if (onRemoved?.addListener) onRemoved.addListener(handleRemove);
  });
}

async function waitForCollection(check, signal, timeout = 25000, watchedTabIds = null, errorKey = 'collection.readFailed') {
  const deadline = Date.now() + timeout;
  do {
    checkAbort(signal);
    const result = await check();
    if (result) return result;
    const remaining = Math.max(50, Math.min(350, deadline - Date.now()));
    await waitForTabOrDelay(remaining, signal, watchedTabIds);
  } while (Date.now() < deadline);
  throw new Error(tr(errorKey));
}

async function inspectTab(tabId, func, args = [], allowedPages = ['schedule', 'portal']) {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (tab?.status !== 'complete' || !allowedPages.includes(schedulePage(tab.url))) return null;
  return ext.scripting.executeScript({ target: { tabId }, func, args })
    .then(results => results[0]?.result).catch(() => null);
}

function isPortalRootUrl(url) {
  try {
    const u = new URL(url);
    return u.origin === PORTAL_URL && u.pathname === '/';
  } catch {
    return false;
  }
}

function silentError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

export async function openTargetTab({
  targetPath, targetPageKind, probeFn, probeArgs, onStatus, showSurvey, signal, createdTabIds,
  openTab = options => ext.tabs.create(options),
  requestVaultUnlock = null,
  autoLoginSilentTimeoutMs = AUTO_LOGIN_SILENT_TIMEOUT_MS,
  silent = false
}) {
  const tabs = () => ext.tabs.query({
    ...(silent ? {} : { currentWindow: true }),
    url: [PORTAL_URL + '/*', SCHEDULE_URL + '/*', 'https://' + SURVEY_HOST + '/*']
  });
  const existing = await tabs();
  const previousTabs = new Set(existing.map(tab => tab.id));

  // Session-first probe: try loading the target schedule page directly in a background tab if no login tab is open.
  // In silent mode, never reuse an existing user login tab.
  const login = silent ? null : existing.find(tab => isExactPortalLoginUrl(tab.url));
  if (!login) {
    const probeTab = await openTab({ url: SCHEDULE_URL + targetPath, active: false }).catch(() => null);
    if (probeTab) {
      createdTabIds.add(probeTab.id);
      checkAbort(signal);
      const watch = new Set([probeTab.id]);
      const probeDeadline = Date.now() + 5000;
      let hitSurvey = false;
      while (Date.now() < probeDeadline) {
        checkAbort(signal);
        const t = await ext.tabs.get(probeTab.id).catch(() => null);
        if (!t) break;
        if (hostOf(t.url) === SURVEY_HOST) {
          hitSurvey = true;
          break;
        }
        if (t.status === 'complete') {
          if (schedulePage(t.url) === targetPageKind) {
            const res = await inspectTab(t.id, probeFn, probeArgs, [targetPageKind]);
            if (res && (res.view === 'general' || res.from || res.termId)) return t;
            await waitForTabOrDelay(250, signal, watch);
            continue;
          }
          break;
        }
        await waitForTabOrDelay(250, signal, watch);
      }
      await ext.tabs.remove(probeTab.id).then(() => createdTabIds.delete(probeTab.id)).catch(() => {});
      if (silent && hitSurvey) {
        throw silentError('SILENT_INTERACTION_REQUIRED', 'Survey requires manual interaction');
      }
    }
  }

  let creds = null;
  let autoLoginPaused = false;
  let autoLoginKeyMissing = false;
  try {
    if (SETTINGS.autoPortalLogin) {
      let credResult = await readPortalCredentials();
      if (!credResult.ok && credResult.reason === 'locked' && !silent && typeof requestVaultUnlock === 'function') {
        const unlocked = await requestVaultUnlock(signal);
        checkAbort(signal);
        if (unlocked) credResult = await readPortalCredentials();
      }
      if (credResult.ok) {
        creds = { studentId: credResult.studentId, password: credResult.password };
      } else if (silent && credResult.reason === 'locked') {
        throw silentError('SILENT_VAULT_LOCKED', 'Portal vault is locked');
      } else if (credResult.reason === 'failed') {
        autoLoginPaused = true;
      } else if (credResult.reason === 'key_missing') {
        autoLoginKeyMissing = true;
        onStatus('error', tr('collection.autoLoginFailed'));
      }
    }

    if (silent && !creds) {
      throw silentError('SILENT_AUTH_REQUIRED', 'Portal sign-in required');
    }

    const openedInBackground = silent || Boolean(creds);
    if (!autoLoginKeyMissing) {
      onStatus(
        'loading',
        creds
          ? tr('collection.autoSigningIn')
          : autoLoginPaused
            ? tr('collection.autoLoginPaused')
            : tr('collection.signInPrompt')
      );
    }
    const portal = login
      ? (openedInBackground ? login : await ext.tabs.update(login.id, { active: true }))
      : await openTab({ url: PORTAL_URL, active: !openedInBackground });
    if (!login) createdTabIds.add(portal.id);
    checkAbort(signal);

    let clicked = false;
    let expanded = false;
    let portalLoadDeadline = Date.now() + 30000;
    let navigationStarted = 0;
    let fallback = null;
    let waitingForSurvey = false;
    let autoLoginState = 'idle';
    let autoLoginSubmittedAt = 0;

    for (;;) {
      checkAbort(signal);
      const current = await ext.tabs.get(portal.id).catch(() => null);
      const candidates = (await tabs()).filter(tab =>
        tab.id === portal.id || tab.id === fallback?.id ||
        tab.openerTabId === portal.id || (fallback && tab.openerTabId === fallback.id) ||
        (clicked && schedulePage(tab.url) === targetPageKind && !previousTabs.has(tab.id))
      );
      for (const candidate of candidates) {
        if (!previousTabs.has(candidate.id) && createdTabIds.has(candidate.openerTabId)) {
          createdTabIds.add(candidate.id);
        }
        if (schedulePage(candidate.url) !== targetPageKind) continue;
        const result = await inspectTab(candidate.id, probeFn, probeArgs, [targetPageKind]);
        if (result && (result.view === 'general' || result.from || result.termId)) {
          if (!previousTabs.has(candidate.id)) createdTabIds.add(candidate.id);
          if (autoLoginState === 'submitted' || autoLoginPaused) {
            autoLoginState = 'handoff';
            autoLoginPaused = false;
            await markPortalLoginFailed(false).catch(() => {});
          }
          return candidate;
        }
      }
      const survey = candidates.find(tab => hostOf(tab.url) === SURVEY_HOST);
      if (survey) {
        portalLoadDeadline = 0;
        if (silent) {
          throw silentError('SILENT_INTERACTION_REQUIRED', 'Survey requires manual interaction');
        }
        if (!waitingForSurvey) {
          waitingForSurvey = true;
          navigationStarted = 0;
          clicked = expanded = false;
          if (openedInBackground) {
            await ext.tabs.update(survey.id, { active: true }).catch(() => {});
          }
        }
        showSurvey(survey.id);
        if (!fallback) {
          fallback = await openTab({ url: SCHEDULE_URL + targetPath, active: false });
          createdTabIds.add(fallback.id);
          checkAbort(signal);
        }
      } else if (waitingForSurvey) {
        waitingForSurvey = false;
        showSurvey(null);
        navigationStarted = Date.now();
        onStatus('loading', tr('collection.openingTimetable'));
      }
      if (!current && !survey && !candidates.length) {
        throw new Error(tr('collection.portalClosed'));
      }
      const portalPage = candidates.find(tab => isOnPortal(tab.url) && tab.status === 'complete' &&
        !(navigationStarted && tab.id === fallback?.id));
      if (portalPage && portalPage.id !== survey?.openerTabId) {
        const signIn = await inspectTab(portalPage.id, useTimetableControl, ['signIn']);
        if (signIn === false) {
          portalLoadDeadline = 0;
          creds = null;
          if (autoLoginState === 'submitted' || autoLoginPaused) {
            autoLoginState = 'handoff';
            autoLoginPaused = false;
            await markPortalLoginFailed(false).catch(() => {});
          }
          navigationStarted ||= Date.now();
          if (targetPageKind === 'exam' && !fallback) {
            fallback = await openTab({ url: SCHEDULE_URL + targetPath, active: false });
            createdTabIds.add(fallback.id);
            checkAbort(signal);
            onStatus('loading', tr('exam.reading'));
          } else {
            if (!clicked) clicked = await inspectTab(portalPage.id, useTimetableControl, ['portal']);
            if (!clicked && !expanded) expanded = await inspectTab(portalPage.id, useTimetableControl, ['training']);
            if (!survey && (clicked || expanded)) onStatus('loading', tr('collection.openingTimetable'));
          }
        } else if (signIn) {
          if (!isPortalRootUrl(portalPage.url)) portalLoadDeadline = 0;
          navigationStarted = 0;
          clicked = expanded = false;
          if (isExactPortalLoginUrl(portalPage.url)) {
            if (autoLoginState === 'idle' && creds) {
              checkAbort(signal);
              onStatus('loading', tr('collection.autoSigningIn'));
              const { studentId, password } = creds;
              creds = null;
              const res = await ext.scripting.executeScript({
                target: { tabId: portalPage.id, allFrames: false },
                func: fillAndSubmitPortalLogin,
                args: [studentId, password]
              }).then(results => results?.[0]?.result).catch(() => null);
              checkAbort(signal);
              if (res?.status === 'submitted') {
                autoLoginState = 'submitted';
                autoLoginSubmittedAt = Date.now();
              } else if (res?.status === 'captcha_or_mfa') {
                if (silent) {
                  throw silentError('SILENT_INTERACTION_REQUIRED', 'CAPTCHA or MFA required');
                }
                autoLoginState = 'handoff';
                await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
                onStatus('loading', tr('collection.autoLoginCaptcha'));
              } else {
                if (silent) {
                  throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in form unavailable');
                }
                autoLoginState = 'handoff';
                await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
                onStatus('error', tr('collection.autoLoginFailed'));
              }
            } else if (autoLoginState === 'submitted') {
              const hasErr = await inspectTab(portalPage.id, detectPortalLoginError, [], ['portal']);
              checkAbort(signal);
              if (hasErr === true || Date.now() - autoLoginSubmittedAt > autoLoginSilentTimeoutMs) {
                await markPortalLoginFailed(true).catch(() => {});
                if (silent) {
                  throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in failed');
                }
                autoLoginState = 'handoff';
                await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
                onStatus('error', tr('collection.autoLoginFailed'));
              }
            }
          } else if (autoLoginState === 'submitted') {
            if (!isPortalRootUrl(portalPage.url)) {
              if (silent) {
                throw silentError('SILENT_INTERACTION_REQUIRED', 'Post-login challenge requires manual interaction');
              }
              autoLoginState = 'handoff';
              await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
              onStatus('loading', tr('collection.signInPrompt'));
            } else if (Date.now() - autoLoginSubmittedAt > autoLoginSilentTimeoutMs) {
              await markPortalLoginFailed(true).catch(() => {});
              if (silent) {
                throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in stalled on portal root');
              }
              autoLoginState = 'handoff';
              await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
              onStatus('error', tr('collection.autoLoginFailed'));
            }
          } else if (autoLoginState === 'idle' && creds && !isPortalRootUrl(portalPage.url)) {
            checkAbort(signal);
            creds = null;
            if (silent) {
              throw silentError('SILENT_INTERACTION_REQUIRED', 'Unexpected portal page during silent login');
            }
            autoLoginState = 'handoff';
            await ext.tabs.update(portalPage.id, { active: true }).catch(() => {});
            onStatus('loading', tr('collection.signInPrompt'));
          }
        }
      }
      if (portalLoadDeadline && Date.now() >= portalLoadDeadline) {
        throw new Error(tr('collection.portalLoadFailed'));
      }
      if (targetPageKind === 'schedule' && !survey && !fallback && navigationStarted &&
          Date.now() - navigationStarted >= 5000) {
        fallback = await openTab({ url: SCHEDULE_URL + targetPath, active: false });
        createdTabIds.add(fallback.id);
        checkAbort(signal);
        onStatus('loading', tr('collection.openingTimetable'));
      }
      if (!survey && navigationStarted && Date.now() - navigationStarted > 30000) {
        throw new Error(tr('collection.readFailed'));
      }
      const watchIds = new Set([portal.id, ...(fallback ? [fallback.id] : [])]);
      await waitForTabOrDelay(500, signal, watchIds);
    }
  } finally {
    creds = null;
  }
}

export async function collectWeeks({
  count, startIso = null, termId = null, onProgress, onStatus, showSurvey, signal, createdTabIds,
  requestVaultUnlock = null, onPortalOptions = null, silent = false, openTab
}) {
  const tab = await openTargetTab({
    targetPath: '/tkb2.aspx',
    targetPageKind: 'schedule',
    probeFn: scrapeWeeklyCalendar,
    probeArgs: [true],
    onStatus,
    showSurvey,
    signal,
    createdTabIds,
    openTab,
    requestVaultUnlock,
    silent
  });
  showSurvey(null);
  const watch = new Set([tab.id]);
  const read = () => inspectTab(tab.id, scrapeWeeklyCalendar, [true], ['schedule']);
  const readOptions = () => inspectTab(tab.id, scrapePortalOptions, ['schedule'], ['schedule']);
  let selectedWeekly = false;
  let week = await waitForCollection(async () => {
    const result = await read();
    if (result?.view === 'general' && !selectedWeekly) {
      selectedWeekly = await inspectTab(tab.id, useTimetableControl, ['weekly'], ['schedule']);
    }
    return result?.from ? result : null;
  }, signal, 25000, watch);

  let termChanged = false;
  if (termId) {
    const prevOpts = await readOptions();
    const prevFrom = week.from;
    const prevWeeksSig = (prevOpts?.weeks || []).map(w => w.fromIso || w.value).join('|');
    const termStatus = await inspectTab(tab.id, useTimetableControl, ['selectTerm', String(termId)], ['schedule']);
    if (termStatus === 'changed') {
      termChanged = true;
      let selectedWeeklyAfterTerm = false;
      await waitForTabOrDelay(200, signal, watch);
      week = await waitForCollection(async () => {
        const opts = await readOptions();
        const curTerm = opts?.terms?.find(t => t.selected)?.value;
        if (opts?.terms?.length && curTerm !== String(termId)) return null;
        const result = await read();
        if (result?.view === 'general') {
          if (!selectedWeeklyAfterTerm) {
            selectedWeeklyAfterTerm = Boolean(await inspectTab(tab.id, useTimetableControl, ['weekly'], ['schedule']));
          }
          return null;
        }
        const nextWeeksSig = (opts?.weeks || []).map(w => w.fromIso || w.value).join('|');
        const domStillPrePostback = opts?.pendingTerm === String(termId) &&
          result?.from === prevFrom &&
          nextWeeksSig === prevWeeksSig;
        if (domStillPrePostback) return null;
        return result?.from ? result : null;
      }, signal, 25000, watch);
    }
  }

  const portalOpts = await readOptions();
  if (termId && portalOpts?.terms?.find(t => t.selected)?.value !== String(termId)) {
    throw new Error(tr('collection.readFailed'));
  }
  if (portalOpts && typeof onPortalOptions === 'function') {
    onPortalOptions(portalOpts);
  }

  async function move(days) {
    const expected = offsetCalendarDate(week.from, days);
    if (!await inspectTab(tab.id, useTimetableControl, [days > 0 ? 'next' : 'previous'], ['schedule'])) {
      throw new Error(tr('collection.readFailed'));
    }
    return waitForCollection(async () => {
      const next = await read();
      return next?.from === expected ? next : null;
    }, signal, 25000, watch);
  }

  const monday = startIso
    ? mondayOfIso(startIso)
    : (termChanged ? week.from : mondayOfIso(vietnamDate()));
  if (week.from !== monday) {
    const jumped = await inspectTab(tab.id, useTimetableControl, ['jump', monday], ['schedule']);
    if (jumped) {
      const landed = await waitForCollection(async () => {
        const next = await read();
        return next?.from === monday ? next : null;
      }, signal, 8000, watch).catch(err => {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        return null;
      });
      if (landed) week = landed;
    }
  }
  for (let step = 0; week.from !== monday; step++) {
    checkAbort(signal);
    if (step === 60) throw new Error(tr('collection.readFailed'));
    week = await move(week.from < monday ? 7 : -7);
  }

  const weeks = [];
  for (let index = 0; index < count; index++) {
    checkAbort(signal);
    onProgress(index + 1);
    const classes = week.classes.map(sanitizeClass);
    if (week.last !== offsetCalendarDate(week.from, 6) || classes.length > 300 ||
        classes.some(cls => !cls || !cls.exactDate || cls.exactDate < week.from || cls.exactDate > week.last)) {
      throw new Error(tr('collection.readFailed'));
    }
    weeks.push({ range: { from: week.from, to: offsetCalendarDate(week.from, 7) }, classes });
    if (index + 1 < count) week = await move(7);
  }
  return weeks;
}

function examSnapshotSig(raw) {
  const list = Array.isArray(raw?.exams) ? raw.exams : [];
  return [
    raw?.kind || '',
    (raw?.availableTabs || []).join(','),
    list.map(e => `${e?.code || ''}|${e?.group || ''}|${e?.start || ''}|${e?.room || ''}|${e?.duration || ''}`).join(';')
  ].join('#');
}

export async function collectAllExamTabs({
  termId = null, onProgress, onStatus, showSurvey, signal, createdTabIds,
  requestVaultUnlock = null, onPortalOptions = null, openTab
}) {
  const tab = await openTargetTab({
    targetPath: '/xemlichthi.aspx',
    targetPageKind: 'exam',
    probeFn: scrapeExamSchedule,
    probeArgs: [],
    onStatus,
    showSurvey,
    signal,
    createdTabIds,
    openTab,
    requestVaultUnlock
  });
  showSurvey(null);
  const watch = new Set([tab.id]);
  const read = () => inspectTab(tab.id, scrapeExamSchedule, [], ['exam']);
  let firstRaw = await waitForCollection(async () => {
    const r = await read();
    return r?.termId ? r : null;
  }, signal, 25000, watch, 'collection.examReadFailed');

  if (termId && String(firstRaw.termId) !== String(termId)) {
    const prevSig = examSnapshotSig(firstRaw);
    const termStatus = await inspectTab(tab.id, useExamTermControl, [String(termId)], ['exam']);
    if (termStatus === 'changed') {
      await waitForTabOrDelay(200, signal, watch);
      firstRaw = await waitForCollection(async () => {
        const r = await read();
        if (!r || String(r.termId) !== String(termId)) return null;
        const domStillPrePostback = r.pendingTerm === String(termId) && examSnapshotSig(r) === prevSig;
        if (domStillPrePostback) return null;
        return r;
      }, signal, 25000, watch, 'collection.examReadFailed');
    }
    if (String(firstRaw.termId) !== String(termId)) throw new Error(tr('collection.examReadFailed'));
  }

  const portalOpts = await inspectTab(tab.id, scrapePortalOptions, ['exam'], ['exam']);
  if (portalOpts && typeof onPortalOptions === 'function') {
    onPortalOptions(portalOpts);
  }

  const tabIndices = firstRaw.availableTabs?.length ? firstRaw.availableTabs : ['0', '1', '2'];
  const kinds = ['midterm', 'final', 'second-final'];
  const collected = [];

  for (let i = 0; i < tabIndices.length; i++) {
    checkAbort(signal);
    const idx = tabIndices[i];
    const targetKind = kinds[Number(idx)];
    onProgress(i + 1, tabIndices.length);
    const status = await inspectTab(tab.id, useExamTabControl, [idx], ['exam']);
    let raw = null;
    if (status === 'active') {
      raw = await read();
    } else if (status === 'clicked') {
      raw = await waitForCollection(async () => {
        const r = await read();
        return r?.termId === firstRaw.termId && r.kind === targetKind && !r.tablePending ? r : null;
      }, signal, 12000, watch, 'collection.examReadFailed');
    }
    const clean = raw?.termId === firstRaw.termId && raw.kind === targetKind ? sanitizeExamSchedule(raw) : null;
    if (!clean) throw new Error(tr('collection.examReadFailed'));
    collected.push(clean);
  }
  return collected;
}
