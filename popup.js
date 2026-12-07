// popup.js — 320px toolbar popup entrypoint (v3: shared UI kit, inline color popover, exam ICS/CSV, unified sync:start/cancel).
import { GOOGLE_COLORS, PERIOD_TIMES, PORTAL_URL } from './lib/config.mjs';
import {
  applyRawSettings, classDateIso, colorForClass, dateCutoff, eligibleDate, ext,
  findOverlaps, h, isBlacklisted, isExcluded, loadSettings, markUIFeedback,
  offsetCalendarDate, sanitizeClass, saveSettings, schedulePage, setSubjectEntry, SETTINGS
} from './lib/shared.mjs';
import { applyLanguage, classCount, tr } from './lib/i18n.mjs';
import { hydrateIcons } from './lib/icons.mjs';
import { sanitizeExamSchedule, scrapeExamSchedule, scrapeWeeklyCalendar } from './lib/scrapers.mjs';
import {
  buildGoogleEvents, buildGoogleExamEvents, downloadFile, generateCSV, generateICS, weekRange
} from './lib/export.mjs';
import {
  fmtShortIso, getDateFormatters, groupClassesByDate, renderScheduleConflicts,
  renderScheduleDays, scheduleDayNames, wireExportDialog
} from './lib/schedule-ui.mjs';
import { createColorPopover } from './lib/color-popover.mjs';
import {
  computeExamCountdown, findExamClassOverlaps, findNextUpcomingSession,
  loadCachedSchedule, parseRoomInfo, saveCachedSchedule
} from './lib/analytics.mjs';
import { downloadBlob, renderTimetablePngBlob } from './lib/timetable-png.mjs';

hydrateIcons();

let scheduleData = [];
let examSchedule = null;
let activePage = 'outside';
let lastOverlapCount = 0;
let isReadingSchedule = false;
let selectedDayKey = null;
let activeJobId = null;
let cachedSchedule = { updatedAt: 0, classes: [], exams: [] };
let scheduleAlert = null;

function visibleData() { return scheduleData.filter(c => !isExcluded(c, null, SETTINGS)); }

function visibleExams() {
  if (!examSchedule) return [];
  const cutoff = dateCutoff(SETTINGS);
  return examSchedule.exams.filter(exam => eligibleDate(exam.start.slice(0, 10), cutoff) && !isBlacklisted(exam, SETTINGS));
}

const statusBanner      = document.getElementById('statusBanner');
const statusDot         = document.getElementById('statusDot');
const statusText        = document.getElementById('statusText');
const fetchBtn          = document.getElementById('fetchBtn');
const exportBtns        = document.getElementById('exportBtns');
const exportICS         = document.getElementById('exportICS');
const exportExcel       = document.getElementById('exportExcel');
const exportPNG         = document.getElementById('exportPNG');
const downloadBtn       = document.getElementById('downloadBtn');
const downloadBtnLabel  = document.getElementById('downloadBtnLabel');
const exportDialog      = document.getElementById('exportDialog');
const exportDialogHint  = document.getElementById('exportDialogHint');
const scheduleContainer = document.getElementById('scheduleContainer');
const classList         = document.getElementById('classList');
const countBadge        = document.getElementById('countBadge');
const notOnPortal       = document.getElementById('notOnPortal');
const openPortalBtn     = document.getElementById('openPortalBtn');
const syncGoogleBtn     = document.getElementById('syncGoogle');
const cancelSyncBtn     = document.getElementById('cancelSyncBtn');
const syncStatusEl      = document.getElementById('syncStatus');
const modeAutoBtn       = document.getElementById('modeAutoBtn');
const modeManualBtn     = document.getElementById('modeManualBtn');
const autoWeeksBadge    = document.getElementById('autoWeeksBadge');
const upNextCard        = document.getElementById('upNextCard');
const upNextTop         = document.getElementById('upNextTop');
const upNextLabel       = document.getElementById('upNextLabel');
const upNextBadge       = document.getElementById('upNextBadge');
const upNextName        = document.getElementById('upNextName');
const upNextMeta        = document.getElementById('upNextMeta');
const upNextTime        = document.getElementById('upNextTime');
const upNextRoom        = document.getElementById('upNextRoom');
const nextExamLine      = document.getElementById('nextExamLine');
const staleCacheNotice  = document.getElementById('staleCacheNotice');
const staleCacheText    = document.getElementById('staleCacheText');
const staleCacheRefreshBtn = document.getElementById('staleCacheRefreshBtn');

function formatRoomText(room) {
  if (!room) return '';
  if (!SETTINGS.showRoomHelper) return room;
  const info = parseRoomInfo(room);
  if (!info?.label) return room;
  if (info.online && room.toLowerCase().includes('online')) return room;
  return `${room} · ${info.label}`;
}

function formatExamCountdown(daysUntil) {
  if (daysUntil <= 0) return tr('exam.countdownToday');
  if (daysUntil === 1) return tr('exam.countdownTomorrow');
  return tr('exam.countdownDays', { days: daysUntil });
}

function renderStaleNotice() {
  const freshnessDays = Number(SETTINGS.freshnessDays) || 0;
  if (freshnessDays <= 0) {
    staleCacheNotice.hidden = true;
    return;
  }
  const thresholdMs = freshnessDays * 86400000;
  const ageMs = cachedSchedule.updatedAt > 0 ? Math.max(0, Date.now() - cachedSchedule.updatedAt) : -1;
  const cacheIsStale = ageMs >= thresholdMs;
  const alertIsStale = scheduleAlert?.kind === 'stale';
  if (!cacheIsStale && !alertIsStale) {
    staleCacheNotice.hidden = true;
    return;
  }
  const days = cacheIsStale
    ? Math.max(1, Math.floor(ageMs / 86400000))
    : Math.max(1, Math.floor(Number(scheduleAlert?.daysOld) || freshnessDays));
  staleCacheText.textContent = tr('popup.staleCacheBanner', { days });
  staleCacheNotice.hidden = false;
}

function clearStaleAlertIfFresh(cache) {
  const freshnessDays = Number(SETTINGS.freshnessDays) || 0;
  const thresholdMs = freshnessDays * 86400000;
  if (cache?.updatedAt > 0 && (freshnessDays <= 0 || (Date.now() - cache.updatedAt) < thresholdMs)) {
    scheduleAlert = null;
    ext.storage?.local?.remove?.('scheduleAlert')?.catch?.(() => {});
  }
}

function formatUpNextBadge(next) {
  if (next.state === 'now') return tr('popup.upNextNow', { min: next.minutesLeft });
  if (next.isToday) {
    if (next.minutesUntil < 60) return tr('popup.upNextInMin', { min: next.minutesUntil });
    const hr = Math.floor(next.minutesUntil / 60);
    const min = next.minutesUntil % 60;
    return tr('popup.upNextInHr', { hr, min });
  }
  if (next.isTomorrow) return tr('popup.upNextTomorrow', { time: next.startHM });
  const dow = new Date(next.dateIso + 'T00:00:00Z').getUTCDay();
  return tr('popup.upNextDay', { day: scheduleDayNames()[dow] || fmtShortIso(next.dateIso), time: next.startHM });
}

function renderUpNext() {
  const next = findNextUpcomingSession(cachedSchedule, SETTINGS);
  const { nextExam } = computeExamCountdown(cachedSchedule.exams || [], SETTINGS);
  if (!next && !nextExam) {
    upNextCard.hidden = true;
    nextExamLine.hidden = true;
    ext.action?.setTitle?.({ title: 'TDTU Schedule Exporter' })?.catch?.(() => {});
    return;
  }
  if (next) {
    upNextTop.hidden = false;
    upNextName.hidden = false;
    upNextMeta.hidden = false;
    const color = colorForClass({ code: next.code, name: next.name }, SETTINGS).hex;
    upNextCard.style.setProperty('--up-next-color', color);
    upNextCard.classList.toggle('is-now', next.state === 'now');
    upNextCard.classList.toggle('is-exam', next.kind === 'exam');
    upNextCard.classList.toggle('is-exam-only', false);
    upNextLabel.textContent = tr(next.kind === 'exam' ? 'popup.upNextExamLabel' : 'popup.upNextClassLabel');
    const badgeText = formatUpNextBadge(next);
    upNextBadge.textContent = badgeText;
    upNextName.textContent = next.name;
    upNextTime.textContent = `${next.startHM}–${next.endHM}`;
    if (next.room) {
      upNextRoom.hidden = false;
      upNextRoom.textContent = formatRoomText(next.room);
    } else {
      upNextRoom.hidden = true;
    }
    const tipParts = [next.name, `${next.startHM}–${next.endHM}`, next.room, badgeText].filter(Boolean);
    ext.action?.setTitle?.({ title: 'TDTU · ' + tipParts.join(' · ') })?.catch?.(() => {});
  } else {
    upNextTop.hidden = true;
    upNextName.hidden = true;
    upNextMeta.hidden = true;
    const color = colorForClass({ code: nextExam.code, name: nextExam.name }, SETTINGS).hex;
    upNextCard.style.setProperty('--up-next-color', color);
    upNextCard.classList.toggle('is-now', false);
    upNextCard.classList.toggle('is-exam', true);
    upNextCard.classList.toggle('is-exam-only', true);
  }
  if (nextExam) {
    const countdown = formatExamCountdown(nextExam.daysUntil);
    const examLineText = tr('popup.nextExamLine', { name: nextExam.name, countdown });
    nextExamLine.textContent = examLineText;
    nextExamLine.hidden = false;
    if (!next) {
      ext.action?.setTitle?.({ title: 'TDTU · ' + examLineText })?.catch?.(() => {});
    }
  } else {
    nextExamLine.hidden = true;
  }
  upNextCard.hidden = false;
}

const colorPopover = createColorPopover({
  popover: document.getElementById('colorPopover'),
  grid: document.getElementById('colorPopoverGrid'),
  titleEl: document.getElementById('colorPopoverTitle'),
  closeBtn: document.getElementById('colorPopoverClose'),
  onSaved: () => {
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
  }
});

const exportModal = wireExportDialog({
  dialog: exportDialog,
  trigger: downloadBtn,
  primaryBtn: exportICS,
  shouldRestoreFocus: () => exportBtns.style.display !== 'none'
});

function setStatus(type, msg) {
  const changed = statusText.textContent !== msg;
  statusBanner.style.display = '';
  statusBanner.className = 'status-banner ' + type;
  statusText.textContent = msg;
  const c = { idle: 'var(--text-dim)', loading: 'var(--accent2)', success: 'var(--success)', error: 'var(--error)' };
  statusDot.style.background = c[type] || 'var(--text-dim)';
  statusDot.className = type === 'loading' ? 'dot pulse' : 'dot';
  if (changed && (type === 'success' || type === 'error')) markUIFeedback(statusBanner);
}

openPortalBtn.addEventListener('click', () => {
  ext.tabs.create({ url: PORTAL_URL });
  window.close();
});

function showGuideMessage() {
  let g = document.getElementById('guideMsg');
  if (g) { g.style.display = 'block'; return; }
  g = document.createElement('div');
  g.id = 'guideMsg';
  g.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:5px;padding:10px 12px;margin-bottom:10px;font-size:12px;color:var(--text-dim);line-height:1.6;';
  g.textContent = tr('popup.portalHint');
  fetchBtn.parentElement.insertBefore(g, fetchBtn);
}
function hideGuideMessage() {
  const g = document.getElementById('guideMsg');
  if (g) g.style.display = 'none';
}

fetchBtn.addEventListener('click', async () => {
  if (fetchBtn.disabled) return;
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const url = tab ? tab.url : '';

  activePage = schedulePage(url);
  if (SETTINGS.automaticTimetable) {
    const dest = activePage === 'exam' ? 'collection.html?mode=exams' : 'collection.html';
    await ext.tabs.create({ url: ext.runtime.getURL(dest) });
    return;
  }
  if (activePage === 'outside') {
    notOnPortal.style.display = 'block';
    fetchBtn.style.display = 'none';
    setStatus('error', tr('popup.outsideError'));
    return;
  }
  if (activePage === 'portal') {
    showGuideMessage();
    setStatus('error', tr('popup.portalError'));
    return;
  }

  notOnPortal.style.display = 'none';
  hideGuideMessage();
  setReadingState(true);
  const readingExams = activePage === 'exam';
  fetchBtn.replaceChildren();
  if (readingExams) {
    fetchBtn.textContent = tr('exam.reading');
  } else {
    fetchBtn.append(h('div', { class: 'spinner' }), document.createTextNode(' ' + tr('popup.readingWeekly')));
  }
  setStatus('loading', tr(readingExams ? 'exam.reading' : 'popup.readingWeekly'));
  syncStatusEl.style.display = 'none';

  try {
    const result = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      func: readingExams ? scrapeExamSchedule : scrapeWeeklyCalendar
    });

    const rawData = result[0] && result[0].result;
    if (readingExams) {
      const exams = sanitizeExamSchedule(rawData);
      if (!exams?.exams.length) {
        clearScheduleView();
        setStatus('error', tr('exam.noneInTab'));
        fetchBtn.textContent = tr('popup.retryBtn');
        return;
      }
      scheduleData = [];
      examSchedule = exams;
      saveCachedSchedule({ exams: exams.exams, replaceExamKinds: [exams.kind] }).then(async () => {
        cachedSchedule = await loadCachedSchedule();
        clearStaleAlertIfFresh(cachedSchedule);
        renderUpNext();
        renderStaleNotice();
      });
      renderExamSchedule();
      document.body.classList.add('schedule-ready');
      scheduleContainer.open = true;
      scheduleContainer.classList.add('visible');
      exportBtns.style.display = 'grid';
      updateWorkflow('ready');
      return;
    }
    if (rawData && rawData.view === 'general') {
      clearScheduleView();
      document.getElementById('workflowTitle').textContent = tr('popup.switchWeeklyTitle');
      document.getElementById('workflowHint').textContent = 'Xem thời khóa biểu theo tuần | See the weekly schedule';
      setStatus('idle', tr('popup.switchWeeklyStatus'));
      fetchBtn.textContent = tr('popup.retryBtn');
      return;
    }
    const data = Array.isArray(rawData) ? rawData.slice(0, 200).map(sanitizeClass).filter(Boolean) : [];

    if (!data.length) {
      clearScheduleView();
      setStatus('error', tr('popup.noDataError'));
      fetchBtn.disabled = false;
      fetchBtn.textContent = tr('popup.retryBtn');
      return;
    }

    selectedDayKey = null;
    examSchedule = null;
    scheduleData = data;
    const scrapedRange = weekRange(data);
    saveCachedSchedule({ classes: data, replaceRanges: scrapedRange ? [scrapedRange] : null }).then(async () => {
      cachedSchedule = await loadCachedSchedule();
      clearStaleAlertIfFresh(cachedSchedule);
      renderUpNext();
      renderStaleNotice();
    });
    renderSchedule(data);
    setStatus(lastOverlapCount ? 'error' : 'success',
      lastOverlapCount ? tr('popup.conflictStatus') : tr('popup.loadedClasses', { count: classCount(visibleData().length) }));
    document.body.classList.add('schedule-ready');
    scheduleContainer.open = lastOverlapCount > 0 || !visibleData().length;
    updateWorkflow('ready');
    fetchBtn.disabled = false;
    exportBtns.style.display = 'grid';
    scheduleContainer.classList.add('visible');
  } catch (err) {
    clearScheduleView();
    setStatus('error', tr('common.errorPrefix', { msg: err.message || tr('popup.readPageError') }));
    fetchBtn.disabled = false;
    fetchBtn.textContent = tr('popup.retryBtn');
  } finally {
    setReadingState(false);
  }
});

async function addMissingToSettings(data) {
  await loadSettings();
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  const used = Object.create(null);
  Object.values(SETTINGS.subjects).forEach(entry => { used[String(entry.color).toLowerCase()] = 1; });
  const all = Object.keys(GOOGLE_COLORS);
  const free = all.filter(k => !used[k]);
  let n = 0;
  data.forEach(c => {
    if (!c.code || colorForClass(c, SETTINGS).assigned) return;
    const chosen = free.length ? free.shift() : all[n % all.length];
    setSubjectEntry(SETTINGS, c.code, chosen, c.name);
    n++;
  });
  await saveSettings(SETTINGS);
  if (scheduleData.length) renderSchedule(scheduleData);
}

function makeColorDotButton(item) {
  const btn = h('button', {
    type: 'button',
    class: 'popup-color-btn',
    'aria-label': item.code ? tr('collection.changeColorTitle', { code: item.code }) : tr('collection.subjectColor'),
    title: item.code ? tr('collection.changeColorTitle', { code: item.code }) : tr('collection.subjectColor')
  }, [h('span', { class: 'popup-subject-dot', 'aria-hidden': 'true' })]);
  if (item.code) {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      colorPopover.open(item, btn);
    });
  } else {
    btn.disabled = true;
  }
  return btn;
}

function renderExamSchedule() {
  const exams = visibleExams();
  const hidden = examSchedule.exams.length - exams.length;
  const label = document.getElementById('scheduleLabel');
  countBadge.textContent = exams.length;
  label.replaceChildren(document.createTextNode(tr('exam.title') + ' '), countBadge);
  classList.setAttribute('aria-label', tr('exam.listLabel'));
  document.getElementById('overlapWarn').style.display = 'none';
  document.getElementById('colorHint').style.display = 'none';
  document.getElementById('hiddenNote')?.remove();
  lastOverlapCount = 0;

  exportICS.disabled = isReadingSchedule || !exams.length;
  exportExcel.disabled = isReadingSchedule || !exams.length;
  exportPNG.hidden = true;
  exportPNG.disabled = true;
  downloadBtn.disabled = isReadingSchedule || !exams.length;

  const list = document.createDocumentFragment();
  if (hidden) {
    list.appendChild(h('p', { id: 'hiddenNote', text: tr('exam.hiddenCount', { count: hidden }) }));
  }
  const fmt = getDateFormatters().examDate;
  const showDate = datetime => fmt.format(new Date(datetime + 'Z'));
  const crossOverlaps = findExamClassOverlaps(exams, cachedSchedule.classes || [], SETTINGS, dateCutoff(SETTINGS));
  const clashByExam = new Map();
  for (const ov of crossOverlaps) {
    if (!clashByExam.has(ov.exam)) clashByExam.set(ov.exam, ov);
  }
  for (const exam of exams) {
    const card = h('div', { class: 'class-card' });
    card.style.setProperty('--subject-color', colorForClass(exam, SETTINGS).hex);
    const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
    const time = exam.start.slice(11, 16) + '–' + (sameDay ? '' : showDate(exam.end) + ' ') + exam.end.slice(11, 16);
    const meta = h('div', { class: 'class-meta' }, [
      h('span', { class: 'badge day', text: showDate(exam.start) }),
      h('span', { class: 'badge time', text: time })
    ]);
    if (exam.room) meta.appendChild(h('span', { class: 'badge room', text: formatRoomText(exam.room) }));
    if (exam.group) meta.appendChild(h('span', { class: 'badge', text: exam.group }));
    const clash = clashByExam.get(exam);
    if (clash) {
      meta.appendChild(h('span', {
        class: 'badge exam-clash',
        text: tr('popup.examClassConflict', { name: clash.cls.name, from: clash.fromHM, to: clash.toHM })
      }));
    }
    card.append(h('div', { class: 'class-name' }, [makeColorDotButton(exam), h('span', { text: exam.name })]), meta);
    list.appendChild(card);
  }
  classList.replaceChildren(list);
}

function renderClassCard(cls, conflict, examClash = null) {
  const pt = PERIOD_TIMES[cls.periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[cls.periodEnd] || pt;
  const card = document.createElement('div');
  card.className = 'class-card';
  card.style.setProperty('--subject-color', colorForClass(cls, SETTINGS).hex);
  const badge = (kind, text, style) => h('span', { class: 'badge' + (kind ? ' ' + kind : ''), style: style || '', text });
  const meta = h('div', { class: 'class-meta' });
  const time = pt.s + '–' + pte.e;
  const day = scheduleDayNames()[cls.dayOfWeek] || 'N/A';
  const dayLabel = day + (cls.exactDate ? ' (' + fmtShortIso(cls.exactDate) + ')' : '');
  meta.appendChild(badge('day', dayLabel));
  meta.appendChild(badge('time', time + tr('common.periodRange', { from: cls.periodStart, to: cls.periodEnd })));
  if (cls.room) meta.appendChild(badge('room', formatRoomText(cls.room)));
  if (cls.group) meta.appendChild(badge('', cls.group, 'color:#67e8f9;border-color:rgba(103,232,249,.25)'));
  if (cls.note) meta.appendChild(badge('', '⚠️ ' + cls.note, 'color:#fbbf24;border-color:rgba(251,191,36,.25)'));
  if (conflict) meta.appendChild(badge('', '⛔ ' + tr('popup.conflictBadge'), 'color:#f87171;border-color:rgba(248,113,113,.4);background:rgba(248,113,113,.1)'));
  if (examClash) {
    meta.appendChild(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }
  card.append(h('div', { class: 'class-name' }, [makeColorDotButton(cls), h('span', { text: cls.name })]), meta);
  return card;
}

function renderSchedule(all) {
  classList.setAttribute('aria-label', tr('popup.classListLabel'));
  const data = all.filter(c => !isExcluded(c, null, SETTINGS));
  const dayBuckets = groupClassesByDate(data);
  const shown = selectedDayKey === null ? data : (dayBuckets.get(selectedDayKey) || []);
  let allOnSelected = all.length;
  if (selectedDayKey !== null) {
    allOnSelected = 0;
    for (let i = 0; i < all.length; i++) {
      if (classDateIso(all[i]) === selectedDayKey) allOnSelected++;
    }
  }
  const hidden = allOnSelected - shown.length;
  countBadge.textContent = shown.length;

  const range = all.length ? weekRange(all) : null;
  const fmt = getDateFormatters();
  const labelEl = document.getElementById('scheduleLabel');
  if (labelEl && range) {
    const selectedDate = selectedDayKey ? new Date(selectedDayKey + 'T00:00:00Z') : null;
    labelEl.textContent = tr('popup.scheduleLabel') + (selectedDate ? ' · ' + fmt.shortDay.format(selectedDate) : '') + ' ';
    labelEl.appendChild(countBadge);
  }

  exportICS.disabled = isReadingSchedule || !data.length;
  exportExcel.disabled = isReadingSchedule || !data.length;
  exportPNG.hidden = false;
  exportPNG.disabled = isReadingSchedule || !data.length;
  downloadBtn.disabled = isReadingSchedule || !data.length;
  if (!data.length && exportDialog.open) exportDialog.close();

  let hb = document.getElementById('hiddenNote');
  if (!hb) {
    hb = document.createElement('div');
    hb.id = 'hiddenNote';
    hb.style.cssText = 'font-size:11px;color:var(--text-dim);margin-bottom:8px';
    classList.parentElement.insertBefore(hb, classList);
  }
  hb.textContent = hidden ? tr('popup.hiddenCount', { count: hidden }) : '';
  const weekOverlaps = findOverlaps(data);
  const overlaps = selectedDayKey === null ? weekOverlaps : weekOverlaps.filter(({ a }) => classDateIso(a) === selectedDayKey);
  const clashing = renderScheduleConflicts(document.getElementById('overlapWarn'), overlaps, 'popup.conflictHintPopup');
  lastOverlapCount = weekOverlaps.length;
  renderScheduleDays(document.getElementById('weekStrip'), classList.id, dayBuckets, range, selectedDayKey, selectScheduleDay, isReadingSchedule);
  document.getElementById('allDaysBtn').setAttribute('aria-pressed', String(selectedDayKey === null));
  document.getElementById('dayViewHint').hidden = selectedDayKey === null;

  const missing = Object.create(null);
  shown.forEach(cls => { if (cls.code && !colorForClass(cls, SETTINGS).assigned) missing[cls.code] = cls.name; });
  const missKeys = Object.keys(missing);
  const hint = document.getElementById('colorHint');
  if (missKeys.length) {
    hint.style.display = 'block';
    hint.textContent = tr('popup.missingColors', { list: missKeys.map(k => k + ' – ' + missing[k]).join(', ') });
    const addBtn = document.createElement('button');
    addBtn.textContent = tr('popup.addToSettings');
    addBtn.style.cssText = 'margin-left:4px;background:var(--surface2);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:2px 8px;font-size:11px;cursor:pointer';
    addBtn.addEventListener('click', () => { addMissingToSettings(data); });
    hint.appendChild(addBtn);
  } else {
    hint.style.display = 'none';
  }

  const crossOverlaps = findExamClassOverlaps(cachedSchedule.exams || [], shown, SETTINGS, dateCutoff(SETTINGS));
  const examClashByClass = new Map();
  for (const ov of crossOverlaps) {
    if (!examClashByClass.has(ov.cls)) examClashByClass.set(ov.cls, ov);
  }
  const listFrag = document.createDocumentFragment();
  if (!shown.length && all.length) {
    listFrag.appendChild(h('div', {
      style: 'padding:12px;text-align:center;color:var(--text-dim);font-size:12px;background:var(--surface);border:1px dashed var(--border);border-radius:var(--radius);margin-bottom:8px',
      text: selectedDayKey ? tr('popup.noClassesDay') : tr('popup.allHiddenWeek')
    }));
  }
  shown.forEach(cls => listFrag.appendChild(renderClassCard(cls, clashing.has(cls), examClashByClass.get(cls) || null)));
  classList.replaceChildren(listFrag);
}

exportICS.addEventListener('click', () => {
  const isExam = examSchedule !== null;
  const items = isExam ? visibleExams() : visibleData();
  if (!items.length) return;
  exportDialog.close();
  downloadFile(
    isExam ? 'tdtu-lichthi.ics' : 'tdtu-lichhoc.ics',
    generateICS(items, SETTINGS, isExam ? 'exam' : 'class'),
    'text/calendar;charset=utf-8'
  );
  setStatus('success', tr('popup.exportedIcs'));
});

exportExcel.addEventListener('click', () => {
  const isExam = examSchedule !== null;
  const items = isExam ? visibleExams() : visibleData();
  if (!items.length) return;
  exportDialog.close();
  downloadFile(
    isExam ? 'tdtu-lichthi.csv' : 'tdtu-lichhoc.csv',
    '\uFEFF' + generateCSV(items, SETTINGS, isExam ? 'exam' : 'class'),
    'text/csv;charset=utf-8'
  );
  setStatus('success', tr('popup.exportedCsv'));
});

exportPNG.addEventListener('click', async () => {
  if (examSchedule !== null) return;
  const items = visibleData();
  if (!items.length) return;
  exportDialog.close();
  const range = weekRange(scheduleData);
  const title = range
    ? tr('popup.weekTitle', { from: fmtShortIso(range.from), to: fmtShortIso(offsetCalendarDate(range.to, -1)) })
    : tr('popup.scheduleLabel');
  const subtitle = classCount(items.length);
  const dn = scheduleDayNames();
  const dayLabels = [...dn.slice(1), dn[0]];
  try {
    const blob = await renderTimetablePngBlob({
      classes: items,
      range,
      title,
      subtitle,
      dayLabels,
      settings: SETTINGS
    });
    downloadBlob(`tdtu-week-${range?.from || 'schedule'}.png`, blob);
    setStatus('success', tr('popup.exportedPng'));
  } catch (err) {
    setStatus('error', tr('common.errorPrefix', { msg: err?.message || 'PNG export failed' }));
  }
});

function setSyncUI(state, msg) {
  const previousState = syncStatusEl.dataset.syncState;
  syncStatusEl.dataset.syncState = state;
  syncStatusEl.className = 'sync-status ' + (state === 'cancelled' ? 'idle' : state);
  syncStatusEl.textContent = '';
  syncStatusEl.appendChild(state === 'running' ? h('div', { class: 'spinner' }) : h('span', { text: state === 'done' ? '✓' : '!' }));
  syncStatusEl.appendChild(h('span', { class: 'msg', text: msg }));
  syncStatusEl.style.display = 'flex';
  const running = state === 'running';
  syncGoogleBtn.disabled = running || (examSchedule !== null && !visibleExams().length);
  cancelSyncBtn.hidden = !running;
  fetchBtn.disabled = running;
  staleCacheRefreshBtn.disabled = running;
  syncModeToggleUI();
  syncGoogleBtn.textContent = '';
  if (running) {
    syncGoogleBtn.appendChild(h('div', { class: 'spinner' }));
    syncGoogleBtn.appendChild(document.createTextNode(' ' + tr('sync.syncing')));
  } else {
    activeJobId = null;
    syncGoogleBtn.textContent = SETTINGS.clientId ? tr('popup.syncGoogleBtn') : tr('popup.connectGoogleBtn');
  }
  if (previousState !== state) {
    markUIFeedback(syncStatusEl);
    const motion = SETTINGS.animateMascot !== false && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    syncStatusEl.scrollIntoView({ block: 'nearest', behavior: motion ? 'smooth' : 'auto' });
  }
}

cancelSyncBtn.addEventListener('click', () => {
  ext.runtime.sendMessage({ type: 'sync:cancel', jobId: activeJobId }).catch(() => {});
});

syncGoogleBtn.addEventListener('click', async () => {
  if (syncGoogleBtn.disabled) return;
  await loadSettings();
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  if (examSchedule) renderExamSchedule();
  else if (scheduleData.length) renderSchedule(scheduleData);
  const exams = examSchedule ? visibleExams() : null;
  if (exams ? !exams.length : !scheduleData.length) return;
  if (!exams && dateCutoff(SETTINGS) && scheduleData.some(cls => !cls.exactDate)) {
    setStatus('error', tr('popup.missingExactDate'));
    return;
  }
  if (!SETTINGS.clientId) {
    ext.runtime.openOptionsPage();
    return;
  }
  const jobId = 'popup-' + Date.now();
  activeJobId = jobId;
  setSyncUI('running', tr('sync.openingAuth'));
  const message = exams
    ? {
        type: 'sync:start',
        jobId,
        kind: 'exams',
        tabs: [{ index: 0, termId: examSchedule.termId, examKind: examSchedule.kind, events: buildGoogleExamEvents(exams, SETTINGS) }]
      }
    : {
        type: 'sync:start',
        jobId,
        kind: 'classWeek',
        events: buildGoogleEvents(visibleData(), SETTINGS),
        range: weekRange(scheduleData)
      };

  Promise.resolve(ext.runtime.sendMessage(message)).then(result => {
    if (result && result.started === false) {
      setSyncUI(result.reason === 'busy' ? 'running' : 'error',
        tr(result.reason === 'busy' ? 'sync.alreadyRunning' : 'sync.cannotStart'));
    }
  }).catch(() => {
    setSyncUI('error', tr('sync.cannotStart'));
  });
});

function showSyncStatus(s) {
  if (!s) return;
  if (s.state === 'running' && Date.now() - s.ts > 5 * 60 * 1000) return;
  if (exportBtns.style.display !== 'none') setSyncUI(s.state, s.msg);
  else setStatus(s.state === 'running' ? 'loading' : s.state === 'done' ? 'success' : 'error', s.msg);
}

ext.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.syncStatus) showSyncStatus(ch.syncStatus.newValue);
  if (ch.scheduleAlert) {
    scheduleAlert = ch.scheduleAlert.newValue || null;
    renderStaleNotice();
  }
  if (ch.cachedSchedule) {
    loadCachedSchedule().then(cache => {
      cachedSchedule = cache;
      clearStaleAlertIfFresh(cache);
      renderUpNext();
      renderStaleNotice();
      if (examSchedule) renderExamSchedule();
      else if (scheduleData.length) renderSchedule(scheduleData);
    });
  }
  if (ch.settings) loadSettings().then(() => {
    applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
    renderUpNext();
    renderStaleNotice();
    if (SETTINGS.automaticTimetable && (examSchedule || scheduleData.length)) {
      clearScheduleView();
      return;
    }
    if (examSchedule) renderExamSchedule();
    else if (scheduleData.length) renderSchedule(scheduleData);
    updateWorkflow(examSchedule || scheduleData.length ? 'ready' : activePage);
  });
});

function syncModeToggleUI() {
  const auto = Boolean(SETTINGS.automaticTimetable);
  const busy = isReadingSchedule || syncStatusEl.dataset.syncState === 'running';
  modeAutoBtn.setAttribute('aria-pressed', String(auto));
  modeManualBtn.setAttribute('aria-pressed', String(!auto));
  modeAutoBtn.disabled = busy;
  modeManualBtn.disabled = busy;
  autoWeeksBadge.hidden = !auto || activePage === 'exam';
  autoWeeksBadge.textContent = tr('popup.autoWeeksBadge', { count: SETTINGS.weeksToCollect });
}

async function setPopupAutoMode(enabled) {
  if (isReadingSchedule || syncStatusEl.dataset.syncState === 'running') return;
  if (Boolean(SETTINGS.automaticTimetable) === enabled) return;
  SETTINGS.automaticTimetable = enabled;
  syncModeToggleUI();
  await saveSettings(SETTINGS).catch(() => {});
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (tab?.url) activePage = schedulePage(tab.url);
  hideGuideMessage();
  if (enabled && (scheduleData.length || examSchedule)) {
    clearScheduleView();
    return;
  }
  updateWorkflow(examSchedule || scheduleData.length ? 'ready' : activePage);
}

modeAutoBtn.addEventListener('click', () => setPopupAutoMode(true));
modeManualBtn.addEventListener('click', () => setPopupAutoMode(false));
for (const [btn, other] of [[modeAutoBtn, modeManualBtn], [modeManualBtn, modeAutoBtn]]) {
  btn.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      other.focus();
    }
  });
}

function updateWorkflow(stage) {
  const ready = stage === 'ready';
  const exams = stage === 'exam' || (ready && examSchedule !== null);
  document.getElementById('workflowStep').textContent = ready ? tr('popup.stepReady') : tr('popup.step1');
  const title = document.getElementById('workflowTitle');
  const hint = document.getElementById('workflowHint');
  const cutoff = document.getElementById('dateCutoff');
  const cutoffIso = dateCutoff(SETTINGS);
  cutoff.hidden = !ready || !cutoffIso;
  cutoff.textContent = tr('common.fromDate', { date: cutoffIso });
  syncModeToggleUI();

  if (!ready && SETTINGS.automaticTimetable) {
    title.textContent = tr(activePage === 'exam' ? 'popup.autoExamTitle' : 'popup.autoTitle');
    hint.textContent = tr(activePage === 'exam' ? 'popup.autoExamHint' : 'collection.signInPrompt');
    notOnPortal.style.display = 'none';
    fetchBtn.style.display = '';
    fetchBtn.textContent = tr('popup.startAutoBtn');
    setStatus('idle', tr(activePage === 'exam' ? 'exam.statusIdle' : 'popup.statusIdle'));
    document.body.dataset.stage = stage;
    document.body.dataset.page = activePage;
    return;
  }
  if (exams) {
    if (ready) {
      const kindKeys = { midterm: 'exam.midterm', final: 'exam.final', 'second-final': 'exam.secondFinal' };
      title.textContent = [tr(kindKeys[examSchedule.kind] || 'exam.title'), examSchedule.termName].filter(Boolean).join(' · ');
    } else {
      title.textContent = tr('exam.getBtn');
    }
    hint.textContent = tr(ready ? 'exam.hintReview' : 'exam.hintSelect');
  } else {
    title.textContent = ready
      ? (() => { const r = weekRange(scheduleData); return tr('popup.weekTitle', { from: fmtShortIso(r.from), to: fmtShortIso(offsetCalendarDate(r.to, -1)) }); })()
      : stage === 'outside' ? tr('popup.openScheduleTitle')
      : stage === 'portal' ? tr('popup.portalTitle')
      : tr('popup.weeklyTitle');
    hint.textContent = ready
      ? tr('popup.readyHint')
      : stage === 'outside' ? tr('popup.openScheduleHint')
      : stage === 'portal' ? tr('popup.portalHint')
      : tr('popup.weeklyHint');
  }
  document.body.dataset.stage = stage;
  document.body.dataset.page = activePage;
  document.getElementById('weekStrip').hidden = !ready || exams;
  document.getElementById('dayViewTools').hidden = !ready || exams;
  document.getElementById('dayViewHint').hidden = !ready || exams || !selectedDayKey;
  document.getElementById('exportDivider').hidden = false;
  downloadBtn.hidden = false;
  exportPNG.hidden = exams;
  downloadBtnLabel.textContent = tr(exams ? 'popup.downloadExamBtn' : 'popup.downloadBtn');
  exportDialogHint.textContent = tr(exams ? 'dialog.hintExams' : 'dialog.hintWeek');

  notOnPortal.style.display = stage === 'outside' ? 'block' : 'none';
  fetchBtn.style.display = stage === 'outside' ? 'none' : '';
  if (!ready) {
    setStatus('idle', tr(exams ? 'exam.statusIdle' : 'popup.statusIdle'));
    fetchBtn.textContent = tr(exams ? 'exam.getBtn' : 'popup.getScheduleBtn');
    if (stage === 'portal') fetchBtn.textContent = tr('popup.checkPageBtn');
  } else {
    fetchBtn.textContent = tr('common.refresh');
    if (exams) {
      const hasExams = visibleExams().length > 0;
      setStatus(hasExams ? 'success' : 'idle', tr(hasExams ? 'exam.statusReady' : 'exam.allHidden'));
      syncGoogleBtn.disabled = !hasExams || isReadingSchedule || syncStatusEl.dataset.syncState === 'running';
    } else if (!lastOverlapCount) {
      setStatus('success', tr('popup.statusReady'));
    }
    syncGoogleBtn.textContent = SETTINGS.clientId ? tr('popup.syncGoogleBtn') : tr('popup.connectGoogleBtn');
    document.getElementById('syncCaption').textContent = SETTINGS.clientId ? tr('popup.syncCaptionConnected') : tr('popup.syncCaptionMissing');
  }
}

function setReadingState(reading) {
  isReadingSchedule = reading;
  document.querySelectorAll('.week-day, #allDaysBtn').forEach(button => { button.disabled = reading; });
  document.querySelector('.timetable-panel').setAttribute('aria-busy', String(reading));
  fetchBtn.disabled = reading;
  staleCacheRefreshBtn.disabled = reading;
  syncModeToggleUI();
  const isExam = examSchedule !== null;
  const hasExportable = isExam ? visibleExams().length > 0 : visibleData().length > 0;
  syncGoogleBtn.disabled = reading || (isExam && !visibleExams().length);
  exportICS.disabled = reading || !hasExportable;
  exportExcel.disabled = reading || !hasExportable;
  exportPNG.hidden = isExam;
  exportPNG.disabled = reading || isExam || !visibleData().length;
  downloadBtn.disabled = reading || !hasExportable;
  if (reading && exportDialog.open) exportDialog.close();
}

function clearScheduleView() {
  if (exportDialog.open) exportDialog.close();
  colorPopover.close(false);
  scheduleData = [];
  examSchedule = null;
  selectedDayKey = null;
  lastOverlapCount = 0;
  classList.replaceChildren();
  countBadge.textContent = '0';
  document.body.classList.remove('schedule-ready');
  scheduleContainer.classList.remove('visible');
  exportBtns.style.display = 'none';
  document.getElementById('weekStrip').replaceChildren();
  updateWorkflow(activePage);
}

function selectScheduleDay(key) {
  if (isReadingSchedule) return;
  selectedDayKey = key;
  renderSchedule(scheduleData);
  scheduleContainer.open = true;
  classList.scrollTop = 0;
  const focusTarget = key === null ? document.getElementById('allDaysBtn') : document.querySelector('.week-day[data-date="' + key + '"]');
  focusTarget?.focus({ preventScroll: true });
  setStatus('idle', tr(key === null ? 'popup.statusAllWeek' : 'popup.statusOneDay'));
}

document.getElementById('allDaysBtn').addEventListener('click', () => selectScheduleDay(null));

staleCacheRefreshBtn.addEventListener('click', async () => {
  if (staleCacheRefreshBtn.disabled) return;
  if (!fetchBtn.disabled && fetchBtn.style.display !== 'none') {
    fetchBtn.click();
    return;
  }
  const dest = activePage === 'exam' ? 'collection.html?mode=exams' : 'collection.html';
  await ext.tabs.create({ url: ext.runtime.getURL(dest) });
});

downloadBtn.addEventListener('click', () => {
  const hasItems = examSchedule !== null ? visibleExams().length > 0 : visibleData().length > 0;
  if (downloadBtn.disabled || !hasItems) return;
  exportModal.open();
});

// Test hook exposure for browser regression suite
Object.assign(globalThis, { SETTINGS, visibleData, buildGoogleEvents, setStatus, loadSettings });

(async function init() {
  if (ext.action && ext.action.setBadgeText) ext.action.setBadgeText({ text: '' });
  const [stored, tabs, cache] = await Promise.all([
    ext.storage.local.get(['settings', 'syncStatus', 'scheduleData', 'scheduleAlert']),
    ext.tabs.query({ active: true, currentWindow: true }),
    loadCachedSchedule()
  ]);
  cachedSchedule = cache;
  scheduleAlert = stored?.scheduleAlert || null;
  applyRawSettings(stored?.settings);
  applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
  renderUpNext();
  renderStaleNotice();
  document.getElementById('settingsBtn').addEventListener('click', () => {
    ext.runtime.openOptionsPage();
  });
  const url = tabs[0] ? tabs[0].url : '';
  activePage = schedulePage(url);
  updateWorkflow(activePage);

  if (stored?.syncStatus) {
    const age = Date.now() - (stored.syncStatus.ts || 0);
    const maxAge = stored.syncStatus.state === 'running' ? 5 * 60 * 1000 : 10 * 60 * 1000;
    if (age >= 0 && age <= maxAge) showSyncStatus(stored.syncStatus);
  }
  if (stored?.scheduleData !== undefined) ext.storage.local.remove('scheduleData');
})();
