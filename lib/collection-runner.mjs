// lib/collection-runner.mjs — Collection lifecycle orchestrator: collect(), switchMode(), cancel(), survey/step tracking, and alert cleanup.
import { dateCutoff, ext, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { collectAllExamTabs, collectWeeks } from './collector.mjs';
import {
  computeExamCountdown, loadCachedSchedule, summarizeCollectedWeeksDiff
} from './analytics.mjs';
import { coversToday, requestCachedScheduleSave } from './schedule-cache.mjs';
import { PORTAL_URL } from './config.mjs';
import { reportDiagnostic } from './diagnostics.mjs';
import { clearActionBadgeIf } from './schedule-ui.mjs';
import { createExamPreview, createWeekPreview } from './collection-views.mjs';

export function createCollectionRunner({
  els,
  reviewTab = null,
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
  let surveyTabId = null;
  let interactionTabId = null;
  let abortController = null;
  let collectRunId = 0;
  let activeCollectPromise = null;

  async function openTab(options) {
    if (!reviewTab?.id) return ext.tabs.create(options);
    const response = await ext.runtime.sendMessage({ type: 'collection:open-tab', ...options }).catch(() => null);
    if (!response) {
      reportDiagnostic('collection.worker-unavailable');
      const error = new Error(tr('collection.workerUnavailable'));
      error.code = 'COLLECTION_WORKER_UNAVAILABLE';
      throw error;
    }
    if (!response?.tab) throw new Error(response?.error || tr('collection.portalLoadFailed'));
    reportDiagnostic(options.url === PORTAL_URL ? 'collection.portal-opened' : 'collection.schedule-opened');
    return response.tab;
  }

  function showSurvey(tabId, kind = 'survey') {
    const survey = kind === 'survey' ? tabId : null;
    if (survey !== null && surveyTabId !== survey) reportDiagnostic('collection.survey-opened');
    surveyTabId = survey;
    interactionTabId = tabId;
    if (els.returnToSurveyBtn) {
      const label = els.returnToSurveyBtn.querySelector('[data-i18n]');
      label.dataset.i18n = kind === 'survey' ? 'collection.returnToSurvey' : 'collection.openPortal';
      label.textContent = tr(label.dataset.i18n);
      els.returnToSurveyBtn.hidden = tabId === null;
    }
    if (survey !== null) setStatus('loading', tr('collection.surveyBanner'));
    render();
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
      ? (!els.syncBtn.hidden && !els.syncBtn.disabled
          ? els.syncBtn
          : (!els.downloadAllBtn.hidden && !els.downloadAllBtn.disabled ? els.downloadAllBtn : null))
      : (!els.retryBtn.hidden && !els.retryBtn.disabled ? els.retryBtn : null);
    target?.focus?.();
  }

  async function collect() {
    const runId = ++collectRunId;
    const runMode = getMode();
    const prevPromise = activeCollectPromise;
    closeFloatingPopovers();
    resetFilter();
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    const { signal } = controller;
    const createdTabIds = new Set();

    const isCurrent = () => runId === collectRunId;
    const guardedStatus = (type, msg) => { if (isCurrent()) setStatus(type, msg); };
    const guardedSurvey = (tabId, kind) => { if (isCurrent()) showSurvey(tabId, kind); };
    const guardedVaultUnlock = sig => isCurrent() ? vaultDialog.requestUnlock(sig) : Promise.resolve(false);

    collecting = true;
    hasCollectError = false;
    surveyTabId = interactionTabId = null;
    if (els.returnToSurveyBtn) els.returnToSurveyBtn.hidden = true;
    currentStep = 0;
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
    render();

    const runPromise = (async () => {
      if (prevPromise) {
        await prevPromise.catch(() => {});
      }
      if (!isCurrent()) return;

      try {
        if (signal.aborted) {
          const err = new Error(tr('collection.cancelled'));
          err.name = 'AbortError';
          throw err;
        }
        const settings = getSettings();
        if (runMode === 'exams') {
          const { termId } = scopeCtrl.getRequestScope('exams');
          reportDiagnostic('collection.exams-started');
          const collectedTabs = await collectAllExamTabs({
            termId,
            onPortalOptions: opts => {
              if (isCurrent()) scopeCtrl.applyPortalOptions('exams', opts);
            },
            onProgress: (index, total) => {
              if (!isCurrent()) return;
              currentStep = 1;
              setCollectProgress(index, total);
              setStatus('loading', tr('collection.readingExams', { index, total }));
              render();
            },
            onStatus: guardedStatus,
            showSurvey: guardedSurvey,
            signal,
            createdTabIds,
            openTab,
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          reportDiagnostic('collection.exams-read', collectedTabs.length);
          setExamTabs(collectedTabs);
          currentStep = 2;
          const completeTabs = collectedTabs.filter(tab => tab.complete);
          const freshCache = completeTabs.length ? await requestCachedScheduleSave({
            exams: completeTabs.flatMap(tab => tab.exams),
            replaceExamScopes: completeTabs.map(({ termId, kind }) => ({ termId, kind }))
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
          const collectedWeeks = await collectWeeks({
            count,
            termId,
            startIso,
            onPortalOptions: opts => {
              if (isCurrent()) scopeCtrl.applyPortalOptions('classes', opts);
            },
            onProgress: index => {
              if (!isCurrent()) return;
              currentStep = 1;
              setCollectProgress(index, count);
              setStatus('loading', tr('collection.readingWeek', { index, total: count }));
              render();
            },
            onStatus: guardedStatus,
            showSurvey: guardedSurvey,
            signal,
            createdTabIds,
            openTab,
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          reportDiagnostic('collection.classes-read', collectedWeeks.length);
          setWeeks(collectedWeeks);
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
        reportDiagnostic(error?.name === 'AbortError' ? 'collection.cancelled' : 'collection.failed');
        hasCollectError = true;
        els.retryBtn.hidden = false;
        setStatus('error', error.message);
      } finally {
        for (const tabId of createdTabIds) {
          if (tabId !== reviewTab?.id) {
            await ext.tabs.remove(tabId).catch(() => {});
          }
        }
        if (activeCollectPromise === runPromise) activeCollectPromise = null;
        if (isCurrent()) {
          showSurvey(null);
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
        abortController?.abort();
        const prev = activeCollectPromise;
        if (prev) await prev.catch(() => {});
        if (switchId !== collectRunId || getMode() !== nextMode) return;
      }
      collecting = false;
      hasCollectError = false;
      els.retryBtn.hidden = true;
      surveyTabId = interactionTabId = null;
      if (els.returnToSurveyBtn) els.returnToSurveyBtn.hidden = true;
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
    abortController?.abort();
  }

  function markRestored() {
    collecting = false;
    hasCollectError = false;
    currentStep = 2;
    surveyTabId = interactionTabId = null;
    if (els.returnToSurveyBtn) els.returnToSurveyBtn.hidden = true;
  }

  return {
    collect,
    switchMode,
    cancel,
    markRestored,
    isCollecting: () => collecting,
    hasError: () => hasCollectError,
    getStep: () => currentStep,
    getSurveyTabId: () => surveyTabId,
    getInteractionTabId: () => interactionTabId
  };
}
