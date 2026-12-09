// lib/options-appearance.mjs — Settings Appearance section controller (UI theme, Minimal mode, custom templates).
import { UI_THEMES } from './config.mjs';
import { SETTINGS } from './shared.mjs';
import { applyAppearancePrefs, bindSystemThemeListener } from './schedule-ui.mjs';

const $ = id => document.getElementById(id);

export function createAppearanceSectionController({ flushSave }) {
  bindSystemThemeListener(() => SETTINGS);

  function load(s) {
    const uiTheme = UI_THEMES.includes(s?.uiTheme) ? s.uiTheme : 'dark';
    const minimalMode = Boolean(s?.minimalMode);
    if ($('uiTheme')) $('uiTheme').value = uiTheme;
    if ($('minimalMode')) $('minimalMode').checked = minimalMode;
    applyAppearancePrefs({ uiTheme, minimalMode });
  }

  function render() {
    applyAppearancePrefs(readValues());
  }

  function readValues() {
    const rawTheme = $('uiTheme')?.value;
    return {
      uiTheme: UI_THEMES.includes(rawTheme) ? rawTheme : 'dark',
      minimalMode: Boolean($('minimalMode')?.checked)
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

  return { load, render, readValues };
}
