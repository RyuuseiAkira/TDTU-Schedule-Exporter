// collection.js — dedicated full-tab Automatic Timetable & Exam Collection workspace coordinator.
import {
  applyRawSettings, autoAssignSubjectColors, colorForClass, dateCutoff, ext, h,
  loadSettings, markUIFeedback, offsetCalendarDate, saveSettings, SETTINGS,
  toggleSkippedSession, vietnamDate
} from './lib/shared.mjs';
import { applyLanguage, examCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot, uiIcon } from './lib/icons.mjs';
import {
  applyAppearancePrefs, bindExportActions, bindSystemThemeListener, formatAge,
  hydrateVersionBadges, wireExportDialog, wireSegmentedKeys
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { collectAllExamTabs, collectWeeks } from './lib/collector.mjs';
import {
  diffCachedSchedules, findExamClassOverlaps, loadCachedSchedule, saveCachedSchedule
} from './lib/analytics.mjs';
import {
  createExamPreview, createGridInspectPopover, createWeekPreview, formatScheduleDiffDetails,
  renderCrossOverlapsBanner, renderRailIndex, renderSkippedSessionsBar, renderWeekSummary
} from './lib/collection-views.mjs';
import { createCollectionSync, recoverExpiredSyncJob } from './lib/collection-sync.mjs';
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

async function startWorkspace() {
  const stored = await ext.storage.local.get(['settings', 'syncJob', 'syncHistory']);
  applyRawSettings(stored?.settings);
  applyAppearancePrefs(SETTINGS);
  bindSystemThemeListener(() => SETTINGS);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  recoverExpiredSyncJob(stored?.syncJob);

  $('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());

  const shell = $('workspace');
  const titleEl = $('review-title');
  const weekInfoEl = $('weekInfo');
  const cutoffEl = $('cutoffLabel');
  const lastSyncedLabel = $('lastSyncedLabel');
  const agendaEl = $('review-agenda');
  const skippedSessionsBar = $('skippedSessionsBar');
  const viewSwitch = $('viewSwitch');
  const viewAgendaBtn = $('viewAgendaBtn');
  const viewGridBtn = $('viewGridBtn');
  const navControls = $('navControls');
  const prevBtn = $('prevWeekBtn');
  const nextBtn = $('nextWeekBtn');
  const scheduleFilterBar = $('scheduleFilterBar');
  const scheduleFilterInput = $('scheduleFilterInput');
  const filterConflictsBtn = $('filterConflictsBtn');
  const jumpTodayBtn = $('jumpTodayBtn');
  const progressStage = $('progressStage');
  const skeletonList = $('skeletonList');
  const stepEls = Array.from($('stepList').querySelectorAll('.review-step'));
  const returnToSurveyBtn = $('returnToSurveyBtn');
  const cancelCollectBtn = $('cancelCollectBtn');
  const cancelSyncBtn = $('cancelSyncBtn');
  const retryBtn = $('retryBtn');
  const statusActions = $('statusActions');
  const syncBlock = $('syncBlock');
  const syncBtn = $('syncAllBtn');
  const syncBtnLabel = $('syncBtnLabel');
  const previewDiffBtn = $('previewDiffBtn');
  const syncHint = $('syncHint');
  const railTools = $('railTools');
  const scopeControls = $('scopeControls');
  const termSelectWrap = $('termSelectWrap');
  const termSelect = $('termSelect');
  const startWeekWrap = $('startWeekWrap');
  const startWeekSelect = $('startWeekSelect');
  const scopeWeeksRow = $('scopeWeeksRow');
  const scopeWeeksInput = $('scopeWeeksInput');
  const applyScopeBtn = $('applyScopeBtn');
  const downloadAllBtn = $('downloadAllBtn');
  const downloadAllLabel = $('downloadAllLabel');
  const recollectBtn = $('recollectBtn');
  const autoColorBtn = $('autoColorBtn');
  const weeksNav = $('weeksNav');
  const weeksNavTitle = $('weeksNavTitle');
  const weeksTotal = $('weeksTotal');
  const weeksList = $('weeksList');
  const exportDialog = $('exportDialog');
  const exportDialogHint = $('exportDialogHint');
  const exportICSBtn = $('exportICS');
  const exportCSVBtn = $('exportCSV');
  const exportPNGBtn = $('exportPNG');
  const pngThemeRow = $('pngThemeRow');
  const pngThemeDarkBtn = $('pngThemeDarkBtn');
  const pngThemeLightBtn = $('pngThemeLightBtn');
  const modeClassesBtn = $('modeClassesBtn');
  const modeExamsBtn = $('modeExamsBtn');
  const weekSummaryStrip = $('weekSummaryStrip');
  const examClassClashBanner = $('examClassClashBanner');
  const collectProgressWrap = $('collectProgressWrap');
  const collectProgressBar = $('collectProgressBar');
  const collectProgressFill = $('collectProgressFill');
  const collectProgressLabel = $('collectProgressLabel');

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
  let collecting = true;
  let portalOptions = { classes: { terms: [], weeks: [] }, exams: { terms: [] } };
  let selectedTermId = { classes: '', exams: '' };
  let selectedStartIso = '';
  let scopeWeeksCount = SETTINGS.weeksToCollect || 2;
  if (scopeWeeksInput) scopeWeeksInput.value = String(scopeWeeksCount);
  let surveyTabId = null;
  let currentStep = 0;
  let hasCollectError = false;
  let abortController = null;
  let collectRunId = 0;
  let activeCollectPromise = null;

  const vaultDialog = createVaultUnlockDialog({
    dialog: $('vaultUnlockDialog'),
    form: $('vaultUnlockForm'),
    input: $('vaultUnlockPin'),
    errorEl: $('vaultUnlockError'),
    submitBtn: $('vaultUnlockSubmit'),
    manualBtn: $('vaultUnlockManual')
  });

  function renderLastSynced() {
    if (!lastSyncTs) {
      lastSyncedLabel.hidden = true;
      lastSyncedLabel.replaceChildren();
      return;
    }
    lastSyncedLabel.replaceChildren(
      uiIcon('clock'),
      h('span', { text: tr('collection.lastSynced', { age: formatAge(lastSyncTs) }) })
    );
    lastSyncedLabel.hidden = false;
  }
  renderLastSynced();

  function setCollectProgress(current, total) {
    if (!total || total <= 0) {
      collectProgressWrap.hidden = true;
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    collectProgressWrap.hidden = false;
    collectProgressBar.setAttribute('aria-valuenow', String(pct));
    collectProgressFill.style.width = pct + '%';
    collectProgressLabel.textContent = `${current}/${total}`;
  }

  function setPngTheme(nextTheme) {
    pngTheme = nextTheme === 'light' ? 'light' : 'dark';
    pngThemeDarkBtn.setAttribute('aria-pressed', String(pngTheme === 'dark'));
    pngThemeLightBtn.setAttribute('aria-pressed', String(pngTheme === 'light'));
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
    renderCrossOverlapsBanner(examClassClashBanner, overlaps);
  }

  function allEligibleClasses() {
    return previews.flatMap(p => p.eligibleClasses());
  }
  function allEligibleExams() {
    return examPreviews.flatMap(p => p.eligibleExams());
  }

  const colorPopover = createColorPopover({
    popover: $('colorPopover'),
    grid: $('colorPopoverGrid'),
    titleEl: $('colorPopoverTitle'),
    closeBtn: $('colorPopoverClose'),
    getRestoreFocus: item => item?.code
      ? agendaEl.querySelector('.review-week-body:not([hidden]) .agenda-color-btn[data-code="' + item.code.replace(/"/g, '\\"') + '"]')
      : null,
    onSaved: () => {
      const wasSynced = shell.dataset.phase === 'synced';
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(wasSynced);
    }
  });

  const gridInspector = createGridInspectPopover({
    popover: $('gridInspectPopover'),
    dotEl: $('gridInspectDot'),
    titleEl: $('gridInspectTitle'),
    codeEl: $('gridInspectCode'),
    detailsEl: $('gridInspectDetails'),
    colorBtn: $('gridInspectColorBtn'),
    skipBtn: $('gridInspectSkipBtn'),
    closeBtn: $('gridInspectClose'),
    getSettings: () => SETTINGS,
    getColorPopover: () => colorPopover,
    onSkipSession: handleSkipSession
  });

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

  const syncCtrl = createCollectionSync({
    getMode: () => mode,
    getWeeks: () => weeks,
    getExamTabs: () => examTabs,
    getScopeSnapshot: () => ({ portalOptions, selectedTermId, selectedStartIso, scopeWeeksCount }),
    getSettings: () => SETTINGS,
    setStatus,
    setPreviewDiffMap: nextMap => { previewDiffMap = nextMap; },
    refreshCurrentPreviews,
    onRender: () => render()
  });

  async function handleSkipSession(cls) {
    gridInspector.close(false);
    const wasSynced = shell.dataset.phase === 'synced';
    toggleSkippedSession(SETTINGS, cls);
    await saveSettings(SETTINGS);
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

  function closeFloatingPopovers() {
    colorPopover.close(false);
    gridInspector.close(false);
  }

  function resetFilter() {
    filterQuery = '';
    filterConflictsOnly = false;
    scheduleFilterInput.value = '';
    filterConflictsBtn.setAttribute('aria-pressed', 'false');
  }

  function applyFilterRender() {
    closeFloatingPopovers();
    const list = mode === 'exams' ? examPreviews : previews;
    list.forEach(p => p.renderView());
    render();
  }

  scheduleFilterInput.addEventListener('input', () => {
    filterQuery = scheduleFilterInput.value;
    applyFilterRender();
  });
  scheduleFilterInput.addEventListener('search', () => {
    if (filterQuery === scheduleFilterInput.value) return;
    filterQuery = scheduleFilterInput.value;
    applyFilterRender();
  });
  filterConflictsBtn.addEventListener('click', () => {
    filterConflictsOnly = !filterConflictsOnly;
    applyFilterRender();
  });
  jumpTodayBtn.addEventListener('click', () => {
    if (mode !== 'classes' || !weeks.length) return;
    const todayIso = vietnamDate();
    const idx = weeks.findIndex(w => w.range && todayIso >= w.range.from && todayIso < w.range.to);
    const target = idx >= 0 ? idx : 0;
    if (activeIndex !== target) {
      closeFloatingPopovers();
      activeIndex = target;
      render(true);
    }
  });

  const exportModal = wireExportDialog({
    dialog: exportDialog,
    trigger: downloadAllBtn,
    primaryBtn: exportICSBtn,
    shouldRestoreFocus: () => !railTools.hidden
  });

  bindExportActions({
    dialog: exportDialog,
    icsBtn: exportICSBtn,
    csvBtn: exportCSVBtn,
    pngBtn: exportPNGBtn,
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

  pngThemeDarkBtn.addEventListener('click', () => setPngTheme('dark'));
  pngThemeLightBtn.addEventListener('click', () => setPngTheme('light'));

  function setViewMode(nextMode) {
    if (viewMode === nextMode) return;
    closeFloatingPopovers();
    viewMode = nextMode;
    previews.forEach(p => p.renderView());
    render();
  }
  viewAgendaBtn.addEventListener('click', () => setViewMode('agenda'));
  viewGridBtn.addEventListener('click', () => setViewMode('grid'));

  wireSegmentedKeys([modeClassesBtn, modeExamsBtn]);
  wireSegmentedKeys([viewAgendaBtn, viewGridBtn]);
  wireSegmentedKeys([pngThemeDarkBtn, pngThemeLightBtn]);

  function showSurvey(tabId) {
    surveyTabId = tabId;
    returnToSurveyBtn.hidden = tabId === null;
    if (tabId !== null) setStatus('loading', tr('collection.surveyBanner'));
    render();
  }

  returnToSurveyBtn.addEventListener('click', () => {
    if (surveyTabId !== null) ext.tabs.update(surveyTabId, { active: true }).catch(() => {});
  });
  cancelCollectBtn.addEventListener('click', () => { abortController?.abort(); });
  cancelSyncBtn.addEventListener('click', () => { syncCtrl.cancelSync(); });

  function render(animateSwitch = false) {
    const cutoff = dateCutoff(SETTINGS);
    const activeList = mode === 'exams' ? examPreviews : previews;
    const currentItem = activeList[activeIndex];
    const busySync = syncCtrl.isBusy();

    modeClassesBtn.setAttribute('aria-pressed', String(mode === 'classes'));
    modeExamsBtn.setAttribute('aria-pressed', String(mode === 'exams'));
    modeClassesBtn.disabled = busySync;
    modeExamsBtn.disabled = busySync;

    progressStage.hidden = !collecting && !hasCollectError && activeList.length > 0;
    skeletonList.hidden = !collecting || hasCollectError;
    if (!collecting || hasCollectError) collectProgressWrap.hidden = true;
    agendaEl.hidden = activeList.length === 0;
    viewSwitch.hidden = mode !== 'classes' || collecting || previews.length === 0;
    viewAgendaBtn.setAttribute('aria-pressed', String(viewMode === 'agenda'));
    viewGridBtn.setAttribute('aria-pressed', String(viewMode === 'grid'));

    scheduleFilterBar.hidden = collecting || activeList.length === 0;
    filterConflictsBtn.setAttribute('aria-pressed', String(filterConflictsOnly));
    jumpTodayBtn.hidden = mode !== 'classes' || previews.length <= 1 || collecting;

    renderWeekSummary({ strip: weekSummaryStrip, mode, currentItem, collecting });
    renderSkippedSessionsBar({
      bar: skippedSessionsBar,
      mode,
      collecting,
      activeWeek: weeks[activeIndex],
      settings: SETTINGS,
      cutoff,
      onRestored: () => {
        const wasSynced = shell.dataset.phase === 'synced';
        previewDiffMap = Object.create(null);
        refreshCurrentPreviews(wasSynced);
      }
    });
    examClassClashBanner.hidden = collecting || !activeList.length || !lastCrossOverlaps.length;
    weekInfoEl.hidden = !currentItem;
    cutoffEl.hidden = !cutoff || !activeList.length;
    cutoffEl.textContent = tr('common.fromDate', { date: cutoff });
    renderLastSynced();

    stepEls.forEach((el, idx) => {
      el.classList.toggle('is-done', !hasCollectError && idx < currentStep);
      el.classList.toggle('is-current', !hasCollectError && idx === currentStep);
      el.classList.toggle('is-error', hasCollectError && idx === currentStep);
    });

    if (mode === 'exams') {
      titleEl.textContent = currentItem
        ? [currentItem.label(), currentItem.termName].filter(Boolean).join(' · ')
        : hasCollectError ? tr('collection.incompleteTitle')
        : surveyTabId !== null ? tr('collection.surveyTitle')
        : tr('exam.title');
    } else {
      titleEl.textContent = currentItem?.dates() || (
        hasCollectError ? tr('collection.incompleteTitle') :
        surveyTabId !== null ? tr('collection.surveyTitle') :
        tr('collection.upcomingWeeks')
      );
    }

    const hideArrows = activeList.length <= 1;
    prevBtn.hidden = nextBtn.hidden = navControls.hidden = hideArrows;
    prevBtn.disabled = activeIndex === 0;
    nextBtn.disabled = activeIndex >= activeList.length - 1;

    if (currentItem) {
      if (mode === 'exams') {
        const synced = syncCtrl.isExamTabSynced(activeIndex, cutoff);
        weekInfoEl.textContent = [examCount(currentItem.eligibleCount()), synced ? tr('collection.syncedBadge') : ''].filter(Boolean).join(' · ');
      } else {
        const pos = tr('collection.weekPos', { week: activeIndex + 1, total: previews.length });
        weekInfoEl.textContent = [pos, currentItem.countLabel(), syncCtrl.isWeekSynced(activeIndex, cutoff) ? tr('collection.syncedBadge') : '']
          .filter(Boolean).join(' · ');
      }
      activeList.forEach((entry, index) => { entry.body.hidden = index !== activeIndex; });
      if (animateSwitch) markUIFeedback(currentItem.body);
    }

    const hasData = activeList.length > 0;
    const allDone = mode === 'exams'
      ? (examTabs.length > 0 && examTabs.every((_, idx) => syncCtrl.isExamTabSynced(idx, cutoff)))
      : (weeks.length > 0 && weeks.every((_, idx) => syncCtrl.isWeekSynced(idx, cutoff)));

    syncBtnLabel.textContent = mode === 'exams' ? tr('exam.syncBtn') : tr('collection.syncAllBtn');
    syncHint.textContent = mode === 'exams' ? tr('exam.hintReview') : tr('collection.syncHint');
    syncBtn.hidden = !hasData || allDone;
    syncBtn.disabled = collecting || busySync || allDone;
    previewDiffBtn.hidden = syncBtn.hidden || !SETTINGS.clientId;
    previewDiffBtn.disabled = collecting || busySync || allDone;
    syncHint.hidden = syncBtn.hidden;
    syncBlock.hidden = syncBtn.hidden;

    const activeEligible = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    const exportableCount = activeEligible.length;
    const hasUncolored = activeEligible.some(item => item.code && !colorForClass(item, SETTINGS).assigned);
    railTools.hidden = !hasData || collecting;
    downloadAllBtn.hidden = false;
    downloadAllLabel.textContent = tr(mode === 'exams' ? 'collection.downloadExamsBtn' : 'collection.downloadAllBtn');
    exportDialogHint.textContent = tr(mode === 'exams' ? 'dialog.hintExams' : 'dialog.hintAllWeeks');
    downloadAllBtn.disabled = exportableCount === 0;

    const hidePng = mode === 'exams' || !weeks[activeIndex];
    const disablePng = hidePng || !previews[activeIndex]?.eligibleCount();
    exportPNGBtn.hidden = hidePng;
    exportPNGBtn.disabled = disablePng;
    pngThemeRow.hidden = hidePng;
    pngThemeDarkBtn.hidden = pngThemeLightBtn.hidden = hidePng;
    pngThemeDarkBtn.disabled = pngThemeLightBtn.disabled = disablePng;

    recollectBtn.disabled = collecting || busySync;
    autoColorBtn.hidden = !hasData || collecting || !hasUncolored;

    if (scopeControls) {
      const modeOpts = mode === 'exams' ? portalOptions.exams : portalOptions.classes;
      const terms = Array.isArray(modeOpts?.terms) ? modeOpts.terms : [];
      const weekOpts = mode === 'classes' && Array.isArray(modeOpts?.weeks) ? modeOpts.weeks : [];
      const showScope = !collecting && (hasData || terms.length > 0 || weekOpts.length > 0);
      scopeControls.hidden = !showScope;
      if (termSelectWrap && termSelect) {
        termSelectWrap.hidden = terms.length === 0;
        const curTerm = selectedTermId[mode] || terms.find(t => t.selected)?.value || '';
        const sig = terms.map(t => t.value + ':' + t.label).join('|');
        if (termSelect.dataset.sig !== sig) {
          termSelect.dataset.sig = sig;
          termSelect.replaceChildren();
          terms.forEach(t => {
            const opt = document.createElement('option');
            opt.value = t.value;
            opt.textContent = t.label || t.value;
            termSelect.appendChild(opt);
          });
        }
        if (curTerm && termSelect.value !== curTerm) termSelect.value = curTerm;
        termSelect.disabled = collecting || busySync;
      }
      if (startWeekWrap && startWeekSelect) {
        startWeekWrap.hidden = mode === 'exams' || weekOpts.length === 0;
        const sig = weekOpts.map(w => w.fromIso + ':' + w.label).join('|') + '|' + tr('collection.startWeekCurrent');
        if (startWeekSelect.dataset.sig !== sig) {
          startWeekSelect.dataset.sig = sig;
          startWeekSelect.replaceChildren();
          const defOpt = document.createElement('option');
          defOpt.value = '';
          defOpt.textContent = tr('collection.startWeekCurrent');
          startWeekSelect.appendChild(defOpt);
          weekOpts.forEach(w => {
            if (!w.fromIso) return;
            const opt = document.createElement('option');
            opt.value = w.fromIso;
            opt.textContent = w.label || w.fromIso;
            startWeekSelect.appendChild(opt);
          });
        }
        if (startWeekSelect.value !== selectedStartIso) startWeekSelect.value = selectedStartIso;
        startWeekSelect.disabled = collecting || busySync;
      }
      if (scopeWeeksRow && scopeWeeksInput) {
        scopeWeeksRow.hidden = mode === 'exams' && terms.length === 0;
        scopeWeeksInput.hidden = mode === 'exams';
        const wLabel = scopeWeeksRow.querySelector('label');
        if (wLabel) wLabel.hidden = mode === 'exams';
        scopeWeeksInput.disabled = collecting || busySync;
      }
      if (applyScopeBtn) applyScopeBtn.disabled = collecting || busySync;
    }
    autoColorBtn.disabled = collecting || busySync;

    cancelCollectBtn.hidden = !collecting;
    cancelSyncBtn.hidden = !syncCtrl.isSyncing();
    statusActions.hidden = returnToSurveyBtn.hidden && cancelCollectBtn.hidden && cancelSyncBtn.hidden && retryBtn.hidden;
    shell.dataset.phase = hasCollectError ? 'error' : surveyTabId !== null ? 'survey' : collecting ? 'collecting' : allDone ? 'synced' : 'ready';

    renderRailIndex({
      mode,
      cutoff,
      activeIndex,
      previews,
      examPreviews,
      weeksNav,
      weeksNavTitle,
      weeksTotal,
      weeksList,
      agendaId: agendaEl.id,
      isWeekSynced: syncCtrl.isWeekSynced,
      isExamTabSynced: syncCtrl.isExamTabSynced,
      onSelectIndex: idx => {
        closeFloatingPopovers();
        activeIndex = idx;
        render(true);
      }
    });
  }

  function changeIndex(offset) {
    const activeList = mode === 'exams' ? examPreviews : previews;
    const target = activeIndex + offset;
    if (target < 0 || target >= activeList.length) return;
    closeFloatingPopovers();
    activeIndex = target;
    render(true);
  }
  prevBtn.addEventListener('click', () => changeIndex(-1));
  nextBtn.addEventListener('click', () => changeIndex(1));

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (collecting || exportDialog.open || $('vaultUnlockDialog')?.open) return;
    if (!$('colorPopover').hidden || !$('gridInspectPopover').hidden) return;
    const target = event.target;
    if (target?.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
    if (event.key === '[') {
      event.preventDefault();
      changeIndex(-1);
    } else if (event.key === ']') {
      event.preventDefault();
      changeIndex(1);
    } else if ((event.key === 'g' || event.key === 'G') && !event.shiftKey && mode === 'classes' && previews.length > 0) {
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
      if (ch.settings && !syncCtrl.isSyncing()) {
        const wasSynced = shell.dataset.phase === 'synced';
        const prevDefaultView = SETTINGS.defaultViewMode;
        const prevDefaultPng = SETTINGS.pngTheme;
        previewDiffMap = Object.create(null);
        loadSettings().then(() => {
          if (SETTINGS.defaultViewMode !== prevDefaultView) {
            viewMode = SETTINGS.defaultViewMode === 'grid' ? 'grid' : 'agenda';
          }
          if (SETTINGS.pngTheme !== prevDefaultPng) {
            setPngTheme(SETTINGS.pngTheme);
          }
          applyAppearancePrefs(SETTINGS);
          applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
          renderLastSynced();
          if (!weeks.length && !examTabs.length) { render(); return; }
          refreshCurrentPreviews(wasSynced);
        });
      }
    });
  }

  async function collect() {
    const runId = ++collectRunId;
    const runMode = mode;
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
    returnToSurveyBtn.hidden = true;
    currentStep = 0;
    activeIndex = 0;
    previewDiffMap = Object.create(null);
    setCollectProgress(0, 0);
    agendaEl.replaceChildren();
    retryBtn.hidden = true;
    if (runMode === 'exams') {
      examTabs = [];
      examPreviews = [];
      syncCtrl.clearSyncedPayloads('exams');
    } else {
      weeks = [];
      previews = [];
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
        if (runMode === 'exams') {
          const collectedTabs = await collectAllExamTabs({
            termId: selectedTermId.exams || null,
            onPortalOptions: opts => {
              if (!isCurrent()) return;
              portalOptions.exams = { terms: opts.terms || [] };
              const sel = opts.terms?.find(t => t.selected)?.value;
              if (sel) selectedTermId.exams = sel;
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
          examTabs = collectedTabs;
          currentStep = 2;
          await saveCachedSchedule({ exams: examTabs.flatMap(t => t.exams), replaceAllExams: true });
          if (!isCurrent()) return;
          cachedSchedule = await loadCachedSchedule();
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          examPreviews = examTabs.map(tab => createExamPreview(tab, viewCtx));
          const counts = examPreviews.map(p => p.refresh(dateCutoff(SETTINGS)));
          activeIndex = Math.max(0, counts.findIndex(c => c > 0));
          agendaEl.replaceChildren(...examPreviews.map(p => p.body));
          syncCtrl.persistSession();
          setStatus('success', examPreviews.length ? tr('exam.statusReady') : tr('exam.noneFound'));
        } else {
          const parsedCount = Number.parseInt(scopeWeeksInput?.value || '', 10);
          const count = Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 20
            ? parsedCount
            : (SETTINGS.weeksToCollect || 2);
          scopeWeeksCount = count;
          if (scopeWeeksInput) scopeWeeksInput.value = String(count);
          const collectedWeeks = await collectWeeks({
            count,
            termId: selectedTermId.classes || null,
            startIso: selectedStartIso || null,
            onPortalOptions: opts => {
              if (!isCurrent()) return;
              portalOptions.classes = { terms: opts.terms || [], weeks: opts.weeks || [] };
              const sel = opts.terms?.find(t => t.selected)?.value;
              if (sel) selectedTermId.classes = sel;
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
          weeks = collectedWeeks;
          currentStep = 2;
          const prevClasses = Array.isArray(cachedSchedule?.classes) ? cachedSchedule.classes : [];
          const nextClasses = weeks.flatMap(w => w.classes);
          const scheduleDiff = diffCachedSchedules(prevClasses, nextClasses);
          await saveCachedSchedule({ classes: nextClasses, replaceRanges: weeks.map(w => w.range) });
          try {
            const st = await ext.storage?.local?.get?.('scheduleAlert');
            if (st?.scheduleAlert?.kind === 'changes' || st?.scheduleAlert?.kind === 'stale') {
              await ext.storage?.local?.remove?.('scheduleAlert');
              ext.action?.setBadgeText?.({ text: '' });
            }
          } catch {}
          if (!isCurrent()) return;
          cachedSchedule = await loadCachedSchedule();
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          previews = weeks.map((w, i) => createWeekPreview(w, i, viewCtx));
          const counts = previews.map(p => p.refresh(dateCutoff(SETTINGS)));
          activeIndex = Math.max(0, counts.findIndex(c => c > 0));
          agendaEl.replaceChildren(...previews.map(p => p.body));
          syncCtrl.persistSession();
          const diffDetails = formatScheduleDiffDetails(scheduleDiff);
          setStatus('success', diffDetails
            ? tr('collection.scheduleChanges', { details: diffDetails })
            : tr('collection.readyStatus'));
        }
      } catch (error) {
        if (!isCurrent()) return;
        hasCollectError = true;
        retryBtn.hidden = false;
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
          const hasData = runMode === 'exams' ? examPreviews.length > 0 : weeks.length > 0;
          (hasData ? syncBtn : retryBtn).focus();
        }
      }
    })();

    activeCollectPromise = runPromise;
    return runPromise;
  }

  retryBtn.addEventListener('click', () => { collect(); });
  recollectBtn.addEventListener('click', () => { collect(); });
  termSelect?.addEventListener('change', () => {
    selectedTermId[mode] = termSelect.value;
    if (mode === 'classes') selectedStartIso = '';
  });
  startWeekSelect?.addEventListener('change', () => {
    selectedStartIso = startWeekSelect.value;
  });
  applyScopeBtn?.addEventListener('click', () => {
    if (collecting || syncCtrl.isBusy()) return;
    collect();
  });

  autoColorBtn.addEventListener('click', async () => {
    const items = (mode === 'exams' ? allEligibleExams() : allEligibleClasses())
      .filter(item => item.code && !colorForClass(item, SETTINGS).assigned);
    if (!items.length) return;
    const count = autoAssignSubjectColors(SETTINGS, items);
    if (!count) return;
    previewDiffMap = Object.create(null);
    refreshCurrentPreviews(false);
    setStatus('success', tr('collection.autoColorDone', { count }));
    await saveSettings(SETTINGS);
  });

  async function switchMode(nextMode) {
    if (mode === nextMode || syncCtrl.isBusy()) return;
    const wasCollecting = collecting;
    const hadError = hasCollectError;
    closeFloatingPopovers();
    resetFilter();
    mode = nextMode;
    previewDiffMap = Object.create(null);
    const targetPreviews = nextMode === 'exams' ? examPreviews : previews;
    if (targetPreviews.length) {
      if (wasCollecting || activeCollectPromise) {
        const switchId = ++collectRunId;
        abortController?.abort();
        const prev = activeCollectPromise;
        if (prev) await prev.catch(() => {});
        if (switchId !== collectRunId || mode !== nextMode) return;
      }
      collecting = false;
      hasCollectError = false;
      retryBtn.hidden = true;
      surveyTabId = null;
      returnToSurveyBtn.hidden = true;
      activeIndex = 0;
      agendaEl.replaceChildren(...targetPreviews.map(p => p.body));
      refreshCurrentPreviews(false);
      if (wasCollecting || hadError) {
        setStatus('success', tr(nextMode === 'exams' ? 'exam.statusReady' : 'collection.readyStatus'));
      }
    } else {
      collect();
    }
  }

  modeClassesBtn.addEventListener('click', () => { switchMode('classes'); });
  modeExamsBtn.addEventListener('click', () => { switchMode('exams'); });

  downloadAllBtn.addEventListener('click', () => {
    const items = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    if (downloadAllBtn.disabled || !items.length) return;
    exportModal.open();
  });

  previewDiffBtn.addEventListener('click', () => { syncCtrl.previewDiff(); });
  syncBtn.addEventListener('click', () => { syncCtrl.startSync(); });

  const snap = await syncCtrl.readSessionSnapshot();
  if (snap && (mode === 'exams' ? snap.examTabs?.length : snap.weeks?.length)) {
    weeks = Array.isArray(snap.weeks) ? snap.weeks : [];
    examTabs = Array.isArray(snap.examTabs) ? snap.examTabs : [];
    if (snap.scope?.portalOptions) {
      portalOptions = {
        classes: snap.scope.portalOptions.classes || { terms: [], weeks: [] },
        exams: snap.scope.portalOptions.exams || { terms: [] }
      };
    }
    if (snap.scope?.selectedTermId) {
      selectedTermId = {
        classes: snap.scope.selectedTermId.classes || '',
        exams: snap.scope.selectedTermId.exams || ''
      };
    }
    if (typeof snap.scope?.selectedStartIso === 'string') selectedStartIso = snap.scope.selectedStartIso;
    if (Number.isInteger(snap.scope?.scopeWeeksCount)) {
      scopeWeeksCount = Math.min(20, Math.max(1, snap.scope.scopeWeeksCount));
      if (scopeWeeksInput) scopeWeeksInput.value = String(scopeWeeksCount);
    }
    syncCtrl.hydrateSyncedPayloads(snap);
    const cutoff = dateCutoff(SETTINGS);
    recomputeCrossOverlaps();
    previews = weeks.map((w, i) => createWeekPreview(w, i, viewCtx));
    previews.forEach(p => p.refresh(cutoff));
    examPreviews = examTabs.map(tab => createExamPreview(tab, viewCtx));
    examPreviews.forEach(p => p.refresh(cutoff));
    const activeList = mode === 'exams' ? examPreviews : previews;
    const firstNonEmpty = activeList.findIndex(p => p.eligibleCount() > 0);
    activeIndex = Math.max(0, firstNonEmpty);
    agendaEl.replaceChildren(...activeList.map(p => p.body));
    collecting = false;
    currentStep = 2;
    setStatus('success', tr('collection.restoredSession', { age: formatAge(snap.ts) }));
    render();
    return;
  }

  await collect();
}

Object.assign(globalThis, { vietnamDate, offsetCalendarDate, SETTINGS });
startWorkspace();
