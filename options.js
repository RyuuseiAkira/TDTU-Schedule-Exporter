// options.js — Settings page coordinator (decomposed section controllers, atomic autosave, a11y, and CSP compliance).
import { DEFAULTS, SETTINGS_SCHEMA_VERSION } from './lib/config.mjs';
import {
  applyRawSettings, createSettingsStore, ext, isBlacklisted, loadSettings, markUIFeedback, saveSettings, SETTINGS, toStorageSettings
} from './lib/shared.mjs';
import { buildExportableSettings, parseImportedSettings } from './lib/settings.mjs';
import { clearPortalCredentials, VAULT_STORAGE_KEY } from './lib/portal-vault.mjs';
import { applyLanguage, tr } from './lib/i18n.mjs';
import { hydrateIcons, hydrateMascot } from './lib/icons.mjs';
import { downloadFile } from './lib/export.mjs';
import { createSubjectsSectionController } from './lib/options-subjects.mjs';
import { createFiltersSectionController } from './lib/options-filters.mjs';
import { bindSecretReveal, createPortalSectionController } from './lib/options-portal.mjs';
import { createCalendarSectionController } from './lib/options-calendar.mjs';
import { createAppearanceSectionController } from './lib/options-appearance.mjs';

const $ = id => document.getElementById(id);

hydrateIcons();
hydrateMascot();

let timer = null;
let formSnapshot = '';
let pendingWrites = 0;
let saveChain = Promise.resolve();
let noticeTimer;

function snapshotSettings(s) {
  return JSON.stringify(toStorageSettings(s));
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
  clearTimeout(noticeTimer);
  $('saved').textContent = message;
  $('saved').classList.toggle('error', error);
  $('saved').classList.add('show');
  markUIFeedback($('saved'));
  noticeTimer = setTimeout(() => $('saved').classList.remove('show'), error ? 6000 : 1600);
}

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

const portalCtrl = createPortalSectionController({
  scheduleSave: save,
  flushSave,
  cancelPendingSave,
  hasPendingSave,
  showNotice: showSettingsNotice,
  passwordReveal: portalPassReveal
});

const calendarCtrl = createCalendarSectionController({
  scheduleSave: save,
  flushSave,
  showNotice: showSettingsNotice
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

function flushSave({ silent = false, replace = false } = {}) {
  cancelPendingSave();
  pendingWrites++;
  const run = async () => {
    try {
      const current = collectCurrentSettings();
      const draftSnapshot = snapshotSettings(current);
      const saved = await saveSettings(current, replace ? null : JSON.parse(formSnapshot || snapshotSettings(SETTINGS)));
      formSnapshot = draftSnapshot;
      if (pendingWrites === 1 && snapshotSettings(saved) !== draftSnapshot &&
          !hasPendingSave() && snapshotSettings(collectCurrentSettings()) === draftSnapshot) {
        loadIntoUI(saved);
      }
    } catch {
      showSettingsNotice(tr('settings.saveFailed'), true);
      return false;
    } finally {
      pendingWrites--;
    }
    if (!silent) showSettingsNotice(tr('settings.saved'));
    return true;
  };
  const promise = saveChain.then(run, run);
  saveChain = promise.catch(() => {});
  return promise;
}

function save() {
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
  formSnapshot = snapshotSettings(s);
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
    cancelPendingSave();
    loadIntoUI(imported);
    const ok = await flushSave({ silent: true, replace: true });
    if (ok) {
      const subjects = Object.keys(imported.subjects || {}).length;
      const rules = Array.isArray(imported.blacklist) ? imported.blacklist.length : 0;
      showSettingsNotice(tr('settings.importedSummary', { subjects, rules }));
    }
  } catch {
    showSettingsNotice(tr('settings.importInvalid'), true);
  }
});

$('reset').addEventListener('click', async () => {
  if (!confirm(tr('settings.resetConfirm'))) return;
  cancelPendingSave();
  await saveChain;
  cancelPendingSave();
  const defaults = JSON.parse(JSON.stringify(DEFAULTS));
  applyRawSettings(defaults);
  portalCtrl.resetFields();
  clientIdReveal.mask();
  portalPassReveal.mask();
  loadIntoUI(defaults, { skipVaultStatus: true, resetVerification: true });
  await createSettingsStore(ext.storage.local).reset();
  await clearPortalCredentials().catch(() => {});
  await portalCtrl.renderStatus();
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

// Navigation location sync
(() => {
  const links = Array.from(document.querySelectorAll('.settings-nav a'));
  const sections = links.map(link => document.querySelector(link.getAttribute('href')));
  let activeIndex = -1;
  function activate(index) {
    if (index === activeIndex) return;
    activeIndex = index;
    links.forEach((link, i) => {
      if (i === index) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  function updateLocation() {
    const boundary = Math.min(150, window.innerHeight * 0.22);
    let current = 0;
    sections.forEach((section, i) => { if (section.getBoundingClientRect().top <= boundary) current = i; });
    if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24) {
      current = sections.length - 1;
    }
    activate(current);
  }
  let frame = 0;
  function scheduleLocationUpdate() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; updateLocation(); });
  }
  links.forEach((link, index) => link.addEventListener('click', () => activate(index)));
  window.addEventListener('scroll', scheduleLocationUpdate, { passive: true });
  window.addEventListener('resize', scheduleLocationUpdate);
  window.addEventListener('hashchange', scheduleLocationUpdate);
  document.fonts?.ready.then(scheduleLocationUpdate);
  updateLocation();
})();

// Test hooks
Object.assign(globalThis, { loadSettings, isBlacklisted, showSettingsNotice, buildExportableSettings, parseImportedSettings });

(async function init() {
  calendarCtrl.initRedirectUrl();
  const initial = await loadSettings();
  loadIntoUI(initial);
  await calendarCtrl.loadSyncHistory();
  ext.storage.onChanged.addListener(async (ch, area) => {
    if (area === 'local' && ch.settings && !hasPendingSave() && !pendingWrites) {
      const incoming = await loadSettings();
      const incomingSnapshot = snapshotSettings(incoming);
      if (!hasPendingSave() && !pendingWrites && incomingSnapshot !== formSnapshot) {
        loadIntoUI(incoming);
      }
    }
    if (area === 'local' && ch.syncHistory) {
      calendarCtrl.setSyncHistory(Array.isArray(ch.syncHistory.newValue) ? ch.syncHistory.newValue : []);
    }
    if ((area === 'local' && ch[VAULT_STORAGE_KEY]) || area === 'session') {
      portalCtrl.renderStatus();
    }
    if (area === 'local' && ch.lastAutoRecheck) {
      portalCtrl.renderRecheckStatus();
    }
  });
})();
