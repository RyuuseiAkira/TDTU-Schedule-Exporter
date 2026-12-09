// lib/options-appearance.mjs — Settings Appearance section controller (UI theme, Minimal mode, custom templates & live preview).
import { UI_THEMES } from './config.mjs';
import { buildDescription, formatEventTitle, SETTINGS } from './shared.mjs';
import { applyAppearancePrefs, bindSystemThemeListener } from './schedule-ui.mjs';
import { DESCRIPTION_TOKENS, TITLE_TOKENS } from './templates.mjs';

const $ = id => document.getElementById(id);

const SAMPLE_CLASS = {
  code: '501042',
  name: 'Phương pháp lập trình',
  engName: 'Programming Methodology',
  room: 'F307',
  group: 'Nhóm 5',
  periodStart: 1,
  periodEnd: 3,
  note: ''
};

const SAMPLE_EXAM = {
  code: '501042',
  name: 'Phương pháp lập trình',
  engName: 'Programming Methodology',
  room: 'C305',
  group: 'Nhóm 5',
  start: '2026-12-18T07:30:00',
  end: '2026-12-18T09:00:00',
  note: ''
};

function insertTokenAtCursor(input, token) {
  if (!input) return;
  const val = input.value;
  const start = typeof input.selectionStart === 'number' ? input.selectionStart : val.length;
  const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : val.length;
  const prefix = val.slice(0, start);
  const suffix = val.slice(end);
  const spacer = prefix && !/[\s(\[-–—·|]$/.test(prefix) ? ' ' : '';
  const inserted = spacer + token;
  const next = (prefix + inserted + suffix).slice(0, input.maxLength > 0 ? input.maxLength : 240);
  input.value = next;
  const pos = Math.min(next.length, start + inserted.length);
  try {
    input.focus();
    input.setSelectionRange(pos, pos);
  } catch {}
}

export function createAppearanceSectionController({ scheduleSave, flushSave }) {
  bindSystemThemeListener(() => SETTINGS);

  function buildTokenChips(containerId, tokens, targetInputId) {
    const bar = $(containerId);
    if (!bar) return;
    const frag = document.createDocumentFragment();
    tokens.forEach(token => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'token-chip';
      btn.dataset.token = token;
      btn.textContent = token;
      btn.addEventListener('click', () => {
        insertTokenAtCursor($(targetInputId), token);
        updatePreview();
        scheduleSave();
      });
      frag.appendChild(btn);
    });
    bar.replaceChildren(frag);
  }

  buildTokenChips('titleTokenBar', TITLE_TOKENS, 'titleTemplate');
  buildTokenChips('descTokenBar', DESCRIPTION_TOKENS, 'descriptionTemplate');

  function updatePreview() {
    const titleFmt = $('titleFormat')?.value || 'vi';
    const titleWrap = $('titleTemplateWrap');
    if (titleWrap) titleWrap.hidden = titleFmt !== 'custom';

    const previewSettings = {
      ...SETTINGS,
      titleFormat: titleFmt,
      titleTemplate: $('titleTemplate')?.value.trim() || '',
      descriptionTemplate: $('descriptionTemplate')?.value.trim() || '',
      showRoomHelper: $('showRoomHelper') ? $('showRoomHelper').checked : SETTINGS.showRoomHelper
    };
    const titleEl = $('templatePreviewTitle');
    const descEl = $('templatePreviewDesc');
    const examEl = $('templatePreviewExamTitle');
    if (titleEl) titleEl.textContent = formatEventTitle(SAMPLE_CLASS, previewSettings, false);
    if (descEl) descEl.textContent = buildDescription(SAMPLE_CLASS, previewSettings);
    if (examEl) examEl.textContent = formatEventTitle(SAMPLE_EXAM, previewSettings, true);
  }

  function load(s) {
    const uiTheme = UI_THEMES.includes(s?.uiTheme) ? s.uiTheme : 'dark';
    const minimalMode = Boolean(s?.minimalMode);
    if ($('uiTheme')) $('uiTheme').value = uiTheme;
    if ($('minimalMode')) $('minimalMode').checked = minimalMode;
    if ($('titleTemplate')) $('titleTemplate').value = s?.titleTemplate || '';
    if ($('descriptionTemplate')) $('descriptionTemplate').value = s?.descriptionTemplate || '';
    applyAppearancePrefs({ uiTheme, minimalMode });
    updatePreview();
  }

  function render() {
    applyAppearancePrefs(readValues());
    updatePreview();
  }

  function readValues() {
    const rawTheme = $('uiTheme')?.value;
    return {
      uiTheme: UI_THEMES.includes(rawTheme) ? rawTheme : 'dark',
      minimalMode: Boolean($('minimalMode')?.checked),
      titleTemplate: ($('titleTemplate')?.value || '').trim().slice(0, 120),
      descriptionTemplate: ($('descriptionTemplate')?.value || '').trim().slice(0, 240)
    };
  }

  $('uiTheme')?.addEventListener('change', () => {
    const vals = readValues();
    SETTINGS.uiTheme = vals.uiTheme;
    applyAppearancePrefs(vals);
    flushSave();
  });

  $('minimalMode')?.addEventListener('change', () => {
    const vals = readValues();
    SETTINGS.minimalMode = vals.minimalMode;
    applyAppearancePrefs(vals);
    flushSave();
  });

  for (const id of ['titleTemplate', 'descriptionTemplate']) {
    $(id)?.addEventListener('input', () => {
      updatePreview();
      scheduleSave();
    });
  }

  return { load, render, readValues, updatePreview };
}
