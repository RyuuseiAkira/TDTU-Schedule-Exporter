// lib/collection-runner.mjs — Collection lifecycle orchestrator: collect(), switchMode(), cancel(), survey/step tracking, and alert cleanup.
import { dateCutoff, ext, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { collectAllExamTabs, collectWeeks } from './collector.mjs';
import {
  computeExamCountdown, diffCachedSchedules, formatScheduleDiffDetails,
  loadCachedSchedule, saveCachedSchedule
} from './analytics.mjs';
import { createExamPreview, createWeekPreview } from './collection-views.mjs';

export function createCollectionRunner({
  els,
  reviewTab = null,
  getMode,
  setMode,
  getSettings = () => SETTINGS,
  getCachedSchedule,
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
  let abortController = null;
  let collectRunId = 0;
  let activeCollectPromise = null;

  function showSurvey(tabId) {
    surveyTabId = tabId;
    if (els.returnToSurveyBtn) els.returnToSurveyBtn.hidden = tabId === null;
    if (tabId !== null) setStatus('loading', tr('collection.surveyBanner'));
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
      if (hasUrgentExam || !ext.action?.setBadgeText) return;
      if (typeof ext.action.getBadgeText === 'function') {
        const current = await Promise.resolve(ext.action.getBadgeText({})).catch(() => '');
        if (current === expectedBadge) ext.action.setBadgeText({ text: '' });
      } else {
        ext.action.setBadgeText({ text: '' });
      }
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
    const guardedSurvey = tabId => { if (isCurrent()) showSurvey(tabId); };
    const guardedVaultUnlock = sig => isCurrent() ? vaultDialog.requestUnlock(sig) : Promise.resolve(false);

    collecting = true;
    hasCollectError = false;
    surveyTabId = null;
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
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          setExamTabs(collectedTabs);
          currentStep = 2;
          await saveCachedSchedule({ exams: collectedTabs.flatMap(t => t.exams), replaceAllExams: true });
          if (!isCurrent()) return;
          setCachedSchedule(await loadCachedSchedule());
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          const built = collectedTabs.map(tab => createExamPreview(tab, viewCtx));
          setExamPreviews(built);
          const counts = built.map(p => p.refresh(dateCutoff(getSettings())));
          setActiveIndex(Math.max(0, counts.findIndex(c => c > 0)));
          els.agendaEl.replaceChildren(...built.map(p => p.body));
          syncCtrl.persistSession();
          setStatus('success', built.length ? tr('exam.statusReady') : tr('exam.noneFound'));
        } else {
          const { count, termId, startIso } = scopeCtrl.getRequestScope('classes');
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
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          setWeeks(collectedWeeks);
          currentStep = 2;
          const prevClasses = Array.isArray(getCachedSchedule()?.classes) ? getCachedSchedule().classes : [];
          const nextClasses = collectedWeeks.flatMap(w => w.classes);
          const scheduleDiff = diffCachedSchedules(prevClasses, nextClasses);
          await saveCachedSchedule({ classes: nextClasses, replaceRanges: collectedWeeks.map(w => w.range) });
          if (!isCurrent()) return;
          const freshCache = await loadCachedSchedule();
          if (!isCurrent()) return;
          setCachedSchedule(freshCache);
          await clearScheduleAlertIfSafe(freshCache, settings);
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          const built = collectedWeeks.map((w, i) => createWeekPreview(w, i, viewCtx));
          setPreviews(built);
          const counts = built.map(p => p.refresh(dateCutoff(getSettings())));
          setActiveIndex(Math.max(0, counts.findIndex(c => c > 0)));
          els.agendaEl.replaceChildren(...built.map(p => p.body));
          syncCtrl.persistSession();
          const diffDetails = formatScheduleDiffDetails(scheduleDiff, tr);
          setStatus('success', diffDetails
            ? tr('collection.scheduleChanges', { details: diffDetails })
            : tr('collection.readyStatus'));
        }
      } catch (error) {
        if (!isCurrent()) return;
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
          if (reviewTab) await ext.tabs.update(reviewTab.id, { active: true }).catch(() => {});
          const hasData = runMode === 'exams' ? getExamPreviews().length > 0 : getWeeks().length > 0;
          focusPostCollectControl(hasData);
        }
      }
    })();

    activeCollectPromise = runPromise;
    return runPromise;
  }

  async function switchMode(nextMode) {
    if (getMode() === nextMode || syncCtrl.isBusy()) return;
    const wasCollecting = collecting;
    const hadError = hasCollectError;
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
      surveyTabId = null;
      if (els.returnToSurveyBtn) els.returnToSurveyBtn.hidden = true;
      setActiveIndex(0);
      els.agendaEl.replaceChildren(...targetPreviews.map(p => p.body));
      refreshCurrentPreviews(false);
      if (wasCollecting || hadError) {
        setStatus('success', tr(nextMode === 'exams' ? 'exam.statusReady' : 'collection.readyStatus'));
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
    surveyTabId = null;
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
    getSurveyTabId: () => surveyTabId
  };
}
