// lib/popup-cards.mjs — popup Up Next (+ Today's Remaining Classes), stale/D-1 alert notice, schedule list, and class/exam card renderers.
import { PERIOD_TIMES } from './config.mjs';
import { vietnamDate, vietnamNowParts } from './dates.mjs';
import {
  autoAssignSubjectColors, classDateIso, colorForClass, dateCutoff, findOverlaps,
  findSubjectEntry, h, isExcluded, loadSettings, saveSettings, SETTINGS, toStorageSettings
} from './shared.mjs';
import { applyLanguage, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
import { weekRange } from './export.mjs';
import {
  computeExamCountdown, findExamClassOverlaps, findExamOverlaps,
  findNextUpcomingSession, indexExamClassOverlaps, indexExamOverlaps
} from './analytics.mjs';
import { reportDiagnostic } from './diagnostics.mjs';
import {
  createColorDotButton, fmtShortIso, formatCountdown, formatRoomText, formatShiftBadge,
  getDateFormatters, groupClassesByDate, renderScheduleConflicts, renderScheduleDays,
  scheduleDayNames
} from './schedule-ui.mjs';

let isAssigningColors = false;

function formatRoomLabel(room, settings) {
  const { text, hint } = formatRoomText(room, Boolean(settings?.showRoomHelper));
  return hint ? `${text} · ${hint}` : text;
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

function findRemainingClassesToday(cachedSchedule, next, settings, now) {
  const vn = vietnamNowParts(now);
  const items = [];
  let skippedFeatured = !(next && next.kind === 'class' && next.isToday);
  for (const cls of (cachedSchedule?.classes || [])) {
    if (!cls?.exactDate || cls.exactDate !== vn.dateIso) continue;
    if (isExcluded(cls, '', settings)) continue;
    const ps = PERIOD_TIMES[cls.periodStart];
    const pe = PERIOD_TIMES[cls.periodEnd] || ps;
    if (!ps || !pe) continue;
    const startMs = Date.parse(`${cls.exactDate}T${ps.s}:00+07:00`);
    const endMs = Date.parse(`${cls.exactDate}T${pe.e}:00+07:00`);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= vn.ms) continue;
    if (!skippedFeatured &&
        cls.name === next.name &&
        (cls.code || '') === (next.code || '') &&
        ps.s === next.startHM &&
        pe.e === next.endHM &&
        (cls.room || '') === (next.room || '') &&
        (cls.group || '') === (next.group || '')) {
      skippedFeatured = true;
      continue;
    }
    items.push({ cls, startHM: ps.s, endHM: pe.e, startMs, endMs });
  }
  items.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return items;
}

function popupColorDot(item, colorPopover) {
  return createColorDotButton(item, {
    className: 'popup-color-btn',
    dotClassName: 'popup-subject-dot',
    onPick: (entry, btn) => colorPopover?.open(entry, btn)
  });
}

export function renderUpNextCard({ els, cachedSchedule, settings = SETTINGS, actionApi = null, now = new Date() }) {
  const next = findNextUpcomingSession(cachedSchedule, settings, now);
  const { nextExam } = computeExamCountdown(cachedSchedule?.exams || [], settings, now);
  const remainingToday = findRemainingClassesToday(cachedSchedule, next, settings, now);

  if (!next && !nextExam) {
    els.upNextCard.hidden = true;
    els.nextExamLine.hidden = true;
    if (els.todayRemainingWrap) {
      els.todayRemainingWrap.hidden = true;
      els.todayRemainingWrap.open = false;
    }
    els.todayRemainingList?.replaceChildren();
    actionApi?.setTitle?.({ title: 'TDTU Schedule Exporter' })?.catch?.(() => {});
    return;
  }

  if (next) {
    els.upNextTop.hidden = false;
    els.upNextName.hidden = false;
    els.upNextMeta.hidden = false;
    const color = colorForClass({ code: next.code, name: next.name }, settings).hex;
    els.upNextCard.style.setProperty('--up-next-color', color);
    els.upNextCard.classList.toggle('is-now', next.state === 'now');
    els.upNextCard.classList.toggle('is-exam', next.kind === 'exam');
    els.upNextCard.classList.toggle('is-exam-only', false);
    els.upNextLabel.textContent = tr(next.kind === 'exam' ? 'popup.upNextExamLabel' : 'popup.upNextClassLabel');
    const badgeText = formatUpNextBadge(next);
    els.upNextBadge.textContent = badgeText;
    els.upNextName.textContent = next.name;
    els.upNextTime.textContent = `${next.startHM}–${next.endHM}`;
    const shiftText = next.kind === 'class' ? formatShiftBadge(next) : '';
    let shiftBadge = els.upNextMeta.querySelector?.('.badge.shift') || null;
    if (shiftText) {
      if (!shiftBadge) {
        shiftBadge = h('span', { class: 'badge shift' });
        els.upNextMeta.insertBefore?.(shiftBadge, els.upNextRoom || null);
      }
      shiftBadge.textContent = shiftText;
      shiftBadge.hidden = false;
    } else if (shiftBadge) {
      shiftBadge.hidden = true;
    }
    if (next.room) {
      els.upNextRoom.hidden = false;
      els.upNextRoom.textContent = formatRoomLabel(next.room, settings);
    } else {
      els.upNextRoom.hidden = true;
    }
    const tipParts = [next.name, `${next.startHM}–${next.endHM}`, next.room, badgeText].filter(Boolean);
    actionApi?.setTitle?.({ title: 'TDTU · ' + tipParts.join(' · ') })?.catch?.(() => {});
  } else {
    els.upNextTop.hidden = true;
    els.upNextName.hidden = true;
    els.upNextMeta.hidden = true;
    const color = colorForClass({ code: nextExam.code, name: nextExam.name }, settings).hex;
    els.upNextCard.style.setProperty('--up-next-color', color);
    els.upNextCard.classList.toggle('is-now', false);
    els.upNextCard.classList.toggle('is-exam', true);
    els.upNextCard.classList.toggle('is-exam-only', true);
  }

  if (els.todayRemainingWrap && els.todayRemainingToggle && els.todayRemainingList) {
    if (remainingToday.length > 0) {
      els.todayRemainingToggle.textContent = remainingToday.length === 1
        ? tr('popup.todayRemainingOne')
        : tr('popup.todayRemainingMany', { count: remainingToday.length });
      els.todayRemainingList.replaceChildren(...remainingToday.map(({ cls, startHM, endHM }) => {
        const row = h('div', { class: 'today-remaining-item' });
        row.style.setProperty('--subject-color', colorForClass(cls, settings).hex);
        const meta = [h('span', { class: 'today-remaining-time', text: `${startHM}–${endHM}` })];
        if (cls.room) meta.push(h('span', { class: 'today-remaining-room', text: formatRoomLabel(cls.room, settings) }));
        row.append(
          h('span', { class: 'today-remaining-dot', 'aria-hidden': 'true' }),
          h('div', { class: 'today-remaining-body' }, [
            h('span', { class: 'today-remaining-name', text: cls.name }),
            h('div', { class: 'today-remaining-meta' }, meta)
          ])
        );
        return row;
      }));
      els.todayRemainingWrap.hidden = false;
    } else {
      els.todayRemainingWrap.hidden = true;
      els.todayRemainingWrap.open = false;
      els.todayRemainingList.replaceChildren();
    }
  }

  if (nextExam) {
    const countdown = formatCountdown(nextExam.daysUntil);
    const examLineText = tr('popup.nextExamLine', { name: nextExam.name, countdown });
    els.nextExamLine.textContent = examLineText;
    els.nextExamLine.hidden = false;
    if (!next) {
      actionApi?.setTitle?.({ title: 'TDTU · ' + examLineText })?.catch?.(() => {});
    }
  } else {
    els.nextExamLine.hidden = true;
  }
  els.upNextCard.hidden = false;
}

export function renderStaleNotice({ els, cachedSchedule, scheduleAlert, settings = SETTINGS, now = new Date() }) {
  if (scheduleAlert?.kind === 'exam-tomorrow') {
    const todayIso = vietnamDate(now);
    const alertDate = typeof scheduleAlert.dateIso === 'string' ? scheduleAlert.dateIso : '';
    if (!alertDate || alertDate >= todayIso) {
      const daysUntil = alertDate === todayIso ? 0 : Number(scheduleAlert.daysUntil);
      const key = daysUntil <= 0 ? 'popup.examTodayBanner' : 'popup.examTomorrowBanner';
      els.staleCacheText.textContent = tr(key, { name: scheduleAlert.name || '' });
      els.staleCacheNotice.classList.add('is-exam-alert');
      els.staleCacheNotice.classList.remove('is-changes-alert');
      if (els.staleCacheRefreshBtn) els.staleCacheRefreshBtn.hidden = true;
      els.staleCacheNotice.hidden = false;
      return;
    }
  }

  if (scheduleAlert?.kind === 'changes' && Number(scheduleAlert.total) > 0) {
    els.staleCacheText.textContent = tr('popup.changesBanner', { details: scheduleAlert.summary || String(scheduleAlert.total) });
    els.staleCacheNotice.classList.remove('is-exam-alert');
    els.staleCacheNotice.classList.add('is-changes-alert');
    if (els.staleCacheRefreshBtn) {
      els.staleCacheRefreshBtn.textContent = tr('popup.changesReviewBtn');
      els.staleCacheRefreshBtn.hidden = false;
    }
    els.staleCacheNotice.hidden = false;
    return;
  }

  els.staleCacheNotice.classList.remove('is-exam-alert', 'is-changes-alert');
  if (els.staleCacheRefreshBtn) {
    els.staleCacheRefreshBtn.textContent = tr('popup.staleCacheRefresh');
    els.staleCacheRefreshBtn.hidden = false;
  }

  const freshnessDays = Number(settings?.freshnessDays) || 0;
  if (freshnessDays <= 0) {
    els.staleCacheNotice.hidden = true;
    return;
  }
  const thresholdMs = freshnessDays * 86400000;
  const nowMs = now instanceof Date ? now.getTime() : (Number(now) || Date.now());
  const updatedAt = cachedSchedule?.classesUpdatedAt ?? cachedSchedule?.updatedAt;
  const ageMs = updatedAt > 0 ? Math.max(0, nowMs - updatedAt) : -1;
  const cacheIsStale = ageMs >= thresholdMs;
  const alertIsStale = scheduleAlert?.kind === 'stale';
  if (!cacheIsStale && !alertIsStale) {
    els.staleCacheNotice.hidden = true;
    return;
  }
  const days = cacheIsStale
    ? Math.max(1, Math.floor(ageMs / 86400000))
    : Math.max(1, Math.floor(Number(scheduleAlert?.daysOld) || freshnessDays));
  els.staleCacheText.textContent = tr('popup.staleCacheBanner', { days });
  els.staleCacheNotice.hidden = false;
}

function renderPopupClassCard(cls, { conflict = false, examClash = null, colorPopover = null, settings = SETTINGS } = {}) {
  const pt = PERIOD_TIMES[cls.periodStart] || { s: '?', e: '?' };
  const pte = PERIOD_TIMES[cls.periodEnd] || pt;
  const card = h('div', { class: 'class-card' + (conflict || examClash ? ' is-conflict' : '') });
  card.style.setProperty('--subject-color', colorForClass(cls, settings).hex);

  const day = scheduleDayNames()[cls.dayOfWeek] || 'N/A';
  const dayLabel = day + (cls.exactDate ? ' (' + fmtShortIso(cls.exactDate) + ')' : '');
  const meta = h('div', { class: 'class-meta' }, [
    h('span', { class: 'badge day', text: dayLabel }),
    h('span', { class: 'badge time', text: pt.s + '–' + pte.e + tr('common.periodRange', { from: cls.periodStart, to: cls.periodEnd }) })
  ]);
  const shiftText = formatShiftBadge(cls);
  if (shiftText) meta.appendChild(h('span', { class: 'badge shift', text: shiftText }));

  if (cls.room) meta.appendChild(h('span', { class: 'badge room', text: formatRoomLabel(cls.room, settings) }));
  if (cls.group) meta.appendChild(h('span', { class: 'badge group', text: cls.group }));
  if (cls.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(cls.note)]));

  const subjectNote = findSubjectEntry(cls.code, settings)?.note;
  if (subjectNote) meta.appendChild(h('span', { class: 'badge subject-note', text: subjectNote }));

  if (conflict) {
    meta.appendChild(h('span', { class: 'badge conflict' }, [uiIcon('conflict'), document.createTextNode(tr('popup.conflictBadge'))]));
  }
  if (examClash) {
    meta.appendChild(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.classExamConflict', { name: examClash.exam.name, from: examClash.fromHM, to: examClash.toHM })
    }));
  }

  card.append(h('div', { class: 'class-name' }, [popupColorDot(cls, colorPopover), h('span', { text: cls.name })]), meta);
  return card;
}

function renderPopupExamCard(exam, { clash = null, examOverlap = false, showDate = d => String(d || '').slice(0, 10), colorPopover = null, settings = SETTINGS } = {}) {
  const card = h('div', { class: 'class-card' + ((clash || examOverlap) ? ' is-conflict' : '') });
  card.style.setProperty('--subject-color', colorForClass(exam, settings).hex);

  const sameDay = exam.start.slice(0, 10) === exam.end.slice(0, 10);
  const time = exam.start.slice(11, 16) + '–' + (sameDay ? '' : showDate(exam.end) + ' ') + exam.end.slice(11, 16);
  const meta = h('div', { class: 'class-meta' }, [
    h('span', { class: 'badge day', text: showDate(exam.start) }),
    h('span', { class: 'badge time', text: time })
  ]);

  if (exam.room) meta.appendChild(h('span', { class: 'badge room', text: formatRoomLabel(exam.room, settings) }));
  if (exam.group) meta.appendChild(h('span', { class: 'badge group', text: exam.group }));
  if (exam.seat) meta.appendChild(h('span', { class: 'badge group', text: tr('exam.seatBadge', { seat: exam.seat }) }));
  if (exam.note) meta.appendChild(h('span', { class: 'badge note' }, [uiIcon('alert'), document.createTextNode(exam.note)]));

  const subjectNote = findSubjectEntry(exam.code, settings)?.note;
  if (subjectNote) meta.appendChild(h('span', { class: 'badge subject-note', text: subjectNote }));

  if (examOverlap) {
    meta.appendChild(h('span', {
      class: 'badge conflict'
    }, [uiIcon('conflict'), document.createTextNode(tr('exam.overlapBadge'))]));
  }
  if (clash) {
    meta.appendChild(h('span', {
      class: 'badge exam-clash',
      text: tr('popup.examClassConflict', { name: clash.cls.name, from: clash.fromHM, to: clash.toHM })
    }));
  }

  card.append(h('div', { class: 'class-name' }, [popupColorDot(exam, colorPopover), h('span', { text: exam.name })]), meta);
  return card;
}

function syncHiddenNote(classListEl, hiddenCount, messageKey) {
  const parent = classListEl.parentElement;
  let hb = document.getElementById('hiddenNote');
  if (!hb) {
    hb = h('div', { id: 'hiddenNote', class: 'hidden-note' });
    parent.insertBefore(hb, classListEl);
  } else if (hb.parentElement !== parent || hb.nextElementSibling !== classListEl) {
    parent.insertBefore(hb, classListEl);
  }
  const count = Math.max(0, hiddenCount || 0);
  hb.hidden = !count;
  hb.textContent = count ? tr(messageKey, { count }) : '';
}

export function renderPopupExamView({ els, exams, totalCount, cachedSchedule, settings = SETTINGS, isReadingSchedule, colorPopover }) {
  const hidden = totalCount - exams.length;
  els.countBadge.textContent = exams.length;
  els.scheduleLabelText.dataset.i18n = 'exam.title';
  els.scheduleLabelText.textContent = tr('exam.title');
  els.scheduleLabelSuffix.textContent = '';
  els.classList.setAttribute('aria-label', tr('exam.listLabel'));
  const examOverlaps = findExamOverlaps(exams);
  const examOverlapSet = indexExamOverlaps(examOverlaps);
  els.overlapWarn.replaceChildren();
  if (examOverlaps.length) {
    const key = examOverlaps.length === 1 ? 'exam.overlapBanner' : 'exam.overlapBannerPlural';
    els.overlapWarn.appendChild(h('strong', { text: tr(key, { count: examOverlaps.length }) }));
    els.overlapWarn.appendChild(h('div', { class: 'conflict-ranges' }, examOverlaps.slice(0, 4).map(ov =>
      h('span', { text: `${ov.dateIso} ${ov.fromHM}–${ov.toHM}: ${ov.a.name} ↔ ${ov.b.name}` })
    )));
    els.overlapWarn.hidden = false;
  } else {
    els.overlapWarn.hidden = true;
  }
  els.colorHint.hidden = true;
  syncHiddenNote(els.classList, hidden, 'exam.hiddenCount');

  els.exportICS.disabled = isReadingSchedule || !exams.length;
  els.exportExcel.disabled = isReadingSchedule || !exams.length;
  els.exportPNG.hidden = true;
  els.exportPNG.disabled = true;
  els.downloadBtn.disabled = isReadingSchedule || !exams.length;

  const list = document.createDocumentFragment();
  const fmt = getDateFormatters().examDate;
  const showDate = datetime => fmt.format(new Date(datetime + 'Z'));
  const { byExam: clashByExam } = indexExamClassOverlaps(
    findExamClassOverlaps(exams, cachedSchedule?.classes || [], settings, dateCutoff(settings))
  );
  for (const exam of exams) {
    list.appendChild(renderPopupExamCard(exam, {
      clash: clashByExam.get(exam) || null,
      examOverlap: examOverlapSet.has(exam),
      showDate,
      colorPopover,
      settings
    }));
  }
  els.classList.replaceChildren(list);
}

export function renderPopupScheduleView({
  els, all, selectedDayKey, cachedSchedule, settings = SETTINGS,
  isReadingSchedule, colorPopover, onSelectDay, onColorsAssigned,
  persistSettings = saveSettings, onSaveError
}) {
  els.classList.setAttribute('aria-label', tr('popup.classListLabel'));
  const data = all.filter(c => !isExcluded(c, null, settings));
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
  els.countBadge.textContent = shown.length;

  const range = all.length ? weekRange(all) : null;
  const fmt = getDateFormatters();
  els.scheduleLabelText.dataset.i18n = 'popup.scheduleLabel';
  els.scheduleLabelText.textContent = tr('popup.scheduleLabel');
  const selectedDate = range && selectedDayKey ? new Date(selectedDayKey + 'T00:00:00Z') : null;
  els.scheduleLabelSuffix.textContent = selectedDate ? ' · ' + fmt.shortDay.format(selectedDate) : '';

  els.exportICS.disabled = isReadingSchedule || !data.length;
  els.exportExcel.disabled = isReadingSchedule || !data.length;
  els.exportPNG.hidden = false;
  els.exportPNG.disabled = isReadingSchedule || !data.length;
  els.downloadBtn.disabled = isReadingSchedule || !data.length;
  if (!data.length && els.exportDialog.open) els.exportDialog.close();

  syncHiddenNote(els.classList, hidden, 'popup.hiddenCount');

  const weekOverlaps = findOverlaps(data);
  const overlaps = selectedDayKey === null ? weekOverlaps : weekOverlaps.filter(({ a }) => classDateIso(a) === selectedDayKey);
  const clashing = renderScheduleConflicts(els.overlapWarn, overlaps, 'popup.conflictHintPopup');
  renderScheduleDays(els.weekStrip, els.classList.id, dayBuckets, range, selectedDayKey, onSelectDay, isReadingSchedule);
  els.allDaysBtn.setAttribute('aria-pressed', String(selectedDayKey === null));
  els.dayViewHint.hidden = selectedDayKey === null;

  const missing = Object.create(null);
  shown.forEach(cls => { if (cls.code && !colorForClass(cls, settings).assigned) missing[cls.code] = cls.name; });
  const missKeys = Object.keys(missing);
  if (missKeys.length) {
    const addBtn = h('button', { type: 'button', class: 'btn-inline-add', text: tr('popup.addToSettings') });
    addBtn.addEventListener('click', async () => {
      if (isAssigningColors || addBtn.disabled) return;
      isAssigningColors = true;
      addBtn.disabled = true;
      try {
        await loadSettings();
        applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
        const nextSettings = toStorageSettings(SETTINGS);
        if (autoAssignSubjectColors(nextSettings, data)) await persistSettings(nextSettings);
        onColorsAssigned?.();
      } catch {
        reportDiagnostic('settings.save-failed');
        onSaveError?.();
      } finally {
        isAssigningColors = false;
        addBtn.disabled = false;
      }
    });
    els.colorHint.replaceChildren(
      document.createTextNode(tr('popup.missingColors', { list: missKeys.map(k => k + ' – ' + missing[k]).join(', ') })),
      addBtn
    );
    els.colorHint.hidden = false;
  } else {
    els.colorHint.hidden = true;
  }

  const { byClass: examClashByClass } = indexExamClassOverlaps(
    findExamClassOverlaps(cachedSchedule?.exams || [], shown, settings, dateCutoff(settings))
  );
  const listFrag = document.createDocumentFragment();
  if (!shown.length && all.length) {
    listFrag.appendChild(h('div', {
      class: 'empty-day-card',
      text: selectedDayKey ? tr('popup.noClassesDay') : tr('popup.allHiddenWeek')
    }));
  }
  shown.forEach(cls => listFrag.appendChild(renderPopupClassCard(cls, {
    conflict: clashing.has(cls),
    examClash: examClashByClass.get(cls) || null,
    colorPopover,
    settings
  })));
  els.classList.replaceChildren(listFrag);
  return { overlapCount: weekOverlaps.length };
}
