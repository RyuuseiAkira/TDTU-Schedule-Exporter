// collection.js — dedicated full-tab Automatic Timetable & Exam Collection workspace (v3).
import { PERIOD_TIMES } from './lib/config.mjs';
import {
  applyRawSettings, classBaseDate, classDateIso, colorForClass, dateCutoff, eligibleDate, ext,
  findOverlaps, h, isBlacklisted, isExcluded, loadSettings, markUIFeedback,
  offsetCalendarDate, SETTINGS, vietnamDate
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
import {
  computeWeekSummary, findExamClassOverlaps, loadCachedSchedule, saveCachedSchedule
} from './lib/analytics.mjs';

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
  return SETTINGS.language === 'vi' ? mins + ' phút trước' : mins + 'm ago';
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

function renderAgendaClassCard(cls, conflict) {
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
  if (cls.room) meta.appendChild(h('span', { class: 'badge room' }, [uiIcon('pin'), document.createTextNode(cls.room)]));
  if (cls.group) meta.appendChild(h('span', { class: 'badge group', text: cls.group }));
  if (cls.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(cls.note)]));

  const mainCol = h('div', { class: 'agenda-main-col' }, meta.childNodes.length ? [nameRow, meta] : [nameRow]);
  card.append(timeCol, mainCol);

  const statusBadges = [];
  if (conflict) {
    statusBadges.push(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('popup.conflictBadge'))]));
  }
  if (examClash) {
    statusBadges.push(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }
  statusBadges.push(...buildDiffBadges(diff, cls.room));
  if (statusBadges.length) {
    card.append(h('div', { class: 'agenda-status-col' }, statusBadges));
  }
  return card;
}

function collectionWeekPreview({ range, classes }, index) {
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

  function renderDay(key, focus = false) {
    selectedDay = key;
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
        h('div', { class: 'agenda-list' }, classesOnDay.map(cls => renderAgendaClassCard(cls, clashing.has(cls))))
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
    dates: () => dateLabels().dates,
    shortDates: () => dateLabels().shortDates,
    refresh(cutoff) {
      eligible = classes.filter(cls => !isExcluded(cls, cutoff, SETTINGS))
        .sort((a, b) => classDateIso(a).localeCompare(classDateIso(b)) || a.periodStart - b.periodStart);
      overlapsCount = findOverlaps(eligible).length;
      renderDay(selectedDay);
      return eligible.length;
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
      const fmt = getDateFormatters().examDate;
      const list = h('div', { class: 'agenda-list' }, eligible.map(exam => {
        const clash = examClassClashByExam.get(exam) || null;
        const itemKey = toCalendarItem(exam, 'exam', SETTINGS).key;
        const diff = previewDiffMap[itemKey] || null;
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
        if (exam.room) meta.appendChild(h('span', { class: 'badge room' }, [uiIcon('pin'), document.createTextNode(exam.room)]));
        if (exam.group) meta.appendChild(h('span', { class: 'badge group', text: exam.group }));
        card.append(timeCol, h('div', { class: 'agenda-main-col' }, meta.childNodes.length ? [nameRow, meta] : [nameRow]));
        const statusBadges = [];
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
  const stored = await ext.storage.local.get(['settings', 'syncJob']);
  applyRawSettings(stored?.settings);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);

  $('settingsBtn').addEventListener('click', () => ext.runtime.openOptionsPage());

  const shell = $('workspace');
  const titleEl = $('review-title');
  const weekInfoEl = $('weekInfo');
  const cutoffEl = $('cutoffLabel');
  const agendaEl = $('review-agenda');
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
  const weeksNav = $('weeksNav');
  const weeksNavTitle = $('weeksNavTitle');
  const weeksTotal = $('weeksTotal');
  const weeksList = $('weeksList');
  const exportDialog = $('exportDialog');
  const exportDialogHint = $('exportDialogHint');
  const exportICSBtn = $('exportICS');
  const exportCSVBtn = $('exportCSV');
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
  let weeks = [];
  let previews = [];
  let examTabs = [];
  let examPreviews = [];
  let activeIndex = 0;
  let collectProgress = { current: 0, total: 0 };
  const syncedClassPayloads = new Map();
  const syncedExamPayloads = new Map();

  function setCollectProgress(current, total) {
    collectProgress = { current, total };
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
    const classList = weeks.length ? weeks.flatMap(w => w.classes) : (cachedSchedule.classes || []);
    const examList = examTabs.length ? examTabs.flatMap(t => t.exams) : (cachedSchedule.exams || []);
    const overlaps = findExamClassOverlaps(examList, classList);
    examClassClashByClass = new Map();
    examClassClashByExam = new Map();
    for (const ov of overlaps) {
      if (!examClassClashByClass.has(ov.cls)) examClassClashByClass.set(ov.cls, ov);
      if (!examClassClashByExam.has(ov.exam)) examClassClashByExam.set(ov.exam, ov);
    }
    if (!overlaps.length) {
      examClassClashBanner.hidden = true;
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
    examClassClashBanner.hidden = false;
  }

  function renderWeekSummary(currentItem) {
    if (mode !== 'classes' || !currentItem || collecting) {
      weekSummaryStrip.hidden = true;
      return;
    }
    const summary = computeWeekSummary(currentItem.eligibleClasses());
    if (!summary.sessionCount) {
      weekSummaryStrip.hidden = true;
      return;
    }
    const chips = [
      h('span', { class: 'week-summary-chip', text: tr('collection.summaryHours', { hours: summary.totalHours, periods: summary.totalPeriods }) }),
      h('span', { class: 'week-summary-chip', text: tr('collection.summaryDays', { days: summary.activeDays }) })
    ];
    if (summary.busiestDay) {
      const dayName = scheduleDayNames()[summary.busiestDay.dayOfWeek] || summary.busiestDay.dateIso;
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
    weekSummaryStrip.replaceChildren(...chips);
    weekSummaryStrip.hidden = false;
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

  colorPopover = createColorPopover({
    popover: $('colorPopover'),
    grid: $('colorPopoverGrid'),
    titleEl: $('colorPopoverTitle'),
    closeBtn: $('colorPopoverClose'),
    onSaved: () => {
      const wasSynced = shell.dataset.phase === 'synced';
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
    renderWeekSummary(currentItem);
    if (collecting || !activeList.length) examClassClashBanner.hidden = true;
    weekInfoEl.hidden = !currentItem;
    cutoffEl.hidden = !cutoff || !activeList.length;
    cutoffEl.textContent = tr('common.fromDate', { date: cutoff });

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

    const exportableCount = mode === 'exams' ? allEligibleExams().length : allEligibleClasses().length;
    railTools.hidden = !hasData || collecting;
    downloadAllBtn.hidden = false;
    downloadAllLabel.textContent = tr(mode === 'exams' ? 'collection.downloadExamsBtn' : 'collection.downloadAllBtn');
    exportDialogHint.textContent = tr(mode === 'exams' ? 'dialog.hintExams' : 'dialog.hintAllWeeks');
    downloadAllBtn.disabled = exportableCount === 0;
    recollectBtn.disabled = collecting || syncing || previewing;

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
      if (ch.settings && !syncing) {
        const wasSynced = shell.dataset.phase === 'synced';
        loadSettings().then(() => {
          applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
          if (!weeks.length && !examTabs.length) { render(); return; }
          refreshCurrentPreviews(wasSynced);
        });
      }
    });
  }

  async function collect() {
    abortController?.abort();
    abortController = new AbortController();
    const { signal } = abortController;
    const createdTabIds = new Set();

    collecting = true;
    hasCollectError = false;
    currentStep = 0;
    activeIndex = 0;
    previewDiffMap = Object.create(null);
    setCollectProgress(0, 0);
    agendaEl.replaceChildren();
    retryBtn.hidden = true;
    if (mode === 'exams') {
      examTabs = [];
      examPreviews = [];
      syncedExamPayloads.clear();
    } else {
      weeks = [];
      previews = [];
      syncedClassPayloads.clear();
    }
    render();

    try {
      if (mode === 'exams') {
        examTabs = await collectAllExamTabs({
          onProgress: (index, total) => {
            currentStep = 1;
            setCollectProgress(index, total);
            setStatus('loading', tr('collection.readingExams', { index, total }));
            render();
          },
          onStatus: setStatus,
          showSurvey,
          signal,
          createdTabIds
        });
        currentStep = 2;
        await saveCachedSchedule({ exams: examTabs.flatMap(t => t.exams) });
        cachedSchedule = await loadCachedSchedule();
        recomputeCrossOverlaps();
        examPreviews = examTabs.map(examTabPreview);
        const counts = examPreviews.map(p => p.refresh(dateCutoff(SETTINGS)));
        activeIndex = Math.max(0, counts.findIndex(c => c > 0));
        agendaEl.replaceChildren(...examPreviews.map(p => p.body));
        persistSession();
        setStatus('success', examPreviews.length ? tr('exam.statusReady') : tr('exam.noneFound'));
      } else {
        const count = SETTINGS.weeksToCollect;
        weeks = await collectWeeks({
          count,
          onProgress: index => {
            currentStep = 1;
            setCollectProgress(index, count);
            setStatus('loading', tr('collection.readingWeek', { index, total: count }));
            render();
          },
          onStatus: setStatus,
          showSurvey,
          signal,
          createdTabIds
        });
        currentStep = 2;
        await saveCachedSchedule({ classes: weeks.flatMap(w => w.classes) });
        cachedSchedule = await loadCachedSchedule();
        recomputeCrossOverlaps();
        previews = weeks.map(collectionWeekPreview);
        const counts = previews.map(p => p.refresh(dateCutoff(SETTINGS)));
        activeIndex = Math.max(0, counts.findIndex(c => c > 0));
        agendaEl.replaceChildren(...previews.map(p => p.body));
        persistSession();
        setStatus('success', tr('collection.readyStatus'));
      }
    } catch (error) {
      hasCollectError = true;
      retryBtn.hidden = false;
      setStatus('error', error.message);
    } finally {
      showSurvey(null);
      collecting = false;
      for (const tabId of createdTabIds) {
        if (tabId !== reviewTab?.id) {
          await ext.tabs.remove(tabId).catch(() => {});
        }
      }
      render();
      if (reviewTab) await ext.tabs.update(reviewTab.id, { active: true }).catch(() => {});
      const hasData = mode === 'exams' ? examPreviews.length > 0 : weeks.length > 0;
      (hasData ? syncBtn : retryBtn).focus();
    }
  }

  retryBtn.addEventListener('click', collect);
  recollectBtn.addEventListener('click', collect);

  modeClassesBtn.addEventListener('click', () => {
    if (mode === 'classes' || syncing || previewing) return;
    mode = 'classes';
    if (previews.length) {
      activeIndex = 0;
      agendaEl.replaceChildren(...previews.map(p => p.body));
      render();
    } else {
      collect();
    }
  });

  modeExamsBtn.addEventListener('click', () => {
    if (mode === 'exams' || syncing || previewing) return;
    mode = 'exams';
    if (examPreviews.length) {
      activeIndex = 0;
      agendaEl.replaceChildren(...examPreviews.map(p => p.body));
      render();
    } else {
      collect();
    }
  });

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
    previews = weeks.map(collectionWeekPreview);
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
