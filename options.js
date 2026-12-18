// options.js — Settings page coordinator (decomposed section controllers, atomic autosave, a11y, and CSP compliance).
import { DEFAULTS, MOBILE_API_SESSION_KEY, SETTINGS_SCHEMA_VERSION } from './lib/config.mjs';
import {
  applyRawSettings, ext, isBlacklisted, loadSettings, markUIFeedback, sanitizeSettings,
  saveSettings, SETTINGS, toStorageSettings
} from './lib/shared.mjs';
import { buildExportableSettings, parseImportedSettings } from './lib/settings.mjs';
import { clearPortalCredentials, VAULT_FAILURE_PREFIX, VAULT_SESSION_KEY, VAULT_STORAGE_KEY } from './lib/portal-vault.mjs';
import { applyLanguage, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot } from './lib/icons.mjs';
import { bindSecretReveal, createConfirmDialog, snapshotSettings } from './lib/schedule-ui.mjs';
import { downloadFile } from './lib/export.mjs';
import { reportDiagnostic } from './lib/diagnostics.mjs';
import { createSubjectsSectionController } from './lib/options-subjects.mjs';
import { createFiltersSectionController } from './lib/options-filters.mjs';
import { createPortalSectionController } from './lib/options-portal.mjs';
import { createTdtuAuthDialog } from './lib/tdtu-auth-dialog.mjs';
import { createCalendarSectionController } from './lib/options-calendar.mjs';
import { createAppearanceSectionController } from './lib/options-appearance.mjs';

const $ = id => document.getElementById(id);

hydrateIcons();
hydrateMascot();

let timer = null;
let lastSavedSnapshot = '';
let settingsLoaded = false;
let resetting = false;
let pendingExternalSettings = null;
let savingInFlight = 0;
const deferredExternalKeys = new Map();
let focusoutArmed = false;
let pointerDown = false;
let deferredPointerSyncTimer = null;
let saveChain = Promise.resolve();
let noticeTimer;

function isFormControlFocused() {
  return Boolean(document.activeElement?.closest?.('input, textarea, select'));
}

function syncDeferredUIAfterInteraction() {
  if (pointerDown || !deferredExternalKeys.size) return;
  if (isFormControlFocused()) {
    scheduleDeferredUISync();
    return;
  }
  if (!hasPendingSave() && savingInFlight === 0 && !resetting) {
    deferredExternalKeys.clear();
    loadIntoUI(SETTINGS);
  }
}

document.addEventListener('pointerdown', () => {
  pointerDown = true;
  if (deferredPointerSyncTimer) {
    clearTimeout(deferredPointerSyncTimer);
    deferredPointerSyncTimer = null;
  }
}, { capture: true });

function handlePointerEnd() {
  if (!pointerDown) return;
  pointerDown = false;
  if (!deferredExternalKeys.size) return;
  if (deferredPointerSyncTimer) clearTimeout(deferredPointerSyncTimer);
  deferredPointerSyncTimer = setTimeout(() => {
    deferredPointerSyncTimer = null;
    syncDeferredUIAfterInteraction();
  }, 0);
}

document.addEventListener('pointerup', handlePointerEnd, { capture: true });
document.addEventListener('pointercancel', handlePointerEnd, { capture: true });
window.addEventListener('blur', handlePointerEnd);

function scheduleDeferredUISync() {
  if (focusoutArmed || !deferredExternalKeys.size) return;
  focusoutArmed = true;
  document.addEventListener('focusout', event => {
    focusoutArmed = false;
    if (!deferredExternalKeys.size) return;
    if (event.relatedTarget?.closest?.('input, textarea, select')) {
      scheduleDeferredUISync();
      return;
    }
    if (pointerDown) return;
    queueMicrotask(() => {
      syncDeferredUIAfterInteraction();
    });
  }, { once: true });
}

function cancelPendingSave() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function hasPendingSave() {
  return timer !== null;
}

function showSettingsNotice(message, error = false) {
  const el = $('saved');
  clearTimeout(noticeTimer);
  el.textContent = message;
  el.classList.toggle('error', error);
  if (typeof el.showPopover === 'function' && !el.matches?.(':popover-open')) {
    try { el.showPopover(); } catch {}
  }
  el.classList.add('show');
  markUIFeedback(el);
  noticeTimer = setTimeout(() => {
    el.classList.remove('show');
    if (typeof el.hidePopover === 'function' && el.matches?.(':popover-open')) {
      try { el.hidePopover(); } catch {}
    }
  }, error ? 6000 : 1600);
}

const confirmDialog = createConfirmDialog({
  dialog: $('confirmDialog'),
  titleEl: $('confirmDialogTitle'),
  messageEl: $('confirmDialogMsg'),
  confirmBtn: $('confirmDialogConfirmBtn'),
  cancelBtn: $('confirmDialogCancelBtn')
});

const clientIdReveal = bindSecretReveal({
  input: $('clientId'),
  button: $('toggleClientId'),
  showKey: 'settings.showClientId',
  hideKey: 'settings.hideClientId'
});

const portalPassReveal = bindSecretReveal({
  input: $('portalPassword'),
  button: $('togglePortalPassword'),
  showKey: 'settings.showPassword',
  hideKey: 'settings.hidePassword'
});

const filtersCtrl = createFiltersSectionController({
  flushSave,
  cancelPendingSave,
  showNotice: showSettingsNotice,
  onBlacklistChanged: () => subjectsCtrl.syncHiddenStates(),
  getSubjectName: code => subjectsCtrl.getSubjectName(code)
});

const subjectsCtrl = createSubjectsSectionController({
  scheduleSave: save,
  flushSave,
  showNotice: showSettingsNotice,
  getHiddenState: row => filtersCtrl.getSubjectHiddenState(row),
  onToggleHideSubject: (row, codeInput) => filtersCtrl.toggleHiddenSubject(row, codeInput)
});

const tdtuAuthDialog = createTdtuAuthDialog({
  dialog: $('tdtuAuthDialog'),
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

const portalCtrl = createPortalSectionController({
  scheduleSave: save,
  flushSave,
  cancelPendingSave,
  hasPendingSave,
  showNotice: showSettingsNotice,
  passwordReveal: portalPassReveal,
  confirmAction: confirmDialog.confirm,
  authDialog: tdtuAuthDialog
});

const calendarCtrl = createCalendarSectionController({
  scheduleSave: save,
  flushSave,
  showNotice: showSettingsNotice,
  confirmAction: confirmDialog.confirm
});

const appearanceCtrl = createAppearanceSectionController({
  scheduleSave: save,
  flushSave
});

function renderReminderOptions() {
  for (const id of ['classReminder', 'examReminder']) {
    const sel = $(id);
    for (const opt of sel.options) {
      if (['10', '15', '30', '60'].includes(opt.value)) {
        opt.textContent = tr('settings.reminderMinutes', { min: opt.value });
      }
    }
  }
}

function render({ skipVaultStatus = false } = {}) {
  renderReminderOptions();
  appearanceCtrl.render();
  subjectsCtrl.render();
  filtersCtrl.render();
  portalCtrl.render();
  calendarCtrl.render();
  if (!skipVaultStatus) portalCtrl.renderStatus();
  clientIdReveal.syncLabels();
  portalPassReveal.syncLabels();
}

function collectCurrentSettings() {
  const subjects = subjectsCtrl.hasDuplicates()
    ? Object.assign(Object.create(null), SETTINGS.subjects)
    : subjectsCtrl.getSubjectsMap();
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    subjects,
    defaultColor: subjectsCtrl.getDefaultColor(),
    language: $('language').value,
    animateMascot: $('animateMascot').checked,
    titleFormat: $('titleFormat').value,
    classReminder: $('classReminder').value,
    examReminder: $('examReminder').value,
    defaultViewMode: $('defaultViewMode').value === 'grid' ? 'grid' : 'agenda',
    pngTheme: $('pngTheme').value === 'light' ? 'light' : 'dark',
    showRoomHelper: $('showRoomHelper').checked,
    ...appearanceCtrl.readValues(),
    ...filtersCtrl.getValues(),
    ...portalCtrl.getValues(),
    ...calendarCtrl.getValues()
  };
}

function queueSettingsWrite(run) {
  const promise = saveChain.then(run, run);
  saveChain = promise.catch(() => {});
  return promise;
}

function flushSave({ silent = false, imported } = {}) {
  if (resetting) return Promise.resolve(false);
  cancelPendingSave();
  savingInFlight++;
  return queueSettingsWrite(async () => {
    let failed = false;
    try {
      if (!settingsLoaded) {
        showSettingsNotice(tr('settings.loadFailed'), true);
        return false;
      }
      const prevSnapshot = lastSavedSnapshot;
      const prevDeferred = new Map(deferredExternalKeys);
      try {
        const current = imported ?? collectCurrentSettings();
        let mergedExternal = false;
        if (!imported) {
          const baseline = prevSnapshot ? JSON.parse(prevSnapshot) : null;
          if (baseline && deferredExternalKeys.size) {
            for (const [key, domBaselineJson] of [...deferredExternalKeys.entries()]) {
              if (JSON.stringify(current[key]) === domBaselineJson) {
                current[key] = baseline[key];
              } else {
                deferredExternalKeys.delete(key);
              }
            }
          }
          if (pendingExternalSettings) {
            const external = toStorageSettings(sanitizeSettings(pendingExternalSettings));
            pendingExternalSettings = null;
            if (baseline) {
              for (const key of Object.keys(external)) {
                const currentJson = JSON.stringify(current[key]);
                const baselineJson = JSON.stringify(baseline[key]);
                const externalJson = JSON.stringify(external[key]);
                if (currentJson === baselineJson && externalJson !== baselineJson) {
                  current[key] = external[key];
                  mergedExternal = true;
                  if (!deferredExternalKeys.has(key)) {
                    deferredExternalKeys.set(key, baselineJson);
                  }
                }
              }
            }
          }
        } else {
          pendingExternalSettings = null;
          deferredExternalKeys.clear();
        }
        // Update before storage.onChanged can refresh the active form.
        lastSavedSnapshot = snapshotSettings(current);
        const saved = await saveSettings(current);
        lastSavedSnapshot = snapshotSettings(saved);
        if (imported) {
          deferredExternalKeys.clear();
          loadIntoUI(SETTINGS);
        } else if (mergedExternal || deferredExternalKeys.size > 0) {
          if (!isFormControlFocused() && !hasPendingSave() && savingInFlight <= 1 && !pointerDown) {
            deferredExternalKeys.clear();
            loadIntoUI(SETTINGS);
          } else {
            scheduleDeferredUISync();
          }
        }
      } catch {
        failed = true;
        lastSavedSnapshot = prevSnapshot;
        deferredExternalKeys.clear();
        for (const [k, v] of prevDeferred) deferredExternalKeys.set(k, v);
        reportDiagnostic('settings.save-failed');
        showSettingsNotice(tr('settings.saveFailed'), true);
        return false;
      }
      if (!silent) showSettingsNotice(tr('settings.saved'));
      return true;
    } finally {
      savingInFlight = Math.max(0, savingInFlight - 1);
      if (!failed && pendingExternalSettings && !resetting && !hasPendingSave() && savingInFlight === 0) {
        queueMicrotask(() => {
          if (pendingExternalSettings && !resetting && !hasPendingSave() && savingInFlight === 0) {
            flushSave({ silent: true });
          }
        });
      }
    }
  });
}

function save() {
  if (resetting) return;
  cancelPendingSave();
  timer = setTimeout(() => {
    timer = null;
    flushSave();
  }, 350);
}

function loadIntoUI(s, { skipVaultStatus = false, resetVerification = false } = {}) {
  SETTINGS.animateMascot = s.animateMascot !== false;
  $('animateMascot').checked = SETTINGS.animateMascot;
  applyLanguage(s.language, SETTINGS.animateMascot);
  $('language').value = s.language || 'en';
  $('titleFormat').value = s.titleFormat || 'vi';
  $('classReminder').value = s.classReminder || 'default';
  $('examReminder').value = s.examReminder || 'default';
  $('defaultViewMode').value = s.defaultViewMode === 'grid' ? 'grid' : 'agenda';
  $('pngTheme').value = s.pngTheme === 'light' ? 'light' : 'dark';
  $('showRoomHelper').checked = s.showRoomHelper !== false;
  appearanceCtrl.load(s);
  subjectsCtrl.load(s);
  filtersCtrl.load(s);
  portalCtrl.load(s);
  calendarCtrl.load(s, { resetVerification });
  render({ skipVaultStatus });
}

$('language').addEventListener('change', () => {
  applyLanguage($('language').value, $('animateMascot').checked);
  render();
  flushSave();
});

$('animateMascot').addEventListener('change', () => {
  SETTINGS.animateMascot = $('animateMascot').checked;
  document.body.classList.toggle('motion-off', !SETTINGS.animateMascot);
  flushSave();
});

for (const id of ['titleFormat', 'classReminder', 'examReminder', 'defaultViewMode', 'pngTheme', 'showRoomHelper']) {
  $(id).addEventListener('change', () => {
    if (id === 'titleFormat' || id === 'showRoomHelper') appearanceCtrl.updatePreview();
    flushSave();
  });
}

$('exportSettingsBtn').addEventListener('click', () => {
  const payload = buildExportableSettings(collectCurrentSettings());
  downloadFile('tdtu-schedule-settings.json', JSON.stringify(payload, null, 2) + '\n', 'application/json;charset=utf-8');
  showSettingsNotice(tr('settings.exported'));
});

$('downloadDiagnosticsBtn').addEventListener('click', async () => {
  try {
    const { entries } = await ext.runtime.sendMessage({ type: 'diagnostics:read' }) || {};
    if (!Array.isArray(entries)) throw new Error('Diagnostic log unavailable');
    downloadFile('tdtu-diagnostics.json', JSON.stringify(entries, null, 2) + '\n', 'application/json;charset=utf-8');
  } catch {
    showSettingsNotice(tr('settings.diagnosticsFailed'), true);
  }
});

$('importSettingsBtn').addEventListener('click', () => {
  $('importSettingsFile').value = '';
  $('importSettingsFile').click();
});

$('importSettingsFile').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const imported = parseImportedSettings(text, calendarCtrl.getClientId());
    const ok = await flushSave({ silent: true, imported });
    if (ok) {
      const subjects = Object.keys(imported.subjects || {}).length;
      const rules = Array.isArray(imported.blacklist) ? imported.blacklist.length : 0;
      showSettingsNotice(tr('settings.importedSummary', { subjects, rules }));
    }
  } catch {
    reportDiagnostic('settings.import-failed');
    showSettingsNotice(tr('settings.importInvalid'), true);
  }
});

$('reset').addEventListener('click', async () => {
  if (resetting) return;
  const confirmed = await confirmDialog.confirm({
    title: tr('settings.resetTitle'),
    message: tr('settings.resetConfirm'),
    confirmLabel: tr('settings.resetBtn')
  });
  if (!confirmed || resetting) return;
  resetting = true;
  pendingExternalSettings = null;
  deferredExternalKeys.clear();
  if (deferredPointerSyncTimer) {
    clearTimeout(deferredPointerSyncTimer);
    deferredPointerSyncTimer = null;
  }
  const form = document.querySelector('.wrap');
  form.inert = true;
  cancelPendingSave();
  try {
    await queueSettingsWrite(async () => {
      try {
        await ext.storage.local.remove('settings');
      } catch {
        reportDiagnostic('settings.reset-failed');
        showSettingsNotice(tr('settings.resetFailed'), true);
        return;
      }
      const defaults = applyRawSettings(DEFAULTS);
      settingsLoaded = true;
      lastSavedSnapshot = snapshotSettings(defaults);
      portalCtrl.resetFields();
      clientIdReveal.mask();
      portalPassReveal.mask();
      loadIntoUI(defaults, { skipVaultStatus: true, resetVerification: true });
      try {
        await Promise.all([
          clearPortalCredentials(),
          ext.runtime.sendMessage({ type: 'tdtu:logout' }).catch(() => {})
        ]);
      } catch {
        reportDiagnostic('settings.reset-login-failed');
        showSettingsNotice(tr('settings.resetLoginFailed'), true);
      }
      await portalCtrl.renderAccountStatus(null);
      await portalCtrl.renderStatus();
    });
  } finally {
    resetting = false;
    form.inert = false;
    $('reset').focus();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clientIdReveal.mask();
    portalPassReveal.mask();
    if (hasPendingSave()) flushSave();
  }
});
window.addEventListener('pagehide', () => {
  if (hasPendingSave()) flushSave();
});

// Navigation location sync (IntersectionObserver scrollspy + bottom/top/hash sync)
(() => {
  const links = Array.from(document.querySelectorAll('.settings-nav a'));
  const sections = links.map(link => document.querySelector(link.getAttribute('href')));
  const sectionIndex = new Map(sections.map((section, index) => [section, index]));
  const intersecting = new Map();
  let activeIndex = -1;

  function activate(index) {
    if (index < 0 || index >= links.length || index === activeIndex) return;
    activeIndex = index;
    links.forEach((link, i) => {
      if (i === index) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  function isAtBottom() {
    return window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24;
  }

  function pickActiveSection() {
    if (isAtBottom()) {
      activate(sections.length - 1);
      return;
    }
    if (window.scrollY <= 8) {
      activate(0);
      return;
    }
    if (intersecting.size > 0) {
      let bestIdx = -1;
      let bestRatio = -1;
      for (const [idx, ratio] of intersecting) {
        if (ratio > bestRatio || (ratio === bestRatio && idx < bestIdx)) {
          bestRatio = ratio;
          bestIdx = idx;
        }
      }
      if (bestIdx >= 0) activate(bestIdx);
    }
  }

  function syncFromHash() {
    const hash = location.hash;
    if (!hash) {
      pickActiveSection();
      return;
    }
    const idx = links.findIndex(link => link.getAttribute('href') === hash);
    if (idx >= 0) activate(idx);
    else pickActiveSection();
  }

  if (typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const idx = sectionIndex.get(entry.target);
        if (idx === undefined) continue;
        if (entry.isIntersecting) intersecting.set(idx, entry.intersectionRatio);
        else intersecting.delete(idx);
      }
      pickActiveSection();
    }, { rootMargin: '-15% 0px -75% 0px', threshold: [0, 0.25, 0.5, 1] });
    sections.forEach(section => { if (section) observer.observe(section); });
  }

  let edgeFrame = 0;
  function scheduleEdgeSync() {
    if (edgeFrame) return;
    edgeFrame = requestAnimationFrame(() => {
      edgeFrame = 0;
      if (isAtBottom() || window.scrollY <= 8 || activeIndex === sections.length - 1) {
        pickActiveSection();
      }
    });
  }

  links.forEach((link, index) => link.addEventListener('click', () => activate(index)));
  window.addEventListener('scroll', scheduleEdgeSync, { passive: true });
  window.addEventListener('scrollend', pickActiveSection, { passive: true });
  window.addEventListener('hashchange', syncFromHash);
  activate(0);
  if (location.hash) syncFromHash();
})();

// Test hooks
Object.assign(globalThis, { loadSettings, isBlacklisted, showSettingsNotice, buildExportableSettings, parseImportedSettings });

(async function init() {
  calendarCtrl.initRedirectUrl();
  const initial = await loadSettings().catch(() => null);
  settingsLoaded = Boolean(initial);
  if (initial) {
    lastSavedSnapshot = snapshotSettings(initial);
    loadIntoUI(initial);
  } else {
    loadIntoUI(SETTINGS);
    reportDiagnostic('settings.load-failed');
    showSettingsNotice(tr('settings.loadFailed'), true);
  }
  await calendarCtrl.loadSyncHistory();
  await portalCtrl.renderAccountStatus();
  ext.storage.onChanged.addListener(async (ch, area) => {
    if (area === 'local' && ch.settings) {
      if (resetting) return;
      const incomingSanitized = sanitizeSettings(ch.settings.newValue);
      const incomingSnapshot = snapshotSettings(incomingSanitized);
      if (incomingSnapshot === lastSavedSnapshot) return;
      if (hasPendingSave() || savingInFlight > 0) {
        pendingExternalSettings = ch.settings.newValue;
        return;
      }
      const incoming = applyRawSettings(incomingSanitized);
      settingsLoaded = true;
      lastSavedSnapshot = incomingSnapshot;
      deferredExternalKeys.clear();
      loadIntoUI(incoming);
    }
    if (area === 'local' && ch.syncHistory) {
      calendarCtrl.setSyncHistory(Array.isArray(ch.syncHistory.newValue) ? ch.syncHistory.newValue : []);
    }
    if (area === 'session' && ch[MOBILE_API_SESSION_KEY] && !portalCtrl.isSigningOut()) {
      portalCtrl.renderAccountStatus(ch[MOBILE_API_SESSION_KEY].newValue || null);
    }
    if (
      (area === 'local' && (ch[VAULT_STORAGE_KEY] || Object.keys(ch).some(key => key.startsWith(VAULT_FAILURE_PREFIX)))) ||
      (area === 'session' && Object.keys(ch).some(key => key.startsWith(VAULT_SESSION_KEY)))
    ) {
      portalCtrl.renderStatus();
    }
    if (area === 'local' && ch.lastAutoRecheck) {
      portalCtrl.renderRecheckStatus();
    }
  });
})();
