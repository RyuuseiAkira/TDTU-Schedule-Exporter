// lib/collection-grid.mjs — Collection timetable Grid view renderer and floating Grid Inspect popover.
import { PERIOD_TIMES } from './config.mjs';
import { colorForClass, findSubjectEntry, h, SETTINGS, vietnamDate } from './shared.mjs';
import { tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { toCalendarItem } from './export.mjs';
import {
  attachFloatingPopover, buildDiffBadges, createColorDotButton, createSkipButton,
  formatRoomText, formatShiftBadge, getDateFormatters, scheduleDayNames
} from './schedule-ui.mjs';
import { computeGridBlocks } from './timetable-png.mjs';

export function createGridInspectPopover(els = {}, callbacks = els) {
  const {
    popover,
    dotEl,
    titleEl,
    codeEl,
    detailsEl,
    colorBtn,
    skipBtn,
    closeBtn
  } = els;
  const {
    getSettings = () => SETTINGS,
    getColorPopover,
    onSkipSession
  } = callbacks || {};

  let currentEntry = null;

  const floating = attachFloatingPopover({
    popover,
    onClose: restoreFocus => close(restoreFocus),
    defaultWidth: 320,
    defaultHeight: 200
  });

  function close(restoreFocus = false) {
    if (!popover || (!currentEntry && !floating.isOpen())) return;
    const focusEl = currentEntry?.focusTarget || currentEntry?.trigger;
    currentEntry = null;
    floating.close();
    if (restoreFocus && focusEl?.isConnected) {
      focusEl.focus({ preventScroll: true });
    }
  }

  function open(cls, trigger, { conflict = false, examClash = null, diff = null, focusTarget = null } = {}) {
    if (!popover || !cls || !trigger) return;
    const settings = getSettings();
    const pt = PERIOD_TIMES[cls.periodStart] || { s: '?', e: '?' };
    const pte = PERIOD_TIMES[cls.periodEnd] || pt;
    const dayName = scheduleDayNames()[cls.dayOfWeek] || '';
    const { text: roomText, hint: roomHint } = formatRoomText(cls.room, Boolean(settings?.showRoomHelper));
    const subjectNote = findSubjectEntry(cls.code, settings)?.note;

    currentEntry = { cls, trigger, focusTarget };
    dotEl?.style.setProperty('--subject-color', colorForClass(cls, settings).hex);
    if (titleEl) titleEl.textContent = cls.name || '';
    if (codeEl) {
      codeEl.textContent = cls.code || '';
      codeEl.hidden = !cls.code;
    }

    const shiftText = formatShiftBadge(cls);
    const timeRow = h('div', { class: 'grid-inspect-row' }, [
      uiIcon('clock'),
      h('span', {
        text: [dayName, pt.s + '–' + pte.e, tr('common.periodShort', { from: cls.periodStart, to: cls.periodEnd })]
          .filter(Boolean).join(' · ')
      })
    ]);
    if (shiftText) timeRow.appendChild(h('span', { class: 'badge shift', text: shiftText }));
    const detailNodes = [timeRow];

    if (roomText) {
      const roomLine = h('div', { class: 'grid-inspect-row' }, [uiIcon('pin'), h('span', { text: roomText })]);
      if (roomHint) roomLine.appendChild(h('span', { class: 'badge room-hint', text: roomHint }));
      detailNodes.push(roomLine);
    }

    const badges = [];
    if (cls.group) badges.push(h('span', { class: 'badge group', text: cls.group }));
    if (cls.note) badges.push(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(cls.note)]));
    if (subjectNote) badges.push(h('span', { class: 'badge subject-note', text: subjectNote }));
    if (conflict) badges.push(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('popup.conflictBadge'))]));
    if (examClash) {
      badges.push(h('span', {
        class: 'badge exam-clash',
        text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
      }));
    }
    badges.push(...buildDiffBadges(diff, cls.room));
    if (badges.length) {
      detailNodes.push(h('div', { class: 'grid-inspect-badges' }, badges));
    }
    detailsEl?.replaceChildren(...detailNodes);

    if (colorBtn) {
      colorBtn.disabled = !cls.code;
      colorBtn.hidden = false;
    }
    if (skipBtn) {
      skipBtn.hidden = !cls.exactDate || typeof onSkipSession !== 'function';
    }

    floating.open(trigger);

    if (colorBtn && !colorBtn.disabled) colorBtn.focus({ preventScroll: true });
    else if (skipBtn && !skipBtn.hidden) skipBtn.focus({ preventScroll: true });
    else closeBtn?.focus({ preventScroll: true });
  }

  const onColorClick = event => {
    event.stopPropagation();
    const entry = currentEntry;
    if (!entry?.cls?.code) return;
    const anchor = entry.trigger?.querySelector?.('.agenda-color-btn') || entry.trigger;
    close(false);
    getColorPopover?.()?.open(entry.cls, anchor);
  };

  const onSkipClick = event => {
    event.stopPropagation();
    const cls = currentEntry?.cls;
    if (!cls) return;
    close(false);
    onSkipSession?.(cls);
  };

  const onCloseClick = () => close(true);

  const ac = new AbortController();
  const { signal } = ac;
  colorBtn?.addEventListener('click', onColorClick, { signal });
  skipBtn?.addEventListener('click', onSkipClick, { signal });
  closeBtn?.addEventListener('click', onCloseClick, { signal });

  function destroy() {
    close(false);
    floating.destroy();
    ac.abort();
  }

  return { open, close, isOpen: () => floating.isOpen(), destroy };
}

function renderGridBlock(block, minPeriod, clashing, ctx) {
  const settings = ctx.getSettings();
  const { cls, dayIndex, periodStart, periodEnd, subCol, subCols } = block;
  const pt = PERIOD_TIMES[periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[periodEnd] || pt;
  const conflict = clashing.has(cls);
  const examClash = ctx.getExamClassClashByClass().get(cls) || null;
  const itemKey = toCalendarItem(cls, 'class', settings).key;
  const diff = ctx.getPreviewDiffMap()[itemKey] || null;
  const { hint: roomHint } = formatRoomText(cls.room, Boolean(settings?.showRoomHelper));
  const span = periodEnd - periodStart + 1;

  const el = document.createElement('article');
  el.className = 'grid-block' + (conflict || examClash ? ' is-conflict' : '') + (span <= 1 ? ' is-compact' : '') + (subCols > 1 ? ' is-split' : '');
  el.style.setProperty('--col', String(dayIndex + 2));
  el.style.setProperty('--row-start', String(periodStart - minPeriod + 2));
  el.style.setProperty('--row-end', String(periodEnd - minPeriod + 3));
  el.style.setProperty('--sub-col', String(subCol));
  el.style.setProperty('--sub-cols', String(subCols));
  el.style.setProperty('--subject-color', colorForClass(cls, settings).hex);
  el.setAttribute('title', [cls.name, pt.s + '–' + pte.e, cls.room, roomHint, cls.note].filter(Boolean).join(' · '));

  const colorBtn = createColorDotButton(cls, {
    onPick: (entry, btn) => {
      ctx.onCloseGridInspect?.();
      ctx.getColorPopover()?.open(entry, btn);
    }
  });
  if (cls.code) colorBtn.dataset.code = cls.code;

  const headChildren = [
    colorBtn,
    h('span', { class: 'grid-block-time', text: pt.s + '–' + pte.e })
  ];
  const skipBtn = createSkipButton(cls, ctx.onSkipSession);
  if (skipBtn) {
    skipBtn.classList.add('grid-skip-btn');
    headChildren.push(skipBtn);
  }
  el.appendChild(h('div', { class: 'grid-block-head' }, headChildren));

  const titleBtn = h('button', {
    type: 'button',
    class: 'grid-block-trigger',
    'aria-label': [cls.name, pt.s + '–' + pte.e, cls.room].filter(Boolean).join(' · ')
  }, [h('span', { class: 'grid-block-title', text: cls.name })]);
  el.appendChild(titleBtn);

  el.addEventListener('click', event => {
    if (event.target.closest('.agenda-color-btn, .grid-skip-btn')) return;
    event.stopPropagation();
    ctx.onInspectGridBlock?.(cls, el, { conflict, examClash, diff, focusTarget: titleBtn });
  });

  const meta = h('div', { class: 'grid-block-meta' });
  if (cls.room) {
    const roomAttrs = { class: 'badge room' };
    if (roomHint) roomAttrs.title = cls.room + ' — ' + roomHint;
    meta.appendChild(h('span', roomAttrs, [document.createTextNode(cls.room)]));
    if (roomHint && subCols === 1 && span >= 2) {
      meta.appendChild(h('span', { class: 'badge room-hint', text: roomHint, title: roomHint }));
    }
  }
  if (conflict) {
    meta.appendChild(h('span', { class: 'badge conflict', text: tr('popup.conflictBadge') }));
  }
  if (examClash) {
    meta.appendChild(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }
  for (const badge of buildDiffBadges(diff, cls.room)) meta.appendChild(badge);
  if (meta.childNodes.length) el.appendChild(meta);

  return el;
}

export function renderWeekGrid(week, ctx) {
  const classes = week?.filtered || week?.classes || [];
  const clashing = week?.clashing || new Set();
  const layout = computeGridBlocks(classes, week?.range);
  const periodCount = layout.maxPeriod - layout.minPeriod + 1;
  const fmt = getDateFormatters();
  const todayIso = vietnamDate();

  const grid = h('div', { class: 'timetable-grid' });
  grid.style.setProperty('--period-count', String(periodCount));
  grid.appendChild(h('div', { class: 'grid-corner', 'aria-hidden': 'true' }));

  for (let d = 0; d < 7; d++) {
    const iso = layout.days[d];
    const dateObj = new Date(iso + 'T00:00:00Z');
    const isToday = iso === todayIso;
    const head = h('div', { class: 'grid-day-head' + (isToday ? ' is-today' : '') }, [
      h('span', { class: 'grid-day-name', text: fmt.weekdayShort.format(dateObj) }),
      h('span', { class: 'grid-day-date', text: iso.slice(8, 10) + '/' + iso.slice(5, 7) })
    ]);
    head.style.setProperty('--col', String(d + 2));
    grid.appendChild(head);

    const colBg = h('div', { class: 'grid-col-bg' + (isToday ? ' is-today' : ''), 'aria-hidden': 'true' });
    colBg.style.setProperty('--col', String(d + 2));
    colBg.style.setProperty('--row-end', String(periodCount + 2));
    grid.appendChild(colBg);
  }

  for (let p = layout.minPeriod; p <= layout.maxPeriod; p++) {
    const rowIdx = p - layout.minPeriod + 2;
    const pt = PERIOD_TIMES[p] || { s: '', e: '' };
    const isBreak = p === 7 || p === 13;
    const axis = h('div', { class: 'grid-period-cell' + (isBreak ? ' is-session-break' : '') }, [
      h('span', { class: 'grid-period-tag', text: tr('collection.gridPeriodLabel', { period: p }) }),
      h('span', { class: 'grid-period-time', text: pt.s })
    ]);
    axis.style.setProperty('--row', String(rowIdx));
    grid.appendChild(axis);

    const rowLine = h('div', {
      class: 'grid-row-bg' + (p % 2 === 0 ? ' is-alt' : '') + (isBreak ? ' is-session-break' : ''),
      'aria-hidden': 'true'
    });
    rowLine.style.setProperty('--row', String(rowIdx));
    grid.appendChild(rowLine);
  }

  for (const block of layout.blocks) {
    grid.appendChild(renderGridBlock(block, layout.minPeriod, clashing, ctx));
  }

  return h('div', { class: 'timetable-grid-wrap' }, [grid]);
}
