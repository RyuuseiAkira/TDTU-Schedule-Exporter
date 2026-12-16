// popup.js — 320px toolbar popup coordinator.
import { PORTAL_URL } from './lib/config.mjs';
import {
  applyRawSettings, dateCutoff, eligibleDate, ext, h, isBlacklisted, isExcluded, isValidIsoDate,
  loadSettings, markUIFeedback, offsetCalendarDate, sanitizeClass, sanitizeSettings, saveSettings,
  schedulePage, SETTINGS, toStorageSettings
} from './lib/shared.mjs';
import { applyLanguage, classCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot } from './lib/icons.mjs';
import { sanitizeExamSchedule, scrapeExamSchedule, scrapeWeeklyCalendar } from './lib/scrapers.mjs';
import { buildGoogleEvents, weekRange } from './lib/export.mjs';
import {
  applyAppearancePrefs, bindExportActions, bindSystemThemeListener, clearActionBadgeIf,
  fmtShortIso, hydrateVersionBadges, wireExportDialog, wireSegmentedKeys
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { loadCachedSchedule } from './lib/analytics.mjs';
import { coversToday, requestCachedScheduleSave } from './lib/schedule-cache.mjs';
import { reportDiagnostic } from './lib/diagnostics.mjs';
import {
  renderPopupExamView, renderPopupScheduleView, renderStaleNotice, renderUpNextCard
} from './lib/popup-cards.mjs';
import { createPopupSyncController } from './lib/popup-sync.mjs';

hydrateIcons();
hydrateMascot();
hydrateVersionBadges();

const $ = id => document.getElementById(id);

let scheduleData = [];
let scheduleRange = null;
let examSchedule = null;
let activePage = 'outside';
let lastOverlapCount = 0;
let isReadingSchedule = false;
let isSavingMode = false;
let selectedDayKey = null;
let cachedSchedule = { updatedAt: 0, classes: [], exams: [] };
let scheduleAlert = null;
let lastSavedSnapshot = '';

function snapshotSettings(s) {
  return JSON.stringify(toStorageSettings(s));
}

async function saveLocalSettings(next = SETTINGS) {
  const prevSnapshot = lastSavedSnapshot;
  lastSavedSnapshot = snapshotSettings(next);
  try {
    const saved = await saveSettings(next);
    lastSavedSnapshot = snapshotSettings(saved);
    return saved;
  } catch (err) {
    lastSavedSnapshot = prevSnapshot;
    throw err;
  }
}

function visibleData() { return scheduleData.filter(c => !isExcluded(c, null, SETTINGS)); }

function visibleExams() {
  if (!examSchedule) return [];
  const cutoff = dateCutoff(SETTINGS);
  return examSchedule.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam, SETTINGS));
}

const els = {
  statusBanner: $('statusBanner'), statusDot: $('statusDot'), statusText: $('statusText'),
  fetchBtn: $('fetchBtn'), exportBtns: $('exportBtns'), exportICS: $('exportICS'),
  exportExcel: $('exportExcel'), exportPNG: $('exportPNG'), downloadBtn: $('downloadBtn'),
  downloadBtnLabel: $('downloadBtnLabel'), exportDialog: $('exportDialog'),
  exportDialogHint: $('exportDialogHint'), scheduleContainer: $('scheduleContainer'),
  scheduleLabelText: $('scheduleLabelText'), scheduleLabelSuffix: $('scheduleLabelSuffix'),
  classList: $('classList'), countBadge: $('countBadge'), overlapWarn: $('overlapWarn'),
  colorHint: $('colorHint'), weekStrip: $('weekStrip'), allDaysBtn: $('allDaysBtn'),
  dayViewHint: $('dayViewHint'), notOnPortal: $('notOnPortal'), openPortalBtn: $('openPortalBtn'),
  syncGoogleBtn: $('syncGoogle'), cancelSyncBtn: $('cancelSyncBtn'), syncStatusEl: $('syncStatus'),
  modeAutoBtn: $('modeAutoBtn'), modeManualBtn: $('modeManualBtn'),
  autoWeeksBadge: $('autoWeeksBadge'), upNextCard: $('upNextCard'), upNextTop: $('upNextTop'),
  upNextLabel: $('upNextLabel'), upNextBadge: $('upNextBadge'), upNextName: $('upNextName'),
  upNextMeta: $('upNextMeta'), upNextTime: $('upNextTime'), upNextRoom: $('upNextRoom'),
  todayRemainingWrap: $('todayRemainingWrap'), todayRemainingToggle: $('todayRemainingToggle'),
  todayRemainingList: $('todayRemainingList'), nextExamLine: $('nextExamLine'),
  staleCacheNotice: $('staleCacheNotice'), staleCacheText: $('staleCacheText'),
  staleCacheRefreshBtn: $('staleCacheRefreshBtn')
};

const renderUpNext = () => renderUpNextCard({ els, cachedSchedule, settings: SETTINGS, actionApi: ext.action });
const renderStale = () => renderStaleNotice({ els, cachedSchedule, scheduleAlert, settings: SETTINGS });

async function cacheReadSchedule(options) {
  const cache = await requestCachedScheduleSave(options);
  if (!cache) return;
  cachedSchedule = cache;
  if (coversToday(options.replaceRanges)) clearStaleAlertIfFresh(cache, { clearChanges: true });
  renderUpNext();
  renderStale();
}

function clearStaleAlertIfFresh(cache, { clearChanges = false } = {}) {
  if (clearChanges && scheduleAlert?.kind === 'changes') {
    scheduleAlert = null;
    ext.storage?.local?.remove?.('scheduleAlert')?.catch?.(() => {});
    clearActionBadgeIf(cur => cur === '!');
    return;
  }
  if (scheduleAlert?.kind !== 'stale') return;
  const freshnessDays = Number(SETTINGS.freshnessDays) || 0;
  const thresholdMs = freshnessDays * 86400000;
  const updatedAt = cache?.classesUpdatedAt ?? cache?.updatedAt;
  if (updatedAt > 0 && (freshnessDays <= 0 || (Date.now() - updatedAt) < thresholdMs)) {
    scheduleAlert = null;
    ext.storage?.local?.remove?.('scheduleAlert')?.catch?.(() => {});
    clearActionBadgeIf(cur => cur === '•');
  }
}

function setStatus(type, msg) {
  const changed = els.statusText.textContent !== msg;
  els.statusBanner.hidden = false;
  els.statusBanner.className = 'status-banner ' + type;
  els.statusText.textContent = msg;
  els.statusDot.className = 'dot';
  if (changed && (type === 'success' || type === 'error')) markUIFeedback(els.statusBanner);
}

const colorPopover = createColorPopover({
  popover: $('colorPopover'),
  grid: $('colorPopoverGrid'),
  titleEl: $('colorPopoverTitle'),
  closeBtn: $('colorPopoverClose'),
  persistSettings: saveLocalSettings,
  onSaveError: () => setStatus('error', tr('settings.saveFailed')),
  onSaved: () => {
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
  }
});

const exportModal = wireExportDialog({
  dialog: els.exportDialog,
  trigger: els.downloadBtn,
  primaryBtn: els.exportICS,
  shouldRestoreFocus: () => !els.exportBtns.hidden
});

bindExportActions({
  dialog: els.exportDialog,
  icsBtn: els.exportICS,
  csvBtn: els.exportExcel,
  pngBtn: els.exportPNG,
  getContext: format => {
    const isExam = examSchedule !== null;
    const items = isExam ? visibleExams() : visibleData();
    if (format !== 'png') return { isExam, items, settings: SETTINGS };
    const range = weekRange(scheduleData);
    const title = range
      ? tr('popup.weekTitle', { from: fmtShortIso(range.from), to: fmtShortIso(offsetCalendarDate(range.to, -1)) })
      : tr('popup.scheduleLabel');
    return { isExam, items, range, title, subtitle: classCount(items.length), settings: SETTINGS, pngTheme: SETTINGS.pngTheme };
  },
  onStatus: setStatus
});

const syncCtrl = createPopupSyncController({
  els,
  getState: () => ({ examSchedule, scheduleData, scheduleRange, visibleData, visibleExams, settings: SETTINGS }),
  onSyncRunningChange: () => syncModeToggleUI(),
  setStatus,
  onSettingsRefreshed: () => {
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
  }
});

function showGuideMessage() {
  let g = $('guideMsg');
  if (g) { g.hidden = false; return; }
  g = h('div', { id: 'guideMsg', class: 'guide-msg', text: tr('popup.portalHint') });
  els.fetchBtn.parentElement.insertBefore(g, els.fetchBtn);
}

function hideGuideMessage() {
  const g = $('guideMsg');
  if (g) g.hidden = true;
}

function renderExamSchedule() {
  lastOverlapCount = 0;
  renderPopupExamView({
    els,
    exams: visibleExams(),
    totalCount: examSchedule.exams.length,
    cachedSchedule,
    settings: SETTINGS,
    isReadingSchedule,
    colorPopover
  });
}

function renderSchedule(all) {
  const res = renderPopupScheduleView({
    els,
    all,
    selectedDayKey,
    cachedSchedule,
    settings: SETTINGS,
    isReadingSchedule,
    colorPopover,
    onSelectDay: selectScheduleDay,
    onColorsAssigned: () => { if (scheduleData.length) renderSchedule(scheduleData); },
    persistSettings: saveLocalSettings,
    onSaveError: () => setStatus('error', tr('settings.saveFailed'))
  });
  lastOverlapCount = res.overlapCount;
}

function syncModeToggleUI() {
  const auto = Boolean(SETTINGS.automaticTimetable);
  const busy = isReadingSchedule || isSavingMode || syncCtrl.isRunning();
  els.modeAutoBtn.setAttribute('aria-pressed', String(auto));
  els.modeManualBtn.setAttribute('aria-pressed', String(!auto));
  els.modeAutoBtn.disabled = busy;
  els.modeManualBtn.disabled = busy;
  els.fetchBtn.disabled = busy;
  els.staleCacheRefreshBtn.disabled = busy;
  els.autoWeeksBadge.hidden = !auto || activePage === 'exam';
  els.autoWeeksBadge.textContent = tr('popup.autoWeeksBadge', { count: SETTINGS.weeksToCollect });
}

async function setPopupAutoMode(enabled) {
  if (isReadingSchedule || isSavingMode || syncCtrl.isRunning() || Boolean(SETTINGS.automaticTimetable) === enabled) return;
  isSavingMode = true;
  syncModeToggleUI();
  try {
    await saveLocalSettings({ ...SETTINGS, automaticTimetable: enabled });
  } catch {
    reportDiagnostic('settings.save-failed');
    setStatus('error', tr('settings.saveFailed'));
    return;
  } finally {
    isSavingMode = false;
    syncModeToggleUI();
  }
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (tab?.url) activePage = schedulePage(tab.url);
  hideGuideMessage();
  if (enabled && (scheduleData.length || examSchedule)) {
    clearScheduleView();
    return;
  }
  updateWorkflow(examSchedule || scheduleData.length ? 'ready' : activePage);
}

function updateWorkflow(stage, { preserveStatus = false } = {}) {
  const ready = stage === 'ready';
  const exams = stage === 'exam' || (ready && examSchedule !== null);
  $('workflowStep').textContent = ready ? tr('popup.stepReady') : tr('popup.step1');
  const title = $('workflowTitle');
  const hint = $('workflowHint');
  const cutoff = $('dateCutoff');
  const cutoffIso = dateCutoff(SETTINGS);
  cutoff.hidden = !ready || !cutoffIso;
  cutoff.textContent = tr('common.fromDate', { date: cutoffIso });
  els.weekStrip.hidden = !ready || exams;
  $('dayViewTools').hidden = !ready || exams;
  els.dayViewHint.hidden = !ready || exams || !selectedDayKey;
  syncModeToggleUI();

  if (!ready && SETTINGS.automaticTimetable) {
    title.textContent = tr(activePage === 'exam' ? 'popup.autoExamTitle' : 'popup.autoTitle');
    hint.textContent = tr(activePage === 'exam' ? 'popup.autoExamHint' : 'collection.signInPrompt');
    els.notOnPortal.hidden = true;
    els.fetchBtn.hidden = false;
    els.fetchBtn.textContent = tr('popup.startAutoBtn');
    setStatus('idle', tr(activePage === 'exam' ? 'exam.statusIdle' : 'popup.statusIdle'));
    document.body.dataset.stage = stage;
    document.body.dataset.page = activePage;
    return;
  }
  if (exams) {
    const kindKeys = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };
    title.textContent = ready
      ? [tr(kindKeys[examSchedule.kind] || 'exam.title'), examSchedule.termName].filter(Boolean).join(' · ')
      : tr('exam.getBtn');
    hint.textContent = tr(ready ? 'exam.hintReview' : 'exam.hintSelect');
  } else {
    title.textContent = ready
      ? (() => {
          const r = weekRange(scheduleData);
          return r
            ? tr('popup.weekTitle', { from: fmtShortIso(r.from), to: fmtShortIso(offsetCalendarDate(r.to, -1)) })
            : tr('popup.scheduleLabel');
        })()
      : stage === 'outside' ? tr('popup.openScheduleTitle')
      : stage === 'portal' ? tr('popup.portalTitle') : tr('popup.weeklyTitle');
    hint.textContent = ready
      ? tr('popup.readyHint')
      : stage === 'outside' ? tr('popup.openScheduleHint')
      : stage === 'portal' ? tr('popup.portalHint') : tr('popup.weeklyHint');
  }
  document.body.dataset.stage = stage;
  document.body.dataset.page = activePage;
  $('exportDivider').hidden = false;
  els.downloadBtn.hidden = false;
  els.exportPNG.hidden = exams;
  els.downloadBtnLabel.textContent = tr(exams ? 'popup.downloadExamBtn' : 'popup.downloadBtn');
  els.exportDialogHint.textContent = tr(exams ? 'dialog.hintExams' : 'dialog.hintWeek');
  els.notOnPortal.hidden = stage !== 'outside';
  els.fetchBtn.hidden = stage === 'outside';

  if (!ready) {
    setStatus('idle', tr(exams ? 'exam.statusIdle' : 'popup.statusIdle'));
    els.fetchBtn.textContent = tr(stage === 'portal' ? 'popup.checkPageBtn' : (exams ? 'exam.getBtn' : 'popup.getScheduleBtn'));
  } else {
    els.fetchBtn.textContent = tr('common.refresh');
    if (exams) {
      const hasExams = visibleExams().length > 0;
      if (!examSchedule.complete) setStatus('error', tr('exam.partialRead'));
      else setStatus(hasExams ? 'success' : 'idle', tr(hasExams ? 'exam.statusReady' : 'exam.allHidden'));
      els.syncGoogleBtn.disabled = !examSchedule.complete || !hasExams || isReadingSchedule || syncCtrl.isRunning();
    } else if (!preserveStatus) {
      if (!scheduleRange) setStatus('error', tr('popup.partialWeek'));
      else if (!lastOverlapCount) setStatus('success', tr('popup.statusReady'));
    }
    els.syncGoogleBtn.textContent = SETTINGS.clientId ? tr('popup.syncGoogleBtn') : tr('popup.connectGoogleBtn');
    $('syncCaption').textContent = SETTINGS.clientId ? tr('popup.syncCaptionConnected') : tr('popup.syncCaptionMissing');
  }
}

function setReadingState(reading) {
  isReadingSchedule = reading;
  const busy = reading || syncCtrl.isRunning();
  document.querySelectorAll('.week-day, #allDaysBtn').forEach(button => { button.disabled = reading; });
  document.querySelector('.timetable-panel').setAttribute('aria-busy', String(reading));
  els.fetchBtn.disabled = busy;
  els.staleCacheRefreshBtn.disabled = busy;
  syncModeToggleUI();
  const isExam = examSchedule !== null;
  const hasExportable = isExam ? visibleExams().length > 0 : visibleData().length > 0;
  els.syncGoogleBtn.disabled = busy || (isExam ? !examSchedule.complete || !visibleExams().length : !scheduleRange);
  els.exportICS.disabled = reading || !hasExportable;
  els.exportExcel.disabled = reading || !hasExportable;
  els.exportPNG.hidden = isExam;
  els.exportPNG.disabled = reading || isExam || !visibleData().length;
  els.downloadBtn.disabled = reading || !hasExportable;
  if (reading && els.exportDialog.open) els.exportDialog.close();
}

function clearScheduleView() {
  if (els.exportDialog.open) els.exportDialog.close();
  colorPopover.close(false);
  scheduleData = [];
  scheduleRange = null;
  examSchedule = null;
  selectedDayKey = null;
  lastOverlapCount = 0;
  els.classList.replaceChildren();
  els.countBadge.textContent = '0';
  els.scheduleLabelText.dataset.i18n = 'popup.scheduleLabel';
  els.scheduleLabelText.textContent = tr('popup.scheduleLabel');
  els.scheduleLabelSuffix.textContent = '';
  els.overlapWarn.hidden = true;
  els.colorHint.hidden = true;
  $('hiddenNote')?.remove();
  document.body.classList.remove('schedule-ready');
  els.scheduleContainer.classList.remove('visible');
  els.exportBtns.hidden = true;
  els.weekStrip.replaceChildren();
  els.weekStrip.hidden = true;
  $('dayViewTools').hidden = true;
  els.dayViewHint.hidden = true;
  updateWorkflow(activePage);
}

function selectScheduleDay(key) {
  if (isReadingSchedule) return;
  selectedDayKey = key;
  renderSchedule(scheduleData);
  els.scheduleContainer.open = true;
  els.classList.scrollTop = 0;
  const target = key === null ? els.allDaysBtn : document.querySelector('.week-day[data-date="' + key + '"]');
  target?.focus({ preventScroll: true });
  setStatus('idle', tr(key === null ? 'popup.statusAllWeek' : 'popup.statusOneDay'));
}

async function handleFetchClick() {
  if (isSavingMode || els.fetchBtn.disabled) return;
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  activePage = schedulePage(tab ? tab.url : '');
  if (SETTINGS.automaticTimetable) {
    await ext.tabs.create({ url: ext.runtime.getURL(activePage === 'exam' ? 'collection.html?mode=exams' : 'collection.html') });
    return;
  }
  if (activePage === 'outside') {
    els.notOnPortal.hidden = false;
    els.fetchBtn.hidden = true;
    setStatus('error', tr('popup.outsideError'));
    return;
  }
  if (activePage === 'portal') {
    showGuideMessage();
    setStatus('error', tr('popup.portalError'));
    return;
  }

  els.notOnPortal.hidden = true;
  hideGuideMessage();
  setReadingState(true);
  const readingExams = activePage === 'exam';
  els.fetchBtn.replaceChildren();
  if (readingExams) els.fetchBtn.textContent = tr('exam.reading');
  else els.fetchBtn.append(h('div', { class: 'spinner' }), document.createTextNode(' ' + tr('popup.readingWeekly')));
  setStatus('loading', tr(readingExams ? 'exam.reading' : 'popup.readingWeekly'));
  syncCtrl.hideStatus();

  try {
    const result = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      func: readingExams ? scrapeExamSchedule : scrapeWeeklyCalendar,
      args: readingExams ? [] : ['manual']
    });
    const rawData = result[0] && result[0].result;
    if (readingExams) {
      const exams = sanitizeExamSchedule(rawData);
      if (exams?.complete) {
        await cacheReadSchedule({ exams: exams.exams, replaceExamScopes: [{ termId: exams.termId, kind: exams.kind }] });
      }
      if (!exams?.exams.length) {
        clearScheduleView();
        setStatus('error', tr('exam.noneInTab'));
        els.fetchBtn.textContent = tr('popup.retryBtn');
        return;
      }
      scheduleData = [];
      scheduleRange = null;
      examSchedule = exams;
      renderExamSchedule();
      document.body.classList.add('schedule-ready');
      els.scheduleContainer.open = true;
      els.scheduleContainer.classList.add('visible');
      els.exportBtns.hidden = false;
      updateWorkflow('ready');
      return;
    }
    if (rawData && rawData.view === 'general') {
      clearScheduleView();
      $('workflowTitle').textContent = tr('popup.switchWeeklyTitle');
      $('workflowHint').textContent = tr('popup.switchWeeklyHint');
      setStatus('idle', tr('popup.switchWeeklyStatus'));
      els.fetchBtn.textContent = tr('popup.retryBtn');
      return;
    }
    const scraped = rawData?.classes || [];
    const data = scraped.slice(0, 200).map(sanitizeClass).filter(Boolean);
    if (!data.length) {
      clearScheduleView();
      setStatus('error', tr('popup.noDataError'));
      els.fetchBtn.disabled = false;
      els.fetchBtn.textContent = tr('popup.retryBtn');
      return;
    }
    selectedDayKey = null;
    examSchedule = null;
    scheduleData = data;
    const { from, last } = rawData;
    const verified = isValidIsoDate(from) && last === offsetCalendarDate(from, 6) && data.length === scraped.length &&
      data.every(cls => cls.exactDate && cls.exactDate >= from && cls.exactDate <= last);
    scheduleRange = verified ? { from, to: offsetCalendarDate(from, 7) } : null;
    if (scheduleRange) await cacheReadSchedule({ classes: data });
    renderSchedule(data);
    document.body.classList.add('schedule-ready');
    els.scheduleContainer.open = lastOverlapCount > 0 || !visibleData().length;
    updateWorkflow('ready', { preserveStatus: true });
    if (lastOverlapCount) setStatus('error', tr('popup.conflictStatus'));
    else if (!scheduleRange) setStatus('error', tr('popup.partialWeek'));
    else setStatus('success', tr('popup.loadedClasses', { count: classCount(visibleData().length) }));
    els.fetchBtn.disabled = false;
    els.exportBtns.hidden = false;
    els.scheduleContainer.classList.add('visible');
  } catch (err) {
    clearScheduleView();
    setStatus('error', tr('common.errorPrefix', { msg: err.message || tr('popup.readPageError') }));
    els.fetchBtn.disabled = false;
    els.fetchBtn.textContent = tr('popup.retryBtn');
  } finally {
    setReadingState(false);
  }
}

els.openPortalBtn.addEventListener('click', () => { ext.tabs.create({ url: PORTAL_URL }); window.close(); });
els.fetchBtn.addEventListener('click', handleFetchClick);
els.allDaysBtn.addEventListener('click', () => selectScheduleDay(null));
$('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());
els.modeAutoBtn.addEventListener('click', () => setPopupAutoMode(true));
els.modeManualBtn.addEventListener('click', () => setPopupAutoMode(false));
wireSegmentedKeys([els.modeAutoBtn, els.modeManualBtn]);

els.staleCacheRefreshBtn.addEventListener('click', async () => {
  if (isSavingMode || els.staleCacheRefreshBtn.disabled) return;
  if (scheduleAlert?.kind === 'changes') {
    scheduleAlert = null;
    await ext.storage?.local?.remove?.('scheduleAlert')?.catch?.(() => {});
    ext.action?.setBadgeText?.({ text: '' });
    await ext.tabs.create({ url: ext.runtime.getURL('collection.html') });
    return;
  }
  if (!els.fetchBtn.disabled && !els.fetchBtn.hidden) { els.fetchBtn.click(); return; }
  await ext.tabs.create({ url: ext.runtime.getURL(activePage === 'exam' ? 'collection.html?mode=exams' : 'collection.html') });
});

els.downloadBtn.addEventListener('click', () => {
  const hasItems = examSchedule !== null ? visibleExams().length > 0 : visibleData().length > 0;
  if (!els.downloadBtn.disabled && hasItems) exportModal.open();
});

ext.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  syncCtrl.handleStorageChange(ch);
  if (ch.scheduleAlert) { scheduleAlert = ch.scheduleAlert.newValue || null; renderStale(); }
  if (ch.cachedSchedule) {
    loadCachedSchedule().then(cache => {
      cachedSchedule = cache;
      clearStaleAlertIfFresh(cache);
      renderUpNext();
      renderStale();
      if (examSchedule) renderExamSchedule();
      else if (scheduleData.length) renderSchedule(scheduleData);
    });
  }
  if (ch.settings) {
    const incomingSnapshot = snapshotSettings(sanitizeSettings(ch.settings.newValue));
    if (incomingSnapshot === lastSavedSnapshot) return;
    lastSavedSnapshot = incomingSnapshot;
    loadSettings().then(() => {
      lastSavedSnapshot = snapshotSettings(SETTINGS);
      applyAppearancePrefs(SETTINGS);
      applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
      renderUpNext();
      renderStale();
      if (SETTINGS.automaticTimetable && (examSchedule || scheduleData.length)) { clearScheduleView(); return; }
      if (examSchedule) renderExamSchedule();
      else if (scheduleData.length) renderSchedule(scheduleData);
      updateWorkflow(examSchedule || scheduleData.length ? 'ready' : activePage);
    }).catch(() => {
      reportDiagnostic('settings.load-failed');
      setStatus('error', tr('settings.loadFailed'));
    });
  }
});

async function clearTransientActionBadge(alert) {
  await clearActionBadgeIf(
    current => current === '✓' || (current === '!' && alert?.kind !== 'exam-tomorrow' && alert?.kind !== 'changes'),
    { fallbackClear: alert?.kind !== 'stale' && alert?.kind !== 'exam-tomorrow' && alert?.kind !== 'changes' }
  );
}

Object.assign(globalThis, { SETTINGS, visibleData, buildGoogleEvents, setStatus, loadSettings });

(async function init() {
  const [stored, tabs, cache] = await Promise.all([
    ext.storage.local.get(['settings', 'syncStatus', 'syncJob', 'scheduleData', 'scheduleAlert']).catch(() => null),
    ext.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    loadCachedSchedule()
  ]);
  if (!stored) {
    reportDiagnostic('settings.load-failed');
    setStatus('error', tr('settings.loadFailed'));
    els.fetchBtn.disabled = els.modeAutoBtn.disabled = els.modeManualBtn.disabled = true;
    return;
  }
  await clearTransientActionBadge(stored?.scheduleAlert);
  cachedSchedule = cache;
  scheduleAlert = stored?.scheduleAlert || null;
  applyRawSettings(stored?.settings);
  lastSavedSnapshot = snapshotSettings(SETTINGS);
  applyAppearancePrefs(SETTINGS);
  bindSystemThemeListener(() => SETTINGS);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  renderUpNext();
  renderStale();
  activePage = schedulePage(tabs[0] ? tabs[0].url : '');
  updateWorkflow(activePage);
  syncCtrl.hydrate(stored);
  if (stored?.scheduleData !== undefined) ext.storage.local.remove('scheduleData');
})();
