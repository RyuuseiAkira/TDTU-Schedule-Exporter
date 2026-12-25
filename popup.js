// popup.js — 320px toolbar popup coordinator (TDTU Mobile API).
import { MOBILE_API_SESSION_KEY, POPUP_TERM_STATE_KEY } from './lib/config.mjs';
import {
  applyRawSettings, dateCutoff, eligibleDate, ext, h, isBlacklisted, isExcluded, isValidIsoDate,
  loadSettings, markUIFeedback, offsetCalendarDate, sanitizeClass, sanitizeSettings, SETTINGS
} from './lib/shared.mjs';
import { applyLanguage, classCount, tr } from './lib/i18n.mjs';
import { buildPreferredTermSummary, filterVisibleTerms, formatAutoTermLabel } from './lib/term-picker.mjs';
import { hydrateIcons, hydrateMascot } from './lib/icons.mjs';
import { buildGoogleEvents, weekRange } from './lib/export.mjs';
import {
  applyAppearancePrefs, bindExportActions, bindSecretReveal, bindSystemThemeListener,
  clearActionBadgeIf, createLocalSettingsSaver, fmtShortIso, hydrateVersionBadges, newJobId,
  snapshotSettings, wireExportDialog, wireSegmentedKeys
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { loadCachedSchedule } from './lib/analytics.mjs';
import { coversToday, requestCachedScheduleSave } from './lib/schedule-cache.mjs';
import { reportDiagnostic } from './lib/diagnostics.mjs';
import {
  renderPopupExamView, renderPopupScheduleView, renderStaleNotice, renderUpNextCard
} from './lib/popup-cards.mjs';
import { createPopupSyncController } from './lib/popup-sync.mjs';
import { createVaultUnlockDialog } from './lib/vault-unlock-dialog.mjs';
import { submitTdtuLogin } from './lib/tdtu-auth-dialog.mjs';
import { formatAccountLabel, isAuthFailureCode, localizeApiError, toPublicSession } from './lib/tdtu-session.mjs';
import {
  defaultVaultStatus, getPortalVaultStatus, VAULT_FAILURE_PREFIX, VAULT_STORAGE_KEY
} from './lib/portal-vault.mjs';

hydrateIcons();
hydrateMascot();
hydrateVersionBadges();

const $ = id => document.getElementById(id);

let activeKind = 'classes'; // 'classes' | 'exams'
let currentSession = null;
let vaultStatus = defaultVaultStatus();
let forceSignInPanel = false;
let scheduleData = [];
let scheduleRange = null;
let examTabs = [];
let activeExamTabIndex = 0;
let examSchedule = null;
let lastOverlapCount = 0;
let isReadingSchedule = false;
let isSigningIn = false;
let signingOut = false;
let activeRequestId = null;
let fetchRunId = 0;
let selectedDayKey = null;
let cachedSchedule = { updatedAt: 0, classes: [], exams: [] };
let scheduleAlert = null;
let popupPortalOptions = {
  classes: { terms: [], currentTermId: '' },
  exams: { terms: [], currentTermId: '' }
};
let selectedTermId = { classes: '', exams: '' };
const settingsSaver = createLocalSettingsSaver();
const saveLocalSettings = next => settingsSaver.save(next);

function canAutoUnlockVault() {
  return Boolean(
    SETTINGS.autoPortalLogin &&
    vaultStatus?.configured &&
    !vaultStatus.failed
  );
}

function shouldShowInlineSignIn() {
  if (currentSession) return false;
  if (forceSignInPanel) return true;
  return !canAutoUnlockVault();
}

function visibleData() { return scheduleData.filter(c => !isExcluded(c, null, SETTINGS)); }

function visibleExamsForTab(tab) {
  if (!tab || !Array.isArray(tab.exams)) return [];
  const cutoff = dateCutoff(SETTINGS);
  return tab.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam, SETTINGS));
}

function visibleExams() {
  return visibleExamsForTab(examSchedule);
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
  dayViewHint: $('dayViewHint'), examTabStrip: $('examTabStrip'),
  syncGoogleBtn: $('syncGoogle'), cancelSyncBtn: $('cancelSyncBtn'), syncStatusEl: $('syncStatus'),
  timetablePanel: $('timetablePanel'), kindClassesBtn: $('kindClassesBtn'), kindExamsBtn: $('kindExamsBtn'),
  popupTermRow: $('popupTermRow'), popupTermSelect: $('popupTermSelect'),
  openWorkspaceBtn: $('openWorkspaceBtn'),
  popupAccountBar: $('popupAccountBar'), popupAccountName: $('popupAccountName'),
  popupDualMajorBadge: $('popupDualMajorBadge'), popupSignOutBtn: $('popupSignOutBtn'),
  popupSignInPanel: $('popupSignInPanel'), popupSignInForm: $('popupSignInForm'),
  popupStudentId: $('popupStudentId'), popupPassword: $('popupPassword'),
  togglePopupPassword: $('togglePopupPassword'), popupSaveVault: $('popupSaveVault'),
  popupSignInError: $('popupSignInError'), popupSignInBtn: $('popupSignInBtn'),
  vaultUnlockDialog: $('vaultUnlockDialog'),
  upNextCard: $('upNextCard'), upNextTop: $('upNextTop'),
  upNextLabel: $('upNextLabel'), upNextBadge: $('upNextBadge'), upNextName: $('upNextName'),
  upNextMeta: $('upNextMeta'), upNextTime: $('upNextTime'), upNextRoom: $('upNextRoom'),
  todayRemainingWrap: $('todayRemainingWrap'), todayRemainingToggle: $('todayRemainingToggle'),
  todayRemainingList: $('todayRemainingList'), nextExamLine: $('nextExamLine'),
  staleCacheNotice: $('staleCacheNotice'), staleCacheText: $('staleCacheText'),
  staleCacheRefreshBtn: $('staleCacheRefreshBtn')
};

const popupPassReveal = bindSecretReveal({
  input: els.popupPassword,
  button: els.togglePopupPassword,
  showKey: 'settings.showPassword',
  hideKey: 'settings.hidePassword'
});

const vaultDialog = createVaultUnlockDialog({
  dialog: els.vaultUnlockDialog,
  form: $('vaultUnlockForm'),
  input: $('vaultUnlockPin'),
  errorEl: $('vaultUnlockError'),
  submitBtn: $('vaultUnlockSubmit'),
  manualBtn: $('vaultUnlockManual')
});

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

function setSignInError(msg = '') {
  els.popupSignInError.textContent = msg;
  els.popupSignInError.hidden = !msg;
}

function wipePopupPassword() {
  els.popupPassword.value = '';
  popupPassReveal.mask();
}

function renderAccountBar() {
  if (currentSession) {
    const label = formatAccountLabel(currentSession);
    els.popupAccountName.textContent = label;
    els.popupAccountBar.title = tr('account.signedInAs', { name: label });
    els.popupDualMajorBadge.hidden = !currentSession.hasSecondMajor;
    els.popupAccountBar.hidden = false;
  } else {
    els.popupAccountName.textContent = '';
    els.popupAccountBar.title = tr('account.notSignedIn');
    els.popupDualMajorBadge.hidden = true;
    els.popupAccountBar.hidden = true;
  }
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
  onSyncRunningChange: () => syncControlsUI(),
  setStatus,
  onSettingsRefreshed: () => {
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
  }
});

const EXAM_KIND_KEYS = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };

function renderExamTabStrip({ restoreFocus = false } = {}) {
  if (!examSchedule || examTabs.length <= 1) {
    els.examTabStrip.hidden = true;
    els.examTabStrip.replaceChildren();
    return;
  }
  const frag = document.createDocumentFragment();
  let activeBtn = null;
  examTabs.forEach((tab, idx) => {
    const isActive = idx === activeExamTabIndex;
    const btn = h('button', {
      type: 'button',
      class: 'exam-tab-pill',
      'aria-pressed': String(isActive),
      text: tr(EXAM_KIND_KEYS[tab.kind] || 'exam.title')
    });
    if (isActive) activeBtn = btn;
    btn.disabled = isReadingSchedule || syncCtrl.isRunning() || signingOut;
    btn.addEventListener('click', () => {
      if (idx === activeExamTabIndex || isReadingSchedule || syncCtrl.isRunning() || signingOut) return;
      activeExamTabIndex = idx;
      examSchedule = examTabs[activeExamTabIndex];
      renderExamSchedule({ restoreTabFocus: true });
      updateWorkflow('ready');
    });
    frag.appendChild(btn);
  });
  els.examTabStrip.replaceChildren(frag);
  els.examTabStrip.hidden = false;
  wireSegmentedKeys(els.examTabStrip.querySelectorAll('.exam-tab-pill'));
  if (restoreFocus && activeBtn && !activeBtn.disabled) {
    activeBtn.focus({ preventScroll: true });
  }
}

function renderExamSchedule({ restoreTabFocus = false } = {}) {
  lastOverlapCount = 0;
  renderExamTabStrip({ restoreFocus: restoreTabFocus });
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
  els.examTabStrip.hidden = true;
  els.examTabStrip.replaceChildren();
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

function normalizePopupPortalEntry(entry) {
  const terms = Array.isArray(entry?.terms) ? entry.terms : [];
  const currentTermId = typeof entry?.currentTermId === 'string' && entry.currentTermId
    ? entry.currentTermId
    : (terms.find(t => t?.selected)?.value || '');
  return { terms, currentTermId };
}

function savePopupTermState() {
  ext.storage?.session?.set?.({
    [POPUP_TERM_STATE_KEY]: {
      mssv: currentSession?.mssv || '',
      portalOptions: {
        classes: {
          terms: popupPortalOptions.classes.terms,
          currentTermId: popupPortalOptions.classes.currentTermId
        },
        exams: {
          terms: popupPortalOptions.exams.terms,
          currentTermId: popupPortalOptions.exams.currentTermId
        }
      },
      selectedTermId: { ...selectedTermId }
    }
  })?.catch?.(() => {});
}

function resetPopupTermState({ removeStorage = true } = {}) {
  popupPortalOptions = {
    classes: { terms: [], currentTermId: '' },
    exams: { terms: [], currentTermId: '' }
  };
  selectedTermId = { classes: '', exams: '' };
  els.popupTermSelect.dataset.sig = '';
  els.popupTermSelect.replaceChildren();
  els.popupTermSelect.value = '';
  els.popupTermRow.hidden = true;
  if (removeStorage) {
    ext.storage?.session?.remove?.(POPUP_TERM_STATE_KEY)?.catch?.(() => {});
  }
}

function renderPopupTermPicker() {
  const opts = popupPortalOptions[activeKind];
  const allTerms = Array.isArray(opts?.terms) ? opts.terms : [];
  const { terms, effectiveSelectedId } = filterVisibleTerms(allTerms, {
    mode: activeKind,
    currentTermId: opts?.currentTermId || '',
    selectedTermId: selectedTermId[activeKind],
    showPastSemesters: Boolean(SETTINGS.showPastSemesters)
  });
  els.popupTermRow.hidden = terms.length === 0;
  if (terms.length === 0) {
    if (els.popupTermSelect.dataset.sig !== '') {
      els.popupTermSelect.dataset.sig = '';
      els.popupTermSelect.replaceChildren();
    }
    return;
  }
  const autoLabel = formatAutoTermLabel(allTerms, opts?.currentTermId || '', tr);
  const sig = autoLabel + '|' + terms.map(t => t.value + ':' + (t.label || '')).join('|');
  if (els.popupTermSelect.dataset.sig !== sig) {
    els.popupTermSelect.dataset.sig = sig;
    const frag = document.createDocumentFragment();
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = autoLabel;
    frag.appendChild(autoOpt);
    for (const t of terms) {
      const opt = document.createElement('option');
      opt.value = t.value;
      opt.textContent = t.label || t.value;
      frag.appendChild(opt);
    }
    els.popupTermSelect.replaceChildren(frag);
  }
  if (els.popupTermSelect.value !== effectiveSelectedId) {
    els.popupTermSelect.value = effectiveSelectedId;
  }
  els.popupTermSelect.disabled = isReadingSchedule || isSigningIn || signingOut || syncCtrl.isRunning();
}

function applyPopupPortalOptions(kind, opts) {
  const terms = Array.isArray(opts?.terms) ? opts.terms : [];
  const sel = terms.find(t => t?.selected)?.value || '';
  const previousDefault = popupPortalOptions[kind]?.currentTermId || '';
  const hasPrevDefault = Boolean(previousDefault) && terms.some(t => t?.value === previousDefault);
  popupPortalOptions[kind] = {
    terms,
    currentTermId: (selectedTermId[kind] && hasPrevDefault) ? previousDefault : (opts?.currentTermId || sel)
  };
  if (selectedTermId[kind] && !terms.some(t => t?.value === selectedTermId[kind])) {
    selectedTermId[kind] = sel || '';
  }
  savePopupTermState();
  renderPopupTermPicker();
}

function syncControlsUI() {
  const busy = isReadingSchedule || isSigningIn || signingOut || syncCtrl.isRunning();
  els.kindClassesBtn.setAttribute('aria-pressed', String(activeKind === 'classes'));
  els.kindExamsBtn.setAttribute('aria-pressed', String(activeKind === 'exams'));
  els.kindClassesBtn.disabled = busy;
  els.kindExamsBtn.disabled = busy;
  els.popupTermSelect.disabled = busy;
  els.fetchBtn.disabled = busy;
  els.staleCacheRefreshBtn.disabled = busy;
  els.popupSignOutBtn.disabled = busy;
  els.openWorkspaceBtn.disabled = signingOut;

  const signInBusy = isSigningIn || signingOut;
  els.popupStudentId.disabled = signInBusy;
  els.popupPassword.disabled = signInBusy;
  els.togglePopupPassword.disabled = signInBusy;
  els.popupSaveVault.disabled = signInBusy;
  els.popupSignInBtn.disabled = signInBusy;
  els.popupSignInBtn.textContent = tr(isSigningIn ? 'auth.signingIn' : 'auth.signInBtn');

  els.examTabStrip.querySelectorAll('.exam-tab-pill').forEach(btn => { btn.disabled = busy; });
}

function updateWorkflow(stage, { preserveStatus = false } = {}) {
  const showSignIn = shouldShowInlineSignIn();
  renderAccountBar();
  els.popupSignInPanel.hidden = !showSignIn;
  els.timetablePanel.hidden = showSignIn;

  const ready = !showSignIn && stage === 'ready';
  const exams = activeKind === 'exams' || (ready && examSchedule !== null);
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
  els.examTabStrip.hidden = !ready || !exams || examTabs.length <= 1;
  renderPopupTermPicker();
  syncControlsUI();

  document.body.dataset.stage = showSignIn ? 'signin' : stage;
  document.body.dataset.page = exams ? 'exam' : 'schedule';

  if (showSignIn) {
    els.fetchBtn.hidden = true;
    els.exportBtns.hidden = true;
    if (!preserveStatus) {
      setStatus('idle', tr('collection.signInRequired'));
    }
    return;
  }

  els.fetchBtn.hidden = false;
  if (exams) {
    title.textContent = ready
      ? [tr(EXAM_KIND_KEYS[examSchedule.kind] || 'exam.title'), examSchedule.termName].filter(Boolean).join(' · ')
      : tr('popup.examsTitle');
    hint.textContent = tr(ready ? 'exam.hintReview' : 'popup.examsHint');
  } else {
    title.textContent = ready
      ? (() => {
          const r = weekRange(scheduleData);
          return r
            ? tr('popup.weekTitle', { from: fmtShortIso(r.from), to: fmtShortIso(offsetCalendarDate(r.to, -1)) })
            : tr('popup.scheduleLabel');
        })()
      : tr('popup.classesTitle');
    hint.textContent = tr(ready ? 'popup.readyHint' : 'popup.classesHint');
  }

  $('exportDivider').hidden = false;
  els.downloadBtn.hidden = false;
  els.exportPNG.hidden = exams;
  els.downloadBtnLabel.textContent = tr(exams ? 'popup.downloadExamBtn' : 'popup.downloadBtn');
  els.exportDialogHint.textContent = tr(exams ? 'dialog.hintExams' : 'dialog.hintWeek');

  if (!ready) {
    if (!preserveStatus) {
      setStatus('idle', tr(exams ? 'exam.statusIdle' : 'popup.statusIdle'));
    }
    els.fetchBtn.textContent = tr(exams ? 'popup.getExamsBtn' : 'popup.getThisWeekBtn');
  } else {
    els.fetchBtn.textContent = tr('common.refresh');
    if (exams) {
      const hasExams = visibleExams().length > 0;
      if (!preserveStatus) {
        if (!examSchedule.complete) setStatus('error', tr('exam.partialRead'));
        else setStatus(hasExams ? 'success' : 'idle', tr(hasExams ? 'exam.statusReady' : 'exam.allHidden'));
      }
      els.syncGoogleBtn.disabled = !examSchedule.complete || !hasExams || isReadingSchedule || syncCtrl.isRunning();
    } else if (!preserveStatus) {
      if (!scheduleRange) setStatus('error', tr('popup.partialWeek'));
      else if (lastOverlapCount) setStatus('error', tr('popup.conflictStatus'));
      else setStatus('success', tr('popup.statusReady'));
    }
    els.syncGoogleBtn.textContent = SETTINGS.clientId ? tr('popup.syncGoogleBtn') : tr('popup.connectGoogleBtn');
    $('syncCaption').textContent = SETTINGS.clientId ? tr('popup.syncCaptionConnected') : tr('popup.syncCaptionMissing');
  }
}

function setReadingState(reading) {
  isReadingSchedule = reading;
  const busy = reading || syncCtrl.isRunning() || signingOut;
  document.querySelectorAll('.week-day, #allDaysBtn').forEach(button => { button.disabled = reading; });
  els.timetablePanel.setAttribute('aria-busy', String(reading));
  syncControlsUI();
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

function clearScheduleView({ preserveStatus = false } = {}) {
  if (els.exportDialog.open) els.exportDialog.close();
  colorPopover.close(false);
  scheduleData = [];
  scheduleRange = null;
  examTabs = [];
  activeExamTabIndex = 0;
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
  els.examTabStrip.replaceChildren();
  els.examTabStrip.hidden = true;
  els.weekStrip.replaceChildren();
  els.weekStrip.hidden = true;
  $('dayViewTools').hidden = true;
  els.dayViewHint.hidden = true;
  updateWorkflow('idle', { preserveStatus });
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

function setActiveKind(nextKind) {
  if (isReadingSchedule || isSigningIn || signingOut || syncCtrl.isRunning() || activeKind === nextKind) return;
  activeKind = nextKind;
  if (scheduleData.length || examSchedule) {
    clearScheduleView();
  } else {
    updateWorkflow('idle');
  }
}

function clearPopupForSignOut({ statusMsg = tr('account.signedOut') } = {}) {
  fetchRunId++;
  wipePopupPassword();
  setSignInError('');
  if (activeRequestId) {
    const cancelId = activeRequestId;
    activeRequestId = null;
    ext.runtime?.sendMessage?.({ type: 'tdtu:cancel', requestId: cancelId })?.catch?.(() => {});
  }
  isReadingSchedule = false;
  els.timetablePanel.setAttribute('aria-busy', 'false');
  currentSession = null;
  forceSignInPanel = true;
  resetPopupTermState();
  clearScheduleView({ preserveStatus: true });
  setStatus('idle', statusMsg);
}

async function handleSignInSubmit(event) {
  event.preventDefault();
  if (isSigningIn || signingOut) return;

  const username = els.popupStudentId.value.trim();
  const password = els.popupPassword.value;
  const saveToVault = Boolean(els.popupSaveVault.checked);

  // Immediately wipe password from the DOM before validation return or async IPC.
  wipePopupPassword();
  setSignInError('');

  isSigningIn = true;
  syncControlsUI();
  if (username && password) setStatus('loading', tr('auth.signingIn'));

  let focusTarget = null;
  try {
    const res = await submitTdtuLogin({ username, password, saveToVault, pin: '' });
    if (signingOut) return;
    if (res.ok) {
      const prevMssv = currentSession?.mssv || '';
      const nextSession = toPublicSession(res.session);
      currentSession = nextSession;
      if (!prevMssv || (nextSession?.mssv && nextSession.mssv !== prevMssv)) {
        resetPopupTermState();
      }
      if (res.vault) vaultStatus = res.vault;
      forceSignInPanel = false;
      els.popupSaveVault.checked = false;
      setSignInError('');
      updateWorkflow('idle', { preserveStatus: true });
      setStatus('success', tr('popup.signedInStatus'));
      focusTarget = els.fetchBtn;
      return;
    }
    setSignInError(res.error);
    if (res.code !== 'EMPTY_FIELDS') setStatus('error', res.error);
    focusTarget = res.code === 'EMPTY_FIELDS' && !username ? els.popupStudentId : els.popupPassword;
  } finally {
    wipePopupPassword();
    isSigningIn = false;
    syncControlsUI();
    if (!signingOut && focusTarget && !focusTarget.disabled && !focusTarget.hidden) {
      focusTarget.focus();
    }
  }
}

async function handleSignOutClick() {
  if (signingOut || syncCtrl.isRunning()) return;
  signingOut = true;
  clearPopupForSignOut();
  syncControlsUI();
  try {
    await ext.runtime.sendMessage({ type: 'tdtu:logout' }).catch(() => {});
    reportDiagnostic('auth.logout');
  } finally {
    signingOut = false;
    syncControlsUI();
  }
}

async function handleFetchClick() {
  if (isReadingSchedule || isSigningIn || signingOut || syncCtrl.isRunning() || els.fetchBtn.disabled) return;
  const runId = ++fetchRunId;
  const isCurrent = () => runId === fetchRunId && !signingOut;
  const readingExams = activeKind === 'exams';

  setReadingState(true);
  els.fetchBtn.replaceChildren();
  els.fetchBtn.append(
    h('div', { class: 'spinner' }),
    document.createTextNode(' ' + tr(readingExams ? 'exam.reading' : 'popup.readingWeekly'))
  );
  setStatus('loading', tr(readingExams ? 'exam.reading' : 'popup.readingWeekly'));
  syncCtrl.hideStatus();

  let vaultAttempted = false;
  const activeKindKey = readingExams ? 'exams' : 'classes';
  const activeFilter = filterVisibleTerms(popupPortalOptions[activeKindKey]?.terms || [], {
    mode: activeKindKey,
    currentTermId: popupPortalOptions[activeKindKey]?.currentTermId || '',
    selectedTermId: selectedTermId[activeKindKey],
    showPastSemesters: Boolean(SETTINGS.showPastSemesters)
  });
  const effectiveSelectedId = activeFilter.effectiveSelectedId;
  const classFilter = filterVisibleTerms(popupPortalOptions.classes?.terms || [], {
    mode: 'classes',
    currentTermId: popupPortalOptions.classes?.currentTermId || '',
    selectedTermId: selectedTermId.classes,
    showPastSemesters: Boolean(SETTINGS.showPastSemesters)
  });

  try {
    let res = null;
    while (true) {
      const requestId = newJobId('pop');
      activeRequestId = requestId;
      const payload = readingExams
        ? {
            type: 'tdtu:collect-exams',
            requestId,
            termId: effectiveSelectedId || null,
            preferredTerm: effectiveSelectedId
              ? null
              : buildPreferredTermSummary(
                  { ...popupPortalOptions.classes, terms: classFilter.terms },
                  classFilter.effectiveSelectedId
                )
          }
        : {
            type: 'tdtu:collect-weeks',
            requestId,
            count: 1,
            termId: effectiveSelectedId || null
          };
      res = await Promise.resolve(ext.runtime?.sendMessage?.(payload)).catch(() => null);
      if (activeRequestId === requestId) activeRequestId = null;
      if (!isCurrent()) return;

      if (!res) {
        reportDiagnostic('collection.api-error');
        throw new Error(tr('collection.workerUnavailable'));
      }
      if (res.ok === true) break;

      const code = typeof res.code === 'string' ? res.code : 'API_ERROR';
      if (code === 'ABORTED') {
        if (!currentSession) {
          clearPopupForSignOut();
        } else {
          updateWorkflow(examSchedule || scheduleData.length ? 'ready' : 'idle');
        }
        return;
      }

      if (code === 'VAULT_LOCKED' && !vaultAttempted) {
        vaultAttempted = true;
        setStatus('loading', tr('collection.signInRequired'));
        const unlocked = await vaultDialog.requestUnlock();
        if (!isCurrent()) return;
        if (unlocked) {
          reportDiagnostic('auth.vault-relogin');
          vaultStatus = await getPortalVaultStatus().catch(() => vaultStatus);
          if (!isCurrent()) return;
          continue;
        }
        currentSession = null;
        forceSignInPanel = true;
        resetPopupTermState();
        clearScheduleView({ preserveStatus: true });
        setStatus('idle', tr('collection.signInRequired'));
        els.popupStudentId.focus();
        return;
      }

      if (isAuthFailureCode(code)) {
        if (code === 'AUTH_REQUIRED') reportDiagnostic('auth.token-expired');
        currentSession = null;
        forceSignInPanel = true;
        resetPopupTermState();
        vaultStatus = await getPortalVaultStatus().catch(() => vaultStatus);
        if (!isCurrent()) return;
        clearScheduleView({ preserveStatus: true });
        if (code === 'VAULT_FAILED') setSignInError(tr('collection.autoLoginFailed'));
        setStatus('idle', tr('collection.signInRequired'));
        els.popupStudentId.focus();
        return;
      }

      reportDiagnostic('collection.api-error');
      const fallback = tr(readingExams ? 'collection.examReadFailed' : 'collection.readFailed');
      throw new Error(localizeApiError({ code, status: res.status, message: res.error, fallback }, tr));
    }

    if (res.session) {
      currentSession = toPublicSession(res.session);
      forceSignInPanel = false;
      renderAccountBar();
    }
    if (res.portalOptions) {
      applyPopupPortalOptions(readingExams ? 'exams' : 'classes', res.portalOptions);
    }

    if (readingExams) {
      const tabs = Array.isArray(res.examTabs) ? res.examTabs : [];
      const completeTabs = tabs.filter(tab => tab.complete);
      if (completeTabs.length) {
        await cacheReadSchedule({
          exams: completeTabs.flatMap(tab => tab.exams),
          replaceExamScopes: completeTabs.map(({ termId, kind }) => ({ termId, kind }))
        });
        if (!isCurrent()) return;
      }
      if (!tabs.length || !tabs.some(tab => Array.isArray(tab.exams) && tab.exams.length > 0)) {
        const hasIncomplete = tabs.some(tab => !tab.complete);
        clearScheduleView({ preserveStatus: true });
        setStatus(hasIncomplete ? 'error' : 'idle', tr(hasIncomplete ? 'exam.partialRead' : 'exam.noneFound'));
        els.fetchBtn.textContent = tr('popup.retryBtn');
        return;
      }
      scheduleData = [];
      scheduleRange = null;
      examTabs = tabs;
      const firstEligibleIdx = tabs.findIndex(tab => visibleExamsForTab(tab).length > 0);
      activeExamTabIndex = firstEligibleIdx >= 0 ? firstEligibleIdx : 0;
      examSchedule = examTabs[activeExamTabIndex];
      renderExamSchedule();
      document.body.classList.add('schedule-ready');
      els.scheduleContainer.open = true;
      els.scheduleContainer.classList.add('visible');
      els.exportBtns.hidden = false;
      updateWorkflow('ready');
      return;
    }

    const weeks = Array.isArray(res.weeks) ? res.weeks : [];
    const firstWeek = weeks[0] || null;
    const rawClasses = Array.isArray(firstWeek?.classes) ? firstWeek.classes : [];
    const data = rawClasses.slice(0, 200).map(sanitizeClass).filter(Boolean);
    const verifiedRange = Boolean(
      firstWeek?.complete &&
      isValidIsoDate(firstWeek.range?.from) &&
      isValidIsoDate(firstWeek.range?.to)
    ) ? firstWeek.range : null;

    if (!data.length) {
      if (verifiedRange) {
        await cacheReadSchedule({ classes: [], replaceRanges: [verifiedRange] });
        if (!isCurrent()) return;
        clearScheduleView({ preserveStatus: true });
        setStatus('idle', tr('popup.noClassesWeek'));
      } else {
        clearScheduleView({ preserveStatus: true });
        setStatus('error', tr('popup.noDataError'));
        els.fetchBtn.textContent = tr('popup.retryBtn');
      }
      return;
    }

    selectedDayKey = null;
    examTabs = [];
    activeExamTabIndex = 0;
    examSchedule = null;
    scheduleData = data;
    scheduleRange = verifiedRange;
    if (scheduleRange) {
      await cacheReadSchedule({ classes: data, replaceRanges: [scheduleRange] });
      if (!isCurrent()) return;
    }
    renderSchedule(data);
    document.body.classList.add('schedule-ready');
    els.scheduleContainer.open = lastOverlapCount > 0 || !visibleData().length;
    updateWorkflow('ready', { preserveStatus: true });
    if (lastOverlapCount) setStatus('error', tr('popup.conflictStatus'));
    else if (!scheduleRange) setStatus('error', tr('popup.partialWeek'));
    else setStatus('success', tr('popup.loadedClasses', { count: classCount(visibleData().length) }));
    els.exportBtns.hidden = false;
    els.scheduleContainer.classList.add('visible');
  } catch (err) {
    if (!isCurrent()) return;
    clearScheduleView({ preserveStatus: true });
    setStatus('error', tr('common.errorPrefix', { msg: err?.message || tr('collection.readFailed') }));
    els.fetchBtn.textContent = tr('popup.retryBtn');
  } finally {
    if (runId === fetchRunId) {
      activeRequestId = null;
      setReadingState(false);
    }
  }
}

els.popupSignInForm.addEventListener('submit', handleSignInSubmit);
els.popupStudentId.addEventListener('input', () => setSignInError(''));
els.popupPassword.addEventListener('input', () => setSignInError(''));
els.popupSignOutBtn.addEventListener('click', handleSignOutClick);
els.fetchBtn.addEventListener('click', handleFetchClick);
els.allDaysBtn.addEventListener('click', () => selectScheduleDay(null));
$('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());
els.kindClassesBtn.addEventListener('click', () => setActiveKind('classes'));
els.kindExamsBtn.addEventListener('click', () => setActiveKind('exams'));
wireSegmentedKeys([els.kindClassesBtn, els.kindExamsBtn]);
els.popupTermSelect.addEventListener('change', () => {
  if (isReadingSchedule || isSigningIn || signingOut || syncCtrl.isRunning()) return;
  selectedTermId[activeKind] = els.popupTermSelect.value;
  savePopupTermState();
  if (currentSession || canAutoUnlockVault()) {
    handleFetchClick();
  }
});

els.openWorkspaceBtn.addEventListener('click', async () => {
  if (signingOut) return;
  const page = activeKind === 'exams' ? 'collection.html?mode=exams' : 'collection.html';
  await ext.tabs.create({ url: ext.runtime.getURL(page) });
  window.close();
});

els.staleCacheRefreshBtn.addEventListener('click', async () => {
  if (isReadingSchedule || isSigningIn || signingOut || els.staleCacheRefreshBtn.disabled) return;
  if (scheduleAlert?.kind === 'changes') {
    scheduleAlert = null;
    await ext.storage?.local?.remove?.('scheduleAlert')?.catch?.(() => {});
    ext.action?.setBadgeText?.({ text: '' });
    await ext.tabs.create({ url: ext.runtime.getURL('collection.html') });
    return;
  }
  if (!els.fetchBtn.disabled && !els.fetchBtn.hidden) { els.fetchBtn.click(); return; }
  await ext.tabs.create({ url: ext.runtime.getURL(activeKind === 'exams' ? 'collection.html?mode=exams' : 'collection.html') });
});

els.downloadBtn.addEventListener('click', () => {
  const hasItems = examSchedule !== null ? visibleExams().length > 0 : visibleData().length > 0;
  if (!els.downloadBtn.disabled && hasItems) exportModal.open();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) wipePopupPassword();
});

window.addEventListener('pagehide', () => {
  wipePopupPassword();
  if (activeRequestId) {
    const cancelId = activeRequestId;
    activeRequestId = null;
    ext.runtime?.sendMessage?.({ type: 'tdtu:cancel', requestId: cancelId })?.catch?.(() => {});
  }
});

ext.storage.onChanged.addListener((ch, area) => {
  if (area === 'session') {
    if (ch[MOBILE_API_SESSION_KEY]) {
      const prevRaw = ch[MOBILE_API_SESSION_KEY].oldValue;
      const nextRaw = ch[MOBILE_API_SESSION_KEY].newValue;
      const prevSession = toPublicSession(prevRaw) || currentSession;
      const nextSession = toPublicSession(nextRaw);
      const prevMssv = prevSession?.mssv || '';
      const nextMssv = nextSession?.mssv || '';
      const hadOld = Boolean(prevRaw);
      if (isReadingSchedule) {
        if (!signingOut) {
          if (prevMssv && nextMssv && nextMssv !== prevMssv) resetPopupTermState();
          currentSession = nextSession;
          if (currentSession) forceSignInPanel = false;
          renderAccountBar();
          syncControlsUI();
        }
      } else if (!nextRaw && hadOld && !signingOut) {
        clearPopupForSignOut();
      } else if (!signingOut && !isSigningIn) {
        const accountChanged = Boolean(nextMssv && nextMssv !== prevMssv);
        currentSession = nextSession;
        if (currentSession) forceSignInPanel = false;
        if (accountChanged) {
          resetPopupTermState();
          clearScheduleView();
        } else {
          const hasLoaded = Boolean(examSchedule || scheduleData.length);
          const preserveStatus = hasLoaded || els.statusText.textContent === tr('popup.signedInStatus');
          updateWorkflow(hasLoaded ? 'ready' : 'idle', { preserveStatus });
        }
      }
    }
    return;
  }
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
  if (!isSigningIn && (ch[VAULT_STORAGE_KEY] || Object.keys(ch).some(key => key.startsWith(VAULT_FAILURE_PREFIX)))) {
    getPortalVaultStatus().then(next => {
      vaultStatus = next;
      if (!currentSession && !signingOut && !isReadingSchedule && !isSigningIn) {
        updateWorkflow('idle', { preserveStatus: true });
      }
    }).catch(() => {});
  }
  if (ch.settings) {
    const incomingSnapshot = snapshotSettings(sanitizeSettings(ch.settings.newValue));
    if (incomingSnapshot === settingsSaver.getSnapshot()) return;
    settingsSaver.setSnapshot(incomingSnapshot);
    loadSettings().then(() => {
      settingsSaver.setSnapshot(SETTINGS);
      applyAppearancePrefs(SETTINGS);
      applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
      popupPassReveal.syncLabels();
      renderUpNext();
      renderStale();
      if (examSchedule) renderExamSchedule();
      else if (scheduleData.length) renderSchedule(scheduleData);
      const preserveStatus = isSigningIn || els.statusText.textContent === tr('popup.signedInStatus');
      updateWorkflow(examSchedule || scheduleData.length ? 'ready' : 'idle', { preserveStatus });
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
  const [stored, cache, sessionRes, sessionStored] = await Promise.all([
    ext.storage.local.get(['settings', 'syncStatus', 'syncJob', 'scheduleData', 'scheduleAlert']).catch(() => null),
    loadCachedSchedule(),
    ext.runtime.sendMessage({ type: 'tdtu:session' }).catch(() => null),
    ext.storage?.session?.get?.([POPUP_TERM_STATE_KEY, 'lastCollection'])?.catch?.(() => null)
  ]);
  if (!stored) {
    reportDiagnostic('settings.load-failed');
    setStatus('error', tr('settings.loadFailed'));
    els.fetchBtn.disabled = els.kindClassesBtn.disabled = els.kindExamsBtn.disabled = els.popupTermSelect.disabled = true;
    return;
  }
  await clearTransientActionBadge(stored?.scheduleAlert);
  cachedSchedule = cache;
  scheduleAlert = stored?.scheduleAlert || null;
  applyRawSettings(stored?.settings);
  settingsSaver.setSnapshot(SETTINGS);
  applyAppearancePrefs(SETTINGS);
  bindSystemThemeListener(() => SETTINGS);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  popupPassReveal.syncLabels();
  renderUpNext();
  renderStale();

  currentSession = sessionRes?.authenticated ? toPublicSession(sessionRes.session) : null;
  if (sessionRes?.vault) {
    vaultStatus = sessionRes.vault;
  } else {
    vaultStatus = await getPortalVaultStatus().catch(() => vaultStatus);
  }
  if (currentSession || canAutoUnlockVault()) {
    const savedTerms = sessionStored?.[POPUP_TERM_STATE_KEY];
    if (savedTerms && typeof savedTerms === 'object') {
      const savedMssv = typeof savedTerms.mssv === 'string' ? savedTerms.mssv : '';
      if (currentSession?.mssv && savedMssv !== currentSession.mssv) {
        resetPopupTermState();
      } else {
        popupPortalOptions = {
          classes: normalizePopupPortalEntry(savedTerms.portalOptions?.classes),
          exams: normalizePopupPortalEntry(savedTerms.portalOptions?.exams)
        };
        selectedTermId = {
          classes: typeof savedTerms.selectedTermId?.classes === 'string' ? savedTerms.selectedTermId.classes : '',
          exams: typeof savedTerms.selectedTermId?.exams === 'string' ? savedTerms.selectedTermId.exams : ''
        };
      }
    } else if (sessionStored?.lastCollection?.scope?.portalOptions) {
      const po = sessionStored.lastCollection.scope.portalOptions;
      popupPortalOptions = {
        classes: normalizePopupPortalEntry(po.classes),
        exams: normalizePopupPortalEntry(po.exams)
      };
      selectedTermId = { classes: '', exams: '' };
    }
  }
  updateWorkflow('idle');
  syncCtrl.hydrate(stored);
  if (stored?.scheduleData !== undefined) ext.storage.local.remove('scheduleData');
})();
