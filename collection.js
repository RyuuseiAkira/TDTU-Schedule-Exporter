// collection.js — dedicated full-tab Automatic Timetable & Exam Collection workspace (v3).
import { PERIOD_TIMES } from './lib/config.mjs';
import {
  applyRawSettings, autoAssignSubjectColors, classBaseDate, classDateIso, colorForClass,
  dateCutoff, eligibleDate, ext, findOverlaps, h, isBlacklisted, isExcluded, isSessionSkipped,
  loadSettings, markUIFeedback, offsetCalendarDate, parseRoomInfo, saveSettings, sessionSkipKey,
  SETTINGS, toggleSkippedSession, vietnamDate
} from './lib/shared.mjs';
import { applyLanguage, classCount, examCount, tr } from './lib/i18n.mjs';
import { hydrateIcons, uiIcon } from './lib/icons.mjs';
import {
  buildGoogleEvents, buildGoogleExamEvents, downloadFile, generateCSV, generateICS, toCalendarItem
} from './lib/export.mjs';
import {
  getDateFormatters, groupClassesByDate, renderScheduleConflicts,
  renderScheduleDays, scheduleDayNames, wireExportDialog
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import { collectAllExamTabs, collectWeeks } from './lib/collector.mjs';
import { unlockPortalVault } from './lib/portal-vault.mjs';
import {
  computeExamCountdown, computeFreeSlots, computeWeekSummary, diffCachedSchedules,
  findExamClassOverlaps, loadCachedSchedule, saveCachedSchedule
} from './lib/analytics.mjs';
import { computeGridBlocks, downloadBlob, renderTimetablePngBlob } from './lib/timetable-png.mjs';

const $ = id => document.getElementById(id);
hydrateIcons();

function setStatus(type, msg) {
  const banner = $('statusBanner');
  const text = $('statusText');
  const changed = text.textContent !== msg;
  banner.className = 'status-banner ' + type;
  text.textContent = msg;
  if (changed && (type === 'success' || type === 'error')) markUIFeedback(banner);
}

// ─── Session Snapshot Cache (RAM-only storage.session so F5 restores immediately) ──
const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour

async function readSessionSnapshot() {
  if (!ext.storage?.session?.get) return null;
  try {
    const r = await ext.storage.session.get('lastCollection');
    const snap = r?.lastCollection;
    if (!snap || typeof snap.ts !== 'number' || Date.now() - snap.ts > SESSION_TTL_MS) return null;
    return snap;
  } catch {
    return null;
  }
}

function writeSessionSnapshot({ weeks, examTabs, syncedClassPayloads, syncedExamPayloads }) {
  if (!ext.storage?.session?.set) return;
  ext.storage.session.set({
    lastCollection: {
      ts: Date.now(),
      weeks,
      examTabs,
      syncedClassPayloads: [...syncedClassPayloads.entries()],
      syncedExamPayloads: [...syncedExamPayloads.entries()]
    }
  }).catch?.(() => {});
}

function formatAge(ts) {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return SETTINGS.language === 'vi' ? 'vừa xong' : 'just now';
  if (mins < 60) return SETTINGS.language === 'vi' ? mins + ' phút trước' : mins + 'm ago';
  const hours = Math.round(mins / 60);
  if (hours < 24) return SETTINGS.language === 'vi' ? hours + ' giờ trước' : hours + 'h ago';
  const days = Math.round(hours / 24);
  return SETTINGS.language === 'vi' ? days + ' ngày trước' : days + 'd ago';
}

// ─── Agenda & Exam Card Renderers ─────────────────────────────────────────────
let colorPopover = null;
let previewDiffMap = Object.create(null);
let examClassClashByClass = new Map();
let examClassClashByExam = new Map();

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

function formatBreakdownDetails(breakdown) {
  if (!breakdown || typeof breakdown !== 'object') return '';
  const map = [
    ['room', 'collection.diffDetailRoom'],
    ['time', 'collection.diffDetailTime'],
    ['note', 'collection.diffDetailNote'],
    ['color', 'collection.diffDetailColor'],
    ['title', 'collection.diffDetailTitle'],
    ['reminder', 'collection.diffDetailReminder']
  ];
  const parts = [];
  for (const [key, trKey] of map) {
    if (breakdown[key] > 0) parts.push(tr(trKey, { count: breakdown[key] }));
  }
  return parts.join(', ');
}

function formatScheduleDiffDetails(diff) {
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

function appendRoomBadges(meta, room) {
  if (!room) return;
  const info = SETTINGS.showRoomHelper ? parseRoomInfo(room) : null;
  const roomAttrs = { class: 'badge room' };
  if (info?.label) roomAttrs.title = room + ' — ' + info.label;
  meta.appendChild(h('span', roomAttrs, [uiIcon('pin'), document.createTextNode(room)]));
  if (info?.label) {
    meta.appendChild(h('span', { class: 'badge room-hint', text: info.label, title: info.label }));
  }
}

function renderAgendaClassCard(cls, conflict, onSkipSession) {
  const pt = PERIOD_TIMES[cls.periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[cls.periodEnd] || pt;
  const examClash = examClassClashByClass.get(cls) || null;
  const itemKey = toCalendarItem(cls, 'class', SETTINGS).key;
  const diff = previewDiffMap[itemKey] || null;

  const card = document.createElement('div');
  card.className = 'class-card agenda-class' + (conflict || examClash ? ' is-conflict' : '');
  card.style.setProperty('--subject-color', colorForClass(cls, SETTINGS).hex);

  const timeCol = h('div', { class: 'agenda-time-col' }, [
    h('span', { class: 'agenda-time', text: pt.s + '–' + pte.e }),
    h('span', { class: 'badge time', text: tr('common.periodShort', { from: cls.periodStart, to: cls.periodEnd }) })
  ]);

  const colorBtn = h('button', {
    type: 'button',
    class: 'agenda-color-btn',
    'aria-label': cls.code ? tr('collection.changeColorTitle', { code: cls.code }) : tr('collection.subjectColor'),
    title: cls.code ? tr('collection.changeColorTitle', { code: cls.code }) : tr('collection.subjectColor')
  }, [h('span', { class: 'agenda-subject-dot', 'aria-hidden': 'true' })]);
  if (cls.code) {
    colorBtn.addEventListener('click', event => {
      event.stopPropagation();
      colorPopover?.open(cls, colorBtn);
    });
  } else {
    colorBtn.disabled = true;
  }

  const nameRow = h('div', { class: 'class-name' }, [
    colorBtn,
    h('span', { class: 'agenda-subject-text', text: cls.name })
  ]);

  const meta = h('div', { class: 'class-meta' });
  appendRoomBadges(meta, cls.room);
  if (cls.group) meta.appendChild(h('span', { class: 'badge group', text: cls.group }));
  if (cls.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(cls.note)]));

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
  const skipBtn = createSkipButton(cls, onSkipSession);
  if (skipBtn) statusItems.push(skipBtn);
  if (statusItems.length) {
    card.append(h('div', { class: 'agenda-status-col' }, statusItems));
  }
  return card;
}

function renderGridBlock(block, minPeriod, clashing, onSkipSession) {
  const { cls, dayIndex, periodStart, periodEnd, subCol, subCols } = block;
  const pt = PERIOD_TIMES[periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[periodEnd] || pt;
  const conflict = clashing.has(cls);
  const examClash = examClassClashByClass.get(cls) || null;
  const itemKey = toCalendarItem(cls, 'class', SETTINGS).key;
  const diff = previewDiffMap[itemKey] || null;
  const roomInfo = SETTINGS.showRoomHelper && cls.room ? parseRoomInfo(cls.room) : null;
  const span = periodEnd - periodStart + 1;

  const el = document.createElement('article');
  el.className = 'grid-block' + (conflict || examClash ? ' is-conflict' : '') + (span <= 1 ? ' is-compact' : '') + (subCols > 1 ? ' is-split' : '');
  el.style.setProperty('--col', String(dayIndex + 2));
  el.style.setProperty('--row-start', String(periodStart - minPeriod + 2));
  el.style.setProperty('--row-end', String(periodEnd - minPeriod + 3));
  el.style.setProperty('--sub-col', String(subCol));
  el.style.setProperty('--sub-cols', String(subCols));
  el.style.setProperty('--subject-color', colorForClass(cls, SETTINGS).hex);
  el.setAttribute('title', [cls.name, pt.s + '–' + pte.e, cls.room, roomInfo?.label, cls.note].filter(Boolean).join(' · '));

  const colorBtn = h('button', {
    type: 'button',
    class: 'agenda-color-btn',
    'aria-label': cls.code ? tr('collection.changeColorTitle', { code: cls.code }) : tr('collection.subjectColor'),
    title: cls.code ? tr('collection.changeColorTitle', { code: cls.code }) : tr('collection.subjectColor')
  }, [h('span', { class: 'agenda-subject-dot', 'aria-hidden': 'true' })]);
  if (cls.code) {
    colorBtn.addEventListener('click', event => {
      event.stopPropagation();
      colorPopover?.open(cls, colorBtn);
    });
  } else {
    colorBtn.disabled = true;
  }

  const headChildren = [
    colorBtn,
    h('span', { class: 'grid-block-time', text: pt.s + '–' + pte.e })
  ];
  const skipBtn = createSkipButton(cls, onSkipSession);
  if (skipBtn) {
    skipBtn.classList.add('grid-skip-btn');
    headChildren.push(skipBtn);
  }
  el.appendChild(h('div', { class: 'grid-block-head' }, headChildren));
  el.appendChild(h('div', { class: 'grid-block-title', text: cls.name }));

  const meta = h('div', { class: 'grid-block-meta' });
  if (cls.room) {
    const roomAttrs = { class: 'badge room' };
    if (roomInfo?.label) roomAttrs.title = cls.room + ' — ' + roomInfo.label;
    meta.appendChild(h('span', roomAttrs, [document.createTextNode(cls.room)]));
    if (roomInfo?.label && subCols === 1 && span >= 2) {
      meta.appendChild(h('span', { class: 'badge room-hint', text: roomInfo.label, title: roomInfo.label }));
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

function collectionWeekPreview({ range, classes }, index, { getViewMode, onSkipSession }) {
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

  function dateLabels() {
    const fmt = getDateFormatters();
    const start = new Date(range.from + 'T00:00:00Z');
    const end = new Date(offsetCalendarDate(range.to, -1) + 'T00:00:00Z');
    return { dates: fmt.fullRange.formatRange(start, end), shortDates: fmt.shortRange.formatRange(start, end) };
  }

  function renderGrid() {
    const title = tr('collection.weekShort', { week: index + 1 });
    cards.setAttribute('aria-label', title + ' · ' + tr('popup.classListLabel'));
    dayControls.hidden = true;
    const clashing = renderScheduleConflicts(warn, findOverlaps(eligible), 'collection.conflictHint');
    const layout = computeGridBlocks(eligible, range);
    const periodCount = layout.maxPeriod - layout.minPeriod + 1;
    const fmt = getDateFormatters();
    const todayIso = vietnamDate();

    const grid = h('div', { class: 'timetable-grid' });
    grid.style.setProperty('--period-count', String(periodCount));

    const corner = h('div', { class: 'grid-corner', 'aria-hidden': 'true' });
    grid.appendChild(corner);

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
      grid.appendChild(renderGridBlock(block, layout.minPeriod, clashing, onSkipSession));
    }

    const wrap = h('div', { class: 'timetable-grid-wrap' }, [grid]);
    cards.replaceChildren(wrap);
  }

  function renderDay(key, focus = false) {
    selectedDay = key;
    if (getViewMode() === 'grid' && eligible.length > 0) {
      renderGrid();
      return;
    }
    const title = tr('collection.weekShort', { week: index + 1 });
    strip.setAttribute('aria-label', title + ' · ' + tr('popup.chooseDay'));
    cards.setAttribute('aria-label', title + ' · ' + tr('popup.classListLabel'));
    allDays.textContent = tr('popup.allWeek');

    const buckets = groupClassesByDate(eligible);
    const shown = key === null ? eligible : (buckets.get(key) || []);
    dayControls.hidden = strip.hidden = dayTools.hidden = eligible.length === 0;
    allDays.setAttribute('aria-pressed', String(key === null));
    renderScheduleDays(strip, listId, buckets, eligible.length ? range : null, key, day => renderDay(day, true));
    const clashing = renderScheduleConflicts(warn, findOverlaps(shown), 'collection.conflictHint');
    if (shown.length) {
      const groups = key === null ? buckets : new Map([[key, shown]]);
      cards.replaceChildren(...Array.from(groups.values(), classesOnDay => h('section', { class: 'agenda-day' }, [
        h('div', { class: 'agenda-day-header' }, [
          h('h3', { text: getDateFormatters().longDate.format(classBaseDate(classesOnDay[0])) }),
          h('span', { class: 'agenda-day-count', text: classCount(classesOnDay.length) })
        ]),
        h('div', { class: 'agenda-list' }, classesOnDay.map(cls => renderAgendaClassCard(cls, clashing.has(cls), onSkipSession)))
      ])));
    } else {
      const messageKey = !classes.length ? 'collection.noClasses'
        : !eligible.length ? 'collection.allHiddenWeek'
        : 'popup.noClassesDay';
      cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('calendar'), h('span', { text: tr(messageKey) })]));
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
      eligible = classes.filter(cls => !isExcluded(cls, cutoff, SETTINGS))
        .sort((a, b) => classDateIso(a).localeCompare(classDateIso(b)) || a.periodStart - b.periodStart);
      overlapsCount = findOverlaps(eligible).length;
      renderDay(selectedDay);
      return eligible.length;
    },
    renderView() {
      renderDay(selectedDay);
    },
    eligibleClasses() { return eligible; },
    eligibleCount() { return eligible.length; },
    conflictCount() { return overlapsCount; },
    countLabel() {
      return eligible.length ? classCount(eligible.length) : tr(classes.length ? 'collection.noMatchingClasses' : 'collection.noClasses');
    }
  };
}

function examTabPreview(examData) {
  const body = h('div', { class: 'review-week-body', hidden: '' });
  const cards = h('div', { class: 'review-cards-region', role: 'region' });
  body.appendChild(cards);
  const kindKeys = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };
  let eligible = [];

  return {
    body,
    kind: examData.kind,
    termId: examData.termId,
    termName: examData.termName,
    label: () => tr(kindKeys[examData.kind] || 'exam.title'),
    refresh(cutoff) {
      cards.setAttribute('aria-label', tr('exam.listLabel'));
      eligible = examData.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam, SETTINGS));
      if (!eligible.length) {
        const key = examData.exams.length ? 'exam.allHidden' : 'exam.noneFound';
        cards.replaceChildren(h('div', { class: 'review-empty' }, [uiIcon('exam'), h('span', { text: tr(key) })]));
        return 0;
      }
      const { byKey: countdownByKey } = computeExamCountdown(eligible, SETTINGS);
      const fmt = getDateFormatters().examDate;
      const list = h('div', { class: 'agenda-list' }, eligible.map(exam => {
        const clash = examClassClashByExam.get(exam) || null;
        const itemKey = toCalendarItem(exam, 'exam', SETTINGS).key;
        const diff = previewDiffMap[itemKey] || null;
        const countdownKey = exam.key || [exam.code || '', exam.name || '', exam.group || '', exam.start, exam.end].join('|');
        const daysUntil = countdownByKey.get(countdownKey);
        const card = document.createElement('div');
        card.className = 'class-card agenda-class' + (clash ? ' is-conflict' : '');
        card.style.setProperty('--subject-color', colorForClass(exam, SETTINGS).hex);
        const startDate = fmt.format(new Date(exam.start + 'Z'));
        const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
        const endPrefix = sameDay ? '' : fmt.format(new Date(exam.end + 'Z')) + ' ';
        const time = exam.start.slice(11, 16) + '–' + endPrefix + exam.end.slice(11, 16);
        const timeCol = h('div', { class: 'agenda-time-col' }, [
          h('span', { class: 'agenda-time', text: time }),
          h('span', { class: 'badge time', text: startDate })
        ]);
        const colorBtn = h('button', {
          type: 'button',
          class: 'agenda-color-btn',
          'aria-label': tr('collection.changeColorTitle', { code: exam.code }),
          title: tr('collection.changeColorTitle', { code: exam.code })
        }, [h('span', { class: 'agenda-subject-dot', 'aria-hidden': 'true' })]);
        colorBtn.addEventListener('click', ev => { ev.stopPropagation(); colorPopover?.open(exam, colorBtn); });
        const nameRow = h('div', { class: 'class-name' }, [colorBtn, h('span', { class: 'agenda-subject-text', text: exam.name })]);
        const meta = h('div', { class: 'class-meta' });
        appendRoomBadges(meta, exam.room);
        if (exam.group) meta.appendChild(h('span', { class: 'badge group', text: exam.group }));
        card.append(timeCol, h('div', { class: 'agenda-main-col' }, meta.childNodes.length ? [nameRow, meta] : [nameRow]));
        const statusBadges = [];
        if (typeof daysUntil === 'number') {
          const countdownText = daysUntil === 0
            ? tr('exam.countdownToday')
            : daysUntil === 1
              ? tr('exam.countdownTomorrow')
              : tr('exam.countdownDays', { days: daysUntil });
          statusBadges.push(h('span', {
            class: 'badge exam-countdown' + (daysUntil <= 3 ? ' is-urgent' : ''),
            text: countdownText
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
      return eligible.length;
    },
    eligibleExams() { return eligible; },
    eligibleCount() { return eligible.length; }
  };
}

// ─── Main Workspace Controller ────────────────────────────────────────────────
async function startWorkspace() {
  const stored = await ext.storage.local.get(['settings', 'syncJob', 'syncHistory']);
  applyRawSettings(stored?.settings);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);

  $('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());

  const shell = $('workspace');
  const titleEl = $('review-title');
  const weekInfoEl = $('weekInfo');
  const cutoffEl = $('cutoffLabel');
  const lastSyncedLabel = $('lastSyncedLabel');
  const agendaEl = $('review-agenda');
  const skippedSessionsBar = $('skippedSessionsBar');
  const viewSwitch = $('viewSwitch');
  const viewAgendaBtn = $('viewAgendaBtn');
  const viewGridBtn = $('viewGridBtn');
  const navControls = $('navControls');
  const prevBtn = $('prevWeekBtn');
  const nextBtn = $('nextWeekBtn');
  const progressStage = $('progressStage');
  const skeletonList = $('skeletonList');
  const stepEls = Array.from($('stepList').querySelectorAll('.review-step'));
  const returnToSurveyBtn = $('returnToSurveyBtn');
  const cancelCollectBtn = $('cancelCollectBtn');
  const cancelSyncBtn = $('cancelSyncBtn');
  const retryBtn = $('retryBtn');
  const statusActions = $('statusActions');
  const syncBlock = $('syncBlock');
  const syncBtn = $('syncAllBtn');
  const syncBtnLabel = $('syncBtnLabel');
  const previewDiffBtn = $('previewDiffBtn');
  const syncHint = $('syncHint');
  const railTools = $('railTools');
  const downloadAllBtn = $('downloadAllBtn');
  const downloadAllLabel = $('downloadAllLabel');
  const recollectBtn = $('recollectBtn');
  const autoColorBtn = $('autoColorBtn');
  const weeksNav = $('weeksNav');
  const weeksNavTitle = $('weeksNavTitle');
  const weeksTotal = $('weeksTotal');
  const weeksList = $('weeksList');
  const exportDialog = $('exportDialog');
  const exportDialogHint = $('exportDialogHint');
  const exportICSBtn = $('exportICS');
  const exportCSVBtn = $('exportCSV');
  const exportPNGBtn = $('exportPNG');
  const vaultUnlockDialog = $('vaultUnlockDialog');
  const vaultUnlockForm = $('vaultUnlockForm');
  const vaultUnlockPin = $('vaultUnlockPin');
  const vaultUnlockError = $('vaultUnlockError');
  const vaultUnlockSubmit = $('vaultUnlockSubmit');
  const vaultUnlockManual = $('vaultUnlockManual');
  const modeClassesBtn = $('modeClassesBtn');
  const modeExamsBtn = $('modeExamsBtn');
  const weekSummaryStrip = $('weekSummaryStrip');
  const examClassClashBanner = $('examClassClashBanner');
  const collectProgressWrap = $('collectProgressWrap');
  const collectProgressBar = $('collectProgressBar');
  const collectProgressFill = $('collectProgressFill');
  const collectProgressLabel = $('collectProgressLabel');

  const reviewTab = await ext.tabs.getCurrent().catch(() => null);
  let cachedSchedule = await loadCachedSchedule();
  let mode = new URLSearchParams(location.search).get('mode') === 'exams' ? 'exams' : 'classes';
  let viewMode = 'agenda';
  let lastSyncTs = Array.isArray(stored?.syncHistory) && typeof stored.syncHistory[0]?.ts === 'number'
    ? stored.syncHistory[0].ts : 0;
  let weeks = [];
  let previews = [];
  let examTabs = [];
  let examPreviews = [];
  let activeIndex = 0;
  let lastCrossOverlaps = [];
  const syncedClassPayloads = new Map();
  const syncedExamPayloads = new Map();

  function renderLastSynced() {
    if (!lastSyncTs) {
      lastSyncedLabel.hidden = true;
      lastSyncedLabel.replaceChildren();
      return;
    }
    lastSyncedLabel.replaceChildren(
      uiIcon('clock'),
      h('span', { text: tr('collection.lastSynced', { age: formatAge(lastSyncTs) }) })
    );
    lastSyncedLabel.hidden = false;
  }
  renderLastSynced();

  function setCollectProgress(current, total) {
    if (!total || total <= 0) {
      collectProgressWrap.hidden = true;
      return;
    }
    const pct = Math.min(100, Math.max(0, Math.round((current / total) * 100)));
    collectProgressWrap.hidden = false;
    collectProgressBar.setAttribute('aria-valuenow', String(pct));
    collectProgressFill.style.width = pct + '%';
    collectProgressLabel.textContent = `${current}/${total}`;
  }

  function recomputeCrossOverlaps() {
    const cutoff = dateCutoff(SETTINGS);
    const classList = weeks.length ? weeks.flatMap(w => w.classes) : (cachedSchedule.classes || []);
    const examList = examTabs.length ? examTabs.flatMap(t => t.exams) : (cachedSchedule.exams || []);
    const overlaps = findExamClassOverlaps(examList, classList, SETTINGS, cutoff);
    lastCrossOverlaps = overlaps;
    examClassClashByClass = new Map();
    examClassClashByExam = new Map();
    for (const ov of overlaps) {
      if (!examClassClashByClass.has(ov.cls)) examClassClashByClass.set(ov.cls, ov);
      if (!examClassClashByExam.has(ov.exam)) examClassClashByExam.set(ov.exam, ov);
    }
    if (!overlaps.length) {
      examClassClashBanner.replaceChildren();
      return;
    }
    const key = overlaps.length === 1 ? 'collection.examClassClashBanner' : 'collection.examClassClashBannerPlural';
    examClassClashBanner.replaceChildren(
      h('strong', { text: tr(key, { count: overlaps.length }) }),
      h('div', { class: 'conflict-ranges' }, overlaps.slice(0, 4).map(ov =>
        h('span', { text: `${ov.dateIso} ${ov.fromHM}–${ov.toHM}: ${ov.exam.name} ↔ ${ov.cls.name}` })
      ))
    );
  }

  function renderWeekSummary(currentItem) {
    if (mode !== 'classes' || !currentItem || collecting) {
      weekSummaryStrip.hidden = true;
      return;
    }
    const eligibleList = currentItem.eligibleClasses();
    const summary = computeWeekSummary(eligibleList);
    if (!summary.sessionCount) {
      weekSummaryStrip.hidden = true;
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
          text: free.freeDays === 1
            ? tr('collection.freeOneDayChip')
            : tr('collection.freeDaysChip', { count: free.freeDays })
        }));
      }
      if (free.slots.length > 0) {
        chips.push(h('span', {
          class: 'week-summary-chip muted free-slot',
          title: freeTitle,
          text: free.slots.length === 1
            ? tr('collection.freeOneSlotChip')
            : tr('collection.freeSlotsChip', { count: free.slots.length })
        }));
      }
    }
    weekSummaryStrip.replaceChildren(...chips);
    weekSummaryStrip.hidden = false;
  }

  function renderSkippedSessionsBar(cutoff) {
    if (mode !== 'classes' || collecting || !weeks[activeIndex]) {
      skippedSessionsBar.hidden = true;
      skippedSessionsBar.replaceChildren();
      return;
    }
    const weekClasses = weeks[activeIndex].classes || [];
    const skippedKeys = new Set();
    let skippedCount = 0;
    for (const cls of weekClasses) {
      if (!cls?.exactDate || !isSessionSkipped(cls, SETTINGS)) continue;
      if (!eligibleDate(classDateIso(cls), cutoff) || isBlacklisted(cls, SETTINGS)) continue;
      if (SETTINGS.ignoreAbsent && cls.absent) continue;
      const key = sessionSkipKey(cls);
      if (key) {
        skippedKeys.add(key);
        skippedCount++;
      }
    }
    if (!skippedCount) {
      skippedSessionsBar.hidden = true;
      skippedSessionsBar.replaceChildren();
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
      const wasSynced = shell.dataset.phase === 'synced';
      SETTINGS.skippedSessions = (SETTINGS.skippedSessions || []).filter(k => !skippedKeys.has(k));
      await saveSettings(SETTINGS);
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(wasSynced);
    });
    skippedSessionsBar.replaceChildren(
      h('span', { class: 'skipped-sessions-copy' }, [uiIcon('hide'), h('span', { text: labelText })]),
      restoreBtn
    );
    skippedSessionsBar.hidden = false;
  }
  let collecting = true;
  let syncing = false;
  let previewing = false;
  let activeJobId = null;
  let activePendingMap = new Map();
  let surveyTabId = null;
  let currentStep = 0;
  let hasCollectError = false;
  let abortController = null;
  let collectRunId = 0;
  let activeCollectPromise = null;

  // Recover cleanly if a previous syncJob lease expired because the MV3 worker died mid-sync
  if (stored?.syncJob?.state === 'running' && stored.syncJob.leaseUntil && Date.now() > stored.syncJob.leaseUntil) {
    ext.storage.local.set({ syncJob: { ...stored.syncJob, state: 'error', error: 'Worker restarted', leaseUntil: 0 } }).catch?.(() => {});
  }

  function weekPayload(week, cutoff) {
    return {
      range: week.range,
      events: buildGoogleEvents(week.classes.filter(cls => !isExcluded(cls, cutoff, SETTINGS)), SETTINGS)
    };
  }
  function examPayload(tab, cutoff) {
    const eligible = tab.exams.filter(ex => eligibleDate(ex.start.slice(0, 10), cutoff) && !isBlacklisted(ex, SETTINGS));
    return {
      termId: tab.termId,
      examKind: tab.kind,
      events: buildGoogleExamEvents(eligible, SETTINGS)
    };
  }
  function isWeekSynced(index, cutoff) {
    return syncedClassPayloads.get(index) === JSON.stringify(weekPayload(weeks[index], cutoff));
  }
  function isExamTabSynced(index, cutoff) {
    return syncedExamPayloads.get(index) === JSON.stringify(examPayload(examTabs[index], cutoff));
  }
  function allEligibleClasses() {
    return previews.flatMap(p => p.eligibleClasses());
  }
  function allEligibleExams() {
    return examPreviews.flatMap(p => p.eligibleExams());
  }
  function persistSession() {
    writeSessionSnapshot({ weeks, examTabs, syncedClassPayloads, syncedExamPayloads });
  }

  const exportModal = wireExportDialog({
    dialog: exportDialog,
    trigger: downloadAllBtn,
    primaryBtn: exportICSBtn,
    shouldRestoreFocus: () => !railTools.hidden
  });

  function refreshCurrentPreviews(wasSynced) {
    const cutoff = dateCutoff(SETTINGS);
    recomputeCrossOverlaps();
    if (mode === 'exams') {
      examPreviews.forEach(p => p.refresh(cutoff));
      const stillSynced = examTabs.length > 0 && examTabs.every((_, i) => isExamTabSynced(i, cutoff));
      if (wasSynced && !stillSynced) setStatus('success', tr('exam.statusReady'));
    } else {
      previews.forEach(p => p.refresh(cutoff));
      const stillSynced = weeks.length > 0 && weeks.every((_, i) => isWeekSynced(i, cutoff));
      if (wasSynced && !stillSynced) setStatus('success', tr('collection.readyStatus'));
    }
    render();
  }

  async function handleSkipSession(cls) {
    const wasSynced = shell.dataset.phase === 'synced';
    toggleSkippedSession(SETTINGS, cls);
    await saveSettings(SETTINGS);
    previewDiffMap = Object.create(null);
    refreshCurrentPreviews(wasSynced);
  }

  function makeWeekPreview(week, index) {
    return collectionWeekPreview(week, index, {
      getViewMode: () => viewMode,
      onSkipSession: handleSkipSession
    });
  }

  function setViewMode(nextMode) {
    if (viewMode === nextMode) return;
    viewMode = nextMode;
    previews.forEach(p => p.renderView());
    render();
  }
  viewAgendaBtn.addEventListener('click', () => setViewMode('agenda'));
  viewGridBtn.addEventListener('click', () => setViewMode('grid'));

  colorPopover = createColorPopover({
    popover: $('colorPopover'),
    grid: $('colorPopoverGrid'),
    titleEl: $('colorPopoverTitle'),
    closeBtn: $('colorPopoverClose'),
    onSaved: () => {
      const wasSynced = shell.dataset.phase === 'synced';
      previewDiffMap = Object.create(null);
      refreshCurrentPreviews(wasSynced);
    }
  });

  function showSurvey(tabId) {
    surveyTabId = tabId;
    returnToSurveyBtn.hidden = tabId === null;
    if (tabId !== null) setStatus('loading', tr('collection.surveyBanner'));
    render();
  }

  returnToSurveyBtn.addEventListener('click', () => {
    if (surveyTabId !== null) ext.tabs.update(surveyTabId, { active: true }).catch(() => {});
  });

  cancelCollectBtn.addEventListener('click', () => {
    abortController?.abort();
  });

  cancelSyncBtn.addEventListener('click', () => {
    if (activeJobId) ext.runtime.sendMessage({ type: 'sync:cancel', jobId: activeJobId }).catch(() => {});
  });

  function renderRailIndex(cutoff) {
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
          'aria-controls': agendaEl.id
        }, [
          h('span', { class: 'review-week-item-copy' }, [
            h('strong', { text: preview.label() }),
            h('small', { text: preview.termName || examCount(count) })
          ]),
          badgeEl
        ]);
        if (isActive) btn.setAttribute('aria-current', 'true');
        btn.addEventListener('click', () => { if (activeIndex !== idx) { activeIndex = idx; render(true); } });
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
        'aria-controls': agendaEl.id
      }, [
        h('span', { class: 'review-week-item-copy' }, [
          h('strong', { text: preview.shortDates() }),
          h('small', { text: tr('collection.weekShort', { week: idx + 1 }) + ' · ' + preview.countLabel() })
        ]),
        badgeEl
      ]);
      if (isActive) btn.setAttribute('aria-current', 'true');
      btn.addEventListener('click', () => { if (activeIndex !== idx) { activeIndex = idx; render(true); } });
      return h('div', { role: 'listitem' }, [btn]);
    });
    weeksList.replaceChildren(...items);
    const activeItem = weeksList.querySelector('.review-week-item.is-active');
    if (activeItem && typeof activeItem.scrollIntoView === 'function') {
      activeItem.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  function render(animateSwitch = false) {
    const cutoff = dateCutoff(SETTINGS);
    const activeList = mode === 'exams' ? examPreviews : previews;
    const currentItem = activeList[activeIndex];

    modeClassesBtn.setAttribute('aria-pressed', String(mode === 'classes'));
    modeExamsBtn.setAttribute('aria-pressed', String(mode === 'exams'));
    modeClassesBtn.disabled = syncing || previewing;
    modeExamsBtn.disabled = syncing || previewing;

    progressStage.hidden = !collecting && !hasCollectError && activeList.length > 0;
    skeletonList.hidden = !collecting || hasCollectError;
    if (!collecting || hasCollectError) collectProgressWrap.hidden = true;
    agendaEl.hidden = activeList.length === 0;
    viewSwitch.hidden = mode !== 'classes' || collecting || previews.length === 0;
    viewAgendaBtn.setAttribute('aria-pressed', String(viewMode === 'agenda'));
    viewGridBtn.setAttribute('aria-pressed', String(viewMode === 'grid'));
    renderWeekSummary(currentItem);
    renderSkippedSessionsBar(cutoff);
    examClassClashBanner.hidden = collecting || !activeList.length || !lastCrossOverlaps.length;
    weekInfoEl.hidden = !currentItem;
    cutoffEl.hidden = !cutoff || !activeList.length;
    cutoffEl.textContent = tr('common.fromDate', { date: cutoff });
    renderLastSynced();

    stepEls.forEach((el, idx) => {
      el.classList.toggle('is-done', !hasCollectError && idx < currentStep);
      el.classList.toggle('is-current', !hasCollectError && idx === currentStep);
      el.classList.toggle('is-error', hasCollectError && idx === currentStep);
    });

    if (mode === 'exams') {
      titleEl.textContent = currentItem
        ? [currentItem.label(), currentItem.termName].filter(Boolean).join(' · ')
        : hasCollectError ? tr('collection.incompleteTitle')
        : surveyTabId !== null ? tr('collection.surveyTitle')
        : tr('exam.title');
    } else {
      titleEl.textContent = currentItem?.dates() || (
        hasCollectError ? tr('collection.incompleteTitle') :
        surveyTabId !== null ? tr('collection.surveyTitle') :
        tr('collection.upcomingWeeks')
      );
    }

    const hideArrows = activeList.length <= 1;
    prevBtn.hidden = nextBtn.hidden = navControls.hidden = hideArrows;
    prevBtn.disabled = activeIndex === 0;
    nextBtn.disabled = activeIndex >= activeList.length - 1;

    if (currentItem) {
      if (mode === 'exams') {
        const synced = isExamTabSynced(activeIndex, cutoff);
        weekInfoEl.textContent = [examCount(currentItem.eligibleCount()), synced ? tr('collection.syncedBadge') : ''].filter(Boolean).join(' · ');
      } else {
        const pos = tr('collection.weekPos', { week: activeIndex + 1, total: previews.length });
        weekInfoEl.textContent = [pos, currentItem.countLabel(), isWeekSynced(activeIndex, cutoff) ? tr('collection.syncedBadge') : '']
          .filter(Boolean).join(' · ');
      }
      activeList.forEach((entry, index) => { entry.body.hidden = index !== activeIndex; });
      if (animateSwitch) markUIFeedback(currentItem.body);
    }

    const hasData = activeList.length > 0;
    const allDone = mode === 'exams'
      ? (examTabs.length > 0 && examTabs.every((_, idx) => isExamTabSynced(idx, cutoff)))
      : (weeks.length > 0 && weeks.every((_, idx) => isWeekSynced(idx, cutoff)));

    syncBtnLabel.textContent = mode === 'exams' ? tr('exam.syncBtn') : tr('collection.syncAllBtn');
    syncHint.textContent = mode === 'exams' ? tr('exam.hintReview') : tr('collection.syncHint');
    syncBtn.hidden = !hasData || allDone;
    syncBtn.disabled = collecting || syncing || previewing || allDone;
    previewDiffBtn.hidden = syncBtn.hidden || !SETTINGS.clientId;
    previewDiffBtn.disabled = collecting || syncing || previewing || allDone;
    syncHint.hidden = syncBtn.hidden;
    syncBlock.hidden = syncBtn.hidden;

    const activeEligible = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    const exportableCount = activeEligible.length;
    const hasUncolored = activeEligible.some(item => item.code && !colorForClass(item, SETTINGS).assigned);
    railTools.hidden = !hasData || collecting;
    downloadAllBtn.hidden = false;
    downloadAllLabel.textContent = tr(mode === 'exams' ? 'collection.downloadExamsBtn' : 'collection.downloadAllBtn');
    exportDialogHint.textContent = tr(mode === 'exams' ? 'dialog.hintExams' : 'dialog.hintAllWeeks');
    downloadAllBtn.disabled = exportableCount === 0;
    exportPNGBtn.hidden = mode === 'exams';
    exportPNGBtn.disabled = mode === 'exams' || !weeks[activeIndex];
    recollectBtn.disabled = collecting || syncing || previewing;
    autoColorBtn.hidden = !hasData || collecting || !hasUncolored;
    autoColorBtn.disabled = collecting || syncing || previewing;

    cancelCollectBtn.hidden = !collecting;
    cancelSyncBtn.hidden = !syncing;
    statusActions.hidden = returnToSurveyBtn.hidden && cancelCollectBtn.hidden && cancelSyncBtn.hidden && retryBtn.hidden;
    shell.dataset.phase = hasCollectError ? 'error' : surveyTabId !== null ? 'survey' : collecting ? 'collecting' : allDone ? 'synced' : 'ready';
    renderRailIndex(cutoff);
  }

  function changeIndex(offset) {
    const activeList = mode === 'exams' ? examPreviews : previews;
    const target = activeIndex + offset;
    if (target < 0 || target >= activeList.length) return;
    activeIndex = target;
    render(true);
  }
  prevBtn.addEventListener('click', () => changeIndex(-1));
  nextBtn.addEventListener('click', () => changeIndex(1));

  if (ext.storage?.onChanged?.addListener) {
    ext.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      if (ch.syncJob?.newValue && activeJobId && ch.syncJob.newValue.jobId === activeJobId) {
        const job = ch.syncJob.newValue;
        const targetMap = job.kind === 'exams' ? syncedExamPayloads : syncedClassPayloads;
        for (const idx of (job.completedIndices || [])) {
          const entry = activePendingMap.get(idx);
          if (entry) targetMap.set(idx, JSON.stringify(entry.payload));
        }
        if (job.state === 'running') {
          if (job.msg) setStatus('loading', job.msg);
          render();
        } else if (job.state === 'done') {
          activeJobId = null;
          syncing = false;
          previewDiffMap = Object.create(null);
          refreshCurrentPreviews(false);
          persistSession();
          const detail = typeof job.summary === 'string' ? job.summary.replace(/^[^✓]*✓\s*/, '') : '';
          const baseMsg = tr(job.kind === 'exams' ? 'exam.synced' : 'collection.allSynced');
          setStatus('success', detail ? baseMsg + ' ' + detail : baseMsg);
          render();
        } else if (job.state === 'cancelled') {
          activeJobId = null;
          syncing = false;
          persistSession();
          setStatus('idle', tr('sync.cancelled'));
          render();
        } else if (job.state === 'error') {
          activeJobId = null;
          syncing = false;
          persistSession();
          setStatus('error', tr('common.errorPrefix', { msg: job.error || job.msg || '' }));
          render();
        }
      }
      if (ch.purgeEpoch && !syncing) {
        syncedClassPayloads.clear();
        syncedExamPayloads.clear();
        previewDiffMap = Object.create(null);
        refreshCurrentPreviews(false);
      }
      if (ch.syncHistory) {
        const nextHist = ch.syncHistory.newValue;
        lastSyncTs = Array.isArray(nextHist) && typeof nextHist[0]?.ts === 'number' ? nextHist[0].ts : 0;
        renderLastSynced();
      }
      if (ch.settings && !syncing) {
        const wasSynced = shell.dataset.phase === 'synced';
        previewDiffMap = Object.create(null);
        loadSettings().then(() => {
          applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
          renderLastSynced();
          if (!weeks.length && !examTabs.length) { render(); return; }
          refreshCurrentPreviews(wasSynced);
        });
      }
    });
  }

  function requestVaultUnlock(signal) {
    if (!vaultUnlockDialog || signal?.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      let settled = false;
      let unlocking = false;

      const setError = msg => {
        vaultUnlockError.textContent = msg || '';
        vaultUnlockError.hidden = !msg;
      };

      const finish = unlocked => {
        if (settled) return;
        settled = true;
        vaultUnlockPin.value = '';
        vaultUnlockSubmit.disabled = false;
        vaultUnlockManual.disabled = false;
        setError('');
        vaultUnlockForm.removeEventListener('submit', onSubmit);
        vaultUnlockManual.removeEventListener('click', onManual);
        vaultUnlockDialog.removeEventListener('close', onClose);
        vaultUnlockDialog.removeEventListener('click', onBackdropClick);
        signal?.removeEventListener('abort', onAbort);
        if (vaultUnlockDialog.open) vaultUnlockDialog.close();
        resolve(unlocked);
      };

      const onSubmit = async event => {
        event.preventDefault();
        if (settled || unlocking) return;
        const pin = vaultUnlockPin.value;
        vaultUnlockPin.value = '';
        if (!pin) {
          setError(tr('collection.vaultUnlockWrongPin'));
          vaultUnlockPin.focus();
          return;
        }
        unlocking = true;
        vaultUnlockSubmit.disabled = true;
        vaultUnlockManual.disabled = true;
        setError('');
        try {
          await unlockPortalVault(pin);
          finish(true);
        } catch (err) {
          if (settled) return;
          unlocking = false;
          vaultUnlockSubmit.disabled = false;
          vaultUnlockManual.disabled = false;
          const msg = err?.code === 'WRONG_PIN'
            ? tr('collection.vaultUnlockWrongPin')
            : (err?.message || tr('collection.vaultUnlockWrongPin'));
          setError(msg);
          vaultUnlockPin.focus();
        }
      };

      const onManual = () => finish(false);
      const onClose = () => finish(false);
      const onAbort = () => finish(false);
      const onBackdropClick = event => {
        if (event.target !== vaultUnlockDialog) return;
        const rect = vaultUnlockDialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) {
          finish(false);
        }
      };

      vaultUnlockPin.value = '';
      vaultUnlockSubmit.disabled = false;
      vaultUnlockManual.disabled = false;
      setError('');
      vaultUnlockForm.addEventListener('submit', onSubmit);
      vaultUnlockManual.addEventListener('click', onManual);
      vaultUnlockDialog.addEventListener('close', onClose);
      vaultUnlockDialog.addEventListener('click', onBackdropClick);
      signal?.addEventListener('abort', onAbort, { once: true });

      if (!vaultUnlockDialog.open) vaultUnlockDialog.showModal();
      vaultUnlockPin.focus();
    });
  }

  async function collect() {
    const runId = ++collectRunId;
    const runMode = mode;
    const prevPromise = activeCollectPromise;
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    const { signal } = controller;
    const createdTabIds = new Set();

    const isCurrent = () => runId === collectRunId;
    const guardedStatus = (type, msg) => { if (isCurrent()) setStatus(type, msg); };
    const guardedSurvey = tabId => { if (isCurrent()) showSurvey(tabId); };
    const guardedVaultUnlock = sig => isCurrent() ? requestVaultUnlock(sig) : Promise.resolve(false);

    collecting = true;
    hasCollectError = false;
    surveyTabId = null;
    returnToSurveyBtn.hidden = true;
    currentStep = 0;
    activeIndex = 0;
    previewDiffMap = Object.create(null);
    setCollectProgress(0, 0);
    agendaEl.replaceChildren();
    retryBtn.hidden = true;
    if (runMode === 'exams') {
      examTabs = [];
      examPreviews = [];
      syncedExamPayloads.clear();
    } else {
      weeks = [];
      previews = [];
      syncedClassPayloads.clear();
    }
    render();

    const runPromise = (async () => {
      if (prevPromise) {
        await prevPromise.catch(() => {});
      }
      if (!isCurrent()) return;

      try {
        if (signal.aborted) {
          const err = new Error(tr('collection.cancelled'));
          err.name = 'AbortError';
          throw err;
        }
        if (runMode === 'exams') {
          const collectedTabs = await collectAllExamTabs({
            onProgress: (index, total) => {
              if (!isCurrent()) return;
              currentStep = 1;
              setCollectProgress(index, total);
              setStatus('loading', tr('collection.readingExams', { index, total }));
              render();
            },
            onStatus: guardedStatus,
            showSurvey: guardedSurvey,
            signal,
            createdTabIds,
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          examTabs = collectedTabs;
          currentStep = 2;
          await saveCachedSchedule({ exams: examTabs.flatMap(t => t.exams), replaceAllExams: true });
          if (!isCurrent()) return;
          cachedSchedule = await loadCachedSchedule();
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          examPreviews = examTabs.map(examTabPreview);
          const counts = examPreviews.map(p => p.refresh(dateCutoff(SETTINGS)));
          activeIndex = Math.max(0, counts.findIndex(c => c > 0));
          agendaEl.replaceChildren(...examPreviews.map(p => p.body));
          persistSession();
          setStatus('success', examPreviews.length ? tr('exam.statusReady') : tr('exam.noneFound'));
        } else {
          const count = SETTINGS.weeksToCollect;
          const collectedWeeks = await collectWeeks({
            count,
            onProgress: index => {
              if (!isCurrent()) return;
              currentStep = 1;
              setCollectProgress(index, count);
              setStatus('loading', tr('collection.readingWeek', { index, total: count }));
              render();
            },
            onStatus: guardedStatus,
            showSurvey: guardedSurvey,
            signal,
            createdTabIds,
            requestVaultUnlock: guardedVaultUnlock
          });
          if (!isCurrent()) return;
          weeks = collectedWeeks;
          currentStep = 2;
          const prevClasses = Array.isArray(cachedSchedule?.classes) ? cachedSchedule.classes : [];
          const nextClasses = weeks.flatMap(w => w.classes);
          const scheduleDiff = diffCachedSchedules(prevClasses, nextClasses);
          await saveCachedSchedule({
            classes: nextClasses,
            replaceRanges: weeks.map(w => w.range)
          });
          if (!isCurrent()) return;
          cachedSchedule = await loadCachedSchedule();
          if (!isCurrent()) return;
          recomputeCrossOverlaps();
          previews = weeks.map(makeWeekPreview);
          const counts = previews.map(p => p.refresh(dateCutoff(SETTINGS)));
          activeIndex = Math.max(0, counts.findIndex(c => c > 0));
          agendaEl.replaceChildren(...previews.map(p => p.body));
          persistSession();
          const diffDetails = formatScheduleDiffDetails(scheduleDiff);
          setStatus('success', diffDetails
            ? tr('collection.scheduleChanges', { details: diffDetails })
            : tr('collection.readyStatus'));
        }
      } catch (error) {
        if (!isCurrent()) return;
        hasCollectError = true;
        retryBtn.hidden = false;
        setStatus('error', error.message);
      } finally {
        for (const tabId of createdTabIds) {
          if (tabId !== reviewTab?.id) {
            await ext.tabs.remove(tabId).catch(() => {});
          }
        }
        if (activeCollectPromise === runPromise) activeCollectPromise = null;
        if (isCurrent()) {
          showSurvey(null);
          collecting = false;
          render();
          if (reviewTab) await ext.tabs.update(reviewTab.id, { active: true }).catch(() => {});
          const hasData = runMode === 'exams' ? examPreviews.length > 0 : weeks.length > 0;
          (hasData ? syncBtn : retryBtn).focus();
        }
      }
    })();

    activeCollectPromise = runPromise;
    return runPromise;
  }

  retryBtn.addEventListener('click', () => { collect(); });
  recollectBtn.addEventListener('click', () => { collect(); });

  autoColorBtn.addEventListener('click', async () => {
    const items = (mode === 'exams' ? allEligibleExams() : allEligibleClasses())
      .filter(item => item.code && !colorForClass(item, SETTINGS).assigned);
    if (!items.length) return;
    const count = autoAssignSubjectColors(SETTINGS, items);
    if (!count) return;
    previewDiffMap = Object.create(null);
    refreshCurrentPreviews(false);
    setStatus('success', tr('collection.autoColorDone', { count }));
    await saveSettings(SETTINGS);
  });

  async function switchMode(nextMode) {
    if (mode === nextMode || syncing || previewing) return;
    const wasCollecting = collecting;
    const hadError = hasCollectError;
    mode = nextMode;
    previewDiffMap = Object.create(null);
    const targetPreviews = nextMode === 'exams' ? examPreviews : previews;
    if (targetPreviews.length) {
      if (wasCollecting || activeCollectPromise) {
        const switchId = ++collectRunId;
        abortController?.abort();
        const prev = activeCollectPromise;
        if (prev) await prev.catch(() => {});
        if (switchId !== collectRunId || mode !== nextMode) return;
      }
      collecting = false;
      hasCollectError = false;
      retryBtn.hidden = true;
      surveyTabId = null;
      returnToSurveyBtn.hidden = true;
      activeIndex = 0;
      agendaEl.replaceChildren(...targetPreviews.map(p => p.body));
      refreshCurrentPreviews(false);
      if (wasCollecting || hadError) {
        setStatus('success', tr(nextMode === 'exams' ? 'exam.statusReady' : 'collection.readyStatus'));
      }
    } else {
      collect();
    }
  }

  modeClassesBtn.addEventListener('click', () => { switchMode('classes'); });
  modeExamsBtn.addEventListener('click', () => { switchMode('exams'); });

  downloadAllBtn.addEventListener('click', () => {
    const items = mode === 'exams' ? allEligibleExams() : allEligibleClasses();
    if (downloadAllBtn.disabled || !items.length) return;
    exportModal.open();
  });
  exportICSBtn.addEventListener('click', () => {
    const isExam = mode === 'exams';
    const all = isExam ? allEligibleExams() : allEligibleClasses();
    if (!all.length) return;
    exportDialog.close();
    downloadFile(
      isExam ? 'tdtu-lichthi.ics' : 'tdtu-lichhoc.ics',
      generateICS(all, SETTINGS, isExam ? 'exam' : 'class'),
      'text/calendar;charset=utf-8'
    );
    setStatus('success', tr('popup.exportedIcs'));
  });
  exportCSVBtn.addEventListener('click', () => {
    const isExam = mode === 'exams';
    const all = isExam ? allEligibleExams() : allEligibleClasses();
    if (!all.length) return;
    exportDialog.close();
    downloadFile(
      isExam ? 'tdtu-lichthi.csv' : 'tdtu-lichhoc.csv',
      '\uFEFF' + generateCSV(all, SETTINGS, isExam ? 'exam' : 'class'),
      'text/csv;charset=utf-8'
    );
    setStatus('success', tr('popup.exportedCsv'));
  });
  exportPNGBtn.addEventListener('click', async () => {
    if (mode !== 'classes') return;
    const currentWeek = weeks[activeIndex];
    const currentPreview = previews[activeIndex];
    if (!currentWeek || !currentPreview) return;
    exportDialog.close();
    try {
      const range = currentWeek.range;
      const dayNames = scheduleDayNames();
      const dayLabels = [dayNames[1], dayNames[2], dayNames[3], dayNames[4], dayNames[5], dayNames[6], dayNames[0]];
      const blob = await renderTimetablePngBlob({
        classes: currentPreview.eligibleClasses(),
        range,
        title: currentPreview.dates(),
        subtitle: currentPreview.countLabel(),
        dayLabels,
        settings: SETTINGS
      });
      downloadBlob('tdtu-week-' + range.from + '.png', blob);
      setStatus('success', tr('collection.exportedPng'));
    } catch (error) {
      setStatus('error', tr('common.errorPrefix', { msg: error.message }));
    }
  });

  function buildPendingRequest(cutoff) {
    if (mode === 'exams') {
      const pending = examTabs
        .map((tab, index) => ({ index, payload: examPayload(tab, cutoff) }))
        .filter(({ index, payload }) => syncedExamPayloads.get(index) !== JSON.stringify(payload));
      return {
        pending,
        messageBase: { kind: 'exams', tabs: pending.map(({ index, payload }) => ({ index, ...payload })) }
      };
    }
    const pending = weeks
      .map((week, index) => ({ index, payload: weekPayload(week, cutoff) }))
      .filter(({ index, payload }) => syncedClassPayloads.get(index) !== JSON.stringify(payload));
    return {
      pending,
      messageBase: { kind: 'classes', weeks: pending.map(({ index, payload }) => ({ index, ...payload })) }
    };
  }

  previewDiffBtn.addEventListener('click', async () => {
    if (previewing || syncing) return;
    previewing = true;
    render();
    try {
      await loadSettings();
      const cutoff = dateCutoff(SETTINGS);
      if (!SETTINGS.clientId) { await ext.runtime.openOptionsPage(); return; }
      const { pending, messageBase } = buildPendingRequest(cutoff);
      if (!pending.length) {
        setStatus('success', tr(mode === 'exams' ? 'exam.synced' : 'collection.allSynced'));
        return;
      }
      setStatus('loading', tr('collection.previewing'));
      const res = await ext.runtime.sendMessage({ type: 'sync:preview', ...messageBase });
      if (res?.error) throw new Error(res.error);
      const c = res?.counts || { created: 0, updated: 0, unchanged: 0, deleted: 0 };
      previewDiffMap = res?.itemDiffs && typeof res.itemDiffs === 'object' ? res.itemDiffs : Object.create(null);
      refreshCurrentPreviews(false);
      const totalChanges = c.created + c.updated + c.deleted;
      if (!totalChanges) {
        setStatus('success', tr('collection.previewUpToDate', c));
      } else {
        const summary = tr('collection.previewSummary', c);
        const details = formatBreakdownDetails(res?.breakdown);
        setStatus('success', details ? tr('collection.previewBreakdown', { summary, details }) : summary);
      }
    } catch (error) {
      setStatus('error', tr('common.errorPrefix', { msg: error.message }));
    } finally {
      previewing = false;
      render();
    }
  });

  syncBtn.addEventListener('click', async () => {
    syncing = true;
    render();
    try {
      await loadSettings();
      const cutoff = dateCutoff(SETTINGS);
      if (mode === 'exams') examPreviews.forEach(p => p.refresh(cutoff));
      else previews.forEach(p => p.refresh(cutoff));
      render();
      if (!SETTINGS.clientId) { await ext.runtime.openOptionsPage(); syncing = false; render(); return; }

      const { pending, messageBase } = buildPendingRequest(cutoff);
      if (!pending.length) {
        setStatus('success', tr(mode === 'exams' ? 'exam.synced' : 'collection.allSynced'));
        syncing = false;
        render();
        return;
      }

      setStatus('loading', tr('sync.syncing'));
      const jobId = 'job-' + Date.now();
      activeJobId = jobId;
      activePendingMap = new Map(pending.map(entry => [entry.index, entry]));
      const result = await ext.runtime.sendMessage({
        type: 'sync:start',
        jobId,
        ...messageBase
      });

      if (result && result.started === true) return; // storage.onChanged('syncJob') finalizes UI
      if (result && result.started === false) {
        throw new Error(tr(result.reason === 'busy' ? 'sync.alreadyRunning' : 'sync.cannotStart'));
      }
      activeJobId = null;
      syncing = false;
      render();
    } catch (error) {
      activeJobId = null;
      syncing = false;
      setStatus('error', tr('common.errorPrefix', { msg: error.message }));
      render();
    }
  });

  // Restore session snapshot if available (avoids re-scraping TDTU on accidental reload).
  const snap = await readSessionSnapshot();
  if (snap && (mode === 'exams' ? snap.examTabs?.length : snap.weeks?.length)) {
    weeks = Array.isArray(snap.weeks) ? snap.weeks : [];
    examTabs = Array.isArray(snap.examTabs) ? snap.examTabs : [];
    for (const [k, v] of (snap.syncedClassPayloads || [])) syncedClassPayloads.set(k, v);
    for (const [k, v] of (snap.syncedExamPayloads || [])) syncedExamPayloads.set(k, v);
    const cutoff = dateCutoff(SETTINGS);
    recomputeCrossOverlaps();
    previews = weeks.map(makeWeekPreview);
    previews.forEach(p => p.refresh(cutoff));
    examPreviews = examTabs.map(examTabPreview);
    examPreviews.forEach(p => p.refresh(cutoff));
    const activeList = mode === 'exams' ? examPreviews : previews;
    const firstNonEmpty = activeList.findIndex(p => p.eligibleCount() > 0);
    activeIndex = Math.max(0, firstNonEmpty);
    agendaEl.replaceChildren(...activeList.map(p => p.body));
    collecting = false;
    currentStep = 2;
    setStatus('success', tr('collection.restoredSession', { age: formatAge(snap.ts) }));
    render();
    return;
  }

  await collect();
}

Object.assign(globalThis, { vietnamDate, offsetCalendarDate, SETTINGS });
startWorkspace();
