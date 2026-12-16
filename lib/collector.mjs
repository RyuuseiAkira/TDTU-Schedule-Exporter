// lib/collector.mjs — event-driven TDTU portal, weekly timetable, and exam tab collector.
import { PORTAL_URL, SCHEDULE_URL, SURVEY_HOST } from './config.mjs';
import { isValidIsoDate, mondayOfIso, offsetCalendarDate, regularSemesterOrder, semesterPeriod, vietnamDate } from './dates.mjs';
import { ext, hostOf, isOnPortal, sanitizeClass, schedulePage, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import {
  detectPortalLoginError, fillAndSubmitPortalLogin, sanitizeExamSchedule, scrapeExamSchedule,
  scrapePortalOptions, scrapeWeeklyCalendar, useExamTabControl, useExamTermControl, useTimetableControl
} from './scrapers.mjs';
import {
  isExactPortalLoginUrl, markPortalLoginFailed, readPortalCredentials, reservePortalLogin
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
    const reason = await waitForTabOrDelay(remaining, signal, watchedTabIds);
    if (reason === 'removed' && watchedTabIds?.size === 1) {
      throw silentError('PORTAL_CLOSED', tr('collection.portalClosed'));
    }
  } while (Date.now() < deadline);
  throw new Error(tr(errorKey));
}

async function inspectTab(tabId, func, args = [], allowedPages = ['schedule', 'portal'], world = 'ISOLATED') {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (tab?.status !== 'complete' || !allowedPages.includes(schedulePage(tab.url))) return null;
  return ext.scripting.executeScript({ target: { tabId }, func, args, world })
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

function isCollectionStopError(error, signal) {
  return error?.name === 'AbortError' || error?.code === 'PORTAL_CLOSED' || Boolean(signal?.aborted);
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
  async function targetReady(tab) {
    if (schedulePage(tab.url) !== targetPageKind) return false;
    const result = await inspectTab(tab.id, probeFn, probeArgs, [targetPageKind]);
    if (result && (result.view === 'general' || result.from || result.termId)) return true;
    if (targetPageKind !== 'schedule') return false;
    const options = await inspectTab(tab.id, scrapePortalOptions, ['schedule'], ['schedule']);
    return options?.terms?.some(term => term.selected && term.value);
  }

  // Session-first probe: try loading the target schedule page directly in a background tab if no login tab is open.
  // In silent mode, never reuse an existing user login tab.
  let portal = silent ? null : existing.find(tab => isExactPortalLoginUrl(tab.url));
  if (!portal) {
    const probeTab = await openTab({ url: SCHEDULE_URL + targetPath, active: false }).catch(error => {
      if (error?.code === 'COLLECTION_WORKER_UNAVAILABLE') throw error;
      return null;
    });
    if (probeTab) {
      createdTabIds.add(probeTab.id);
      checkAbort(signal);
      const watch = new Set([probeTab.id]);
      const probeStart = Date.now();
      let probeDeadline = probeStart + 5000;
      let probeExtended = false;
      while (Date.now() < probeDeadline) {
        checkAbort(signal);
        const t = await ext.tabs.get(probeTab.id).catch(() => null);
        if (!t) break;
        if (hostOf(t.url) === SURVEY_HOST) {
          if (silent) throw silentError('SILENT_INTERACTION_REQUIRED', 'Survey requires manual interaction');
          portal = t;
          break;
        }
        if (isOnPortal(t.url)) {
          portal = t;
          break;
        }
        if (t.status === 'complete') {
          if (schedulePage(t.url) === targetPageKind) {
            if (await targetReady(t)) return t;
            await waitForTabOrDelay(250, signal, watch);
            continue;
          }
          break;
        }
        if (silent && !probeExtended && schedulePage(t.url) === targetPageKind && t.status === 'loading') {
          probeExtended = true;
          probeDeadline = probeStart + 15000;
        }
        await waitForTabOrDelay(250, signal, watch);
      }
      if (!portal) {
        await ext.tabs.remove(probeTab.id).then(() => createdTabIds.delete(probeTab.id)).catch(() => {});
      }
    }
  }

  let canAutoLogin = false;
  let releaseLogin;
  let vaultRevision;
  let autoLoginPaused = false;
  let autoLoginKeyMissing = false;
  let returnedTab = false;
  try {
    if (SETTINGS.autoPortalLogin) {
      let credResult = await readPortalCredentials();
      if (!credResult.ok && credResult.reason === 'locked' && !silent && typeof requestVaultUnlock === 'function') {
        const unlocked = await requestVaultUnlock(signal);
        checkAbort(signal);
        if (unlocked) credResult = await readPortalCredentials();
      }
      vaultRevision = credResult.revision;
      if (credResult.ok) {
        canAutoLogin = true;
      } else if (silent && credResult.reason === 'locked') {
        throw silentError('SILENT_VAULT_LOCKED', 'Portal vault is locked');
      } else if (credResult.reason === 'failed') {
        autoLoginPaused = true;
      } else if (credResult.reason === 'key_missing') {
        autoLoginKeyMissing = true;
        onStatus('error', tr('collection.autoLoginFailed'));
      }
    }

    if (silent && !canAutoLogin && !portal) {
      throw silentError('SILENT_AUTH_REQUIRED', 'Portal sign-in required');
    }

    if (!autoLoginKeyMissing) {
      onStatus(
        'loading',
        canAutoLogin
          ? tr('collection.autoSigningIn')
          : autoLoginPaused
            ? tr('collection.autoLoginPaused')
            : tr('collection.signInPrompt')
      );
    }
    if (!portal) {
      portal = await openTab({ url: PORTAL_URL, active: false });
      createdTabIds.add(portal.id);
    }
    checkAbort(signal);

    let clicked = false;
    let followedSignIn = false;
    let portalLoadDeadline = Date.now() + 30000;
    let navigationStarted = 0;
    let fallback = null;
    let waitingForSurvey = false;
    let autoLoginState = 'idle';
    let autoLoginSubmittedAt = 0;

    async function finishLogin(failed) {
      try {
        await markPortalLoginFailed(failed, vaultRevision).catch(() => {});
      } finally {
        releaseLogin?.();
        releaseLogin = null;
        autoLoginPaused = false;
        autoLoginState = 'handoff';
      }
    }

    function requirePortal(tabId, key, type = 'loading') {
      releaseLogin?.();
      releaseLogin = null;
      portalLoadDeadline = 0;
      autoLoginState = 'handoff';
      onStatus(type, tr(key));
      if (!waitingForSurvey) showSurvey(tabId, 'portal');
    }

    for (;;) {
      checkAbort(signal);
      const current = await ext.tabs.get(portal.id).catch(() => null);
      const candidates = (await tabs()).filter(tab =>
        tab.id === portal.id || tab.id === fallback?.id ||
        (!previousTabs.has(tab.id) && (tab.openerTabId === portal.id || (fallback && tab.openerTabId === fallback.id)))
      );
      if (current && !candidates.some(tab => tab.id === current.id)) candidates.unshift(current);
      for (const candidate of candidates) {
        if (!previousTabs.has(candidate.id) && createdTabIds.has(candidate.openerTabId)) {
          createdTabIds.add(candidate.id);
        }
        if (await targetReady(candidate)) {
          if (autoLoginState === 'submitted' || autoLoginPaused) {
            await finishLogin(false);
          }
          returnedTab = true;
          return candidate;
        }
      }
      const survey = candidates.find(tab => hostOf(tab.url) === SURVEY_HOST);
      if (survey) {
        if (autoLoginState === 'submitted' || autoLoginPaused) await finishLogin(false);
        portalLoadDeadline = 0;
        if (silent) {
          throw silentError('SILENT_INTERACTION_REQUIRED', 'Survey requires manual interaction');
        }
        if (!waitingForSurvey) {
          waitingForSurvey = true;
          navigationStarted = 0;
          clicked = false;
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
        throw silentError('PORTAL_CLOSED', tr('collection.portalClosed'));
      }
      const portalPage = candidates.find(tab => isOnPortal(tab.url) && tab.status === 'complete' &&
        !(navigationStarted && tab.id === fallback?.id));
      if (portalPage && !survey) {
        const atRoot = isPortalRootUrl(portalPage.url);
        const signIn = await inspectTab(portalPage.id, useTimetableControl, ['signIn'], ['portal']);
        if (atRoot && autoLoginState === 'idle') {
          if (!followedSignIn &&
              await inspectTab(portalPage.id, useTimetableControl, ['signInLink'], ['portal']) === true) {
            followedSignIn = 'clicked';
            continue;
          }
          if (followedSignIn === 'clicked') {
            followedSignIn = 'waited';
            const watchIds = new Set([portal.id, ...(fallback ? [fallback.id] : [])]);
            await waitForTabOrDelay(500, signal, watchIds);
            continue;
          }
        }
        if (signIn === false) {
          portalLoadDeadline = 0;
          if (autoLoginState === 'submitted' || autoLoginPaused) await finishLogin(false);
          navigationStarted ||= Date.now();
          if (targetPageKind === 'exam' && !fallback) {
            fallback = await openTab({ url: SCHEDULE_URL + targetPath, active: false });
            createdTabIds.add(fallback.id);
            checkAbort(signal);
            onStatus('loading', tr('exam.reading'));
          } else {
            if (!clicked && await inspectTab(portalPage.id, useTimetableControl, ['portal'], ['portal']) === true) {
              clicked = true;
              showSurvey(null);
              onStatus('loading', tr('collection.openingTimetable'));
            }
          }
        } else if (signIn) {
          navigationStarted = 0;
          clicked = false;
          if (isExactPortalLoginUrl(portalPage.url)) {
            if (autoLoginState === 'idle' && canAutoLogin) {
              releaseLogin = await reservePortalLogin();
              checkAbort(signal);
              if (!releaseLogin) {
                if (silent) throw silentError('SILENT_AUTH_REQUIRED', 'Portal sign-in already running');
                requirePortal(portalPage.id, 'collection.signInPrompt');
                continue;
              }
              const fresh = await readPortalCredentials();
              if (!fresh.ok || fresh.revision !== vaultRevision) {
                canAutoLogin = false;
                if (silent) throw silentError('SILENT_AUTH_REQUIRED', 'Portal sign-in required');
                requirePortal(portalPage.id, 'collection.signInPrompt');
                continue;
              }
              checkAbort(signal);
              onStatus('loading', tr('collection.autoSigningIn'));
              const { studentId, password } = fresh;
              canAutoLogin = false;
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
                requirePortal(portalPage.id, 'collection.autoLoginCaptcha');
              } else {
                if (silent) {
                  throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in form unavailable');
                }
                requirePortal(portalPage.id, 'collection.autoLoginFailed', 'error');
              }
            } else if (autoLoginState === 'submitted') {
              const hasErr = await inspectTab(portalPage.id, detectPortalLoginError, [], ['portal']);
              checkAbort(signal);
              if (hasErr === true || Date.now() - autoLoginSubmittedAt > autoLoginSilentTimeoutMs) {
                await finishLogin(true);
                if (silent) {
                  throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in failed');
                }
                requirePortal(portalPage.id, 'collection.autoLoginFailed', 'error');
              }
            }
          } else if (autoLoginState === 'submitted') {
            if (!atRoot) {
              if (silent) {
                throw silentError('SILENT_INTERACTION_REQUIRED', 'Post-login challenge requires manual interaction');
              }
              requirePortal(portalPage.id, 'collection.signInPrompt');
            } else if (Date.now() - autoLoginSubmittedAt > autoLoginSilentTimeoutMs) {
              await finishLogin(true);
              if (silent) {
                throw silentError('SILENT_AUTH_REQUIRED', 'Auto sign-in stalled on portal root');
              }
              requirePortal(portalPage.id, 'collection.autoLoginFailed', 'error');
            }
          }
          if (autoLoginState === 'idle') {
            if (silent) throw silentError('SILENT_AUTH_REQUIRED', 'Portal sign-in required');
            const key = autoLoginPaused ? 'collection.autoLoginPaused' :
              autoLoginKeyMissing ? 'collection.autoLoginFailed' : 'collection.signInPrompt';
            requirePortal(portalPage.id, key, autoLoginKeyMissing ? 'error' : 'loading');
          }
        }
      }
      if (portalLoadDeadline && Date.now() >= portalLoadDeadline) {
        throw new Error(tr('collection.portalLoadFailed'));
      }
      if (!survey && !fallback && navigationStarted &&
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
    releaseLogin?.();
    canAutoLogin = false;
    if (!returnedTab) {
      const currentTabs = await tabs().catch(() => []);
      for (const tab of Array.isArray(currentTabs) ? currentTabs : []) {
        if (!previousTabs.has(tab.id) && createdTabIds.has(tab.openerTabId)) {
          createdTabIds.add(tab.id);
        }
      }
    }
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
  async function readWeekly() {
    const result = await read();
    if (result?.view === 'general' && !selectedWeekly) {
      selectedWeekly = await inspectTab(tab.id, useTimetableControl, ['weekly'], ['schedule']);
    }
    return result?.from ? result : null;
  }

  let portalOpts = await readOptions();
  let week = await readWeekly();
  if (!week && !portalOpts?.terms?.length) {
    week = await waitForCollection(readWeekly, signal, 25000, watch);
    portalOpts = await readOptions();
  } else if (!week && selectedWeekly) {
    week = await waitForWeek();
    portalOpts = await readOptions() || portalOpts;
  }
  const currentTermId = portalOpts?.terms?.find(t => t.selected)?.value;
  const termOptions = portalOpts?.terms || [];
  const listedWeeksByTerm = new Map();
  function rememberWeeks(id) {
    const dates = (portalOpts?.weeks || []).map(entry => entry.fromIso).filter(isValidIsoDate);
    if (id) listedWeeksByTerm.set(id, new Set(dates));
  }
  rememberWeeks(currentTermId);

  async function selectTerm(id) {
    const status = await inspectTab(tab.id, useTimetableControl, ['selectTerm', id], ['schedule']);
    if (status === 'active' && portalOpts?.terms?.find(t => t.selected)?.value === id) return false;
    if (status !== 'changed' && status !== 'active') {
      throw new Error(tr('collection.readFailed'));
    }

    selectedWeekly = false;
    await waitForTabOrDelay(200, signal, watch);
    const landed = await waitForCollection(async () => {
      const opts = await readOptions();
      if (opts?.terms?.find(t => t.selected)?.value !== id) return null;
      const result = await readWeekly();
      if (!result && opts.pendingTerm === id) return null;
      return result || opts.weeks?.some(w => isValidIsoDate(w.fromIso))
        ? { week: result, options: opts } : null;
    }, signal, 25000, watch);
    week = landed.week;
    portalOpts = landed.options;
    rememberWeeks(id);
    return true;
  }

  const termChanged = termId ? await selectTerm(String(termId)) : false;
  if (portalOpts && typeof onPortalOptions === 'function') {
    onPortalOptions({ ...portalOpts, currentTermId });
  }

  function waitForWeek(from = null) {
    return waitForCollection(async () => {
      const next = await readWeekly();
      return !from || next?.from === from ? next : null;
    }, signal, 8000, watch).catch(error => {
      if (isCollectionStopError(error, signal)) throw error;
      return null;
    });
  }

  async function move(days) {
    const expected = offsetCalendarDate(week.from, days);
    if (!await inspectTab(tab.id, useTimetableControl, [days > 0 ? 'next' : 'previous'], ['schedule'], 'MAIN')) return null;
    return waitForWeek(expected);
  }

  function firstListedWeek(minFrom = '') {
    return (portalOpts?.weeks || []).map(w => w.fromIso)
      .filter(from => from >= minFrom && isValidIsoDate(from)).sort()[0];
  }

  function atLastWeek() {
    return Boolean(firstListedWeek()) && !firstListedWeek(offsetCalendarDate(week.from, 1));
  }

  async function jumpToWeek(from) {
    const option = portalOpts?.weeks?.find(w => w.fromIso === from);
    if (option) {
      const status = await inspectTab(tab.id, useTimetableControl, ['selectWeekValue', option.value], ['schedule']);
      if (status === 'active' || status === 'changed') return waitForWeek(from);
    }
    return await inspectTab(tab.id, useTimetableControl, ['jump', from], ['schedule']) ? waitForWeek(from) : null;
  }

  function nextTermIds() {
    const terms = portalOpts?.terms || [];
    const active = semesterPeriod(terms.find(t => t.selected)?.label);
    if (!active?.part) return [];
    const activeOrder = active.year * 3 + active.part;
    const next = [];
    for (const term of terms) {
      if (/dự thính/i.test(term.label)) continue;
      const period = semesterPeriod(term.label);
      if (!period?.part) continue;
      const order = period.year * 3 + period.part;
      if (order > activeOrder) next.push({ id: term.value, order });
    }
    return next.sort((a, b) => a.order - b.order).map(term => term.id);
  }

  async function readTermWeek(minFrom, id) {
    try {
      await selectTerm(id);
      const first = firstListedWeek(minFrom);
      if (first && first !== week?.from) return await jumpToWeek(first);
      return week?.from >= minFrom ? week : null;
    } catch (error) {
      if (isCollectionStopError(error, signal)) throw error;
      return null;
    }
  }

  const unreadableTerms = new Set();
  async function readNextTermWeek(from, ids = nextTermIds()) {
    let skipped = false;
    for (const id of ids) {
      if (!unreadableTerms.has(id)) {
        const next = await readTermWeek(from, id);
        if (next) return { week: next, skipped };
        unreadableTerms.add(id);
      }
      skipped = true;
    }
    return null;
  }

  const today = mondayOfIso(vietnamDate());
  let monday = startIso
    ? mondayOfIso(startIso)
    : (termChanged ? week?.from || firstListedWeek() || today : firstListedWeek(today) || today);
  if (week?.from !== monday) {
    const landed = await jumpToWeek(monday);
    if (landed) week = landed;
  }
  if (!week && !startIso && !termChanged && !firstListedWeek(today)) {
    if (!firstListedWeek()) week = await waitForWeek();
    if (!week) {
      week = (await readNextTermWeek(today))?.week;
      if (week) {
        monday = week.from;
        onPortalOptions?.({ ...portalOpts, currentTermId });
      }
    }
  }
  if (!week) week = await waitForCollection(readWeekly, signal, 25000, watch);
  for (let step = 0; week.from !== monday; step++) {
    checkAbort(signal);
    if (step === 60) throw new Error(tr('collection.readFailed'));
    const forward = week.from < monday;
    const moved = forward && atLastWeek() ? null : await move(forward ? 7 : -7);
    if (moved) {
      week = moved;
    } else if (forward && !startIso) {
      const first = (await readNextTermWeek(monday))?.week;
      if (!first) throw new Error(tr('collection.readFailed'));
      week = first;
      onPortalOptions?.({ ...portalOpts, currentTermId });
      break;
    } else {
      throw new Error(tr('collection.readFailed'));
    }
  }

  const weeks = [];
  const weekSources = new Map();
  let nextSemesterCheckFrom = '';
  while (weeks.length < count) {
    checkAbort(signal);
    let collected = week;
    const sources = new Set([portalOpts?.terms?.find(t => t.selected)?.value]);
    let following = null;
    let resumeTermId = null;
    let keepWeek = true;
    const nextInCurrentTerm = !week.classes.length && firstListedWeek(offsetCalendarDate(week.from, 7));
    const checkNext = !termChanged || (!nextInCurrentTerm && weeks.length + 1 < count);
    const nextIds = !week.classes.length && checkNext && week.from >= nextSemesterCheckFrom ? nextTermIds() : [];
    if (nextIds.length) {
      const currentId = portalOpts.terms.find(t => t.selected).value;
      const next = await readNextTermWeek(week.from, nextIds);
      checkAbort(signal);
      if (!next) {
        if (weeks.length) break;
        throw new Error(tr('collection.readFailed'));
      }
      following = next.week;
      const sameWeek = following.from === collected.from;
      // A skipped semester can still contain classes for this date.
      keepWeek = !next.skipped || (sameWeek && following.classes.length > 0);
      if (sameWeek && (following.classes.length || !nextInCurrentTerm)) {
        sources.add(portalOpts.terms.find(t => t.selected)?.value);
        collected = week = following;
        following = null;
        if (!weeks.length) onPortalOptions?.({ ...portalOpts, currentTermId });
      } else if (nextInCurrentTerm && (sameWeek || nextInCurrentTerm <= following.from)) {
        nextSemesterCheckFrom = next.skipped ? '' : following.from;
        resumeTermId = currentId;
      }
    }
    const { from, last } = collected;
    const nextFrom = offsetCalendarDate(from, 7);
    if (keepWeek) {
      const classes = collected.classes.map(sanitizeClass);
      if (last !== offsetCalendarDate(from, 6) || classes.length > 300 ||
          classes.some(cls => !cls || !cls.exactDate || cls.exactDate < from || cls.exactDate > last)) {
        if (weeks.length) break;
        throw new Error(tr('collection.readFailed'));
      }
      weeks.push({ range: { from, to: nextFrom }, classes });
      weekSources.set(from, sources);
      onProgress(weeks.length);
      if (weeks.length >= count) break;
    }
    if (resumeTermId) {
      following = await readTermWeek(nextFrom, resumeTermId);
      if (!following) break;
    }
    if (following) {
      week = following;
      continue;
    }
    const listed = firstListedWeek(nextFrom);
    const jumped = listed ? await jumpToWeek(listed) : null;
    const canMove = listed === nextFrom || (!listed && !atLastWeek());
    const next = jumped || (canMove ? await move(7) : null);
    const landed = next || (!listed ? (await readNextTermWeek(nextFrom))?.week : null);
    if (!landed) break;
    week = landed;
  }
  if (!weeks.length) throw new Error(tr('collection.readFailed'));

  const semesters = termOptions.map(t => ({ id: t.value, order: regularSemesterOrder(t.label) }))
    .filter(t => t.order !== null).sort((a, b) => a.order - b.order);
  const checksByTerm = new Map();
  for (const collected of weeks) {
    const from = collected.range.from;
    const sources = weekSources.get(from);
    const orders = semesters.filter(t => sources.has(t.id)).map(t => t.order);
    collected.complete = termOptions.length === 1 || orders.length > 0;
    for (const id of new Set(orders.flatMap(order => [
      semesters.findLast(t => t.order < order && order - t.order <= 3)?.id,
      semesters.find(t => t.order > order && t.order - order <= 3)?.id
    ]))) {
      if (!id || sources.has(id) || listedWeeksByTerm.get(id)?.has(from) === false) continue;
      if (!checksByTerm.has(id)) checksByTerm.set(id, []);
      checksByTerm.get(id).push(collected);
    }
  }
  for (const [id, checks] of checksByTerm) {
    let readable = !unreadableTerms.has(id);
    if (readable) {
      try {
        await selectTerm(id);
      } catch (error) {
        if (isCollectionStopError(error, signal)) throw error;
        readable = false;
      }
    }
    for (const collected of checks) {
      checkAbort(signal);
      const from = collected.range.from;
      const listed = listedWeeksByTerm.get(id);
      if (listed && !listed.has(from) && week?.from !== from) continue;
      const other = readable && (week?.from === from ? week : listed?.has(from) && await jumpToWeek(from));
      const classes = other ? other.classes.map(sanitizeClass) : [];
      if (!other || other.last !== offsetCalendarDate(from, 6) || classes.length > 300 ||
          classes.some(cls => !cls?.exactDate || cls.exactDate < from || cls.exactDate > other.last)) {
        collected.complete = false;
        continue;
      }
      week = other;
      const merged = new Map([...collected.classes, ...classes].map(cls => [
        JSON.stringify([cls.exactDate, cls.code, cls.name, cls.group, cls.periodStart, cls.periodEnd]), cls
      ]));
      collected.classes = [...merged.values()];
    }
  }
  if (termId && checksByTerm.size && portalOpts?.terms?.find(t => t.selected)?.value !== String(termId)) {
    await selectTerm(String(termId)).catch(error => {
      if (isCollectionStopError(error, signal)) throw error;
    });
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
  const initial = await waitForCollection(async () => {
    const raw = await read();
    return raw?.termId ? raw : null;
  }, signal, 25000, watch, 'collection.examReadFailed');
  const portalTermId = initial.termId;
  const portalOpts = await inspectTab(tab.id, scrapePortalOptions, ['exam'], ['exam']);
  async function readTerm(id) {
    checkAbort(signal);
    const before = await read();
    let prevSig;
    if (before?.termId !== id) {
      const status = await inspectTab(tab.id, useExamTermControl, [id], ['exam']);
      if (status === 'changed') {
        prevSig = examSnapshotSig(before);
        await waitForTabOrDelay(200, signal, watch);
      } else if (status !== 'active') {
        throw new Error(tr('collection.examReadFailed'));
      }
    }
    let emptyTabsSince = 0;
    const firstRaw = await waitForCollection(async () => {
      const raw = await read();
      if (raw?.termId !== id) {
        emptyTabsSince = 0;
        return null;
      }
      if (raw.availableTabs?.length) {
        emptyTabsSince = 0;
        return raw.pendingTerm === id && examSnapshotSig(raw) === prevSig ? null : raw;
      }
      if (raw.pendingTerm === id && examSnapshotSig(raw) === prevSig) {
        emptyTabsSince = 0;
        return null;
      }
      emptyTabsSince ||= Date.now();
      if (Date.now() - emptyTabsSince >= 2500) {
        throw new Error(tr('collection.examReadFailed'));
      }
      return null;
    }, signal, 25000, watch, 'collection.examReadFailed');
    const collected = [];
    const kinds = ['midterm', 'final', 'second-final'];
    for (const idx of firstRaw.availableTabs) {
      checkAbort(signal);
      onProgress(collected.length + 1, firstRaw.availableTabs.length);
      let clicked = false;
      let partial;
      const clean = await waitForCollection(async () => {
        if (!clicked) {
          // The portal's javascript: links need the page's postback handler.
          const status = await inspectTab(tab.id, useExamTabControl, [idx], ['exam'], 'MAIN');
          clicked = status === 'clicked';
          if (status !== 'active') return null;
        }
        const raw = await read();
        if (raw?.termId !== id || raw.kind !== kinds[Number(idx)]) return null;
        if (!raw.tablePending) return sanitizeExamSchedule(raw);
        partial = sanitizeExamSchedule(raw);
        return null;
      }, signal, 12000, watch, 'collection.examReadFailed').catch(error => {
        if (isCollectionStopError(error, signal)) throw error;
        return partial || { termId: id, termName: firstRaw.termName, kind: kinds[Number(idx)], exams: [], complete: false };
      });
      collected.push(clean);
    }
    if (collected.every(t => !t.complete && !t.exams.length)) {
      throw new Error(tr('collection.examReadFailed'));
    }
    return collected;
  }

  const terms = portalOpts?.terms || [];
  let collected;
  if (termId) {
    collected = await readTerm(String(termId));
  } else {
    const order = regularSemesterOrder(initial.termName || terms.find(term => term.value === portalTermId)?.label);
    const neighbors = order === null ? [] : terms
      .map(term => ({ id: term.value, order: regularSemesterOrder(term.label) }))
      .filter(term => term.order !== null && Math.abs(term.order - order) <= 3)
      .sort((a, b) => a.order - b.order);
    const previous = neighbors.findLast(term => term.order < order);
    const next = neighbors.find(term => term.order > order);
    const now = Date.now();
    for (const id of [previous?.id, portalTermId, next?.id].filter(Boolean)) {
      const tabs = await readTerm(id).catch(error => {
        if (isCollectionStopError(error, signal)) throw error;
        return null;
      });
      if (!tabs) continue;
      if (tabs.some(examTab => examTab.exams.some(exam => Date.parse(exam.end + '+07:00') > now))) {
        collected = tabs;
        break;
      }
      if (!collected || id === portalTermId) collected = tabs;
    }
  }
  if (!collected) throw new Error(tr('collection.examReadFailed'));
  if (portalOpts) {
    const loadedId = collected[0].termId;
    onPortalOptions?.({
      ...portalOpts,
      terms: terms.map(term => ({ ...term, selected: term.value === loadedId })),
      currentTermId: termId ? portalTermId : loadedId
    });
  }
  return collected;
}
