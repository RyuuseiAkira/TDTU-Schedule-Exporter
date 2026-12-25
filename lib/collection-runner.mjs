// lib/collection-runner.mjs — Collection lifecycle orchestrator via MV3 Mobile API worker messages (tdtu:*), vault/auth retry, and alert cleanup.
import { dateCutoff, ext, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import {
  computeExamCountdown, loadCachedSchedule, summarizeCollectedWeeksDiff
} from './analytics.mjs';
import { coversToday, requestCachedScheduleSave } from './schedule-cache.mjs';
import { reportDiagnostic } from './diagnostics.mjs';
import { clearActionBadgeIf, newJobId } from './schedule-ui.mjs';
import { createExamPreview, createWeekPreview } from './collection-views.mjs';
import { isAuthFailureCode, localizeApiError } from './tdtu-session.mjs';

function makeAbortError(cause) {
  const err = new Error(tr('collection.cancelled'), cause !== undefined ? { cause } : undefined);
  err.name = 'AbortError';
  err.code = 'ABORTED';
  return err;
}

export function createCollectionRunner({
  els,
  getMode,
  setMode,
  getSettings = () => SETTINGS,
  setCachedSchedule,
  getWeeks,
  setWeeks,
  getPreviews,
  setPreviews,
  getExamTabs,
  setExamTabs,
  getExamPreviews,
  setExamPreviews,
  setActiveIndex,
  clearPreviewDiffMap,
  scopeCtrl,
  syncCtrl,
  vaultDialog,
  authDialog = null,
  onSessionChange = null,
  hasSession = null,
  onExternalSignOut = null,
  viewCtx,
  setStatus,
  setCollectProgress,
  closeFloatingPopovers,
  resetFilter,
  recomputeCrossOverlaps,
  refreshCurrentPreviews,
  render
}) {
  let collecting = true;
  let hasCollectError = false;
  let currentStep = 0;
  let abortController = null;
  let activeRequestId = null;
  let cancelDispatchedForId = null;
  let collectRunId = 0;
  let activeCollectPromise = null;

  function dispatchCancel(requestId = activeRequestId) {
    if (!requestId || cancelDispatchedForId === requestId) return;
    cancelDispatchedForId = requestId;
    Promise.resolve(ext.runtime?.sendMessage?.({ type: 'tdtu:cancel', requestId })).catch(() => {});
  }

  async function sendCollectRequest(payload, signal) {
    if (signal?.aborted) throw makeAbortError(signal.reason);
    const requestId = newJobId('col');
    activeRequestId = requestId;
    cancelDispatchedForId = null;

    let onAbort = null;
    const abortPromise = signal
      ? new Promise((_, reject) => {
          onAbort = () => {
            dispatchCancel(requestId);
            reject(makeAbortError(signal.reason));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    try {
      const sendPromise = Promise.resolve(
        ext.runtime?.sendMessage?.({ ...payload, requestId })
      ).catch(() => null);
      const res = abortPromise
        ? await Promise.race([sendPromise, abortPromise])
        : await sendPromise;
      if (signal?.aborted) throw makeAbortError(signal.reason);
      if (!res) {
        reportDiagnostic('collection.api-error');
        const error = new Error(tr('collection.workerUnavailable'));
        error.code = 'COLLECTION_WORKER_UNAVAILABLE';
        throw error;
      }
      return res;
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      if (activeRequestId === requestId) activeRequestId = null;
    }
  }

  async function clearScheduleAlertIfSafe(cache, settings) {
    try {
      const st = await ext.storage?.local?.get?.('scheduleAlert');
      const alertKind = st?.scheduleAlert?.kind;
      if (alertKind !== 'changes' && alertKind !== 'stale') return;
      await ext.storage?.local?.remove?.('scheduleAlert');
      const expectedBadge = alertKind === 'changes' ? '!' : '•';
      const nextExam = computeExamCountdown(cache?.exams || [], settings).nextExam;
      const hasUrgentExam = Boolean(nextExam && nextExam.daysUntil <= 1);
      if (hasUrgentExam) return;
      await clearActionBadgeIf(current => current === expectedBadge);
    } catch {}
  }

  function focusPostCollectControl(hasData) {
    const target = hasData
      ? (!els.syncBtn?.hidden && !els.syncBtn?.disabled
          ? els.syncBtn
          : (!els.downloadAllBtn?.hidden && !els.downloadAllBtn?.disabled ? els.downloadAllBtn : null))
      : (!els.retryBtn?.hidden && !els.retryBtn?.disabled ? els.retryBtn : null);
    target?.focus?.();
  }

  async function requestWithAuthRecovery(payload, runMode, signal, isCurrent) {
    let vaultAttempted = false;
    let authAttempted = false;

    while (true) {
      currentStep = 1;
      setStatus('loading', tr('collection.connectingApi'));
      render();

      const res = await sendCollectRequest(payload, signal);
      if (!isCurrent()) return null;
      if (res.ok === true) return res;

      const code = typeof res.code === 'string' ? res.code : 'API_ERROR';
      if (code === 'ABORTED' || signal.aborted) {
        const err = makeAbortError();
        if (code === 'ABORTED' && !signal.aborted) err.externalAbort = true;
        throw err;
      }

      if (code === 'VAULT_LOCKED' && !vaultAttempted && typeof vaultDialog?.requestUnlock === 'function') {
        vaultAttempted = true;
        currentStep = 0;
        setStatus('loading', tr('collection.signInRequired'));
        render();

        const unlocked = await vaultDialog.requestUnlock(signal);
        if (!isCurrent()) return null;
        if (signal.aborted) throw makeAbortError();
        if (unlocked) {
          reportDiagnostic('auth.vault-relogin');
          continue;
        }
        if (!authAttempted && typeof authDialog?.requestSignIn === 'function') {
          authAttempted = true;
          const authRes = await authDialog.requestSignIn(signal);
          if (!isCurrent()) return null;
          if (signal.aborted) throw makeAbortError();
          if (authRes?.ok) {
            onSessionChange?.(authRes.session ?? null);
            continue;
          }
        }
        throw new Error(tr('collection.signInRequired'));
      }

      if (
        isAuthFailureCode(code) &&
        !authAttempted &&
        typeof authDialog?.requestSignIn === 'function'
      ) {
        authAttempted = true;
        if (code === 'AUTH_REQUIRED') reportDiagnostic('auth.token-expired');
        currentStep = 0;
        setStatus('loading', tr('collection.signInRequired'));
        render();

        const promptOpts = code === 'VAULT_FAILED'
          ? { message: tr('collection.autoLoginFailed') }
          : undefined;
        const authRes = await authDialog.requestSignIn(signal, promptOpts);
        if (!isCurrent()) return null;
        if (signal.aborted) throw makeAbortError();
        if (authRes?.ok) {
          onSessionChange?.(authRes.session ?? null);
          continue;
        }
        throw new Error(tr('collection.signInRequired'));
      }

      reportDiagnostic('collection.api-error');
      const fallback = tr(runMode === 'exams' ? 'collection.examReadFailed' : 'collection.readFailed');
      throw new Error(localizeApiError({ code, status: res.status, message: res.error, fallback }, tr));
    }
  }

  async function collect() {
    const runId = ++collectRunId;
    const runMode = getMode();
    const prevPromise = activeCollectPromise;
    closeFloatingPopovers();
    resetFilter();
    dispatchCancel();
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    const { signal } = controller;

    const isCurrent = () => runId === collectRunId;

    collecting = true;
    hasCollectError = false;
    currentStep = 1;
    setActiveIndex(0);
    clearPreviewDiffMap();
    setCollectProgress(0, 0);
    els.agendaEl.replaceChildren();
    els.retryBtn.hidden = true;
    if (runMode === 'exams') {
      setExamTabs([]);
      setExamPreviews([]);
      syncCtrl.clearSyncedPayloads('exams');
    } else {
      setWeeks([]);
      setPreviews([]);
      syncCtrl.clearSyncedPayloads('classes');
    }
    setStatus('loading', tr('collection.connectingApi'));
    render();

    const runPromise = (async () => {
      if (prevPromise) {
        await prevPromise.catch(() => {});
      }
      if (!isCurrent()) return;

      try {
        if (signal.aborted) throw makeAbortError(signal.reason);
        const settings = getSettings();

        if (runMode === 'exams') {
          const { termId, preferredTerm = null } = scopeCtrl.getRequestScope('exams');
          reportDiagnostic('collection.exams-started');
          const res = await requestWithAuthRecovery(
            { type: 'tdtu:collect-exams', termId, preferredTerm },
            'exams',
            signal,
            isCurrent
          );
          if (!res || !isCurrent()) return;

          if (res.session) onSessionChange?.(res.session);
          if (res.portalOptions) scopeCtrl.applyPortalOptions?.('exams', res.portalOptions);

          const collectedTabs = Array.isArray(res.examTabs) ? res.examTabs : [];
          reportDiagnostic('collection.exams-read', collectedTabs.length);
          setExamTabs(collectedTabs);
          setCollectProgress(collectedTabs.length, collectedTabs.length);
          currentStep = 2;

          const completeTabs = collectedTabs.filter(tab => tab.complete);
          const freshCache = completeTabs.length ? await requestCachedScheduleSave({
            exams: completeTabs.flatMap(tab => tab.exams),
            replaceExamScopes: completeTabs.map(({ termId: tabTermId, kind }) => ({ termId: tabTermId, kind }))
          }) : null;
          if (!isCurrent()) return;
          if (completeTabs.length && !freshCache) reportDiagnostic('collection.cache-unavailable');
          if (freshCache) setCachedSchedule(freshCache);
          recomputeCrossOverlaps();

          const built = collectedTabs.map(tab => createExamPreview(tab, viewCtx));
          setExamPreviews(built);
          const counts = built.map(p => p.refresh(dateCutoff(getSettings())));
          setActiveIndex(Math.max(0, counts.findIndex(c => c > 0)));
          els.agendaEl.replaceChildren(...built.map(p => p.body));
          syncCtrl.persistSession();

          const hasIncomplete = collectedTabs.some(tab => !tab.complete);
          const status = hasIncomplete ? 'exam.partialRead'
            : !built.length ? 'exam.noneFound'
            : !freshCache ? 'collection.cacheUnavailable'
            : 'exam.statusReady';
          setStatus(hasIncomplete ? 'error' : 'success', tr(status));
        } else {
          const { count, termId, startIso } = scopeCtrl.getRequestScope('classes');
          reportDiagnostic('collection.classes-started', count);
          const res = await requestWithAuthRecovery(
            { type: 'tdtu:collect-weeks', count, termId, startIso },
            'classes',
            signal,
            isCurrent
          );
          if (!res || !isCurrent()) return;

          if (res.session) onSessionChange?.(res.session);
          if (res.portalOptions) scopeCtrl.applyPortalOptions?.('classes', res.portalOptions);

          const collectedWeeks = Array.isArray(res.weeks) ? res.weeks : [];
          reportDiagnostic('collection.classes-read', collectedWeeks.length);
          setWeeks(collectedWeeks);
          setCollectProgress(collectedWeeks.length, count);
          currentStep = 2;

          const prevCache = await loadCachedSchedule();
          if (!isCurrent()) return;
          const {
            nextClasses,
            replaceRanges,
            summary: diffDetails
          } = summarizeCollectedWeeksDiff(prevCache, collectedWeeks, tr);
          const freshCache = await requestCachedScheduleSave({ classes: nextClasses, replaceRanges });
          if (!isCurrent()) return;
          if (!freshCache) reportDiagnostic('collection.cache-unavailable');
          if (freshCache) {
            setCachedSchedule(freshCache);
            if (coversToday(replaceRanges)) await clearScheduleAlertIfSafe(freshCache, settings);
          }
          if (!isCurrent()) return;
          recomputeCrossOverlaps();

          const built = collectedWeeks.map((w, i) => createWeekPreview(w, i, viewCtx));
          setPreviews(built);
          const counts = built.map(p => p.refresh(dateCutoff(getSettings())));
          setActiveIndex(Math.max(0, counts.findIndex(c => c > 0)));
          els.agendaEl.replaceChildren(...built.map(p => p.body));
          syncCtrl.persistSession();

          const status = collectedWeeks.length < count
            ? tr('collection.partialWeeks', { collected: collectedWeeks.length, requested: count })
            : diffDetails ? tr('collection.scheduleChanges', { details: diffDetails }) : tr('collection.readyStatus');
          setStatus('success', freshCache ? status : tr('collection.cacheUnavailable'));
        }
      } catch (error) {
        if (!isCurrent()) return;
        if (error?.externalAbort && typeof hasSession === 'function' && !hasSession()) {
          onExternalSignOut?.();
          return;
        }
        reportDiagnostic(error?.name === 'AbortError' ? 'collection.cancelled' : 'collection.failed');
        hasCollectError = true;
        els.retryBtn.hidden = false;
        setStatus('error', error.message);
      } finally {
        if (activeCollectPromise === runPromise) activeCollectPromise = null;
        if (isCurrent()) {
          collecting = false;
          render();
          const hasData = runMode === 'exams' ? getExamPreviews().length > 0 : getWeeks().length > 0;
          if (document.hasFocus()) focusPostCollectControl(hasData);
        }
      }
    })();

    activeCollectPromise = runPromise;
    return runPromise;
  }

  async function switchMode(nextMode) {
    if (getMode() === nextMode || syncCtrl.isBusy()) return;
    const wasCollecting = collecting;
    closeFloatingPopovers();
    resetFilter();
    setMode(nextMode);
    clearPreviewDiffMap();
    const targetPreviews = nextMode === 'exams' ? getExamPreviews() : getPreviews();
    if (targetPreviews.length) {
      if (wasCollecting || activeCollectPromise) {
        const switchId = ++collectRunId;
        dispatchCancel();
        abortController?.abort();
        const prev = activeCollectPromise;
        if (prev) await prev.catch(() => {});
        if (switchId !== collectRunId || getMode() !== nextMode) return;
      }
      collecting = false;
      hasCollectError = false;
      els.retryBtn.hidden = true;
      setActiveIndex(0);
      els.agendaEl.replaceChildren(...targetPreviews.map(p => p.body));
      refreshCurrentPreviews(false);
      const cutoff = dateCutoff(getSettings());
      if (nextMode === 'exams') {
        const tabs = getExamTabs();
        const hasIncomplete = tabs.some(tab => !tab.complete);
        const allSynced = tabs.length > 0 && tabs.every((_, i) => syncCtrl.isExamTabSynced?.(i, cutoff));
        setStatus(
          hasIncomplete ? 'error' : 'success',
          tr(hasIncomplete ? 'exam.partialRead' : allSynced ? 'exam.synced' : 'exam.statusReady')
        );
      } else {
        const weeks = getWeeks();
        const allSynced = weeks.length > 0 && weeks.every((_, i) => syncCtrl.isWeekSynced?.(i, cutoff));
        setStatus('success', tr(allSynced ? 'collection.allSynced' : 'collection.readyStatus'));
      }
    } else {
      collect();
    }
  }

  function cancel() {
    dispatchCancel();
    abortController?.abort();
  }

  function markRestored() {
    collecting = false;
    hasCollectError = false;
    currentStep = 2;
  }

  function markSignedOut() {
    collectRunId++;
    dispatchCancel();
    abortController?.abort();
    collecting = false;
    hasCollectError = false;
    currentStep = 0;
    els.retryBtn.hidden = false;
  }

  return {
    collect,
    switchMode,
    cancel,
    markRestored,
    markSignedOut,
    isCollecting: () => collecting,
    hasError: () => hasCollectError,
    getStep: () => currentStep
  };
}
