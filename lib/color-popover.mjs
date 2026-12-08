// lib/color-popover.mjs — reusable inline 11-color Google Calendar swatch popover (collection.html & popup.html).
import { GOOGLE_COLORS } from './config.mjs';
import { colorForClass, h, saveSettings, setSubjectEntry, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';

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

export function createColorPopover({ popover, grid, titleEl, closeBtn, onSaved, getRestoreFocus }) {
  const win = typeof window !== 'undefined' ? window : null;
  let target = null;
  let openedScrollX = 0;
  let openedScrollY = 0;
  let scrollArmed = true;

  function close(restoreFocus = false) {
    if (popover.hidden) return;
    const trigger = target?.trigger;
    popover.hidden = true;
    target = null;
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
        setSubjectEntry(SETTINGS, item.code, colorKey, item.name || '');
        close(false);
        try {
          await saveSettings(SETTINGS);
          if (onSaved) await onSaved(item, colorKey);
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
    openedScrollX = win?.scrollX ?? 0;
    openedScrollY = win?.scrollY ?? 0;
    if (typeof requestAnimationFrame === 'function') {
      scrollArmed = false;
      requestAnimationFrame(() => { scrollArmed = true; });
    }
    const rect = trigger.getBoundingClientRect();
    const pw = popover.offsetWidth || 260;
    const ph = popover.offsetHeight || 110;
    const left = Math.min(Math.max(10, rect.left), Math.max(10, window.innerWidth - pw - 10));
    const top = rect.bottom + 8 + ph > window.innerHeight
      ? Math.max(10, rect.top - ph - 8)
      : rect.bottom + 8;
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
    grid.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true }) || grid.querySelector('button')?.focus({ preventScroll: true });
  }

  const onCloseClick = () => close(true);
  const onDocClick = event => {
    if (popover.hidden) return;
    if (!popover.contains(event.target) && !target?.trigger?.contains(event.target)) {
      close(false);
    }
  };
  const onDocKeydown = event => {
    if (event.key === 'Escape' && !popover.hidden) {
      event.preventDefault();
      close(true);
    }
  };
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
  const onResize = () => close(false);
  const onDocScroll = event => {
    if (popover.hidden || !scrollArmed) return;
    if (event.target && event.target !== document && popover.contains?.(event.target)) return;
    if (event.target === document && win && win.scrollX === openedScrollX && win.scrollY === openedScrollY) return;
    close(false);
  };

  grid.addEventListener('keydown', onGridKeydown);
  closeBtn?.addEventListener('click', onCloseClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);
  document.addEventListener('scroll', onDocScroll, true);
  win?.addEventListener('resize', onResize);

  function destroy() {
    close(false);
    grid.removeEventListener('keydown', onGridKeydown);
    closeBtn?.removeEventListener('click', onCloseClick);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('scroll', onDocScroll, true);
    win?.removeEventListener('resize', onResize);
  }

  return { open, close, destroy };
}
