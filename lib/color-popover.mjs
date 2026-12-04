// lib/color-popover.mjs — reusable inline 11-color Google Calendar swatch popover (collection.html & popup.html).
import { GOOGLE_COLORS } from './config.mjs';
import { colorForClass, h, saveSettings, setSubjectEntry, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';

const COLOR_KEYS = Object.keys(GOOGLE_COLORS);

export function createColorPopover({ popover, grid, titleEl, closeBtn, onSaved }) {
  let target = null;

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
        setSubjectEntry(SETTINGS, item.code, colorKey, item.name || '');
        close(true);
        await saveSettings(SETTINGS);
        if (onSaved) onSaved(item, colorKey);
      });
      return swatch;
    }));

    popover.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const pw = popover.offsetWidth || 260;
    const ph = popover.offsetHeight || 110;
    const left = Math.min(Math.max(10, rect.left), Math.max(10, window.innerWidth - pw - 10));
    const top = rect.bottom + 8 + ph > window.innerHeight
      ? Math.max(10, rect.top - ph - 8)
      : rect.bottom + 8;
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
    grid.querySelector('[aria-pressed="true"]')?.focus() || grid.querySelector('button')?.focus();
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

  closeBtn?.addEventListener('click', onCloseClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);

  function destroy() {
    close(false);
    closeBtn?.removeEventListener('click', onCloseClick);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
  }

  return { open, close, destroy };
}
