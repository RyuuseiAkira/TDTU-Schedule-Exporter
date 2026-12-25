// lib/collection-views.mjs — Collection Agenda/Exam preview factories, Quick Search/Filter matching, Summary strip, Skipped bar, and Rail index.
import { PERIOD_TIMES } from './config.mjs';
import { foldDiacritics } from './dates.mjs';
import {
  classBaseDate, classDateIso, colorForClass, eligibleDate, findOverlaps,
  findSubjectEntry, h, isBlacklisted, isExcluded, isSessionSkipped, offsetCalendarDate,
  saveSettings, sessionSkipKey, SETTINGS, toStorageSettings
} from './shared.mjs';
import { classCount, examCount, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { toCalendarItem } from './export.mjs';
import {
  appendRoomBadges, buildDiffBadges, createColorDotButton, createSkipButton,
  formatCountdown, formatShiftBadge, getDateFormatters, groupClassesByDate,
  renderScheduleConflicts, renderScheduleDays, scheduleDayNames
} from './schedule-ui.mjs';
import {
  computeExamCountdown, computeFreeSlots, computeWeekSummary,
  findExamOverlaps, indexExamOverlaps
} from './analytics.mjs';
import { renderExamTimeGrid, renderWeekGrid } from './collection-grid.mjs';
import { reportDiagnostic } from './diagnostics.mjs';

function matchesScheduleFilter(item, query) {
  const q = foldDiacritics(String(query || '').trim()).toLowerCase();
  if (!q) return true;
  return [item?.name, item?.engName, item?.code, item?.room, item?.group, item?.note]
    .some(val => foldDiacritics(val).toLowerCase().includes(q));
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

  const shiftText = formatShiftBadge(cls);
  const timeColChildren = [
    h('span', { class: 'agenda-time', text: pt.s + '–' + pte.e }),
    h('span', { class: 'badge time', text: tr('common.periodShort', { from: cls.periodStart, to: cls.periodEnd }) })
  ];
  if (shiftText) timeColChildren.push(h('span', { class: 'badge shift', text: shiftText }));
  const timeCol = h('div', { class: 'agenda-time-col' }, timeColChildren);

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

export function createWeekPreview({ range, classes }, index, ctx) {
  const listId = 'review-classes-' + index;
  const strip = h('div', { class: 'week-strip', role: 'group' });
  const allDays = h('button', { type: 'button', 'aria-controls': listId });
  const dayTools = h('div', { class: 'day-view-tools' }, [allDays]);
  const dayControls = h('div', { class: 'review-day-controls' }, [strip, dayTools]);
  const warn = h('div', { class: 'overlap-warning', hidden: '', role: 'status' });
  const cards = h('div', { id: listId, class: 'review-cards-region', role: 'region' });
  const body = h('div', { class: 'review-week-body', hidden: '' }, [dayControls, warn, cards]);

  let selectedDay = null;
  let eligible = [];
  let overlapsCount = 0;
  let weekClashing = new Set();
  let dirty = false;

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
    cards.replaceChildren(renderWeekGrid({ range, filtered, clashing: weekClashing }, ctx));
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
      dirty = false;
      renderDay(selectedDay);
      return eligible.length;
    },
    markDirty() {
      dirty = true;
    },
    renderIfDirty() {
      if (!dirty) return;
      dirty = false;
      renderDay(selectedDay);
    },
    renderView() {
      dirty = false;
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

function renderExamOverlapBanner(warn, overlaps) {
  warn.replaceChildren();
  if (!overlaps.length) {
    warn.hidden = true;
    return;
  }
  const key = overlaps.length === 1 ? 'exam.overlapBanner' : 'exam.overlapBannerPlural';
  warn.appendChild(h('strong', { text: tr(key, { count: overlaps.length }) }));
  warn.appendChild(h('div', { class: 'conflict-ranges' }, overlaps.slice(0, 4).map(ov =>
    h('span', { text: `${ov.dateIso} ${ov.fromHM}–${ov.toHM}: ${ov.a.name} ↔ ${ov.b.name}` })
  )));
  warn.hidden = false;
}

export function createExamPreview(examData, ctx) {
  const warn = h('div', { class: 'overlap-warning', hidden: '', role: 'status' });
  const cards = h('div', { class: 'review-cards-region', role: 'region' });
  const body = h('div', { class: 'review-week-body', hidden: '' }, [warn, cards]);
  const kindKeys = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };
  let eligible = [];
  let dirty = false;

  function renderList() {
    const settings = ctx.getSettings();
    cards.setAttribute('aria-label', tr('exam.listLabel'));
    if (!eligible.length) {
      renderExamOverlapBanner(warn, []);
      const key = examData.exams.length ? 'exam.allHidden' : 'exam.noneFound';
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('exam'), h('span', { text: tr(key) })]));
      return;
    }

    const examOverlaps = findExamOverlaps(eligible);
    const examOverlapSet = indexExamOverlaps(examOverlaps);
    renderExamOverlapBanner(warn, examOverlaps);

    const { query = '', conflictsOnly = false } = ctx.getFilterState?.() || {};
    const hasFilter = Boolean(String(query).trim() || conflictsOnly);
    const examClashes = ctx.getExamClassClashByExam();
    const filtered = hasFilter
      ? eligible.filter(exam =>
          matchesScheduleFilter(exam, query) &&
          (!conflictsOnly || examClashes.has(exam) || examOverlapSet.has(exam))
        )
      : eligible;

    if (!filtered.length) {
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('search'), h('span', { text: tr('collection.noFilterMatches') })]));
      return;
    }

    const { byKey: countdownByKey } = computeExamCountdown(eligible, settings);
    if (ctx.getViewMode?.() === 'grid') {
      const gridCtx = {
        ...ctx,
        getExamOverlapSet: () => examOverlapSet,
        getExamCountdownByKey: () => countdownByKey
      };
      cards.replaceChildren(renderExamTimeGrid(filtered, gridCtx));
      return;
    }

    const fmt = getDateFormatters().examDate;
    const diffMap = ctx.getPreviewDiffMap();
    const list = h('div', { class: 'agenda-list' }, filtered.map(exam => {
      const clash = examClashes.get(exam) || null;
      const isExamOverlap = examOverlapSet.has(exam);
      const itemKey = toCalendarItem(exam, 'exam', settings).key;
      const diff = diffMap[itemKey] || null;
      const countdownKey = exam.key || [exam.code || '', exam.name || '', exam.group || '', exam.start, exam.end].join('|');
      const daysUntil = countdownByKey.get(countdownKey);

      const card = document.createElement('div');
      card.className = 'class-card agenda-class' + ((clash || isExamOverlap) ? ' is-conflict' : '');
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
      if (exam.seat) meta.appendChild(h('span', { class: 'badge group', text: tr('exam.seatBadge', { seat: exam.seat }) }));
      if (exam.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(exam.note)]));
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
      if (isExamOverlap) {
        statusBadges.push(h('span', {
          class: 'badge conflict'
        }, [uiIcon('conflict'), document.createTextNode(tr('exam.overlapBadge'))]));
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
      dirty = false;
      renderList();
      return eligible.length;
    },
    markDirty() {
      dirty = true;
    },
    renderIfDirty() {
      if (!dirty) return;
      dirty = false;
      renderList();
    },
    renderView() {
      dirty = false;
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

export function renderSkippedSessionsBar({
  bar, mode, collecting, activeWeek, settings = SETTINGS, cutoff,
  persistSettings = saveSettings, onRestored, onSaveError
}) {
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
    if (restoreBtn.disabled) return;
    restoreBtn.disabled = true;
    const nextSettings = toStorageSettings(settings);
    nextSettings.skippedSessions = (nextSettings.skippedSessions || []).filter(k => !skippedKeys.has(k));
    try {
      await persistSettings(nextSettings);
      onRestored?.();
    } catch {
      reportDiagnostic('settings.save-failed');
      onSaveError?.();
    } finally {
      if (restoreBtn.isConnected) restoreBtn.disabled = false;
    }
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
