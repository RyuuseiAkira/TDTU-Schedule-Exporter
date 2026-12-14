// collection.js — dedicated full-tab Automatic Timetable & Exam Collection workspace coordinator.
import {
  applyRawSettings, autoAssignSubjectColors, colorForClass, dateCutoff, ext, h,
  loadSettings, markUIFeedback, offsetCalendarDate, sanitizeSettings, saveSettings,
  SETTINGS, toggleSkippedSession, toStorageSettings, vietnamDate
} from './lib/shared.mjs';
import { applyLanguage, examCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot, uiIcon } from './lib/icons.mjs';
import { buildEinkSnapshot, downloadFile } from './lib/export.mjs';
import {
  applyAppearancePrefs, bindExportActions, bindSystemThemeListener, formatAge,
  hydrateVersionBadges, recoverExpiredSyncJob, wireExportDialog, wireSegmentedKeys
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { findExamClassOverlaps, loadCachedSchedule } from './lib/analytics.mjs';
import { createGridInspectPopover } from './lib/collection-grid.mjs';
import {
  createExamPreview, createWeekPreview, renderCrossOverlapsBanner,
  renderRailIndex, renderSkippedSessionsBar, renderWeekSummary
} from './lib/collection-views.mjs';
import { createCollectionScopeController } from './lib/collection-scope.mjs';
import { createCollectionRunner } from './lib/collection-runner.mjs';
import { createCollectionSync } from './lib/collection-sync.mjs';
import { createVaultUnlockDialog } from './lib/vault-unlock-dialog.mjs';

const $ = id => document.getElementById(id);
hydrateIcons();
hydrateMascot();
hydrateVersionBadges();

function setStatus(type, msg) {
  const banner = $('statusBanner');
  const text = $('statusText');
  const changed = text.textContent !== msg;
  banner.className = 'status-banner ' + type;
  text.textContent = msg;
  if (changed && (type === 'success' || type === 'error')) markUIFeedback(banner);
}

function collectDomRefs() {
  return {
    shell: $('workspace'), titleEl: $('review-title'), weekInfoEl: $('weekInfo'),
    cutoffEl: $('cutoffLabel'), lastSyncedLabel: $('lastSyncedLabel'), agendaEl: $('review-agenda'),
    skippedSessionsBar: $('skippedSessionsBar'), viewSwitch: $('viewSwitch'),
    viewAgendaBtn: $('viewAgendaBtn'), viewGridBtn: $('viewGridBtn'), navControls: $('navControls'),
    prevBtn: $('prevWeekBtn'), nextBtn: $('nextWeekBtn'), scheduleFilterBar: $('scheduleFilterBar'),
    scheduleFilterInput: $('scheduleFilterInput'), filterConflictsBtn: $('filterConflictsBtn'),
    jumpTodayBtn: $('jumpTodayBtn'), progressStage: $('progressStage'), skeletonList: $('skeletonList'),
    stepEls: Array.from($('stepList').querySelectorAll('.review-step')),
    returnToSurveyBtn: $('returnToSurveyBtn'), cancelCollectBtn: $('cancelCollectBtn'),
    cancelSyncBtn: $('cancelSyncBtn'), retryBtn: $('retryBtn'), statusActions: $('statusActions'),
    syncBlock: $('syncBlock'), syncBtn: $('syncAllBtn'), syncBtnLabel: $('syncBtnLabel'),
    previewDiffBtn: $('previewDiffBtn'), syncHint: $('syncHint'), railTools: $('railTools'),
    scopeControls: $('scopeControls'), termSelectWrap: $('termSelectWrap'), termSelect: $('termSelect'),
    startWeekWrap: $('startWeekWrap'), startWeekSelect: $('startWeekSelect'),
    scopeWeeksRow: $('scopeWeeksRow'), scopeWeeksInput: $('scopeWeeksInput'), applyScopeBtn: $('applyScopeBtn'),
    downloadAllBtn: $('downloadAllBtn'), downloadAllLabel: $('downloadAllLabel'),
    recollectBtn: $('recollectBtn'), autoColorBtn: $('autoColorBtn'),
    weeksNav: $('weeksNav'), weeksNavTitle: $('weeksNavTitle'), weeksTotal: $('weeksTotal'), weeksList: $('weeksList'),
    exportDialog: $('exportDialog'), exportDialogHint: $('exportDialogHint'),
    exportICSBtn: $('exportICS'), exportCSVBtn: $('exportCSV'), exportPNGBtn: $('exportPNG'),
    pngThemeRow: $('pngThemeRow'), pngThemeDarkBtn: $('pngThemeDarkBtn'), pngThemeLightBtn: $('pngThemeLightBtn'),
    modeClassesBtn: $('modeClassesBtn'), modeExamsBtn: $('modeExamsBtn'),
    weekSummaryStrip: $('weekSummaryStrip'), examClassClashBanner: $('examClassClashBanner'),
    collectProgressWrap: $('collectProgressWrap'), collectProgressBar: $('collectProgressBar'),
    collectProgressFill: $('collectProgressFill'), collectProgressLabel: $('collectProgressLabel'),
    colorPopover: $('colorPopover'), gridInspectPopover: $('gridInspectPopover'), vaultUnlockDialog: $('vaultUnlockDialog')
  };
}

async function startWorkspace() {
  const stored = await ext.storage.local.get(['settings', 'syncJob', 'syncHistory']);
  applyRawSettings(stored?.settings);
  applyAppearancePrefs(SETTINGS);
  bindSystemThemeListener(() => SETTINGS);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  recoverExpiredSyncJob(stored?.syncJob);

  $('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());

  const els = collectDomRefs();
  const reviewTab = await ext.tabs.getCurrent().catch(() => null);
  let cachedSchedule = await loadCachedSchedule();
  let mode = new URLSearchParams(location.search).get('mode') === 'exams' ? 'exams' : 'classes';
  let viewMode = SETTINGS.defaultViewMode === 'grid' ? 'grid' : 'agenda';
  let pngTheme = SETTINGS.pngTheme === 'light' ? 'light' : 'dark';
  let filterQuery = '';
  let filterConflictsOnly = false;
  let lastSyncTs = Array.isArray(stored?.syncHistory) && typeof stored.syncHistory[0]?.ts === 'number'
    ? stored.syncHistory[0].ts : 0;
  let weeks = [];
  let previews = [];
  let examTabs = [];
  let examPreviews = [];
  let activeIndex = 0;
  let lastCrossOverlaps = [];
  let previewDiffMap = Object.create(null);
  let examClassClashByClass = new Map();
  let examClassClashByExam = new Map();

  const vaultDialog = createVaultUnlockDialog({
    dialog: els.vaultUnlockDialog,
    form: $('vaultUnlockForm'),
    input: $('vaultUnlockPin'),
    errorEl: $('vaultUnlockError'),
    submitBtn: $('vaultUnlockSubmit'),
    manualBtn: $('vaultUnlockManual')
  });

  function renderLastSynced() {
    if (!lastSyncTs) {
      els.lastSyncedLabel.hidden = true;
      els.lastSyncedLabel.replaceChildren();
      return;
    }
    els.lastSyncedLabel.replaceChildren(
      uiIcon('clock'),
      h('span', { text: tr('collection.lastSynced', { age: formatAge(lastSyncTs) }) })
    );
    els.lastSyncedLabel.hidden = false;
  }
  renderLastSynced();

  function setCollectProgress(current, total) {
    if (!total || total <= 0) {
      els.collectProgressWrap.hidden = true;
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    els.collectProgressWrap.hidden = false;
    els.collectProgressBar.setAttribute('aria-valuenow', String(pct));
    els.collectProgressFill.style.width = pct + '%';
    els.collectProgressLabel.textContent = `${current}/${total}`;
  }

  function setPngTheme(nextTheme) {
    pngTheme = nextTheme === 'light' ? 'light' : 'dark';
    els.pngThemeDarkBtn.setAttribute('aria-pressed', String(pngTheme === 'dark'));
    els.pngThemeLightBtn.setAttribute('aria-pressed', String(pngTheme === 'light'));
  }
  setPngTheme(pngTheme);

  function recomputeCrossOverlaps() {
    const cutoff = dateCutoff(SETTINGS);
    const classList = weeks.length ? weeks.flatMap(w => w.classes) : (cachedSchedule.classes || []);
    const examList = examTabs.length ? examTabs.flatMap(t => t.exams) : (cachedSchedule.exams || []);
    const overlaps = findExamClassOverlaps(examList, classList, SETTINGS, cutoff);
    lastCrossOverlaps = overlaps;
    examClassClashByClass = new Map();
    examClassClashByExam = new Map();
    for (const ov of overlaps) {
      if (!examClassClashByClass.has(ov.cls)) examClassClashByClass.set(ov.cls, ov);
      if (!examClassClashByExam.has(ov.exam)) examClassClashByExam.set(ov.exam, ov);
    }
    renderCrossOverlapsBanner(els.examClassClashBanner, overlaps);
  }

  const allEligibleClasses = () => previews.flatMap(p => p.eligibleClasses());
  const allEligibleExams = () => examPreviews.flatMap(p => p.eligibleExams());

  const colorPopover = createColorPopover({
    popover: els.colorPopover,
    grid: $('colorPopoverGrid'),
    titleEl: $('colorPopoverTitle'),
    closeBtn: $('colorPopoverClose'),
    getRestoreFocus: item => item?.code
      ? els.agendaEl.querySelector('.review-week-body:not([hidden]) .agenda-color-btn[data-code="' + item.code.replace(/"/g, '\\"') + '"]')
      : null,
    onSaved: () => {
      const wasSynced = els.shell.dataset.phase === 'synced';
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(wasSynced);
    }
  });

  const gridInspector = createGridInspectPopover(
    {
      popover: els.gridInspectPopover,
      dotEl: $('gridInspectDot'),
      titleEl: $('gridInspectTitle'),
      codeEl: $('gridInspectCode'),
      detailsEl: $('gridInspectDetails'),
      colorBtn: $('gridInspectColorBtn'),
      skipBtn: $('gridInspectSkipBtn'),
      closeBtn: $('gridInspectClose')
    },
    {
      getSettings: () => SETTINGS,
      getColorPopover: () => colorPopover,
      onSkipSession: handleSkipSession
    }
  );

  function closeFloatingPopovers() {
    colorPopover.close(false);
    gridInspector.close(false);
  }

  function refreshCurrentPreviews(wasSynced) {
    gridInspector.close(false);
    const cutoff = dateCutoff(SETTINGS);
    recomputeCrossOverlaps();
    if (mode === 'exams') {
      examPreviews.forEach(p => p.refresh(cutoff));
      const stillSynced = examTabs.length > 0 && examTabs.every((_, i) => syncCtrl.isExamTabSynced(i, cutoff));
      if (wasSynced && !stillSynced) setStatus('success', tr('exam.statusReady'));
    } else {
      previews.forEach(p => p.refresh(cutoff));
      const stillSynced = weeks.length > 0 && weeks.every((_, i) => syncCtrl.isWeekSynced(i, cutoff));
      if (wasSynced && !stillSynced) setStatus('success', tr('collection.readyStatus'));
    }
    render();
  }

  let runner = null;
  const syncCtrl = createCollectionSync({
    getMode: () => mode,
    getWeeks: () => weeks,
    getExamTabs: () => examTabs,
    getScopeSnapshot: () => scopeCtrl.getSnapshot(),
    getSettings: () => SETTINGS,
    setStatus,
    setPreviewDiffMap: nextMap => { previewDiffMap = nextMap; },
    refreshCurrentPreviews,
    onRender: () => render()
  });

  const scopeCtrl = createCollectionScopeController({
    els,
    getMode: () => mode,
    getSettings: () => SETTINGS,
    isBusy: () => syncCtrl.isBusy(),
    isCollecting: () => Boolean(runner?.isCollecting()),
    hasData: () => (mode === 'exams' ? examPreviews.length : previews.length) > 0
  });

  async function handleSkipSession(cls) {
    gridInspector.close(false);
    const wasSynced = els.shell.dataset.phase === 'synced';
    const base = toStorageSettings(SETTINGS);
    toggleSkippedSession(SETTINGS, cls);
    await saveSettings(SETTINGS, base);
    previewDiffMap = Object.create(null);
    refreshCurrentPreviews(wasSynced);
  }

  const viewCtx = {
    getSettings: () => SETTINGS,
    getViewMode: () => viewMode,
    getColorPopover: () => colorPopover,
    onCloseGridInspect: () => gridInspector.close(false),
    getPreviewDiffMap: () => previewDiffMap,
    getExamClassClashByClass: () => examClassClashByClass,
    getExamClassClashByExam: () => examClassClashByExam,
    getFilterState: () => ({ query: filterQuery, conflictsOnly: filterConflictsOnly }),
    onSkipSession: handleSkipSession,
    onInspectGridBlock: (cls, trigger, extras) => {
      colorPopover.close(false);
      gridInspector.open(cls, trigger, extras);
    }
  };

  function resetFilter() {
    filterQuery = '';
    filterConflictsOnly = false;
    els.scheduleFilterInput.value = '';
    els.filterConflictsBtn.setAttribute('aria-pressed', 'false');
  }

  function applyFilterRender() {
    closeFloatingPopovers();
    (mode === 'exams' ? examPreviews : previews)[activeIndex]?.renderView();
    els.filterConflictsBtn.setAttribute('aria-pressed', String(filterConflictsOnly));
  }

  runner = createCollectionRunner({
    els,
    reviewTab,
    getMode: () => mode,
    setMode: next => { mode = next; },
    getSettings: () => SETTINGS,
    setCachedSchedule: next => { cachedSchedule = next; },
    getWeeks: () => weeks,
    setWeeks: next => { weeks = next; },
    getPreviews: () => previews,
    setPreviews: next => { previews = next; },
    getExamTabs: () => examTabs,
    setExamTabs: next => { examTabs = next; },
    getExamPreviews: () => examPreviews,
    setExamPreviews: next => { examPreviews = next; },
    setActiveIndex: idx => { activeIndex = idx; },
    clearPreviewDiffMap: () => { previewDiffMap = Object.create(null); },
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
  });

  function setViewMode(nextMode) {
    if (viewMode === nextMode) return;
    closeFloatingPopovers();
    viewMode = nextMode;
    previews.forEach(p => p.renderView());
    render();
  }

  function changeIndex(offset) {
    const activeList = mode === 'exams' ? examPreviews : previews;
    const target = activeIndex + offset;
    if (target < 0 || target >= activeList.length) return;
    closeFloatingPopovers();
    activeIndex = target;
    render(true);
  }

  function render(animateSwitch = false) {
    const cutoff = dateCutoff(SETTINGS);
    const activeList = mode === 'exams' ? examPreviews : previews;
    const currentItem = activeList[activeIndex];
    const busySync = syncCtrl.isBusy();
    const collecting = runner.isCollecting();
    const hasCollectError = runner.hasError();
    const currentStep = runner.getStep();
    const surveyTabId = runner.getSurveyTabId();

    els.modeClassesBtn.setAttribute('aria-pressed', String(mode === 'classes'));
    els.modeExamsBtn.setAttribute('aria-pressed', String(mode === 'exams'));
    els.modeClassesBtn.disabled = busySync;
    els.modeExamsBtn.disabled = busySync;

    els.progressStage.hidden = !collecting && !hasCollectError && activeList.length > 0;
    els.skeletonList.hidden = !collecting || hasCollectError;
    if (!collecting || hasCollectError) els.collectProgressWrap.hidden = true;
    els.agendaEl.hidden = activeList.length === 0;
    els.viewSwitch.hidden = mode !== 'classes' || collecting || previews.length === 0;
    els.viewAgendaBtn.setAttribute('aria-pressed', String(viewMode === 'agenda'));
    els.viewGridBtn.setAttribute('aria-pressed', String(viewMode === 'grid'));

    els.scheduleFilterBar.hidden = collecting || activeList.length === 0;
    els.jumpTodayBtn.hidden = mode !== 'classes' || previews.length <= 1 || collecting;

    renderWeekSummary({ strip: els.weekSummaryStrip, mode, currentItem, collecting });
    renderSkippedSessionsBar({
      bar: els.skippedSessionsBar,
      mode,
      collecting,
      activeWeek: weeks[activeIndex],
      settings: SETTINGS,
      cutoff,
      onRestored: () => {
        const wasSynced = els.shell.dataset.phase === 'synced';
        previewDiffMap = Object.create(null);
        refreshCurrentPreviews(wasSynced);
      }
    });
    els.examClassClashBanner.hidden = collecting || !activeList.length || !lastCrossOverlaps.length;
    els.weekInfoEl.hidden = !currentItem;
    els.cutoffEl.hidden = !cutoff || !activeList.length;
    els.cutoffEl.textContent = tr('common.fromDate', { date: cutoff });
    renderLastSynced();

    els.stepEls.forEach((el, idx) => {
      el.classList.toggle('is-done', !hasCollectError && idx < currentStep);
      el.classList.toggle('is-current', !hasCollectError && idx === currentStep);
      el.classList.toggle('is-error', hasCollectError && idx === currentStep);
    });

    if (mode === 'exams') {
      els.titleEl.textContent = currentItem
        ? [currentItem.label(), currentItem.termName].filter(Boolean).join(' · ')
        : hasCollectError ? tr('collection.incompleteTitle')
        : surveyTabId !== null ? tr('collection.surveyTitle')
        : tr('exam.title');
    } else {
      els.titleEl.textContent = currentItem?.dates() || (
        hasCollectError ? tr('collection.incompleteTitle') :
        surveyTabId !== null ? tr('collection.surveyTitle') :
        tr('collection.upcomingWeeks')
      );
    }

    const hideArrows = activeList.length <= 1;
    els.prevBtn.hidden = els.nextBtn.hidden = els.navControls.hidden = hideArrows;
    els.prevBtn.disabled = activeIndex === 0;
    els.nextBtn.disabled = activeIndex >= activeList.length - 1;

    if (currentItem) {
      if (mode === 'exams') {
        const synced = syncCtrl.isExamTabSynced(activeIndex, cutoff);
        els.weekInfoEl.textContent = [examCount(currentItem.eligibleCount()), synced ? tr('collection.syncedBadge') : ''].filter(Boolean).join(' · ');
      } else {
        const pos = tr('collection.weekPos', { week: activeIndex + 1, total: previews.length });
        els.weekInfoEl.textContent = [pos, currentItem.countLabel(), syncCtrl.isWeekSynced(activeIndex, cutoff) ? tr('collection.syncedBadge') : '']
          .filter(Boolean).join(' · ');
      }
      activeList.forEach((entry, index) => { entry.body.hidden = index !== activeIndex; });
      if (animateSwitch) {
        currentItem.renderView();
        markUIFeedback(currentItem.body);
      }
    }

    const hasData = activeList.length > 0;
    const allDone = mode === 'exams'
      ? (examTabs.length > 0 && examTabs.every((_, idx) => syncCtrl.isExamTabSynced(idx, cutoff)))
      : (weeks.length > 0 && weeks.every((_, idx) => syncCtrl.isWeekSynced(idx, cutoff)));

    els.syncBtnLabel.textContent = mode === 'exams' ? tr('exam.syncBtn') : tr('collection.syncAllBtn');
    els.syncHint.textContent = mode === 'exams' ? tr('exam.hintReview') : tr('collection.syncHint');
    els.syncBtn.hidden = !hasData || allDone;
    els.syncBtn.disabled = collecting || busySync || allDone;
    els.previewDiffBtn.hidden = els.syncBtn.hidden || !SETTINGS.clientId;
    els.previewDiffBtn.disabled = collecting || busySync || allDone;
    els.syncHint.hidden = els.syncBtn.hidden;
    els.syncBlock.hidden = els.syncBtn.hidden;

    const activeEligible = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    const hasUncolored = activeEligible.some(item => item.code && !colorForClass(item, SETTINGS).assigned);
    els.railTools.hidden = !hasData || collecting;
    els.downloadAllBtn.hidden = false;
    els.downloadAllLabel.textContent = tr(mode === 'exams' ? 'collection.downloadExamsBtn' : 'collection.downloadAllBtn');
    els.exportDialogHint.textContent = tr(mode === 'exams' ? 'dialog.hintExams' : 'dialog.hintAllWeeks');
    els.downloadAllBtn.disabled = activeEligible.length === 0;
    $('downloadEinkBtn').hidden = !buildEinkSnapshot(mode, weeks, examTabs);

    const hidePng = mode === 'exams' || !weeks[activeIndex];
    const disablePng = hidePng || !previews[activeIndex]?.eligibleCount();
    els.exportPNGBtn.hidden = hidePng;
    els.exportPNGBtn.disabled = disablePng;
    els.pngThemeRow.hidden = hidePng;
    els.pngThemeDarkBtn.hidden = els.pngThemeLightBtn.hidden = hidePng;
    els.pngThemeDarkBtn.disabled = els.pngThemeLightBtn.disabled = disablePng;

    els.recollectBtn.disabled = collecting || busySync;
    els.autoColorBtn.hidden = !hasData || collecting || !hasUncolored;
    els.autoColorBtn.disabled = collecting || busySync;
    scopeCtrl.render();

    els.cancelCollectBtn.hidden = !collecting;
    els.cancelSyncBtn.hidden = !syncCtrl.isSyncing();
    els.statusActions.hidden = els.returnToSurveyBtn.hidden && els.cancelCollectBtn.hidden && els.cancelSyncBtn.hidden && els.retryBtn.hidden;
    els.shell.dataset.phase = hasCollectError ? 'error' : surveyTabId !== null ? 'survey' : collecting ? 'collecting' : allDone ? 'synced' : 'ready';

    renderRailIndex({
      mode,
      cutoff,
      activeIndex,
      previews,
      examPreviews,
      weeksNav: els.weeksNav,
      weeksNavTitle: els.weeksNavTitle,
      weeksTotal: els.weeksTotal,
      weeksList: els.weeksList,
      agendaId: els.agendaEl.id,
      isWeekSynced: syncCtrl.isWeekSynced,
      isExamTabSynced: syncCtrl.isExamTabSynced,
      onSelectIndex: idx => {
        closeFloatingPopovers();
        activeIndex = idx;
        render(true);
      }
    });
  }

  const exportModal = wireExportDialog({
    dialog: els.exportDialog,
    trigger: els.downloadAllBtn,
    primaryBtn: els.exportICSBtn,
    shouldRestoreFocus: () => !els.railTools.hidden
  });

  bindExportActions({
    dialog: els.exportDialog,
    icsBtn: els.exportICSBtn,
    csvBtn: els.exportCSVBtn,
    pngBtn: els.exportPNGBtn,
    getContext: format => {
      const isExam = mode === 'exams';
      if (format === 'png') {
        const currentWeek = weeks[activeIndex];
        const currentPreview = previews[activeIndex];
        if (isExam || !currentWeek || !currentPreview) return null;
        return {
          isExam: false,
          items: currentPreview.eligibleClasses(),
          range: currentWeek.range,
          title: currentPreview.dates(),
          subtitle: currentPreview.countLabel(),
          settings: SETTINGS,
          pngTheme
        };
      }
      return {
        isExam,
        items: isExam ? allEligibleExams() : allEligibleClasses(),
        settings: SETTINGS
      };
    },
    onStatus: setStatus
  });

  wireSegmentedKeys([els.modeClassesBtn, els.modeExamsBtn]);
  wireSegmentedKeys([els.viewAgendaBtn, els.viewGridBtn]);
  wireSegmentedKeys([els.pngThemeDarkBtn, els.pngThemeLightBtn]);

  els.scheduleFilterInput.addEventListener('input', () => { filterQuery = els.scheduleFilterInput.value; applyFilterRender(); });
  els.scheduleFilterInput.addEventListener('search', () => {
    if (filterQuery === els.scheduleFilterInput.value) return;
    filterQuery = els.scheduleFilterInput.value;
    applyFilterRender();
  });
  els.filterConflictsBtn.addEventListener('click', () => { filterConflictsOnly = !filterConflictsOnly; applyFilterRender(); });
  els.jumpTodayBtn.addEventListener('click', () => {
    if (mode !== 'classes' || !weeks.length) return;
    const todayIso = vietnamDate();
    const idx = weeks.findIndex(w => w.range && todayIso >= w.range.from && todayIso < w.range.to);
    const target = idx >= 0 ? idx : 0;
    if (activeIndex !== target) { closeFloatingPopovers(); activeIndex = target; render(true); }
  });
  els.pngThemeDarkBtn.addEventListener('click', () => setPngTheme('dark'));
  els.pngThemeLightBtn.addEventListener('click', () => setPngTheme('light'));
  els.viewAgendaBtn.addEventListener('click', () => setViewMode('agenda'));
  els.viewGridBtn.addEventListener('click', () => setViewMode('grid'));
  els.prevBtn.addEventListener('click', () => changeIndex(-1));
  els.nextBtn.addEventListener('click', () => changeIndex(1));
  els.returnToSurveyBtn.addEventListener('click', () => {
    const tabId = runner.getSurveyTabId();
    if (tabId !== null) ext.tabs.update(tabId, { active: true }).catch(() => {});
  });
  els.cancelCollectBtn.addEventListener('click', () => runner.cancel());
  els.cancelSyncBtn.addEventListener('click', () => syncCtrl.cancelSync());
  els.retryBtn.addEventListener('click', () => runner.collect());
  els.recollectBtn.addEventListener('click', () => runner.collect());
  els.applyScopeBtn?.addEventListener('click', () => { if (!runner.isCollecting() && !syncCtrl.isBusy()) runner.collect(); });
  els.modeClassesBtn.addEventListener('click', () => runner.switchMode('classes'));
  els.modeExamsBtn.addEventListener('click', () => runner.switchMode('exams'));
  els.downloadAllBtn.addEventListener('click', () => {
    const items = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    if (!els.downloadAllBtn.disabled && items.length) exportModal.open();
  });
  $('downloadEinkBtn').addEventListener('click', () => {
    const snapshot = buildEinkSnapshot(mode, weeks, examTabs);
    if (snapshot) downloadFile('tdtu-eink-schedule.json', JSON.stringify(snapshot), 'application/json');
  });
  els.previewDiffBtn.addEventListener('click', () => syncCtrl.previewDiff());
  els.syncBtn.addEventListener('click', () => syncCtrl.startSync());
  els.autoColorBtn.addEventListener('click', async () => {
    const items = (mode === 'exams' ? allEligibleExams() : allEligibleClasses())
      .filter(item => item.code && !colorForClass(item, SETTINGS).assigned);
    if (!items.length) return;
    const base = toStorageSettings(SETTINGS);
    const count = autoAssignSubjectColors(SETTINGS, items);
    if (!count) return;
    previewDiffMap = Object.create(null);
    refreshCurrentPreviews(false);
    setStatus('success', tr('collection.autoColorDone', { count }));
    await saveSettings(SETTINGS, base);
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (runner.isCollecting() || els.exportDialog.open || els.vaultUnlockDialog?.open) return;
    if (!els.colorPopover.hidden || !els.gridInspectPopover.hidden) return;
    const target = event.target;
    if (target?.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
    if (event.key === '[') {
      event.preventDefault();
      changeIndex(-1);
    } else if (event.key === ']') {
      event.preventDefault();
      changeIndex(1);
    } else if ((event.key === 'g' || event.key === 'G') && mode === 'classes' && previews.length > 0) {
      event.preventDefault();
      setViewMode(viewMode === 'grid' ? 'agenda' : 'grid');
    }
  });

  if (ext.storage?.onChanged?.addListener) {
    ext.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      if (ch.syncJob?.newValue) syncCtrl.handleSyncJobUpdate(ch.syncJob.newValue);
      if (ch.purgeEpoch && !syncCtrl.isSyncing()) {
        syncCtrl.clearSyncedPayloads('all');
        previewDiffMap = Object.create(null);
        refreshCurrentPreviews(false);
      }
      if (ch.syncHistory) {
        const nextHist = ch.syncHistory.newValue;
        lastSyncTs = Array.isArray(nextHist) && typeof nextHist[0]?.ts === 'number' ? nextHist[0].ts : 0;
        renderLastSynced();
      }
      if (ch.settings) {
        if (syncCtrl.isSyncing()) {
          const nextAppearance = sanitizeSettings(ch.settings.newValue);
          SETTINGS.uiTheme = nextAppearance.uiTheme;
          SETTINGS.minimalMode = nextAppearance.minimalMode;
          applyAppearancePrefs(SETTINGS);
          return;
        }
        const wasSynced = els.shell.dataset.phase === 'synced';
        const prevDefaultView = SETTINGS.defaultViewMode;
        const prevDefaultPng = SETTINGS.pngTheme;
        const prevWeeksToCollect = SETTINGS.weeksToCollect;
        previewDiffMap = Object.create(null);
        loadSettings().then(() => {
          if (SETTINGS.defaultViewMode !== prevDefaultView) {
            viewMode = SETTINGS.defaultViewMode === 'grid' ? 'grid' : 'agenda';
          }
          if (SETTINGS.pngTheme !== prevDefaultPng) setPngTheme(SETTINGS.pngTheme);
          if (SETTINGS.weeksToCollect !== prevWeeksToCollect) scopeCtrl.syncWeeksFromSettings();
          applyAppearancePrefs(SETTINGS);
          applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
          renderLastSynced();
          if (!weeks.length && !examTabs.length) { render(); return; }
          refreshCurrentPreviews(wasSynced);
        });
      }
    });
  }

  const snap = await syncCtrl.readSessionSnapshot();
  if (snap) {
    const hasSnapWeeks = Array.isArray(snap.weeks) && snap.weeks.length > 0;
    const hasSnapExams = Array.isArray(snap.examTabs) && snap.examTabs.length > 0;
    if (hasSnapWeeks || hasSnapExams) {
      weeks = hasSnapWeeks ? snap.weeks : [];
      examTabs = hasSnapExams ? snap.examTabs : [];
      scopeCtrl.hydrateSnapshot(snap);
      syncCtrl.hydrateSyncedPayloads(snap);
      const cutoff = dateCutoff(SETTINGS);
      recomputeCrossOverlaps();
      previews = weeks.map((w, i) => createWeekPreview(w, i, viewCtx));
      previews.forEach(p => p.refresh(cutoff));
      examPreviews = examTabs.map(tab => createExamPreview(tab, viewCtx));
      examPreviews.forEach(p => p.refresh(cutoff));
      if (mode === 'exams' ? hasSnapExams : hasSnapWeeks) {
        const activeList = mode === 'exams' ? examPreviews : previews;
        const firstNonEmpty = activeList.findIndex(p => p.eligibleCount() > 0);
        activeIndex = Math.max(0, firstNonEmpty);
        els.agendaEl.replaceChildren(...activeList.map(p => p.body));
        runner.markRestored();
        setStatus('success', tr('collection.restoredSession', { age: formatAge(snap.ts) }));
        render();
        return;
      }
    }
  }

  await runner.collect();
}

Object.assign(globalThis, { vietnamDate, offsetCalendarDate, SETTINGS });
startWorkspace();
