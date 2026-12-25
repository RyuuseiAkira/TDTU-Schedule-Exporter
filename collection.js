// collection.js — dedicated full-tab Automatic Timetable & Exam Collection workspace coordinator.
import {
  applyRawSettings, autoAssignSubjectColors, colorForClass, dateCutoff, ext, h,
  loadSettings, markUIFeedback, offsetCalendarDate, sanitizeSettings,
  SETTINGS, toggleSkippedSession, toStorageSettings, vietnamDate
} from './lib/shared.mjs';
import { applyLanguage, examCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot, uiIcon } from './lib/icons.mjs';
import {
  applyAppearancePrefs, bindExportActions, bindSystemThemeListener, createLocalSettingsSaver,
  formatAge, hydrateVersionBadges, recoverExpiredSyncJob, snapshotSettings,
  wireExportDialog, wireSegmentedKeys
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { findExamClassOverlaps, indexExamClassOverlaps, loadCachedSchedule } from './lib/analytics.mjs';
import { createGridInspectPopover } from './lib/collection-grid.mjs';
import {
  createExamPreview, createWeekPreview, renderCrossOverlapsBanner,
  renderRailIndex, renderSkippedSessionsBar, renderWeekSummary
} from './lib/collection-views.mjs';
import { createCollectionScopeController } from './lib/collection-scope.mjs';
import { createCollectionRunner } from './lib/collection-runner.mjs';
import { createCollectionSync } from './lib/collection-sync.mjs';
import { createVaultUnlockDialog } from './lib/vault-unlock-dialog.mjs';
import { createTdtuAuthDialog } from './lib/tdtu-auth-dialog.mjs';
import { formatAccountLabel, toPublicSession } from './lib/tdtu-session.mjs';
import { MOBILE_API_SESSION_KEY } from './lib/config.mjs';
import { reportDiagnostic } from './lib/diagnostics.mjs';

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
    cancelCollectBtn: $('cancelCollectBtn'),
    cancelSyncBtn: $('cancelSyncBtn'), retryBtn: $('retryBtn'), statusActions: $('statusActions'),
    accountPill: $('accountPill'), accountName: $('accountName'), dualMajorBadge: $('dualMajorBadge'),
    signOutBtn: $('signOutBtn'), signInBtn: $('signInBtn'),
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
    collectProgressLabel: $('collectProgressLabel'),
    colorPopover: $('colorPopover'), gridInspectPopover: $('gridInspectPopover'),
    vaultUnlockDialog: $('vaultUnlockDialog'), tdtuAuthDialog: $('tdtuAuthDialog')
  };
}

async function startWorkspace() {
  const stored = await ext.storage.local.get(['settings', 'syncJob', 'syncHistory']).catch(() => null);
  if (!stored) {
    reportDiagnostic('settings.load-failed');
    $('workspace').dataset.phase = 'error';
    $('statusBanner').className = 'status-banner error';
    $('statusText').textContent = tr('settings.loadFailed');
    return;
  }
  applyRawSettings(stored?.settings);
  const settingsSaver = createLocalSettingsSaver(SETTINGS);
  const saveLocalSettings = next => settingsSaver.save(next);
  applyAppearancePrefs(SETTINGS);
  bindSystemThemeListener(() => SETTINGS);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  recoverExpiredSyncJob(stored?.syncJob);

  $('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());

  const els = collectDomRefs();
  let cachedSchedule = await loadCachedSchedule();
  let currentSession = null;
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
  let isSavingSkip = false;
  let isAssigningColors = false;
  let signingOut = false;
  let deferredSettingsReload = false;
  let deferredSessionReset = null;

  const vaultDialog = createVaultUnlockDialog({
    dialog: els.vaultUnlockDialog,
    form: $('vaultUnlockForm'),
    input: $('vaultUnlockPin'),
    errorEl: $('vaultUnlockError'),
    submitBtn: $('vaultUnlockSubmit'),
    manualBtn: $('vaultUnlockManual')
  });

  const authDialog = createTdtuAuthDialog({
    dialog: els.tdtuAuthDialog,
    form: $('tdtuAuthForm'),
    studentIdInput: $('authStudentId'),
    passwordInput: $('authPassword'),
    togglePasswordBtn: $('authTogglePassword'),
    saveVaultCheckbox: $('authSaveVault'),
    pinWrap: $('authPinWrap'),
    pinInput: $('authPin'),
    errorEl: $('authError'),
    submitBtn: $('authSubmitBtn'),
    cancelBtn: $('authCancelBtn')
  });

  function renderAccountPill(session) {
    currentSession = toPublicSession(session);
    if (!els.accountPill || !els.accountName) return;
    if (currentSession) {
      const label = formatAccountLabel(currentSession);
      els.accountName.textContent = label;
      els.accountPill.title = tr('account.signedInAs', { name: label });
      if (els.dualMajorBadge) els.dualMajorBadge.hidden = !currentSession.hasSecondMajor;
      els.accountPill.hidden = false;
      if (els.signInBtn) els.signInBtn.hidden = true;
    } else {
      els.accountName.textContent = '';
      els.accountPill.title = tr('account.notSignedIn');
      if (els.dualMajorBadge) els.dualMajorBadge.hidden = true;
      els.accountPill.hidden = true;
      if (els.signInBtn) els.signInBtn.hidden = false;
    }
  }

  async function hydrateAccountSession() {
    try {
      const res = await ext.runtime.sendMessage({ type: 'tdtu:session' });
      renderAccountPill(res?.authenticated ? res.session : null);
    } catch {
      renderAccountPill(null);
    }
  }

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
      els.collectProgressBar.value = 0;
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    els.collectProgressWrap.hidden = false;
    els.collectProgressBar.value = pct;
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
    ({ byClass: examClassClashByClass, byExam: examClassClashByExam } = indexExamClassOverlaps(overlaps));
    renderCrossOverlapsBanner(els.examClassClashBanner, overlaps);
  }

  const allEligibleClasses = () => previews.flatMap(p => p.eligibleClasses());
  const allEligibleExams = () => examPreviews.flatMap(p => p.eligibleExams());

  const colorPopover = createColorPopover({
    popover: els.colorPopover,
    grid: $('colorPopoverGrid'),
    titleEl: $('colorPopoverTitle'),
    closeBtn: $('colorPopoverClose'),
    persistSettings: saveLocalSettings,
    onSaveError: () => setStatus('error', tr('settings.saveFailed')),
    getRestoreFocus: item => item?.code
      ? els.agendaEl.querySelector(`.review-week-body:not([hidden]) .agenda-color-btn[data-code="${CSS.escape(item.code)}"]`)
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
    onRender: () => render(),
    onIdle: () => flushDeferredUpdates()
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
    if (isSavingSkip) return;
    isSavingSkip = true;
    gridInspector.close(false);
    const wasSynced = els.shell.dataset.phase === 'synced';
    const skipButtons = Array.from(els.agendaEl.querySelectorAll('.agenda-skip-btn'));
    skipButtons.forEach(btn => { btn.disabled = true; });
    try {
      const nextSettings = toStorageSettings(SETTINGS);
      toggleSkippedSession(nextSettings, cls);
      await saveLocalSettings(nextSettings);
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(wasSynced);
    } catch {
      reportDiagnostic('settings.save-failed');
      setStatus('error', tr('settings.saveFailed'));
    } finally {
      isSavingSkip = false;
      skipButtons.forEach(btn => { if (btn.isConnected) btn.disabled = false; });
    }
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
    const activeList = mode === 'exams' ? examPreviews : previews;
    activeList.forEach((p, idx) => {
      if (idx === activeIndex) p.renderView();
      else p.markDirty();
    });
    render();
  }

  runner = createCollectionRunner({
    els,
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
    authDialog,
    onSessionChange: renderAccountPill,
    hasSession: () => Boolean(currentSession),
    onExternalSignOut: () => clearWorkspaceForSignOut(),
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
    previews.forEach((p, idx) => {
      if (mode === 'classes' && idx === activeIndex) p.renderView();
      else p.markDirty();
    });
    examPreviews.forEach((p, idx) => {
      if (mode === 'exams' && idx === activeIndex) p.renderView();
      else p.markDirty();
    });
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

    els.modeClassesBtn.setAttribute('aria-pressed', String(mode === 'classes'));
    els.modeExamsBtn.setAttribute('aria-pressed', String(mode === 'exams'));
    els.modeClassesBtn.disabled = busySync || signingOut;
    els.modeExamsBtn.disabled = busySync || signingOut;
    els.retryBtn.disabled = signingOut;
    if (els.signInBtn) els.signInBtn.disabled = signingOut;
    if (els.signOutBtn) els.signOutBtn.disabled = signingOut || busySync;

    els.progressStage.hidden = !collecting && !hasCollectError && activeList.length > 0;
    els.skeletonList.hidden = !collecting || hasCollectError;
    if (!collecting || hasCollectError) els.collectProgressWrap.hidden = true;
    els.agendaEl.hidden = activeList.length === 0;
    els.viewSwitch.hidden = collecting || activeList.length === 0;
    els.viewAgendaBtn.setAttribute('aria-pressed', String(viewMode === 'agenda'));
    els.viewGridBtn.setAttribute('aria-pressed', String(viewMode === 'grid'));

    els.scheduleFilterBar.hidden = collecting || activeList.length === 0;
    els.filterConflictsBtn.setAttribute('aria-pressed', String(filterConflictsOnly));
    els.jumpTodayBtn.hidden = mode !== 'classes' || previews.length <= 1 || collecting;

    renderWeekSummary({ strip: els.weekSummaryStrip, mode, currentItem, collecting });
    renderSkippedSessionsBar({
      bar: els.skippedSessionsBar,
      mode,
      collecting,
      activeWeek: weeks[activeIndex],
      settings: SETTINGS,
      cutoff,
      persistSettings: saveLocalSettings,
      onRestored: () => {
        const wasSynced = els.shell.dataset.phase === 'synced';
        previewDiffMap = Object.create(null);
        refreshCurrentPreviews(wasSynced);
      },
      onSaveError: () => setStatus('error', tr('settings.saveFailed'))
    });
    els.examClassClashBanner.hidden = collecting || !activeList.length || !lastCrossOverlaps.length;
    els.weekInfoEl.hidden = !currentItem;
    els.cutoffEl.hidden = !cutoff || !activeList.length;
    els.cutoffEl.textContent = tr('common.fromDate', { date: cutoff });
    renderLastSynced();

    els.stepEls.forEach((el, idx) => {
      const isCurrent = !hasCollectError && idx === currentStep;
      el.classList.toggle('is-done', !hasCollectError && idx < currentStep);
      el.classList.toggle('is-current', isCurrent);
      el.classList.toggle('is-error', hasCollectError && idx === currentStep);
      if (isCurrent) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
    });

    if (mode === 'exams') {
      els.titleEl.textContent = currentItem
        ? [currentItem.label(), currentItem.termName].filter(Boolean).join(' · ')
        : hasCollectError ? tr('collection.incompleteTitle')
        : tr('exam.title');
    } else {
      els.titleEl.textContent = currentItem?.dates() || (
        hasCollectError ? tr('collection.incompleteTitle') :
        tr('collection.upcomingWeeks')
      );
    }

    const hideArrows = activeList.length <= 1;
    els.prevBtn.hidden = els.nextBtn.hidden = els.navControls.hidden = hideArrows;
    els.prevBtn.disabled = activeIndex === 0;
    els.nextBtn.disabled = activeIndex >= activeList.length - 1;

    if (currentItem) {
      currentItem.renderIfDirty?.();
      if (mode === 'exams') {
        const synced = syncCtrl.isExamTabSynced(activeIndex, cutoff);
        els.weekInfoEl.textContent = [examCount(currentItem.eligibleCount()), synced ? tr('collection.syncedBadge') : ''].filter(Boolean).join(' · ');
      } else {
        const pos = tr('collection.weekPos', { week: activeIndex + 1, total: previews.length });
        els.weekInfoEl.textContent = [pos, currentItem.countLabel(), syncCtrl.isWeekSynced(activeIndex, cutoff) ? tr('collection.syncedBadge') : '']
          .filter(Boolean).join(' · ');
      }
      activeList.forEach((entry, index) => { entry.body.hidden = index !== activeIndex; });
      if (animateSwitch) markUIFeedback(currentItem.body);
    }

    const hasData = activeList.length > 0;
    const hasCompleteExamTab = examTabs.some(tab => tab.complete);
    const allDone = mode === 'exams'
      ? (hasCompleteExamTab && examTabs.every((tab, idx) => !tab.complete || syncCtrl.isExamTabSynced(idx, cutoff)))
      : (weeks.length > 0 && weeks.every((_, idx) => syncCtrl.isWeekSynced(idx, cutoff)));

    els.syncBtnLabel.textContent = mode === 'exams' ? tr('exam.syncBtn') : tr('collection.syncAllBtn');
    els.syncHint.textContent = mode === 'exams' ? tr('exam.hintReview') : tr('collection.syncHint');
    const hideSync = !hasData || allDone || (mode === 'exams' && !hasCompleteExamTab);
    els.syncBtn.hidden = hideSync;
    els.syncBtn.disabled = collecting || busySync || hideSync;
    els.previewDiffBtn.hidden = els.syncBtn.hidden || !SETTINGS.clientId;
    els.previewDiffBtn.disabled = collecting || busySync || hideSync;
    els.syncHint.hidden = els.syncBtn.hidden;
    els.syncBlock.hidden = els.syncBtn.hidden;

    const activeEligible = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    const hasUncolored = activeEligible.some(item => item.code && !colorForClass(item, SETTINGS).assigned);
    els.railTools.hidden = !hasData || collecting;
    els.downloadAllBtn.hidden = false;
    els.downloadAllLabel.textContent = tr(mode === 'exams' ? 'collection.downloadExamsBtn' : 'collection.downloadAllBtn');
    els.exportDialogHint.textContent = tr(mode === 'exams' ? 'dialog.hintExams' : 'dialog.hintAllWeeks');
    els.downloadAllBtn.disabled = activeEligible.length === 0;

    const hidePng = mode === 'exams' || !weeks[activeIndex];
    const disablePng = hidePng || !previews[activeIndex]?.eligibleCount();
    els.exportPNGBtn.hidden = hidePng;
    els.exportPNGBtn.disabled = disablePng;
    els.pngThemeRow.hidden = hidePng;
    els.pngThemeDarkBtn.hidden = els.pngThemeLightBtn.hidden = hidePng;
    els.pngThemeDarkBtn.disabled = els.pngThemeLightBtn.disabled = disablePng;

    els.recollectBtn.disabled = collecting || busySync;
    els.autoColorBtn.hidden = !hasData || collecting || !hasUncolored;
    els.autoColorBtn.disabled = collecting || busySync || isAssigningColors;
    scopeCtrl.render();

    els.cancelCollectBtn.hidden = !collecting;
    els.cancelSyncBtn.hidden = !syncCtrl.isSyncing();
    els.statusActions.hidden = els.cancelCollectBtn.hidden && els.cancelSyncBtn.hidden && els.retryBtn.hidden;
    els.shell.dataset.phase = hasCollectError ? 'error' : collecting ? 'collecting' : allDone ? 'synced' : 'ready';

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
  function reloadSettingsAndPreviews() {
    const wasSynced = els.shell.dataset.phase === 'synced';
    const prevDefaultView = SETTINGS.defaultViewMode;
    const prevDefaultPng = SETTINGS.pngTheme;
    const prevWeeksToCollect = SETTINGS.weeksToCollect;
    previewDiffMap = Object.create(null);
    loadSettings().then(() => {
      settingsSaver.setSnapshot(SETTINGS);
      if (SETTINGS.defaultViewMode !== prevDefaultView) {
        viewMode = SETTINGS.defaultViewMode === 'grid' ? 'grid' : 'agenda';
      }
      if (SETTINGS.pngTheme !== prevDefaultPng) setPngTheme(SETTINGS.pngTheme);
      if (SETTINGS.weeksToCollect !== prevWeeksToCollect) scopeCtrl.syncWeeksFromSettings();
      applyAppearancePrefs(SETTINGS);
      applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
      renderAccountPill(currentSession);
      renderLastSynced();
      if (!weeks.length && !examTabs.length) { render(); return; }
      refreshCurrentPreviews(wasSynced);
    }).catch(() => {
      reportDiagnostic('settings.load-failed');
      setStatus('error', tr('settings.loadFailed'));
    });
  }

  function flushDeferredUpdates() {
    if (syncCtrl.isBusy()) return;
    if (deferredSessionReset) {
      const pending = deferredSessionReset;
      deferredSessionReset = null;
      deferredSettingsReload = false;
      clearWorkspaceForSignOut(pending);
      return;
    }
    if (deferredSettingsReload) {
      deferredSettingsReload = false;
      reloadSettingsAndPreviews();
    }
  }

  function clearWorkspaceForSignOut({ nextSession = null, statusMsg = tr('account.signedOut') } = {}) {
    closeFloatingPopovers();
    resetFilter();
    runner.markSignedOut();
    weeks = [];
    previews = [];
    examTabs = [];
    examPreviews = [];
    activeIndex = 0;
    lastCrossOverlaps = [];
    examClassClashByClass = new Map();
    examClassClashByExam = new Map();
    previewDiffMap = Object.create(null);
    syncCtrl.clearSyncedPayloads('all');
    scopeCtrl.hydrateSnapshot({
      portalOptions: {
        classes: { terms: [], weeks: [] },
        exams: { terms: [] }
      },
      selectedTermId: { classes: '', exams: '' },
      requestedExamTermId: '',
      selectedStartIso: ''
    });
    scopeCtrl.syncWeeksFromSettings();
    els.agendaEl.replaceChildren();
    renderAccountPill(nextSession);
    setStatus('idle', statusMsg);
    render();
  }

  els.prevBtn.addEventListener('click', () => changeIndex(-1));
  els.nextBtn.addEventListener('click', () => changeIndex(1));
  els.signOutBtn?.addEventListener('click', async () => {
    if (signingOut || syncCtrl.isBusy()) return;
    signingOut = true;
    clearWorkspaceForSignOut();
    try {
      await ext.runtime.sendMessage({ type: 'tdtu:logout' }).catch(() => {});
      reportDiagnostic('auth.logout');
    } finally {
      signingOut = false;
      render();
    }
  });
  els.signInBtn?.addEventListener('click', async () => {
    if (signingOut || runner.isCollecting() || syncCtrl.isBusy()) return;
    const authRes = await authDialog.requestSignIn();
    if (authRes?.ok) {
      renderAccountPill(authRes.session);
      await runner.collect();
    }
  });
  els.cancelCollectBtn.addEventListener('click', () => runner.cancel());
  els.cancelSyncBtn.addEventListener('click', () => syncCtrl.cancelSync());
  els.retryBtn.addEventListener('click', () => { if (!signingOut) runner.collect(); });
  els.recollectBtn.addEventListener('click', () => { if (!signingOut) runner.collect(); });
  els.applyScopeBtn?.addEventListener('click', () => { if (!signingOut && !runner.isCollecting() && !syncCtrl.isBusy()) runner.collect(); });
  els.modeClassesBtn.addEventListener('click', () => { if (!signingOut) runner.switchMode('classes'); });
  els.modeExamsBtn.addEventListener('click', () => { if (!signingOut) runner.switchMode('exams'); });
  els.downloadAllBtn.addEventListener('click', () => {
    const items = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    if (!els.downloadAllBtn.disabled && items.length) exportModal.open();
  });
  els.previewDiffBtn.addEventListener('click', () => syncCtrl.previewDiff());
  els.syncBtn.addEventListener('click', () => syncCtrl.startSync());
  els.autoColorBtn.addEventListener('click', async () => {
    if (isAssigningColors || els.autoColorBtn.disabled) return;
    const items = (mode === 'exams' ? allEligibleExams() : allEligibleClasses())
      .filter(item => item.code && !colorForClass(item, SETTINGS).assigned);
    if (!items.length) return;
    const nextSettings = toStorageSettings(SETTINGS);
    const count = autoAssignSubjectColors(nextSettings, items);
    if (!count) return;
    isAssigningColors = true;
    els.autoColorBtn.disabled = true;
    try {
      await saveLocalSettings(nextSettings);
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(false);
      setStatus('success', tr('collection.autoColorDone', { count }));
    } catch {
      reportDiagnostic('settings.save-failed');
      setStatus('error', tr('settings.saveFailed'));
    } finally {
      isAssigningColors = false;
      els.autoColorBtn.disabled = runner.isCollecting() || syncCtrl.isBusy();
    }
  });

  window.addEventListener('pagehide', () => runner.cancel());

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (runner.isCollecting() || els.exportDialog.open || els.vaultUnlockDialog?.open || els.tdtuAuthDialog?.open) return;
    if (colorPopover.isOpen() || gridInspector.isOpen()) return;
    const target = event.target;
    if (target?.closest?.('input, textarea, select, [contenteditable], dialog, [role="dialog"]')) return;
    if (event.key === '[') {
      event.preventDefault();
      changeIndex(-1);
    } else if (event.key === ']') {
      event.preventDefault();
      changeIndex(1);
    } else if ((event.key === 'g' || event.key === 'G') && (mode === 'classes' ? previews.length > 0 : examPreviews.length > 0)) {
      event.preventDefault();
      setViewMode(viewMode === 'grid' ? 'agenda' : 'grid');
    }
  });

  if (ext.storage?.onChanged?.addListener) {
    ext.storage.onChanged.addListener((ch, area) => {
      if (area === 'session') {
        if (ch[MOBILE_API_SESSION_KEY]) {
          const nextRaw = ch[MOBILE_API_SESSION_KEY].newValue;
          const prevRaw = ch[MOBILE_API_SESSION_KEY].oldValue;
          const prevMssv = currentSession?.mssv || toPublicSession(prevRaw)?.mssv || '';
          const nextPub = toPublicSession(nextRaw);
          const nextMssv = nextPub?.mssv || '';
          const switchedAccount = Boolean(nextMssv && prevMssv && nextMssv !== prevMssv);
          if (switchedAccount && !signingOut) {
            const statusMsg = tr('account.signedInAs', { name: formatAccountLabel(nextPub) });
            if (syncCtrl.isBusy()) {
              deferredSessionReset = { nextSession: nextRaw, statusMsg };
              renderAccountPill(nextRaw);
            } else {
              clearWorkspaceForSignOut({ nextSession: nextRaw, statusMsg });
            }
          } else if (!nextRaw && (prevMssv || Boolean(prevRaw)) && !signingOut) {
            if (syncCtrl.isBusy() || runner.isCollecting()) {
              deferredSessionReset = { nextSession: null, statusMsg: tr('account.signedOut') };
              renderAccountPill(null);
            } else {
              clearWorkspaceForSignOut();
            }
          } else if (!signingOut) {
            renderAccountPill(nextRaw || null);
          }
        }
        return;
      }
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
        const incomingSnapshot = snapshotSettings(sanitizeSettings(ch.settings.newValue));
        if (incomingSnapshot === settingsSaver.getSnapshot()) return;
        settingsSaver.setSnapshot(incomingSnapshot);
        if (syncCtrl.isSyncing()) {
          deferredSettingsReload = true;
          const nextAppearance = sanitizeSettings(ch.settings.newValue);
          SETTINGS.uiTheme = nextAppearance.uiTheme;
          SETTINGS.minimalMode = nextAppearance.minimalMode;
          applyAppearancePrefs(SETTINGS);
          return;
        }
        reloadSettingsAndPreviews();
      }
    });
  }

  await hydrateAccountSession();

  const snap = await syncCtrl.readSessionSnapshot();
  if (snap) {
    const hasSnapWeeks = Array.isArray(snap.weeks) &&
      snap.weeks.some(w => Array.isArray(w?.classes) && w.classes.length > 0);
    const hasSnapExams = snap.scope?.requestedExamTermId !== undefined &&
      Array.isArray(snap.examTabs) && snap.examTabs.length > 0;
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
