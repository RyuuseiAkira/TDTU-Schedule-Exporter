// lib/collection-grid.mjs — Collection timetable Grid view renderer and floating Grid Inspect popover.
import { PERIOD_TIMES } from './config.mjs';
import { colorForClass, findSubjectEntry, h, SETTINGS, vietnamDate } from './shared.mjs';
import { tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { toCalendarItem } from './export.mjs';
import {
  attachFloatingPopover, buildDiffBadges, createColorDotButton, createSkipButton,
  formatCountdown, formatRoomText, formatShiftBadge, getDateFormatters, scheduleDayNames
} from './schedule-ui.mjs';
import {
  computeExamCountdown, computeExamGridLayout, findExamOverlaps,
  groupExamsByWeek, indexExamOverlaps
} from './analytics.mjs';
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

  function open(item, trigger, {
    kind = 'class',
    conflict = false,
    examOverlap = false,
    examClash = null,
    daysUntil = undefined,
    diff = null,
    focusTarget = null
  } = {}) {
    if (!popover || !item || !trigger) return;
    const isExam = kind === 'exam';
    const settings = getSettings();
    const { text: roomText, hint: roomHint } = formatRoomText(item.room, Boolean(settings?.showRoomHelper));
    const subjectNote = findSubjectEntry(item.code, settings)?.note;

    currentEntry = { cls: item, isExam, trigger, focusTarget };
    dotEl?.style.setProperty('--subject-color', colorForClass(item, settings).hex);
    if (titleEl) titleEl.textContent = item.name || '';
    if (codeEl) {
      codeEl.textContent = item.code || '';
      codeEl.hidden = !item.code;
    }

    const detailNodes = [];
    if (isExam) {
      const fmt = getDateFormatters().examDate;
      const startDate = fmt.format(new Date(item.start + 'Z'));
      const sameDay = item.start.slice(0, 10) === item.end.slice(0, 10);
      const endPrefix = sameDay ? '' : fmt.format(new Date(item.end + 'Z')) + ' ';
      const timeRange = item.start.slice(11, 16) + '–' + endPrefix + item.end.slice(11, 16);
      detailNodes.push(h('div', { class: 'grid-inspect-row' }, [
        uiIcon('clock'),
        h('span', { text: [startDate, timeRange].filter(Boolean).join(' · ') })
      ]));
    } else {
      const pt = PERIOD_TIMES[item.periodStart] || { s: '?', e: '?' };
      const pte = PERIOD_TIMES[item.periodEnd] || pt;
      const dayName = scheduleDayNames()[item.dayOfWeek] || '';
      const shiftText = formatShiftBadge(item);
      const timeRow = h('div', { class: 'grid-inspect-row' }, [
        uiIcon('clock'),
        h('span', {
          text: [dayName, pt.s + '–' + pte.e, tr('common.periodShort', { from: item.periodStart, to: item.periodEnd })]
            .filter(Boolean).join(' · ')
        })
      ]);
      if (shiftText) timeRow.appendChild(h('span', { class: 'badge shift', text: shiftText }));
      detailNodes.push(timeRow);
    }

    if (roomText) {
      const roomLine = h('div', { class: 'grid-inspect-row' }, [uiIcon('pin'), h('span', { text: roomText })]);
      if (roomHint) roomLine.appendChild(h('span', { class: 'badge room-hint', text: roomHint }));
      detailNodes.push(roomLine);
    }

    const badges = [];
    if (isExam && typeof daysUntil === 'number') {
      badges.push(h('span', {
        class: 'badge exam-countdown' + (daysUntil <= 3 ? ' is-urgent' : ''),
        text: formatCountdown(daysUntil)
      }));
    }
    if (item.group) badges.push(h('span', { class: 'badge group', text: item.group }));
    if (isExam && item.seat) badges.push(h('span', { class: 'badge group', text: tr('exam.seatBadge', { seat: item.seat }) }));
    if (item.note) badges.push(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(item.note)]));
    if (subjectNote) badges.push(h('span', { class: 'badge subject-note', text: subjectNote }));
    if (isExam && examOverlap) {
      badges.push(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('exam.overlapBadge'))]));
    }
    if (!isExam && conflict) {
      badges.push(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('popup.conflictBadge'))]));
    }
    if (examClash) {
      badges.push(h('span', {
        class: 'badge exam-clash',
        text: isExam
          ? tr('popup.examClassConflict', { name: examClash.cls.name, from: examClash.fromHM, to: examClash.toHM })
          : tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
      }));
    }
    badges.push(...buildDiffBadges(diff, item.room));
    if (badges.length) {
      detailNodes.push(h('div', { class: 'grid-inspect-badges' }, badges));
    }
    detailsEl?.replaceChildren(...detailNodes);

    if (colorBtn) {
      colorBtn.disabled = !item.code;
      colorBtn.hidden = false;
    }
    if (skipBtn) {
      skipBtn.hidden = isExam || !item.exactDate || typeof onSkipSession !== 'function';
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
    const entry = currentEntry;
    if (!entry?.cls || entry.isExam) return;
    close(false);
    onSkipSession?.(entry.cls);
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

function renderExamTimeBlock(block, layout, { examOverlapSet, examClashes, countdownByKey, diffMap, ctx }) {
  const settings = ctx.getSettings();
  const { exam, startMin, endMin, subCol, subCols } = block;
  const axisStartMin = layout.startHour * 60;
  const axisEndMin = layout.endHour * 60;
  const totalMin = Math.max(60, axisEndMin - axisStartMin);
  const clampedStart = Math.min(axisEndMin - 15, Math.max(axisStartMin, startMin));
  const clampedEnd = Math.min(axisEndMin, Math.max(clampedStart + 15, endMin));
  const topPct = ((clampedStart - axisStartMin) / totalMin) * 100;
  const heightPct = ((clampedEnd - clampedStart) / totalMin) * 100;

  const isExamOverlap = examOverlapSet.has(exam);
  const examClash = examClashes.get(exam) || null;
  const itemKey = toCalendarItem(exam, 'exam', settings).key;
  const diff = diffMap[itemKey] || null;
  const countdownKey = exam.key || [exam.code || '', exam.name || '', exam.group || '', exam.start, exam.end].join('|');
  const daysUntil = countdownByKey.get(countdownKey);
  const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
  const timeText = exam.start.slice(11, 16) + '–' + (sameDay ? exam.end.slice(11, 16) : '24:00');
  const { hint: roomHint } = formatRoomText(exam.room, Boolean(settings?.showRoomHelper));

  const el = document.createElement('article');
  el.className = 'exam-time-block' + ((isExamOverlap || examClash) ? ' is-conflict' : '') + (subCols > 1 ? ' is-split' : '');
  el.style.setProperty('--exam-block-top', `${topPct.toFixed(4)}%`);
  el.style.height = `${heightPct.toFixed(4)}%`;
  el.style.left = `calc(${((subCol / subCols) * 100).toFixed(4)}% + 2px)`;
  el.style.width = `calc(${((1 / subCols) * 100).toFixed(4)}% - 4px)`;
  el.style.setProperty('--subject-color', colorForClass(exam, settings).hex);
  el.setAttribute('title', [exam.name, timeText, exam.room, roomHint, exam.seat ? tr('exam.seatBadge', { seat: exam.seat }) : '', exam.note].filter(Boolean).join(' · '));

  const colorBtn = createColorDotButton(exam, {
    onPick: (entry, btn) => {
      ctx.onCloseGridInspect?.();
      ctx.getColorPopover()?.open(entry, btn);
    }
  });
  if (exam.code) colorBtn.dataset.code = exam.code;

  el.appendChild(h('div', { class: 'exam-time-block-head' }, [
    colorBtn,
    h('span', { class: 'exam-time-block-time', text: timeText })
  ]));

  const titleBtn = h('button', {
    type: 'button',
    class: 'exam-time-block-trigger',
    'aria-label': [exam.name, timeText, exam.room].filter(Boolean).join(' · ')
  }, [h('span', { class: 'exam-time-block-title', text: exam.name })]);
  el.appendChild(titleBtn);

  el.addEventListener('click', event => {
    if (event.target.closest('.agenda-color-btn')) return;
    event.stopPropagation();
    ctx.onInspectGridBlock?.(exam, el, {
      kind: 'exam',
      examOverlap: isExamOverlap,
      examClash,
      daysUntil,
      diff,
      focusTarget: titleBtn
    });
  });

  const meta = h('div', { class: 'exam-time-block-meta' });
  if (exam.room) {
    const roomAttrs = { class: 'badge room' };
    if (roomHint) roomAttrs.title = exam.room + ' — ' + roomHint;
    meta.appendChild(h('span', roomAttrs, [document.createTextNode(exam.room)]));
  }
  if (typeof daysUntil === 'number' && subCols === 1) {
    meta.appendChild(h('span', {
      class: 'badge exam-countdown' + (daysUntil <= 3 ? ' is-urgent' : ''),
      text: formatCountdown(daysUntil)
    }));
  }
  if (exam.seat && subCols === 1) {
    meta.appendChild(h('span', { class: 'badge group', text: tr('exam.seatBadge', { seat: exam.seat }) }));
  }
  if (isExamOverlap) {
    meta.appendChild(h('span', { class: 'badge conflict', text: tr('exam.overlapBadge') }));
  }
  if (examClash) {
    meta.appendChild(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.examClassConflict', { name: examClash.cls.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }
  for (const badge of buildDiffBadges(diff, exam.room)) meta.appendChild(badge);
  if (meta.childNodes.length) el.appendChild(meta);

  return el;
}

export function renderExamTimeGrid(exams, ctx = {}) {
  const list = Array.isArray(exams) ? exams : [];
  const settings = ctx.getSettings?.() || SETTINGS;
  const examOverlapSet = ctx.getExamOverlapSet?.() || indexExamOverlaps(findExamOverlaps(list));
  const examClashes = ctx.getExamClassClashByExam?.() || new Map();
  const countdownByKey = ctx.getExamCountdownByKey?.() || computeExamCountdown(list, settings).byKey;
  const diffMap = ctx.getPreviewDiffMap?.() || Object.create(null);
  const fmt = getDateFormatters();
  const todayIso = vietnamDate();
  const weeks = groupExamsByWeek(list);

  const container = h('div', { class: 'exam-time-grids' });
  const renderOpts = { examOverlapSet, examClashes, countdownByKey, diffMap, ctx: { ...ctx, getSettings: () => settings } };

  for (const week of weeks) {
    const layout = computeExamGridLayout(week.exams, week.mondayIso);
    const hourCount = Math.max(1, layout.endHour - layout.startHour);
    const weekStart = new Date(layout.days[0] + 'T00:00:00Z');
    const weekEnd = new Date(layout.days[6] + 'T00:00:00Z');

    const grid = h('div', { class: 'exam-time-grid' });
    grid.style.setProperty('--exam-hours', String(hourCount));

    grid.appendChild(h('div', {
      class: 'exam-time-corner',
      text: tr('exam.gridTimeHeader')
    }));

    for (let d = 0; d < 7; d++) {
      const iso = layout.days[d];
      const dateObj = new Date(iso + 'T00:00:00Z');
      const isToday = iso === todayIso;
      const head = h('div', { class: 'exam-time-day-head' + (isToday ? ' is-today' : '') }, [
        h('span', { class: 'grid-day-name', text: fmt.weekdayShort.format(dateObj) }),
        h('span', { class: 'grid-day-date', text: iso.slice(8, 10) + '/' + iso.slice(5, 7) })
      ]);
      head.style.setProperty('--col', String(d + 2));
      grid.appendChild(head);
    }

    const axis = h('div', { class: 'exam-time-axis', 'aria-hidden': 'true' });
    for (let hr = layout.startHour; hr < layout.endHour; hr++) {
      axis.appendChild(h('div', {
        class: 'exam-time-hour-label',
        text: `${String(hr).padStart(2, '0')}:00`
      }));
    }
    grid.appendChild(axis);

    const blocksByDay = new Map();
    for (const block of layout.blocks) {
      let bucket = blocksByDay.get(block.dayIndex);
      if (!bucket) {
        bucket = [];
        blocksByDay.set(block.dayIndex, bucket);
      }
      bucket.push(block);
    }

    for (let d = 0; d < 7; d++) {
      const iso = layout.days[d];
      const isToday = iso === todayIso;
      const lane = h('div', { class: 'exam-time-day-lane' + (isToday ? ' is-today' : '') });
      lane.style.setProperty('--col', String(d + 2));
      for (let hr = layout.startHour; hr < layout.endHour; hr++) {
        lane.appendChild(h('div', {
          class: 'exam-time-hour-slot' + (hr % 2 === 1 ? ' is-alt' : ''),
          'aria-hidden': 'true'
        }));
      }
      for (const block of (blocksByDay.get(d) || [])) {
        lane.appendChild(renderExamTimeBlock(block, layout, renderOpts));
      }
      grid.appendChild(lane);
    }

    const section = h('section', { class: 'exam-time-grid-week' }, [
      h('div', { class: 'exam-time-grid-week-head' }, [
        h('h3', { class: 'exam-time-grid-week-title', text: fmt.fullRange.formatRange(weekStart, weekEnd) })
      ]),
      h('div', { class: 'exam-time-grid-wrap' }, [grid])
    ]);
    container.appendChild(section);
  }

  return container;
}
