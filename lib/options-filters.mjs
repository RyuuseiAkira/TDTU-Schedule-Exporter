// lib/options-filters.mjs — Settings schedule filters, expandable skipped sessions restore, and blacklist rules.
import { cleanStr, matchesFilter, SETTINGS } from './shared.mjs';
import { ruleCount, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { createActionButton } from './options-subjects.mjs';

const $ = id => document.getElementById(id);

function formatSkippedSessionLabel(key) {
  const parts = String(key || '').split('|');
  if (parts.length !== 4) return { label: String(key || ''), code: '' };
  const [dateIso, code, ps, pe] = parts;
  return {
    label: [dateIso, code, `P${ps}–${pe}`].filter(Boolean).join(' · '),
    code
  };
}

function ruleType(rule) {
  return rule.type || 'legacy';
}

function ruleLabel(rule) {
  return tr(rule.type === 'code' ? 'settings.modeCode' : rule.type === 'name' ? 'settings.modeName' : 'settings.modeLegacy');
}

export function createFiltersSectionController({
  flushSave,
  cancelPendingSave,
  showNotice,
  onBlacklistChanged,
  getSubjectName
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
    if (index >= 0) blacklist = blacklist.toSpliced(index, 1);
    else {
      if (blacklist.length >= 100) {
        showNotice?.(tr('settings.filterErrMax'), true);
        return;
      }
      blacklist = [...blacklist, { match: row.code, name: row.name, type: 'code' }];
    }
    flushSave();
    renderBlacklist();
    onBlacklistChanged?.();
  }

  function renderSkippedSessions() {
    const block = $('skippedSessionsBlock');
    const list = $('skippedSessionsList');
    const badge = $('skippedSessionsBadge');
    if (!block) return;
    const count = skippedSessions.length;
    const wasHidden = block.hidden;
    block.hidden = count === 0;
    if (count > 0 && wasHidden) block.open = true;
    $('skippedSessionsCount').textContent = tr('settings.skippedCount', { count });
    if (badge) badge.textContent = String(count);

    if (!list) return;
    const frag = document.createDocumentFragment();
    skippedSessions.forEach(key => {
      const li = document.createElement('li');
      li.className = 'skipped-session-item';
      const meta = document.createElement('div');
      meta.className = 'skipped-session-meta';
      const { label, code } = formatSkippedSessionLabel(key);
      const keyEl = document.createElement('span');
      keyEl.className = 'skipped-session-key';
      keyEl.textContent = label;
      meta.appendChild(keyEl);

      const subjectName = code ? (getSubjectName?.(code) || SETTINGS.subjects?.[code]?.name || '') : '';
      if (subjectName) {
        const nameEl = document.createElement('span');
        nameEl.className = 'skipped-session-name';
        nameEl.textContent = subjectName;
        meta.appendChild(nameEl);
      }

      const restoreBtn = createActionButton('restore', tr('common.restore'), async () => {
        cancelPendingSave();
        const idx = skippedSessions.indexOf(key);
        if (idx >= 0) skippedSessions = skippedSessions.toSpliced(idx, 1);
        renderSkippedSessions();
        const ok = await flushSave({ silent: true });
        if (ok) showNotice(skippedSessions.length ? tr('settings.saved') : tr('settings.skippedRestored'));
        ($('skippedSessionsList')?.querySelector('button') || $('upcomingOnly'))?.focus({ preventScroll: true });
      }, true);

      li.append(meta, restoreBtn);
      frag.appendChild(li);
    });
    list.replaceChildren(frag);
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
    const hasMatchErr = !$('filterError').hidden && $('filterMatch').getAttribute('aria-invalid') === 'true';
    $('filterMatch').setAttribute('aria-describedby', hasMatchErr ? 'filterError filterCombinedHint' : 'filterCombinedHint');
  }

  function clearFilterError() {
    $('filterError').hidden = true;
    for (const id of ['filterMatch', 'filterKeyword']) {
      $(id).removeAttribute('aria-invalid');
      $(id).setAttribute('aria-describedby', 'filterCombinedHint');
    }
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
        blacklist = blacklist.toSpliced(i, 1);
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

  $('ignoreAbsent').addEventListener('change', () => { flushSave(); });
  $('upcomingOnly').addEventListener('change', () => { flushSave(); });

  $('restoreAllSkippedBtn').addEventListener('click', async () => {
    cancelPendingSave();
    skippedSessions = [];
    renderSkippedSessions();
    $('upcomingOnly')?.focus({ preventScroll: true });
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
      field.setAttribute('aria-describedby', 'filterError filterCombinedHint');
      field.focus();
      return;
    }
    blacklist = [...blacklist, ...rules.map(({ match, type }) => ({ match, name: '', type }))];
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
    $('upcomingOnly').checked = s.upcomingOnly;
    skippedSessions = Array.isArray(s.skippedSessions) ? [...s.skippedSessions] : [];
    blacklist = (s.blacklist || []).map(b => ({ match: b.match, name: b.name || '', ...(b.type ? { type: b.type } : {}) }));
  }

  function render() {
    renderSkippedSessions();
    renderBlacklist();
  }

  function getValues() {
    return {
      blacklist: blacklist.filter(b => b.match),
      skippedSessions: skippedSessions.slice(),
      ignoreAbsent: $('ignoreAbsent').checked,
      upcomingOnly: $('upcomingOnly').checked
    };
  }

  return { load, render, getValues, getSubjectHiddenState, toggleHiddenSubject };
}
