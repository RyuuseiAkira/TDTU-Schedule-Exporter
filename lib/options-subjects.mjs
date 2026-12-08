// lib/options-subjects.mjs — Settings subject colors, personal notes/reminders, palette presets, and duplicate protection.
import { GOOGLE_COLORS } from './config.mjs';
import {
  autoAssignSubjectColors, cleanStr, lookupColor, normalizeColorName, normalizeSubjectCode
} from './shared.mjs';
import { tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';

const $ = id => document.getElementById(id);
const COLOR_KEYS = Object.keys(GOOGLE_COLORS);

export function createActionButton(name, label, onClick, text = false) {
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

function createPalette(selected, onPick) {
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

function buildReminderSelect(row, onChange) {
  const wrap = document.createElement('label');
  wrap.className = 'subject-reminder-wrap';
  const label = document.createElement('span');
  label.textContent = tr('settings.subjectReminderLabel');
  const select = document.createElement('select');
  select.className = 'subject-reminder';
  select.setAttribute('aria-label', tr('settings.subjectReminderLabel') + (row.code ? ' ' + row.code : ''));
  const options = [
    ['', tr('settings.subjectReminderInherit')],
    ['default', tr('settings.reminderDefault')],
    ['none', tr('settings.reminderNone')],
    ['10', tr('settings.reminderMinutes', { min: 10 })],
    ['15', tr('settings.reminderMinutes', { min: 15 })],
    ['30', tr('settings.reminderMinutes', { min: 30 })],
    ['60', tr('settings.reminderMinutes', { min: 60 })]
  ];
  for (const [val, text] of options) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = text;
    if ((row.reminder || '') === val) opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => onChange(select.value));
  wrap.append(label, select);
  return wrap;
}

export function createSubjectsSectionController({
  scheduleSave,
  flushSave,
  showNotice,
  getHiddenState,
  onToggleHideSubject
}) {
  let rows = [];
  let defaultColor = 'graphite';

  function hasDuplicates() {
    const counts = Object.create(null);
    for (const r of rows) {
      const key = normalizeSubjectCode(r.code);
      if (!key) continue;
      if (counts[key]) return true;
      counts[key] = 1;
    }
    return false;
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
      inp.setAttribute('aria-invalid', String(dup));
      if (dup) inp.setAttribute('aria-describedby', 'duplicateCodes');
      else inp.removeAttribute('aria-describedby');
      inp.title = dup ? tr('settings.duplicateCode') : '';
    });
    const message = $('duplicateCodes');
    message.hidden = !anyDup;
    message.textContent = tr('settings.duplicateCode');
  }

  function syncHiddenStates() {
    const children = $('subjects').children;
    for (let i = 0; i < children.length; i++) {
      if (typeof children[i]._syncHidden === 'function') children[i]._syncHidden();
    }
  }

  function renderSubjects() {
    const box = $('subjects');
    const frag = document.createDocumentFragment();
    rows.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'row';

      const code = document.createElement('input');
      code.type = 'text';
      code.className = 'code';
      code.placeholder = tr('settings.subjectCode');
      code.setAttribute('aria-label', tr('settings.subjectCodeAria'));
      code.value = r.code;
      code.spellcheck = false;
      code.addEventListener('input', () => {
        r.code = code.value.trim();
        updateSubjectAction();
        markDuplicates();
        scheduleSave();
      });

      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'name';
      name.placeholder = tr('settings.subjectNameOpt');
      name.setAttribute('aria-label', tr('settings.subjectNameAria'));
      name.value = r.name;
      name.addEventListener('input', () => {
        r.name = name.value;
        updateSubjectAction();
        scheduleSave();
      });

      const note = document.createElement('input');
      note.type = 'text';
      note.className = 'subject-note';
      note.maxLength = 160;
      note.placeholder = tr('settings.subjectNoteOpt');
      note.setAttribute('aria-label', tr('settings.subjectNoteAria'));
      note.value = r.note || '';
      note.addEventListener('input', () => {
        r.note = note.value;
        scheduleSave();
      });

      const pal = createPalette(r.color, k => {
        r.color = k;
        flushSave();
      });
      pal.setAttribute('aria-label', tr('collection.subjectColor') + ' ' + r.code);

      const del = createActionButton('trash', tr('settings.removeColor'), () => {
        rows.splice(i, 1);
        flushSave();
        renderSubjects();
        markDuplicates();
        ($('subjects').querySelector('.code') || $('addRow')).focus();
      });

      const ban = createActionButton('hide', tr('settings.hideSubject'), () => {
        onToggleHideSubject(r, code);
      }, true);

      function updateSubjectAction() {
        const { hidden, directHidden } = getHiddenState(r);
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

      const actions = document.createElement('div');
      actions.className = 'subject-actions';
      const remWrap = buildReminderSelect(r, val => {
        r.reminder = val;
        flushSave();
      });
      actions.append(remWrap, ban, del);

      const colorField = document.createElement('div');
      colorField.className = 'subject-palette';
      const colorLabel = document.createElement('span');
      colorLabel.textContent = tr('settings.eventColor');
      colorField.append(colorLabel, pal);

      const controls = document.createElement('div');
      controls.className = 'subject-controls';
      controls.append(colorField, actions);

      const noteField = labelledField(tr('settings.subjectNoteOpt'), note);
      noteField.classList.add('subject-note-field');
      row.append(
        labelledField(tr('settings.subjectCode'), code),
        labelledField(tr('settings.subjectNameOpt'), name),
        noteField,
        controls
      );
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

  function renderDefaultPalette() {
    const dp = $('defaultPalette');
    dp.replaceWith(Object.assign(createPalette(defaultColor, k => {
      defaultColor = k;
      flushSave();
    }), { id: 'defaultPalette' }));
  }

  async function applyAutoColors(recolorAll) {
    const preset = $('palettePreset')?.value || 'distinct';
    const codedRows = rows.filter(r => normalizeSubjectCode(r.code));
    if (!codedRows.length) {
      showNotice(tr('settings.autoColorNone'));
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
      showNotice(tr('settings.autoColorNone'));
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
    const ok = await flushSave({ silent: true });
    if (ok) showNotice(tr('settings.autoColorApplied', { count: assigned }));
  }

  $('addRow').addEventListener('click', () => {
    rows.push({ code: '', name: '', color: 'lavender', reminder: '', note: '' });
    renderSubjects();
    markDuplicates();
    const inputs = document.querySelectorAll('#subjects .code');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
  $('autoAssignColorsBtn').addEventListener('click', () => applyAutoColors(false));
  $('applyPresetBtn').addEventListener('click', () => applyAutoColors(true));

  function load(s) {
    rows = Object.keys(s.subjects || {}).map(code => ({
      code,
      name: s.subjects[code]?.name || '',
      color: s.subjects[code]?.color || 'graphite',
      reminder: s.subjects[code]?.reminder || '',
      note: s.subjects[code]?.note || ''
    }));
    defaultColor = s.defaultColor;
  }

  function render() {
    renderSubjects();
    renderDefaultPalette();
    markDuplicates();
  }

  function getSubjectsMap() {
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
    return subjects;
  }

  function getDefaultColor() {
    return defaultColor;
  }

  return { load, render, hasDuplicates, getSubjectsMap, getDefaultColor, syncHiddenStates };
}
