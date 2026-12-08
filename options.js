// options.js — Settings page entrypoint (v5: Schema v5 subject notes, presets, room helper, freshness alerts, skipped sessions, sync history).
import {
  CALENDAR_ID_RE, CLIENT_ID_RE, DEFAULTS, FRESHNESS_DAYS_OPTIONS, GOOGLE_COLORS,
  MAX_WEEKS_TO_COLLECT, SETTINGS_SCHEMA_VERSION
} from './lib/config.mjs';
import {
  autoAssignSubjectColors, cleanStr, ext, isBlacklisted, loadSettings, lookupColor,
  markUIFeedback, matchesFilter, normalizeColorName, normalizeSubjectCode, saveSettings, SETTINGS
} from './lib/shared.mjs';
import { buildExportableSettings, parseImportedSettings } from './lib/settings.mjs';
import {
  clearPortalCredentials, getPortalVaultStatus, lockPortalVault, savePortalCredentials,
  VAULT_STORAGE_KEY
} from './lib/portal-vault.mjs';
import { applyLanguage, ruleCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, uiIcon } from './lib/icons.mjs';
import { downloadFile } from './lib/export.mjs';

let rows = [];
let blacklist = [];
let skippedSessions = [];
let syncHistory = [];
let defaultColor = 'graphite';

const $ = id => document.getElementById(id);
const COLOR_KEYS = Object.keys(GOOGLE_COLORS);

hydrateIcons();

function actionButton(name, label, onClick, text = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = text ? 'subject-action' : 'icon-action';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(uiIcon(name));
  if (text) button.append(document.createTextNode(label));
  button.addEventListener('click', onClick);
  return button;
}

function labelledField(label, input) {
  const field = document.createElement('label');
  field.className = 'subject-field';
  const text = document.createElement('span');
  text.textContent = label;
  field.append(text, input);
  return field;
}

function ruleType(rule) { return rule.type || 'legacy'; }
function ruleLabel(rule) {
  return tr(rule.type === 'code' ? 'settings.modeCode' : rule.type === 'name' ? 'settings.modeName' : 'settings.modeLegacy');
}
function exactRuleIndex(code) {
  return blacklist.findIndex(b => b.match.toLowerCase() === code.toLowerCase() && b.type !== 'name');
}

function updatePaletteSelection(wrap, selected) {
  const targetId = lookupColor(selected)?.id;
  const dots = wrap.querySelectorAll('.dot');
  for (let i = 0; i < dots.length; i++) {
    const b = dots[i];
    const active = GOOGLE_COLORS[b.dataset.color]?.id === targetId;
    b.classList.toggle('sel', active);
    b.setAttribute('aria-pressed', String(active));
  }
}

function palette(selected, onPick) {
  const wrap = document.createElement('div');
  wrap.className = 'palette';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', tr('collection.chooseColor'));
  const selectedId = lookupColor(selected)?.id;
  COLOR_KEYS.forEach(k => {
    const b = document.createElement('button');
    b.type = 'button';
    const active = selectedId === GOOGLE_COLORS[k].id;
    b.className = 'dot' + (active ? ' sel' : '');
    b.style.background = GOOGLE_COLORS[k].hex;
    b.title = k.charAt(0).toUpperCase() + k.slice(1);
    b.setAttribute('aria-label', b.title);
    b.dataset.color = k;
    b.setAttribute('aria-pressed', String(active));
    b.addEventListener('click', () => {
      updatePaletteSelection(wrap, k);
      onPick(k);
    });
    wrap.appendChild(b);
  });
  return wrap;
}

function markDuplicates() {
  const counts = Object.create(null);
  rows.forEach(r => {
    const key = normalizeSubjectCode(r.code);
    if (key) counts[key] = (counts[key] || 0) + 1;
  });
  const inputs = document.querySelectorAll('#subjects .code');
  let anyDup = false;
  rows.forEach((r, i) => {
    const inp = inputs[i];
    if (!inp) return;
    const key = normalizeSubjectCode(r.code);
    const dup = !!(key && counts[key] > 1);
    if (dup) anyDup = true;
    inp.style.borderColor = dup ? 'var(--err)' : '';
    inp.setAttribute('aria-invalid', String(dup));
    if (dup) inp.setAttribute('aria-describedby', 'duplicateCodes');
    else inp.removeAttribute('aria-describedby');
    inp.title = dup ? tr('settings.duplicateCode') : '';
  });
  const message = $('duplicateCodes');
  message.hidden = !anyDup;
  message.textContent = tr('settings.duplicateCode');
}

function syncSubjectHiddenStates() {
  const children = $('subjects').children;
  for (let i = 0; i < children.length; i++) {
    if (typeof children[i]._syncHidden === 'function') children[i]._syncHidden();
  }
}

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

function renderFreshnessOptions() {
  const sel = $('freshnessDays');
  if (!sel) return;
  for (const opt of sel.options) {
    const days = Number(opt.value);
    if (days > 0) {
      opt.textContent = tr('settings.freshnessDays', { days });
    }
  }
}

function renderSkippedSessions() {
  const block = $('skippedSessionsBlock');
  if (!block) return;
  const count = skippedSessions.length;
  block.hidden = count === 0;
  $('skippedSessionsCount').textContent = tr('settings.skippedCount', { count });
}

function formatHistoryTimestamp(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '';
  try {
    const locale = SETTINGS.language === 'vi' ? 'vi-VN' : 'en-GB';
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }).format(new Date(num));
  } catch {
    return new Date(num).toISOString().slice(0, 16).replace('T', ' ');
  }
}

function renderSyncHistory() {
  const list = $('syncHistoryList');
  const badge = $('historyCountBadge');
  const clearBtn = $('clearHistoryBtn');
  if (!list || !badge || !clearBtn) return;

  const entries = Array.isArray(syncHistory) ? syncHistory : [];
  badge.textContent = String(entries.length);
  clearBtn.disabled = entries.length === 0;

  const frag = document.createDocumentFragment();
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = tr('settings.historyEmpty');
    frag.appendChild(empty);
  } else {
    entries.forEach(entry => {
      const item = document.createElement('div');
      item.className = 'history-item';
      item.setAttribute('role', 'listitem');

      const head = document.createElement('div');
      head.className = 'history-item-head';

      const isPurge = entry?.action === 'purge';
      const isExam = !isPurge && (entry?.kind === 'exam' || entry?.kind === 'exams');
      const kindBadge = document.createElement('span');
      kindBadge.className = 'history-kind ' + (isPurge ? 'is-purge' : isExam ? 'is-exam' : 'is-class');
      kindBadge.textContent = tr(isPurge ? 'settings.historyKindPurge' : isExam ? 'settings.historyKindExams' : 'settings.historyKindClasses');

      const state = entry?.state === 'cancelled' ? 'cancelled' : entry?.state === 'error' ? 'error' : 'done';
      const statusBadge = document.createElement('span');
      statusBadge.className = 'history-status is-' + state;
      statusBadge.textContent = tr(
        state === 'cancelled' ? 'settings.historyStatusCancelled'
          : state === 'error' ? 'settings.historyStatusError'
          : 'settings.historyStatusDone'
      );

      const timeEl = document.createElement('span');
      timeEl.className = 'history-time';
      timeEl.textContent = formatHistoryTimestamp(entry?.ts);

      head.append(kindBadge, statusBadge, timeEl);

      const meta = document.createElement('div');
      meta.className = 'history-item-meta';
      const counts = entry?.counts || {};
      const countsEl = document.createElement('span');
      countsEl.className = 'history-counts';
      countsEl.textContent = isPurge
        ? tr('settings.historyPurgeCount', { deleted: Number(counts.deleted) || 0 })
        : tr('settings.historyCounts', {
          created: Number(counts.created) || 0,
          updated: Number(counts.updated) || 0,
          deleted: Number(counts.deleted) || 0
        });
      meta.appendChild(countsEl);

      if (entry?.calendarId) {
        const calEl = document.createElement('span');
        calEl.className = 'history-cal';
        calEl.textContent = String(entry.calendarId);
        meta.appendChild(calEl);
      }

      item.append(head, meta);
      if (entry?.error) {
        const errEl = document.createElement('div');
        errEl.className = 'history-item-error';
        errEl.textContent = String(entry.error);
        item.appendChild(errEl);
      }
      frag.appendChild(item);
    });
  }
  list.replaceChildren(frag);
}

async function loadSyncHistory() {
  try {
    const res = await ext.storage.local.get('syncHistory');
    syncHistory = Array.isArray(res?.syncHistory) ? res.syncHistory : [];
  } catch {
    syncHistory = [];
  }
  renderSyncHistory();
}

async function renderPortalVaultStatus() {
  const badge = $('portalVaultStatus');
  const lockBtn = $('lockPortalVaultBtn');
  const clearBtn = $('clearPortalLoginBtn');
  const passInput = $('portalPassword');
  if (!badge || !lockBtn || !clearBtn || !passInput) return;

  let status;
  try {
    status = await getPortalVaultStatus();
  } catch {
    status = { configured: false, mode: 'none', unlocked: false, studentIdMask: '', failed: false, updatedAt: 0 };
  }

  let label = tr('settings.portalStatusNone');
  if (status.configured) {
    if (status.failed) {
      label = tr('settings.portalStatusFailed', { id: status.studentIdMask });
    } else if (status.mode === 'device') {
      label = tr('settings.portalStatusDevice', { id: status.studentIdMask });
    } else if (status.unlocked) {
      label = tr('settings.portalStatusPinUnlocked', { id: status.studentIdMask });
    } else {
      label = tr('settings.portalStatusPinLocked', { id: status.studentIdMask });
    }
  }
  badge.textContent = label;
  badge.classList.toggle('is-warn', Boolean(status.configured && (status.failed || (status.mode === 'pin' && !status.unlocked))));
  badge.classList.toggle('is-ready', Boolean(status.configured && !status.failed && (status.mode === 'device' || status.unlocked)));

  lockBtn.hidden = !(status.configured && status.mode === 'pin' && status.unlocked);
  clearBtn.hidden = !status.configured;
  passInput.placeholder = tr(status.configured ? 'settings.portalPasswordSavedPlaceholder' : 'settings.portalPasswordPlaceholder');
}

function renderSubjects() {
  const box = $('subjects');
  const frag = document.createDocumentFragment();
  rows.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'row';

    const code = document.createElement('input');
    code.type = 'text'; code.className = 'code'; code.placeholder = tr('settings.subjectCode');
    code.setAttribute('aria-label', tr('settings.subjectCodeAria'));
    code.value = r.code; code.spellcheck = false;
    code.addEventListener('input', () => { r.code = code.value.trim(); updateSubjectAction(); markDuplicates(); save(); });

    const name = document.createElement('input');
    name.type = 'text'; name.className = 'name'; name.placeholder = tr('settings.subjectNameOpt');
    name.setAttribute('aria-label', tr('settings.subjectNameAria'));
    name.value = r.name;
    name.addEventListener('input', () => { r.name = name.value; updateSubjectAction(); save(); });

    const note = document.createElement('input');
    note.type = 'text'; note.className = 'subject-note'; note.maxLength = 160;
    note.placeholder = tr('settings.subjectNoteOpt');
    note.setAttribute('aria-label', tr('settings.subjectNoteAria'));
    note.value = r.note || '';
    note.addEventListener('input', () => { r.note = note.value; save(); });

    const pal = palette(r.color, k => { r.color = k; save(); });
    pal.setAttribute('aria-label', tr('collection.subjectColor') + ' ' + r.code);

    const del = actionButton('trash', tr('settings.removeColor'), () => {
      rows.splice(i, 1); save(); renderSubjects(); markDuplicates();
      ($('subjects').querySelector('.code') || $('addRow')).focus();
    });
    let hidden = false;
    let directHidden = false;
    const ban = actionButton('hide', tr('settings.hideSubject'), () => {
      if (hidden && !directHidden) {
        $('excluded').scrollIntoView({ block: 'start' });
        const index = blacklist.findIndex(rule => matchesFilter({ code: r.code, name: r.name }, rule));
        $('blacklist').children[index]?.querySelector('button')?.focus({ preventScroll: true });
        return;
      }
      if (!r.code) { code.focus(); return; }
      const index = exactRuleIndex(r.code);
      if (index >= 0) blacklist.splice(index, 1);
      else blacklist.push({ match: r.code, name: r.name, type: 'code' });
      save(); renderBlacklist(); syncSubjectHiddenStates();
    }, true);
    function updateSubjectAction() {
      hidden = blacklist.some(rule => matchesFilter({ code: r.code, name: r.name }, rule));
      directHidden = !!(r.code && exactRuleIndex(r.code) >= 0);
      const label = tr(directHidden ? 'common.restore' : hidden ? 'settings.reviewFilter' : 'settings.hideSubject');
      ban.replaceChildren(uiIcon(directHidden ? 'restore' : hidden ? 'filter' : 'hide'), document.createTextNode(label));
      ban.title = label;
      ban.setAttribute('aria-label', label);
      ban.disabled = !r.code;
      row.classList.toggle('subject-hidden', hidden);
      pal.setAttribute('aria-label', tr('collection.subjectColor') + ' ' + r.code);
    }
    row._syncHidden = updateSubjectAction;
    updateSubjectAction();

    const actions = document.createElement('div'); actions.className = 'subject-actions';
    const remWrap = document.createElement('label'); remWrap.className = 'subject-reminder-wrap';
    const remSpan = document.createElement('span'); remSpan.textContent = tr('settings.subjectReminderLabel');
    const remSel = document.createElement('select');
    remSel.className = 'subject-reminder';
    remSel.setAttribute('aria-label', tr('settings.subjectReminderLabel') + (r.code ? ' ' + r.code : ''));
    const remOpts = [
      ['', tr('settings.subjectReminderInherit')],
      ['default', tr('settings.reminderDefault')],
      ['none', tr('settings.reminderNone')],
      ['10', tr('settings.reminderMinutes', { min: 10 })],
      ['15', tr('settings.reminderMinutes', { min: 15 })],
      ['30', tr('settings.reminderMinutes', { min: 30 })],
      ['60', tr('settings.reminderMinutes', { min: 60 })]
    ];
    for (const [val, labelText] of remOpts) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = labelText;
      if ((r.reminder || '') === val) opt.selected = true;
      remSel.appendChild(opt);
    }
    remSel.addEventListener('change', () => { r.reminder = remSel.value; save(); });
    remWrap.append(remSpan, remSel);
    actions.append(remWrap, ban, del);
    const colorField = document.createElement('div'); colorField.className = 'subject-palette';
    const colorLabel = document.createElement('span'); colorLabel.textContent = tr('settings.eventColor');
    colorField.append(colorLabel, pal);
    const controls = document.createElement('div'); controls.className = 'subject-controls';
    controls.append(colorField, actions);
    const noteField = labelledField(tr('settings.subjectNoteOpt'), note);
    noteField.classList.add('subject-note-field');
    row.append(labelledField(tr('settings.subjectCode'), code), labelledField(tr('settings.subjectNameOpt'), name), noteField, controls);
    frag.appendChild(row);
  });
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = tr('settings.noSubjects');
    frag.appendChild(empty);
  }
  box.replaceChildren(frag);
}

function renderBlacklist() {
  const bl = $('blacklist');
  const frag = document.createDocumentFragment();
  blacklist.forEach((b, i) => {
    const row = document.createElement('div'); row.className = 'hidden-rule';
    const content = document.createElement('div'); content.className = 'hidden-rule-content';
    const kind = document.createElement('span'); kind.className = 'rule-kind'; kind.textContent = ruleLabel(b);
    const value = document.createElement('strong'); value.textContent = b.match;
    content.append(kind, value);
    if (b.name) { const note = document.createElement('small'); note.textContent = b.name; content.append(note); }
    const restore = actionButton('restore', tr('common.restore'), () => {
      blacklist.splice(i, 1); save(); renderBlacklist(); syncSubjectHiddenStates();
      ($('blacklist').querySelector('button') || $('filterMatch')).focus();
    }, true);
    row.append(uiIcon('hide'), content, restore); frag.appendChild(row);
  });
  if (!blacklist.length) {
    const empty = document.createElement('p'); empty.className = 'filter-empty';
    empty.textContent = tr('settings.noHidden'); frag.appendChild(empty);
  }
  bl.replaceChildren(frag);
  $('filterCount').textContent = ruleCount(blacklist.length);
  updateFilterField();
}

function renderDefaultPalette() {
  const dp = $('defaultPalette');
  dp.replaceWith(Object.assign(palette(defaultColor, k => { defaultColor = k; save(); }), { id: 'defaultPalette' }));
}

function render() {
  renderReminderOptions();
  renderFreshnessOptions();
  renderSubjects();
  renderSkippedSessions();
  renderBlacklist();
  renderDefaultPalette();
  renderSyncHistory();
  renderPortalVaultStatus();
  markDuplicates();
}

let timer = null;
let lastSavedSnapshot = '';

function collectCurrentSettings() {
  const subjects = Object.create(null);
  rows.forEach(r => {
    const code = normalizeSubjectCode(r.code);
    if (!code) return;
    const note = cleanStr(r.note, 160);
    subjects[code] = {
      color: r.color,
      name: cleanStr(r.name, 100),
      ...(r.reminder ? { reminder: r.reminder } : {}),
      ...(note ? { note } : {})
    };
  });
  const freshnessVal = Number($('freshnessDays').value);
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    subjects,
    defaultColor,
    language: $('language').value,
    animateMascot: $('animateMascot').checked,
    titleFormat: $('titleFormat').value,
    classReminder: $('classReminder').value,
    examReminder: $('examReminder').value,
    blacklist: blacklist.filter(b => b.match),
    skippedSessions: skippedSessions.slice(),
    ignoreAbsent: $('ignoreAbsent').checked,
    automaticTimetable: $('automaticTimetable').checked,
    weeksToCollect: $('weeksToCollect').checkValidity() ? $('weeksToCollect').valueAsNumber : SETTINGS.weeksToCollect,
    autoPortalLogin: $('autoPortalLogin').checked,
    upcomingOnly: $('upcomingOnly').checked,
    showRoomHelper: $('showRoomHelper').checked,
    freshnessDays: FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays,
    clientId: $('clientId').value.trim(),
    calendarId: $('calendarId').value.trim() || 'primary',
    examCalendarId: $('examCalendarId').value.trim()
  };
}

async function flushSave() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const current = collectCurrentSettings();
  try {
    const saved = await saveSettings(current);
    lastSavedSnapshot = JSON.stringify({ ...saved, subjects: Object.assign({}, saved.subjects) });
  } catch {
    showSettingsNotice(tr('settings.saveFailed'), true);
    return false;
  }
  showSettingsNotice(tr('settings.saved'));
  return true;
}

function save() {
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; flushSave(); }, 350);
}

function loadIntoUI(s) {
  SETTINGS.animateMascot = s.animateMascot !== false;
  $('animateMascot').checked = SETTINGS.animateMascot;
  applyLanguage(s.language, SETTINGS.animateMascot);
  $('language').value = s.language || 'en';
  $('titleFormat').value = s.titleFormat || 'vi';
  $('classReminder').value = s.classReminder || 'default';
  $('examReminder').value = s.examReminder || 'default';
  rows = Object.keys(s.subjects || {}).map(code => ({
    code,
    name: s.subjects[code]?.name || '',
    color: s.subjects[code]?.color || 'graphite',
    reminder: s.subjects[code]?.reminder || '',
    note: s.subjects[code]?.note || ''
  }));
  defaultColor = s.defaultColor;
  $('ignoreAbsent').checked = !!s.ignoreAbsent;
  $('automaticTimetable').checked = s.automaticTimetable;
  $('weeksToCollect').value = s.weeksToCollect;
  syncWeeksControl();
  $('autoPortalLogin').checked = !!s.autoPortalLogin;
  $('upcomingOnly').checked = s.upcomingOnly;
  $('showRoomHelper').checked = s.showRoomHelper !== false;
  const freshnessVal = Number(s.freshnessDays);
  $('freshnessDays').value = String(FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays);
  skippedSessions = Array.isArray(s.skippedSessions) ? s.skippedSessions.slice() : [];
  blacklist = (s.blacklist || []).map(b => ({ match: b.match, name: b.name || '', ...(b.type ? { type: b.type } : {}) }));
  $('clientId').value = s.clientId || '';
  $('calendarId').value = s.calendarId || 'primary';
  $('examCalendarId').value = s.examCalendarId || '';
  validateClientId();
  validateCalendarIds();
  resetPurgePreview();
  setPurgeStatus('');
  render();
}

$('addRow').addEventListener('click', () => {
  rows.push({ code: '', name: '', color: 'lavender', reminder: '', note: '' });
  renderSubjects();
  markDuplicates();
  const inputs = document.querySelectorAll('#subjects .code');
  if (inputs.length) inputs[inputs.length - 1].focus();
});

function applyAutoColors(recolorAll) {
  const preset = $('palettePreset')?.value || 'distinct';
  const codedRows = rows.filter(r => normalizeSubjectCode(r.code));
  if (!codedRows.length) {
    showSettingsNotice(tr('settings.autoColorNone'));
    return;
  }

  const working = { subjects: Object.create(null) };
  const targetList = [];

  if (recolorAll) {
    for (const r of codedRows) {
      const code = normalizeSubjectCode(r.code);
      if (!working.subjects[code]) {
        working.subjects[code] = {
          color: normalizeColorName(r.color) || 'graphite',
          name: cleanStr(r.name, 100),
          ...(r.reminder ? { reminder: r.reminder } : {}),
          ...(cleanStr(r.note, 160) ? { note: cleanStr(r.note, 160) } : {})
        };
        targetList.push({ code, name: r.name });
      }
    }
  } else {
    const usedColors = new Set();
    const defNorm = normalizeColorName(defaultColor) || 'graphite';
    for (const r of codedRows) {
      const code = normalizeSubjectCode(r.code);
      const col = normalizeColorName(r.color) || 'graphite';
      const needsColor = col === 'graphite' || col === defNorm || usedColors.has(col);
      if (needsColor) {
        targetList.push({ code, name: r.name });
      } else {
        usedColors.add(col);
        working.subjects[code] = {
          color: col,
          name: cleanStr(r.name, 100),
          ...(r.reminder ? { reminder: r.reminder } : {}),
          ...(cleanStr(r.note, 160) ? { note: cleanStr(r.note, 160) } : {})
        };
      }
    }
  }

  const assigned = autoAssignSubjectColors(working, targetList, preset, { recolorAll });
  if (!assigned) {
    showSettingsNotice(tr('settings.autoColorNone'));
    return;
  }
  for (const r of rows) {
    const code = normalizeSubjectCode(r.code);
    if (code && working.subjects[code]?.color) {
      r.color = working.subjects[code].color;
    }
  }
  renderSubjects();
  markDuplicates();
  save();
  showSettingsNotice(tr('settings.autoColorApplied', { count: assigned }));
}

$('autoAssignColorsBtn').addEventListener('click', () => applyAutoColors(false));
$('applyPresetBtn').addEventListener('click', () => applyAutoColors(true));

$('restoreAllSkippedBtn').addEventListener('click', async () => {
  skippedSessions = [];
  renderSkippedSessions();
  const ok = await flushSave();
  if (ok) showSettingsNotice(tr('settings.skippedRestored'));
});

$('clearHistoryBtn').addEventListener('click', async () => {
  try {
    const res = await ext.runtime?.sendMessage?.({ type: 'history:clear' }).catch(() => null);
    if (!res || !res.cleared) {
      await ext.storage.local.remove('syncHistory');
    }
  } catch {
    await ext.storage.local.remove('syncHistory').catch(() => {});
  }
  syncHistory = [];
  renderSyncHistory();
  showSettingsNotice(tr('settings.historyCleared'));
});

function selectedFilterMode() { return $('filterType').querySelector('input:checked').value; }
function updateFilterField() {
  const mode = selectedFilterMode(), combined = mode === 'legacy';
  const code = mode !== 'name';
  $('filterForm').dataset.mode = mode;
  $('filterMatchLabel').textContent = tr(code ? 'settings.modeCode' : 'settings.modeName');
  $('filterMatch').placeholder = tr(code ? 'settings.placeholderCode' : 'settings.placeholderKeyword');
  $('filterKeywordField').hidden = !combined;
  $('filterKeyword').disabled = !combined;
  $('filterKeyword').placeholder = tr('settings.placeholderKeyword');
  $('filterOr').hidden = !combined;
  $('filterCombinedHint').textContent = tr(combined ? 'settings.hintCombined' : code ? 'settings.hintCode' : 'settings.hintName');
  $('filterMatch').setAttribute('aria-describedby', 'filterError filterCombinedHint');
}
function clearFilterError() {
  $('filterError').hidden = true;
  for (const id of ['filterMatch', 'filterKeyword']) $(id).removeAttribute('aria-invalid');
}
$('filterType').addEventListener('change', () => { updateFilterField(); clearFilterError(); });
for (const id of ['filterMatch', 'filterKeyword']) $(id).addEventListener('input', clearFilterError);
$('filterForm').addEventListener('submit', event => {
  event.preventDefault();
  const mode = selectedFilterMode();
  const candidates = [{ match: cleanStr($('filterMatch').value, 100), type: mode === 'legacy' ? 'code' : mode, field: 'filterMatch' }];
  if (mode === 'legacy') candidates.push({ match: cleanStr($('filterKeyword').value, 100), type: 'name', field: 'filterKeyword' });
  const rules = candidates.filter(rule => rule.match);
  const duplicate = rules.find(rule => blacklist.some(b => b.match.toLowerCase() === rule.match.toLowerCase() && ruleType(b) === rule.type));
  const errorKey = blacklist.length + rules.length > 100
    ? 'settings.filterErrMax'
    : !rules.length ? 'settings.filterErrEmpty'
    : duplicate ? 'settings.filterErrDup' : '';
  if (errorKey) {
    $('filterError').textContent = tr(errorKey);
    $('filterError').hidden = false;
    const field = $(duplicate ? duplicate.field : 'filterMatch');
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    return;
  }
  blacklist.push(...rules.map(({ match, type }) => ({ match, name: '', type })));
  $('filterMatch').value = ''; $('filterKeyword').value = ''; clearFilterError();
  save(); renderBlacklist(); syncSubjectHiddenStates(); $('filterMatch').focus();
});

$('copyRedirect').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('redirect').value); }
  catch { showSettingsNotice(tr('settings.copyFailed'), true); return; }
  $('copyRedirect').textContent = tr('common.copied');
  setTimeout(() => { $('copyRedirect').textContent = tr('common.copy'); }, 1200);
});

async function openCalendarPicker({ btnId, inputId, rowId, pickerId }) {
  const btn = $(btnId);
  const original = tr('settings.browseCalendars');
  btn.disabled = true;
  btn.textContent = tr('settings.loadingCalendars');
  try {
    await flushSave();
    const res = await ext.runtime.sendMessage({ type: 'calendar:list' });
    if (!res || res.error || !Array.isArray(res.calendars)) {
      throw new Error(res?.error || tr('settings.calendarsFailed'));
    }
    const picker = $(pickerId);
    picker.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = tr('settings.pickCalendar');
    picker.appendChild(placeholder);
    const current = $(inputId).value.trim();
    res.calendars.forEach(cal => {
      const opt = document.createElement('option');
      opt.value = cal.id;
      opt.textContent = cal.primary ? cal.summary + ' (primary)' : cal.summary;
      if (cal.id === current) opt.selected = true;
      picker.appendChild(opt);
    });
    $(rowId).hidden = false;
    picker.focus();
  } catch (err) {
    showSettingsNotice(err.message || tr('settings.calendarsFailed'), true);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

$('browseCalendars').addEventListener('click', () => openCalendarPicker({
  btnId: 'browseCalendars', inputId: 'calendarId', rowId: 'calendarPickerRow', pickerId: 'calendarPicker'
}));
$('calendarPicker').addEventListener('change', () => {
  const chosen = $('calendarPicker').value;
  if (!chosen) return;
  $('calendarId').value = chosen;
  validateCalendarIds();
  resetPurgePreview();
  setPurgeStatus('');
  save();
});

$('browseExamCalendars').addEventListener('click', () => openCalendarPicker({
  btnId: 'browseExamCalendars', inputId: 'examCalendarId', rowId: 'examCalendarPickerRow', pickerId: 'examCalendarPicker'
}));
$('examCalendarPicker').addEventListener('change', () => {
  const chosen = $('examCalendarPicker').value;
  if (!chosen) return;
  $('examCalendarId').value = chosen;
  validateCalendarIds();
  resetPurgePreview();
  setPurgeStatus('');
  save();
});

let lastPurgeScan = null;
function resetPurgePreview() {
  lastPurgeScan = null;
  $('executePurgeBtn').hidden = true;
  $('executePurgeBtn').textContent = '';
}
function setPurgeStatus(msg, error = false) {
  const el = $('purgeStatus');
  el.textContent = msg;
  el.classList.toggle('is-error', error);
  el.hidden = !msg;
}
$('purgeScope').addEventListener('change', () => { resetPurgePreview(); setPurgeStatus(''); });
$('purgeKind').addEventListener('change', () => { resetPurgePreview(); setPurgeStatus(''); });

$('scanPurgeBtn').addEventListener('click', async () => {
  const btn = $('scanPurgeBtn');
  const execBtn = $('executePurgeBtn');
  btn.disabled = true;
  execBtn.hidden = true;
  setPurgeStatus(tr('settings.purgeScanning'));
  try {
    await flushSave();
    const scope = $('purgeScope').value;
    const kind = $('purgeKind').value;
    const res = await ext.runtime.sendMessage({ type: 'sync:purgePreview', scope, kind });
    if (!res || res.error) throw new Error(res?.error || tr('settings.calendarsFailed'));
    const total = Number(res.total) || 0;
    if (!total) {
      resetPurgePreview();
      setPurgeStatus(tr('settings.purgeNoneFound'));
      return;
    }
    lastPurgeScan = { scope, kind, total };
    setPurgeStatus(tr('settings.purgeFoundCount', { count: total }));
    execBtn.textContent = tr('settings.purgeExecuteBtn', { count: total });
    execBtn.hidden = false;
  } catch (err) {
    resetPurgePreview();
    setPurgeStatus(err.message || tr('settings.calendarsFailed'), true);
  } finally {
    btn.disabled = false;
  }
});

$('executePurgeBtn').addEventListener('click', async () => {
  if (!lastPurgeScan || !lastPurgeScan.total) return;
  if (!confirm(tr('settings.purgeConfirm', { count: lastPurgeScan.total }))) return;
  const scanBtn = $('scanPurgeBtn');
  const execBtn = $('executePurgeBtn');
  scanBtn.disabled = true;
  execBtn.disabled = true;
  setPurgeStatus(tr('settings.purgeRunning'));
  try {
    const res = await ext.runtime.sendMessage({
      type: 'sync:purge',
      scope: lastPurgeScan.scope,
      kind: lastPurgeScan.kind
    });
    if (!res || res.error) throw new Error(res?.error || tr('settings.calendarsFailed'));
    const deleted = Number(res.deleted) || 0;
    resetPurgePreview();
    setPurgeStatus(tr('settings.purgeDone', { count: deleted }));
    showSettingsNotice(tr('settings.purgeDone', { count: deleted }));
  } catch (err) {
    setPurgeStatus(err.message || tr('settings.calendarsFailed'), true);
  } finally {
    scanBtn.disabled = false;
    execBtn.disabled = false;
  }
});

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
    const imported = parseImportedSettings(text, $('clientId').value.trim());
    clearTimeout(timer); timer = null;
    loadIntoUI(imported);
    await flushSave();
    showSettingsNotice(tr('settings.imported'));
  } catch {
    showSettingsNotice(tr('settings.importInvalid'), true);
  }
});

$('reset').addEventListener('click', async () => {
  if (!confirm(tr('settings.resetConfirm'))) return;
  clearTimeout(timer); timer = null;
  await ext.storage.local.remove('settings');
  await clearPortalCredentials().catch(() => {});
  $('portalStudentId').value = '';
  $('portalPassword').value = '';
  $('portalPin').value = '';
  maskPortalPassword();
  clearPortalLoginError();
  loadIntoUI(JSON.parse(JSON.stringify(DEFAULTS)));
});

function syncWeeksControl() {
  const enabled = $('automaticTimetable').checked;
  const input = $('weeksToCollect');
  const val = input.valueAsNumber;
  const valid = input.checkValidity();
  input.disabled = !enabled;
  input.setAttribute('aria-invalid', String(enabled && !valid));
  $('weeksSetting').classList.toggle('is-disabled', !enabled);
  $('weeksDec').disabled = !enabled || (Number.isFinite(val) && val <= 1);
  $('weeksInc').disabled = !enabled || (Number.isFinite(val) && val >= MAX_WEEKS_TO_COLLECT);
}

function stepWeeks(delta) {
  const input = $('weeksToCollect');
  if (input.disabled) return;
  const current = Number.isFinite(input.valueAsNumber) ? Math.trunc(input.valueAsNumber) : SETTINGS.weeksToCollect;
  const next = Math.min(MAX_WEEKS_TO_COLLECT, Math.max(1, current + delta));
  input.value = String(next);
  syncWeeksControl();
  save();
}

$('ignoreAbsent').addEventListener('change', save);
$('automaticTimetable').addEventListener('change', () => { syncWeeksControl(); save(); });
$('weeksDec').addEventListener('click', () => stepWeeks(-1));
$('weeksInc').addEventListener('click', () => stepWeeks(1));
$('weeksToCollect').addEventListener('input', () => {
  syncWeeksControl();
  if ($('weeksToCollect').checkValidity()) save();
});
$('weeksToCollect').addEventListener('change', () => {
  syncWeeksControl();
  if ($('weeksToCollect').reportValidity()) save();
});
$('autoPortalLogin').addEventListener('change', save);
$('upcomingOnly').addEventListener('change', save);
$('showRoomHelper').addEventListener('change', save);
$('freshnessDays').addEventListener('change', save);
$('titleFormat').addEventListener('change', save);
$('classReminder').addEventListener('change', save);
$('examReminder').addEventListener('change', save);
$('clientId').addEventListener('input', () => { validateClientId(); save(); });
$('calendarId').addEventListener('input', () => {
  validateCalendarIds();
  resetPurgePreview();
  setPurgeStatus('');
  save();
});
$('examCalendarId').addEventListener('input', () => {
  validateCalendarIds();
  resetPurgePreview();
  setPurgeStatus('');
  save();
});

const revealClientId = $('toggleClientId');
function maskClientId() {
  $('clientId').type = 'password';
  revealClientId.setAttribute('aria-pressed', 'false');
  revealClientId.setAttribute('aria-label', tr('settings.showClientId'));
  revealClientId.title = tr('settings.showClientId');
}
revealClientId.addEventListener('click', () => {
  const show = $('clientId').type === 'password';
  $('clientId').type = show ? 'text' : 'password';
  revealClientId.setAttribute('aria-pressed', String(show));
  revealClientId.setAttribute('aria-label', tr(show ? 'settings.hideClientId' : 'settings.showClientId'));
  revealClientId.title = tr(show ? 'settings.hideClientId' : 'settings.showClientId');
});
const revealPortalPassword = $('togglePortalPassword');
function maskPortalPassword() {
  $('portalPassword').type = 'password';
  revealPortalPassword.setAttribute('aria-pressed', 'false');
}
revealPortalPassword.addEventListener('click', () => {
  const show = $('portalPassword').type === 'password';
  $('portalPassword').type = show ? 'text' : 'password';
  revealPortalPassword.setAttribute('aria-pressed', String(show));
});

function clearPortalLoginError() {
  $('portalLoginError').hidden = true;
  for (const id of ['portalStudentId', 'portalPassword', 'portalPin']) {
    $(id).removeAttribute('aria-invalid');
  }
}

for (const id of ['portalStudentId', 'portalPassword', 'portalPin']) {
  $(id).addEventListener('input', clearPortalLoginError);
}

$('portalLoginForm').addEventListener('submit', async event => {
  event.preventDefault();
  clearPortalLoginError();
  const studentId = $('portalStudentId').value.trim();
  const password = $('portalPassword').value;
  const pin = $('portalPin').value;

  if (!studentId || !password) {
    $('portalLoginError').textContent = tr('settings.portalErrEmpty');
    $('portalLoginError').hidden = false;
    if (!studentId) $('portalStudentId').setAttribute('aria-invalid', 'true');
    if (!password) $('portalPassword').setAttribute('aria-invalid', 'true');
    (!studentId ? $('portalStudentId') : $('portalPassword')).focus();
    return;
  }
  if (pin.length > 0 && pin.length < 4) {
    $('portalLoginError').textContent = tr('settings.portalErrPinShort');
    $('portalLoginError').hidden = false;
    $('portalPin').setAttribute('aria-invalid', 'true');
    $('portalPin').focus();
    return;
  }

  const saveBtn = $('savePortalLoginBtn');
  saveBtn.disabled = true;
  try {
    await savePortalCredentials({ studentId, password, pin });
    $('portalPassword').value = '';
    $('portalPin').value = '';
    maskPortalPassword();
    if (!$('autoPortalLogin').checked) {
      $('autoPortalLogin').checked = true;
      await flushSave();
    }
    await renderPortalVaultStatus();
    showSettingsNotice(tr('settings.portalSaved'));
  } catch (err) {
    const msg = err?.code === 'INVALID_PIN'
      ? tr('settings.portalErrPinShort')
      : (err?.code === 'INVALID_STUDENT_ID' || err?.code === 'INVALID_PASSWORD')
        ? tr('settings.portalErrEmpty')
        : (err?.message || tr('settings.saveFailed'));
    $('portalLoginError').textContent = msg;
    $('portalLoginError').hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
});

$('lockPortalVaultBtn').addEventListener('click', async () => {
  await lockPortalVault();
  await renderPortalVaultStatus();
  showSettingsNotice(tr('settings.portalLocked'));
});

$('clearPortalLoginBtn').addEventListener('click', async () => {
  if (!confirm(tr('settings.portalClearConfirm'))) return;
  await clearPortalCredentials();
  $('portalStudentId').value = '';
  $('portalPassword').value = '';
  $('portalPin').value = '';
  maskPortalPassword();
  clearPortalLoginError();
  $('autoPortalLogin').checked = false;
  await flushSave();
  await renderPortalVaultStatus();
  showSettingsNotice(tr('settings.portalCleared'));
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    maskClientId();
    maskPortalPassword();
    if (timer) flushSave();
  }
});
window.addEventListener('pagehide', () => { if (timer) flushSave(); });

$('language').addEventListener('change', () => {
  applyLanguage($('language').value, $('animateMascot').checked);
  maskClientId();
  render();
  save();
});
$('animateMascot').addEventListener('change', () => {
  SETTINGS.animateMascot = $('animateMascot').checked;
  document.body.classList.toggle('motion-off', !SETTINGS.animateMascot);
  save();
});

function validateClientId() {
  const value = $('clientId').value.trim();
  const invalid = !!value && !CLIENT_ID_RE.test(value);
  $('clientIdHint').style.display = invalid ? 'block' : 'none';
  $('clientId').setAttribute('aria-invalid', String(invalid));
}

function validateCalendarIds() {
  const cal = $('calendarId').value.trim() || 'primary';
  $('calendarId').setAttribute('aria-invalid', String(!CALENDAR_ID_RE.test(cal)));
  const examCal = $('examCalendarId').value.trim();
  $('examCalendarId').setAttribute('aria-invalid', String(!!examCal && !CALENDAR_ID_RE.test(examCal)));
}

let noticeTimer;
function showSettingsNotice(message, error = false) {
  clearTimeout(noticeTimer);
  $('saved').textContent = message;
  $('saved').classList.toggle('error', error);
  $('saved').classList.add('show');
  markUIFeedback($('saved'));
  noticeTimer = setTimeout(() => $('saved').classList.remove('show'), error ? 6000 : 1600);
}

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
  $('redirect').value = ext.identity.getRedirectURL();
  loadIntoUI(await loadSettings());
  await loadSyncHistory();
  ext.storage.onChanged.addListener(async (ch, area) => {
    if (area === 'local' && ch.settings) {
      const incoming = await loadSettings();
      const incomingSnapshot = JSON.stringify({ ...incoming, subjects: Object.assign({}, incoming.subjects) });
      if (incomingSnapshot !== lastSavedSnapshot) {
        lastSavedSnapshot = incomingSnapshot;
        loadIntoUI(incoming);
      }
    }
    if (area === 'local' && ch.syncHistory) {
      syncHistory = Array.isArray(ch.syncHistory.newValue) ? ch.syncHistory.newValue : [];
      renderSyncHistory();
    }
    if ((area === 'local' && ch[VAULT_STORAGE_KEY]) || area === 'session') {
      renderPortalVaultStatus();
    }
  });
})();
