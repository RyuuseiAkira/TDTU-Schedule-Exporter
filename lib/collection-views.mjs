// lib/collection-views.mjs — Collection Agenda/Grid/Exam preview factories, Grid Inspect Popover, Quick Search/Filter matching, Summary strip, Skipped bar, and Rail index.
import { PERIOD_TIMES } from './config.mjs';
import {
  classBaseDate, classDateIso, colorForClass, eligibleDate, findOverlaps,
  findSubjectEntry, h, isBlacklisted, isExcluded, isSessionSkipped, offsetCalendarDate,
  saveSettings, sessionSkipKey, SETTINGS, vietnamDate
} from './shared.mjs';
import { classCount, examCount, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { toCalendarItem } from './export.mjs';
import {
  createColorDotButton, formatCountdown, formatRoomText, getDateFormatters,
  groupClassesByDate, renderScheduleConflicts, renderScheduleDays, scheduleDayNames
} from './schedule-ui.mjs';
import { computeExamCountdown, computeFreeSlots, computeWeekSummary } from './analytics.mjs';
import { computeGridBlocks } from './timetable-png.mjs';

export function matchesScheduleFilter(item, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [item?.name, item?.engName, item?.code, item?.room]
    .some(val => String(val || '').toLowerCase().includes(q));
}

export function formatScheduleDiffDetails(diff) {
  if (!diff || !diff.totalChanges) return '';
  const parts = [];
  if (diff.roomChanges.length > 0) {
    const key = diff.roomChanges.length === 1 ? 'collection.changeRooms' : 'collection.changeRoomsPlural';
    parts.push(tr(key, { count: diff.roomChanges.length }));
  }
  if (diff.newlyAbsent.length > 0) {
    parts.push(tr('collection.changeAbsent', { count: diff.newlyAbsent.length }));
  }
  if (diff.newlyMakeup.length > 0) {
    parts.push(tr('collection.changeMakeup', { count: diff.newlyMakeup.length }));
  }
  return parts.join(', ');
}

function buildDiffBadges(diff, currentRoom) {
  if (!diff) return [];
  if (diff.status === 'new') {
    return [h('span', { class: 'badge diff-new', text: tr('collection.diffNew') })];
  }
  if (diff.status !== 'updated' || !Array.isArray(diff.changes)) return [];
  const badges = [];
  for (const ch of diff.changes) {
    let text = '';
    if (ch === 'room') {
      text = diff.prevLocation && currentRoom
        ? tr('collection.diffRoom', { from: diff.prevLocation, to: currentRoom })
        : tr('collection.diffRoomSet');
    } else if (ch === 'time') text = tr('collection.diffTime');
    else if (ch === 'note') text = tr('collection.diffNote');
    else if (ch === 'color') text = tr('collection.diffColor');
    else if (ch === 'title') text = tr('collection.diffTitle');
    else if (ch === 'reminder') text = tr('collection.diffReminder');
    if (text) badges.push(h('span', { class: 'badge diff-updated', text }));
  }
  return badges;
}

function createSkipButton(cls, onSkipSession) {
  if (!cls?.exactDate || typeof onSkipSession !== 'function') return null;
  const btn = h('button', {
    type: 'button',
    class: 'agenda-skip-btn',
    'aria-label': tr('collection.skipSession'),
    title: tr('collection.skipSession')
  }, [uiIcon('hide')]);
  btn.addEventListener('click', event => {
    event.stopPropagation();
    onSkipSession(cls);
  });
  return btn;
}

function appendRoomBadges(meta, room, settings) {
  const { text, hint } = formatRoomText(room, Boolean(settings?.showRoomHelper));
  if (!text) return;
  const roomAttrs = { class: 'badge room' };
  if (hint) roomAttrs.title = text + ' — ' + hint;
  meta.appendChild(h('span', roomAttrs, [uiIcon('pin'), document.createTextNode(text)]));
  if (hint) {
    meta.appendChild(h('span', { class: 'badge room-hint', text: hint, title: hint }));
  }
}

export function createGridInspectPopover({
  popover,
  dotEl,
  titleEl,
  codeEl,
  detailsEl,
  colorBtn,
  skipBtn,
  closeBtn,
  getSettings = () => SETTINGS,
  getColorPopover,
  onSkipSession
}) {
  const win = typeof window !== 'undefined' ? window : null;
  let currentEntry = null;
  let openedScrollX = 0;
  let openedScrollY = 0;
  let scrollArmed = true;

  function close(restoreFocus = false) {
    if (!popover || popover.hidden) return;
    const focusEl = currentEntry?.focusTarget || currentEntry?.trigger;
    popover.hidden = true;
    currentEntry = null;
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

    const detailNodes = [
      h('div', { class: 'grid-inspect-row' }, [
        uiIcon('clock'),
        h('span', {
          text: [dayName, pt.s + '–' + pte.e, tr('common.periodShort', { from: cls.periodStart, to: cls.periodEnd })]
            .filter(Boolean).join(' · ')
        })
      ])
    ];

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

    popover.hidden = false;
    openedScrollX = win?.scrollX ?? 0;
    openedScrollY = win?.scrollY ?? 0;
    if (typeof requestAnimationFrame === 'function') {
      scrollArmed = false;
      requestAnimationFrame(() => { scrollArmed = true; });
    }

    const rect = trigger.getBoundingClientRect();
    const pw = popover.offsetWidth || 320;
    const ph = popover.offsetHeight || 200;
    const vw = win?.innerWidth || 1024;
    const vh = win?.innerHeight || 768;
    const left = Math.min(Math.max(10, rect.left), Math.max(10, vw - pw - 10));
    const top = rect.bottom + 8 + ph > vh
      ? Math.max(10, rect.top - ph - 8)
      : Math.min(Math.max(10, rect.bottom + 8), Math.max(10, vh - ph - 10));
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';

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
  const onDocClick = event => {
    if (!popover || popover.hidden) return;
    if (!popover.contains(event.target) && !currentEntry?.trigger?.contains(event.target)) {
      close(false);
    }
  };
  const onDocKeydown = event => {
    if (event.key === 'Escape' && popover && !popover.hidden) {
      event.preventDefault();
      close(true);
    }
  };
  const onResize = () => close(false);
  const onDocScroll = event => {
    if (!popover || popover.hidden || !scrollArmed) return;
    if (event.target && event.target !== document && popover.contains?.(event.target)) return;
    if (event.target === document && win && win.scrollX === openedScrollX && win.scrollY === openedScrollY) return;
    close(false);
  };

  colorBtn?.addEventListener('click', onColorClick);
  skipBtn?.addEventListener('click', onSkipClick);
  closeBtn?.addEventListener('click', onCloseClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);
  document.addEventListener('scroll', onDocScroll, true);
  win?.addEventListener('resize', onResize);

  function destroy() {
    close(false);
    colorBtn?.removeEventListener('click', onColorClick);
    skipBtn?.removeEventListener('click', onSkipClick);
    closeBtn?.removeEventListener('click', onCloseClick);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('scroll', onDocScroll, true);
    win?.removeEventListener('resize', onResize);
  }

  return { open, close, destroy };
}

function renderAgendaClassCard(cls, conflict, ctx) {
  const settings = ctx.getSettings();
  const pt = PERIOD_TIMES[cls.periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[cls.periodEnd] || pt;
  const examClash = ctx.getExamClassClashByClass().get(cls) || null;
  const itemKey = toCalendarItem(cls, 'class', settings).key;
  const diff = ctx.getPreviewDiffMap()[itemKey] || null;

  const card = document.createElement('div');
  card.className = 'class-card agenda-class' + (conflict || examClash ? ' is-conflict' : '');
  card.style.setProperty('--subject-color', colorForClass(cls, settings).hex);

  const timeCol = h('div', { class: 'agenda-time-col' }, [
    h('span', { class: 'agenda-time', text: pt.s + '–' + pte.e }),
    h('span', { class: 'badge time', text: tr('common.periodShort', { from: cls.periodStart, to: cls.periodEnd }) })
  ]);

  const colorBtn = createColorDotButton(cls, {
    onPick: (entry, btn) => {
      ctx.onCloseGridInspect?.();
      ctx.getColorPopover()?.open(entry, btn);
    }
  });
  if (cls.code) colorBtn.dataset.code = cls.code;

  const nameRow = h('div', { class: 'class-name' }, [
    colorBtn,
    h('span', { class: 'agenda-subject-text', text: cls.name })
  ]);

  const meta = h('div', { class: 'class-meta' });
  appendRoomBadges(meta, cls.room, settings);
  if (cls.group) meta.appendChild(h('span', { class: 'badge group', text: cls.group }));
  if (cls.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(cls.note)]));
  const subjectNote = findSubjectEntry(cls.code, settings)?.note;
  if (subjectNote) meta.appendChild(h('span', { class: 'badge subject-note', text: subjectNote }));

  const mainCol = h('div', { class: 'agenda-main-col' }, meta.childNodes.length ? [nameRow, meta] : [nameRow]);
  card.append(timeCol, mainCol);

  const statusItems = [];
  if (conflict) {
    statusItems.push(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('popup.conflictBadge'))]));
  }
  if (examClash) {
    statusItems.push(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }
  statusItems.push(...buildDiffBadges(diff, cls.room));
  const skipBtn = createSkipButton(cls, ctx.onSkipSession);
  if (skipBtn) statusItems.push(skipBtn);
  if (statusItems.length) {
    card.append(h('div', { class: 'agenda-status-col' }, statusItems));
  }
  return card;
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

export function createWeekPreview({ range, classes }, index, ctx) {
  const listId = 'review-classes-' + index;
  const strip = h('div', { class: 'week-strip', role: 'group' });
  const allDays = h('button', { type: 'button', 'aria-controls': listId });
  const dayTools = h('div', { class: 'day-view-tools' }, [allDays]);
  const dayControls = h('div', { class: 'review-day-controls' }, [strip, dayTools]);
  const warn = h('div', { class: 'overlap-warning', role: 'status' });
  const cards = h('div', { id: listId, class: 'review-cards-region', role: 'region' });
  const body = h('div', { class: 'review-week-body', hidden: '' }, [dayControls, warn, cards]);

  let selectedDay = null;
  let eligible = [];
  let overlapsCount = 0;
  let weekClashing = new Set();

  function dateLabels() {
    const fmt = getDateFormatters();
    const start = new Date(range.from + 'T00:00:00Z');
    const end = new Date(offsetCalendarDate(range.to, -1) + 'T00:00:00Z');
    return { dates: fmt.fullRange.formatRange(start, end), shortDates: fmt.shortRange.formatRange(start, end) };
  }

  function getFiltered() {
    const { query = '', conflictsOnly = false } = ctx.getFilterState?.() || {};
    const examClashes = ctx.getExamClassClashByClass();
    const hasQuery = Boolean(String(query).trim());
    const hasFilter = hasQuery || Boolean(conflictsOnly);
    if (!hasFilter) return { filtered: eligible, hasFilter: false };
    const filtered = eligible.filter(cls =>
      matchesScheduleFilter(cls, query) &&
      (!conflictsOnly || weekClashing.has(cls) || examClashes.has(cls))
    );
    return { filtered, hasFilter: true };
  }

  function renderGrid(filtered) {
    const title = tr('collection.weekShort', { week: index + 1 });
    cards.setAttribute('aria-label', title + ' · ' + tr('popup.classListLabel'));
    dayControls.hidden = true;
    renderScheduleConflicts(warn, findOverlaps(filtered), 'collection.conflictHint');
    const layout = computeGridBlocks(filtered, range);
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
      grid.appendChild(renderGridBlock(block, layout.minPeriod, weekClashing, ctx));
    }

    cards.replaceChildren(h('div', { class: 'timetable-grid-wrap' }, [grid]));
  }

  function renderDay(key, focus = false) {
    selectedDay = key;
    const { filtered, hasFilter } = getFiltered();

    if (ctx.getViewMode() === 'grid' && eligible.length > 0) {
      if (filtered.length > 0 || !hasFilter) {
        renderGrid(filtered);
        return;
      }
      dayControls.hidden = true;
      renderScheduleConflicts(warn, [], 'collection.conflictHint');
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('search'), h('span', { text: tr('collection.noFilterMatches') })]));
      return;
    }

    const title = tr('collection.weekShort', { week: index + 1 });
    strip.setAttribute('aria-label', title + ' · ' + tr('popup.chooseDay'));
    cards.setAttribute('aria-label', title + ' · ' + tr('popup.classListLabel'));
    allDays.textContent = tr('popup.allWeek');

    const buckets = groupClassesByDate(filtered);
    const shown = key === null ? filtered : (buckets.get(key) || []);
    dayControls.hidden = strip.hidden = dayTools.hidden = eligible.length === 0;
    allDays.setAttribute('aria-pressed', String(key === null));
    renderScheduleDays(strip, listId, buckets, eligible.length ? range : null, key, day => renderDay(day, true));
    renderScheduleConflicts(warn, findOverlaps(shown), 'collection.conflictHint');
    if (shown.length) {
      const groups = key === null ? buckets : new Map([[key, shown]]);
      cards.replaceChildren(...Array.from(groups.values(), classesOnDay => h('section', { class: 'agenda-day' }, [
        h('div', { class: 'agenda-day-header' }, [
          h('h3', { text: getDateFormatters().longDate.format(classBaseDate(classesOnDay[0])) }),
          h('span', { class: 'agenda-day-count', text: classCount(classesOnDay.length) })
        ]),
        h('div', { class: 'agenda-list' }, classesOnDay.map(cls => renderAgendaClassCard(cls, weekClashing.has(cls), ctx)))
      ])));
    } else {
      const messageKey = !classes.length ? 'collection.noClasses'
        : !eligible.length ? 'collection.allHiddenWeek'
        : (hasFilter && !filtered.length) ? 'collection.noFilterMatches'
        : 'popup.noClassesDay';
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon(hasFilter && eligible.length ? 'search' : 'calendar'), h('span', { text: tr(messageKey) })]));
    }
    if (focus) {
      const target = key === null ? allDays : strip.querySelector('[data-date="' + key + '"]');
      target?.focus({ preventScroll: true });
    }
  }

  allDays.addEventListener('click', () => renderDay(null, true));

  return {
    body,
    range,
    classes,
    dates: () => dateLabels().dates,
    shortDates: () => dateLabels().shortDates,
    refresh(cutoff) {
      const settings = ctx.getSettings();
      eligible = classes.filter(cls => !isExcluded(cls, cutoff, settings))
        .sort((a, b) => classDateIso(a).localeCompare(classDateIso(b)) || a.periodStart - b.periodStart);
      const overlaps = findOverlaps(eligible);
      overlapsCount = overlaps.length;
      weekClashing = new Set();
      for (const o of overlaps) {
        weekClashing.add(o.a);
        weekClashing.add(o.b);
      }
      renderDay(selectedDay);
      return eligible.length;
    },
    renderView() {
      renderDay(selectedDay);
    },
    eligibleClasses: () => eligible,
    eligibleCount: () => eligible.length,
    conflictCount: () => overlapsCount,
    countLabel() {
      return eligible.length ? classCount(eligible.length) : tr(classes.length ? 'collection.noMatchingClasses' : 'collection.noClasses');
    }
  };
}

export function createExamPreview(examData, ctx) {
  const body = h('div', { class: 'review-week-body', hidden: '' });
  const cards = h('div', { class: 'review-cards-region', role: 'region' });
  body.appendChild(cards);
  const kindKeys = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };
  let eligible = [];

  function renderList() {
    const settings = ctx.getSettings();
    cards.setAttribute('aria-label', tr('exam.listLabel'));
    if (!eligible.length) {
      const key = examData.exams.length ? 'exam.allHidden' : 'exam.noneFound';
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('exam'), h('span', { text: tr(key) })]));
      return;
    }

    const { query = '', conflictsOnly = false } = ctx.getFilterState?.() || {};
    const hasFilter = Boolean(String(query).trim() || conflictsOnly);
    const examClashes = ctx.getExamClassClashByExam();
    const filtered = hasFilter
      ? eligible.filter(exam => matchesScheduleFilter(exam, query) && (!conflictsOnly || examClashes.has(exam)))
      : eligible;

    if (!filtered.length) {
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('search'), h('span', { text: tr('collection.noFilterMatches') })]));
      return;
    }

    const { byKey: countdownByKey } = computeExamCountdown(eligible, settings);
    const fmt = getDateFormatters().examDate;
    const diffMap = ctx.getPreviewDiffMap();
    const list = h('div', { class: 'agenda-list' }, filtered.map(exam => {
      const clash = examClashes.get(exam) || null;
      const itemKey = toCalendarItem(exam, 'exam', settings).key;
      const diff = diffMap[itemKey] || null;
      const countdownKey = exam.key || [exam.code || '', exam.name || '', exam.group || '', exam.start, exam.end].join('|');
      const daysUntil = countdownByKey.get(countdownKey);

      const card = document.createElement('div');
      card.className = 'class-card agenda-class' + (clash ? ' is-conflict' : '');
      card.style.setProperty('--subject-color', colorForClass(exam, settings).hex);

      const startDate = fmt.format(new Date(exam.start + 'Z'));
      const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
      const endPrefix = sameDay ? '' : fmt.format(new Date(exam.end + 'Z')) + ' ';
      const time = exam.start.slice(11, 16) + '–' + endPrefix + exam.end.slice(11, 16);
      const timeCol = h('div', { class: 'agenda-time-col' }, [
        h('span', { class: 'agenda-time', text: time }),
        h('span', { class: 'badge time', text: startDate })
      ]);

      const colorBtn = createColorDotButton(exam, {
        onPick: (entry, btn) => ctx.getColorPopover()?.open(entry, btn)
      });
      if (exam.code) colorBtn.dataset.code = exam.code;
      const nameRow = h('div', { class: 'class-name' }, [colorBtn, h('span', { class: 'agenda-subject-text', text: exam.name })]);
      const meta = h('div', { class: 'class-meta' });
      appendRoomBadges(meta, exam.room, settings);
      if (exam.group) meta.appendChild(h('span', { class: 'badge group', text: exam.group }));
      const subjectNote = findSubjectEntry(exam.code, settings)?.note;
      if (subjectNote) meta.appendChild(h('span', { class: 'badge subject-note', text: subjectNote }));
      card.append(timeCol, h('div', { class: 'agenda-main-col' }, meta.childNodes.length ? [nameRow, meta] : [nameRow]));

      const statusBadges = [];
      if (typeof daysUntil === 'number') {
        statusBadges.push(h('span', {
          class: 'badge exam-countdown' + (daysUntil <= 3 ? ' is-urgent' : ''),
          text: formatCountdown(daysUntil)
        }));
      }
      if (clash) {
        statusBadges.push(h('span', {
          class: 'badge exam-clash',
          text: tr('popup.examClassConflict', { name: clash.cls.name, from: clash.fromHM, to: clash.toHM })
        }));
      }
      statusBadges.push(...buildDiffBadges(diff, exam.room));
      if (statusBadges.length) {
        card.append(h('div', { class: 'agenda-status-col' }, statusBadges));
      }
      return card;
    }));
    cards.replaceChildren(list);
  }

  return {
    body,
    kind: examData.kind,
    termId: examData.termId,
    termName: examData.termName,
    label: () => tr(kindKeys[examData.kind] || 'exam.title'),
    refresh(cutoff) {
      const settings = ctx.getSettings();
      eligible = examData.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam, settings));
      renderList();
      return eligible.length;
    },
    renderView() {
      renderList();
    },
    eligibleExams: () => eligible,
    eligibleCount: () => eligible.length
  };
}

export function renderWeekSummary({ strip, mode, currentItem, collecting }) {
  if (mode !== 'classes' || !currentItem || collecting) {
    strip.hidden = true;
    return;
  }
  const eligibleList = currentItem.eligibleClasses();
  const summary = computeWeekSummary(eligibleList);
  if (!summary.sessionCount) {
    strip.hidden = true;
    return;
  }
  const dayNames = scheduleDayNames();
  const chips = [
    h('span', { class: 'week-summary-chip', text: tr('collection.summaryHours', { hours: summary.totalHours, periods: summary.totalPeriods }) }),
    h('span', { class: 'week-summary-chip', text: tr('collection.summaryDays', { days: summary.activeDays }) })
  ];
  if (summary.busiestDay) {
    const dayName = dayNames[summary.busiestDay.dayOfWeek] || summary.busiestDay.dateIso;
    chips.push(h('span', {
      class: 'week-summary-chip muted',
      text: tr('collection.summaryBusiest', { day: dayName, periods: summary.busiestDay.periods })
    }));
  }
  if (summary.breakCount > 0) {
    chips.push(h('span', {
      class: 'week-summary-chip muted',
      text: summary.breakCount === 1
        ? tr('collection.summaryOneBreak')
        : tr('collection.summaryBreaks', { count: summary.breakCount })
    }));
  }
  const free = computeFreeSlots(eligibleList, currentItem.range);
  if (free.freeDays > 0 || free.slots.length > 0) {
    const windowLines = [
      ...free.freeDates.map(d => (dayNames[d.dayOfWeek] || d.dateIso) + ' 06:50–17:55'),
      ...free.slots.map(s => (dayNames[s.dayOfWeek] || s.dateIso) + ' ' + s.fromHM + '–' + s.toHM)
    ];
    const freeTitle = tr('collection.freeSlotsTitle') + (windowLines.length ? ': ' + windowLines.join(', ') : '');
    if (free.freeDays > 0) {
      chips.push(h('span', {
        class: 'week-summary-chip free-slot',
        title: freeTitle,
        text: free.freeDays === 1 ? tr('collection.freeOneDayChip') : tr('collection.freeDaysChip', { count: free.freeDays })
      }));
    }
    if (free.slots.length > 0) {
      chips.push(h('span', {
        class: 'week-summary-chip muted free-slot',
        title: freeTitle,
        text: free.slots.length === 1 ? tr('collection.freeOneSlotChip') : tr('collection.freeSlotsChip', { count: free.slots.length })
      }));
    }
  }
  strip.replaceChildren(...chips);
  strip.hidden = false;
}

export function renderSkippedSessionsBar({ bar, mode, collecting, activeWeek, settings = SETTINGS, cutoff, onRestored }) {
  if (mode !== 'classes' || collecting || !activeWeek) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const skippedKeys = new Set();
  let skippedCount = 0;
  for (const cls of (activeWeek.classes || [])) {
    if (!cls?.exactDate || !isSessionSkipped(cls, settings)) continue;
    if (!eligibleDate(classDateIso(cls), cutoff) || isBlacklisted(cls, settings)) continue;
    if (settings.ignoreAbsent && cls.absent) continue;
    const key = sessionSkipKey(cls);
    if (key) {
      skippedKeys.add(key);
      skippedCount++;
    }
  }
  if (!skippedCount) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const labelText = skippedCount === 1
    ? tr('collection.skippedBarOne')
    : tr('collection.skippedBarMany', { count: skippedCount });
  const restoreBtn = h('button', {
    type: 'button',
    class: 'btn-restore-skipped'
  }, [uiIcon('restore'), document.createTextNode(tr('collection.restoreSkippedBtn'))]);
  restoreBtn.addEventListener('click', async () => {
    settings.skippedSessions = (settings.skippedSessions || []).filter(k => !skippedKeys.has(k));
    await saveSettings(settings);
    onRestored?.();
  });
  bar.replaceChildren(
    h('span', { class: 'skipped-sessions-copy' }, [uiIcon('hide'), h('span', { text: labelText })]),
    restoreBtn
  );
  bar.hidden = false;
}

export function renderCrossOverlapsBanner(banner, overlaps) {
  if (!overlaps.length) {
    banner.replaceChildren();
    return;
  }
  const key = overlaps.length === 1 ? 'collection.examClassClashBanner' : 'collection.examClassClashBannerPlural';
  banner.replaceChildren(
    h('strong', { text: tr(key, { count: overlaps.length }) }),
    h('div', { class: 'conflict-ranges' }, overlaps.slice(0, 4).map(ov =>
      h('span', { text: `${ov.dateIso} ${ov.fromHM}–${ov.toHM}: ${ov.exam.name} ↔ ${ov.cls.name}` })
    ))
  );
}

export function renderRailIndex({
  mode,
  cutoff,
  activeIndex,
  previews,
  examPreviews,
  weeksNav,
  weeksNavTitle,
  weeksTotal,
  weeksList,
  agendaId,
  isWeekSynced,
  isExamTabSynced,
  onSelectIndex
}) {
  if (mode === 'exams') {
    weeksNav.hidden = examPreviews.length === 0;
    if (!examPreviews.length) { weeksList.replaceChildren(); return; }
    weeksNavTitle.textContent = tr('exam.title');
    weeksTotal.textContent = String(examPreviews.length);
    const items = examPreviews.map((preview, idx) => {
      const isActive = idx === activeIndex;
      const synced = isExamTabSynced(idx, cutoff);
      const count = preview.eligibleCount();
      const badgeEl = synced
        ? h('span', { class: 'review-week-pill synced' }, [uiIcon('check'), document.createTextNode(tr('collection.syncedBadge'))])
        : h('span', { class: 'review-week-pill' + (count ? '' : ' empty'), text: String(count) });
      const btn = h('button', {
        type: 'button',
        class: 'review-week-item' + (isActive ? ' is-active' : ''),
        'aria-controls': agendaId
      }, [
        h('span', { class: 'review-week-item-copy' }, [
          h('strong', { text: preview.label() }),
          h('small', { text: preview.termName || examCount(count) })
        ]),
        badgeEl
      ]);
      if (isActive) btn.setAttribute('aria-current', 'true');
      btn.addEventListener('click', () => { if (activeIndex !== idx) onSelectIndex(idx); });
      return h('div', { role: 'listitem' }, [btn]);
    });
    weeksList.replaceChildren(...items);
    return;
  }

  weeksNav.hidden = previews.length === 0;
  if (!previews.length) { weeksList.replaceChildren(); return; }
  weeksNavTitle.textContent = tr('collection.collectedWeeks');
  weeksTotal.textContent = String(previews.length);
  const items = previews.map((preview, idx) => {
    const isActive = idx === activeIndex;
    const synced = isWeekSynced(idx, cutoff);
    const conflicts = preview.conflictCount();
    const count = preview.eligibleCount();
    let badgeEl;
    if (synced) {
      badgeEl = h('span', { class: 'review-week-pill synced' }, [uiIcon('check'), document.createTextNode(tr('collection.syncedBadge'))]);
    } else if (conflicts > 0) {
      const conflictText = conflicts === 1 ? tr('collection.conflictPillOne') : tr('collection.conflictPillMany', { count: conflicts });
      badgeEl = h('span', { class: 'review-week-pill conflict', text: conflictText });
    } else {
      badgeEl = h('span', { class: 'review-week-pill' + (count ? '' : ' empty'), text: String(count) });
    }
    const btn = h('button', {
      type: 'button',
      class: 'review-week-item' + (isActive ? ' is-active' : ''),
      'aria-controls': agendaId
    }, [
      h('span', { class: 'review-week-item-copy' }, [
        h('strong', { text: preview.shortDates() }),
        h('small', { text: tr('collection.weekShort', { week: idx + 1 }) + ' · ' + preview.countLabel() })
      ]),
      badgeEl
    ]);
    if (isActive) btn.setAttribute('aria-current', 'true');
    btn.addEventListener('click', () => { if (activeIndex !== idx) onSelectIndex(idx); });
    return h('div', { role: 'listitem' }, [btn]);
  });
  weeksList.replaceChildren(...items);
  const activeItem = weeksList.querySelector('.review-week-item.is-active');
  if (activeItem && typeof activeItem.scrollIntoView === 'function') {
    activeItem.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
}
