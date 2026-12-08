// lib/options-filters.mjs — Settings schedule filters, weeks stepper, skipped sessions, and blacklist rules.
import { DEFAULTS, FRESHNESS_DAYS_OPTIONS, MAX_WEEKS_TO_COLLECT } from './config.mjs';
import { cleanStr, matchesFilter, SETTINGS } from './shared.mjs';
import { ruleCount, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { createActionButton } from './options-subjects.mjs';

const $ = id => document.getElementById(id);

function ruleType(rule) {
  return rule.type || 'legacy';
}

function ruleLabel(rule) {
  return tr(rule.type === 'code' ? 'settings.modeCode' : rule.type === 'name' ? 'settings.modeName' : 'settings.modeLegacy');
}

export function createFiltersSectionController({
  scheduleSave,
  flushSave,
  cancelPendingSave,
  showNotice,
  onBlacklistChanged
}) {
  let blacklist = [];
  let skippedSessions = [];

  function exactRuleIndex(code) {
    return blacklist.findIndex(b => b.match.toLowerCase() === code.toLowerCase() && b.type !== 'name');
  }

  function getSubjectHiddenState(row) {
    const hidden = blacklist.some(rule => matchesFilter({ code: row.code, name: row.name }, rule));
    const directHidden = !!(row.code && exactRuleIndex(row.code) >= 0);
    return { hidden, directHidden };
  }

  function toggleHiddenSubject(row, codeInput) {
    const { hidden, directHidden } = getSubjectHiddenState(row);
    if (hidden && !directHidden) {
      $('excluded').scrollIntoView({ block: 'start' });
      const index = blacklist.findIndex(rule => matchesFilter({ code: row.code, name: row.name }, rule));
      $('blacklist').children[index]?.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
    if (!row.code) {
      codeInput?.focus();
      return;
    }
    const index = exactRuleIndex(row.code);
    if (index >= 0) blacklist.splice(index, 1);
    else blacklist.push({ match: row.code, name: row.name, type: 'code' });
    flushSave();
    renderBlacklist();
    onBlacklistChanged?.();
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

  function selectedFilterMode() {
    return $('filterType').querySelector('input:checked').value;
  }

  function updateFilterField() {
    const mode = selectedFilterMode();
    const combined = mode === 'legacy';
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

  function renderBlacklist() {
    const bl = $('blacklist');
    const frag = document.createDocumentFragment();
    blacklist.forEach((b, i) => {
      const row = document.createElement('div');
      row.className = 'hidden-rule';
      const content = document.createElement('div');
      content.className = 'hidden-rule-content';
      const kind = document.createElement('span');
      kind.className = 'rule-kind';
      kind.textContent = ruleLabel(b);
      const value = document.createElement('strong');
      value.textContent = b.match;
      content.append(kind, value);
      if (b.name) {
        const note = document.createElement('small');
        note.textContent = b.name;
        content.append(note);
      }
      const restore = createActionButton('restore', tr('common.restore'), () => {
        blacklist.splice(i, 1);
        flushSave();
        renderBlacklist();
        onBlacklistChanged?.();
        ($('blacklist').querySelector('button') || $('filterMatch')).focus();
      }, true);
      row.append(uiIcon('hide'), content, restore);
      frag.appendChild(row);
    });
    if (!blacklist.length) {
      const empty = document.createElement('p');
      empty.className = 'filter-empty';
      empty.textContent = tr('settings.noHidden');
      frag.appendChild(empty);
    }
    bl.replaceChildren(frag);
    $('filterCount').textContent = ruleCount(blacklist.length);
    updateFilterField();
  }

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
    scheduleSave();
  }

  $('ignoreAbsent').addEventListener('change', () => { flushSave(); });
  $('automaticTimetable').addEventListener('change', () => { syncWeeksControl(); flushSave(); });
  $('weeksDec').addEventListener('click', () => stepWeeks(-1));
  $('weeksInc').addEventListener('click', () => stepWeeks(1));
  $('weeksToCollect').addEventListener('input', () => {
    syncWeeksControl();
    if ($('weeksToCollect').checkValidity()) scheduleSave();
  });
  $('weeksToCollect').addEventListener('change', () => {
    syncWeeksControl();
    if ($('weeksToCollect').reportValidity()) flushSave();
  });
  $('upcomingOnly').addEventListener('change', () => { flushSave(); });
  $('showRoomHelper').addEventListener('change', () => { flushSave(); });
  $('freshnessDays').addEventListener('change', () => { flushSave(); });

  $('restoreAllSkippedBtn').addEventListener('click', async () => {
    cancelPendingSave();
    skippedSessions = [];
    renderSkippedSessions();
    const ok = await flushSave({ silent: true });
    if (ok) showNotice(tr('settings.skippedRestored'));
  });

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
    $('filterMatch').value = '';
    $('filterKeyword').value = '';
    clearFilterError();
    flushSave();
    renderBlacklist();
    onBlacklistChanged?.();
    $('filterMatch').focus();
  });

  function load(s) {
    $('ignoreAbsent').checked = !!s.ignoreAbsent;
    $('automaticTimetable').checked = s.automaticTimetable;
    $('weeksToCollect').value = s.weeksToCollect;
    syncWeeksControl();
    $('upcomingOnly').checked = s.upcomingOnly;
    $('showRoomHelper').checked = s.showRoomHelper !== false;
    const freshnessVal = Number(s.freshnessDays);
    $('freshnessDays').value = String(FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays);
    skippedSessions = Array.isArray(s.skippedSessions) ? s.skippedSessions.slice() : [];
    blacklist = (s.blacklist || []).map(b => ({ match: b.match, name: b.name || '', ...(b.type ? { type: b.type } : {}) }));
  }

  function render() {
    renderFreshnessOptions();
    renderSkippedSessions();
    renderBlacklist();
  }

  function getValues() {
    const freshnessVal = Number($('freshnessDays').value);
    return {
      blacklist: blacklist.filter(b => b.match),
      skippedSessions: skippedSessions.slice(),
      ignoreAbsent: $('ignoreAbsent').checked,
      automaticTimetable: $('automaticTimetable').checked,
      weeksToCollect: $('weeksToCollect').checkValidity() ? $('weeksToCollect').valueAsNumber : SETTINGS.weeksToCollect,
      upcomingOnly: $('upcomingOnly').checked,
      showRoomHelper: $('showRoomHelper').checked,
      freshnessDays: FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays
    };
  }

  return { load, render, getValues, getSubjectHiddenState, toggleHiddenSubject };
}
