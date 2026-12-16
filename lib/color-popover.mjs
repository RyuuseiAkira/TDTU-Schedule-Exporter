// lib/color-popover.mjs — reusable inline 11-color Google Calendar swatch popover (collection.html & popup.html).
import { GOOGLE_COLORS } from './config.mjs';
import { colorForClass, h, saveSettings, setSubjectEntry, SETTINGS, toStorageSettings } from './shared.mjs';
import { tr } from './i18n.mjs';
import { attachFloatingPopover } from './schedule-ui.mjs';
import { reportDiagnostic } from './diagnostics.mjs';

const COLOR_KEYS = Object.keys(GOOGLE_COLORS);
const FALLBACK_GRID_COLS = 7;

function buildSwatchRows(swatches) {
  const tops = swatches.map(el => el.getBoundingClientRect?.()?.top);
  if (tops.every(Number.isFinite)) {
    const rows = [];
    for (let i = 0; i < swatches.length; i++) {
      if (rows.length && Math.abs(tops[i] - rows[rows.length - 1].top) <= 4) {
        rows[rows.length - 1].items.push(swatches[i]);
      } else {
        rows.push({ top: tops[i], items: [swatches[i]] });
      }
    }
    if (rows.length >= 2) return rows.map(r => r.items);
  }
  const chunked = [];
  for (let i = 0; i < swatches.length; i += FALLBACK_GRID_COLS) {
    chunked.push(swatches.slice(i, i + FALLBACK_GRID_COLS));
  }
  return chunked;
}

export function createColorPopover({ popover, grid, titleEl, closeBtn, onSaved, getRestoreFocus, persistSettings = saveSettings, onSaveError } = {}) {
  let target = null;

  const floating = attachFloatingPopover({
    popover,
    onClose: restoreFocus => close(restoreFocus),
    defaultWidth: 260,
    defaultHeight: 110
  });

  function close(restoreFocus = false) {
    if (popover.hidden) return;
    const trigger = target?.trigger;
    popover.hidden = true;
    target = null;
    floating.disarm();
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function open(item, trigger) {
    if (!item?.code) return;
    titleEl.textContent = tr('collection.changeColorTitle', { code: item.code });
    const currentId = colorForClass(item, SETTINGS).id;
    target = { item, trigger };

    grid.replaceChildren(...COLOR_KEYS.map(colorKey => {
      const info = GOOGLE_COLORS[colorKey];
      const label = colorKey.charAt(0).toUpperCase() + colorKey.slice(1);
      const swatch = h('button', {
        type: 'button',
        class: 'color-swatch',
        'data-color': colorKey,
        'aria-label': label,
        title: label,
        'aria-pressed': String(info.id === currentId),
        style: 'background:' + info.hex
      });
      swatch.addEventListener('click', async () => {
        const prevTrigger = target?.trigger;
        const nextSettings = toStorageSettings(SETTINGS);
        setSubjectEntry(nextSettings, item.code, colorKey, item.name || '');
        close(false);
        try {
          await persistSettings(nextSettings);
          if (onSaved) await onSaved(item, colorKey);
        } catch {
          reportDiagnostic('settings.save-failed');
          onSaveError?.();
        } finally {
          if (popover.hidden) {
            const restoreTarget = (typeof getRestoreFocus === 'function' ? getRestoreFocus(item) : null)
              || (prevTrigger?.isConnected ? prevTrigger : null);
            restoreTarget?.focus?.({ preventScroll: true });
          }
        }
      });
      return swatch;
    }));

    popover.hidden = false;
    floating.arm();
    floating.position(trigger);
    grid.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true }) || grid.querySelector('button')?.focus({ preventScroll: true });
  }

  const onCloseClick = () => close(true);
  const onGridKeydown = event => {
    if (popover.hidden) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const swatches = Array.from(grid.querySelectorAll('button'));
    if (!swatches.length) return;
    const active = swatches.includes(event.target) ? event.target : document.activeElement;
    const idx = swatches.indexOf(active);
    if (idx < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const step = event.key === 'ArrowRight' ? 1 : -1;
      swatches[(idx + step + swatches.length) % swatches.length]?.focus();
      return;
    }
    const rows = buildSwatchRows(swatches);
    const rowIdx = rows.findIndex(r => r.includes(active));
    const colIdx = rows[rowIdx].indexOf(active);
    const nextRow = rows[(rowIdx + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
    nextRow[Math.min(colIdx, nextRow.length - 1)]?.focus();
  };

  grid.addEventListener('keydown', onGridKeydown);
  closeBtn?.addEventListener('click', onCloseClick);

  function destroy() {
    close(false);
    floating.destroy();
    grid.removeEventListener('keydown', onGridKeydown);
    closeBtn?.removeEventListener('click', onCloseClick);
  }

  return { open, close, destroy };
}
