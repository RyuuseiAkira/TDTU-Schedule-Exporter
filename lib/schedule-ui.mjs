// lib/schedule-ui.mjs — shared Intl date/age/countdown/room formatters, color dot, export wiring, 7-day strip, conflict banner, and accessible dialog/segmented helpers.
import { classDateIso, ext, h, offsetCalendarDate, parseRoomInfo, SETTINGS } from './shared.mjs';
import { classCount, getCurrentLanguage, tr } from './i18n.mjs';
import { downloadFile, generateCSV, generateICS, weekRange } from './export.mjs';
import { downloadBlob, renderTimetablePngBlob } from './timetable-png.mjs';

const DATE_FMT_CACHE = Object.create(null);

export function getDateFormatters(language = getCurrentLanguage()) {
  const locale = language === 'vi' ? 'vi-VN' : 'en-GB';
  if (!DATE_FMT_CACHE[locale]) {
    DATE_FMT_CACHE[locale] = {
      shortDay: new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }),
      weekdayShort: new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }),
      longDate: new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
      numericDate: new Intl.DateTimeFormat(locale, { timeZone: 'UTC' }),
      fullRange: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      shortRange: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      examDate: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    };
  }
  return DATE_FMT_CACHE[locale];
}

export function fmtShortIso(iso) {
  const [, m, d] = iso.split('-');
  return d + '/' + m;
}

export function scheduleDayNames(language = getCurrentLanguage()) {
  return [
    tr('day.sun', null, language), tr('day.mon', null, language), tr('day.tue', null, language),
    tr('day.wed', null, language), tr('day.thu', null, language), tr('day.fri', null, language),
    tr('day.sat', null, language)
  ];
}

export function formatAge(ts, now = Date.now()) {
  const mins = Number.isFinite(ts) ? Math.max(0, Math.round((now - ts) / 60000)) : 0;
  if (mins < 1) return tr('common.ageJustNow');
  if (mins < 60) return tr('common.ageMinutes', { count: mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return tr('common.ageHours', { count: hours });
  const days = Math.round(hours / 24);
  return tr('common.ageDays', { count: days });
}

export function formatCountdown(daysUntil) {
  if (daysUntil <= 0) return tr('exam.countdownToday');
  if (daysUntil === 1) return tr('exam.countdownTomorrow');
  return tr('exam.countdownDays', { days: daysUntil });
}

export function formatRoomText(room, showHelper = Boolean(SETTINGS.showRoomHelper)) {
  const text = room || '';
  if (!text || !showHelper) return { text, hint: '' };
  const info = parseRoomInfo(text);
  if (!info?.label || (info.online && /\bonline\b/i.test(text))) {
    return { text, hint: '' };
  }
  return { text, hint: info.label };
}

export function createColorDotButton(item, { className = 'agenda-color-btn', dotClassName = 'agenda-subject-dot', onPick } = {}) {
  const hasCode = Boolean(item?.code);
  const label = hasCode ? tr('collection.changeColorTitle', { code: item.code }) : tr('collection.subjectColor');
  const btn = h('button', {
    type: 'button',
    class: className,
    'aria-label': label,
    title: label
  }, [h('span', { class: dotClassName, 'aria-hidden': 'true' })]);
  if (hasCode) {
    btn.addEventListener('click', event => {
      event.stopPropagation();
      onPick?.(item, btn);
    });
  } else {
    btn.disabled = true;
  }
  return btn;
}

export function bindExportActions({ dialog, icsBtn, csvBtn, pngBtn, getContext, onStatus } = {}) {
  function exportTabular(format) {
    const ctx = getContext?.(format);
    const items = ctx?.items;
    if (!Array.isArray(items) || !items.length) return;
    const isExam = Boolean(ctx.isExam);
    const settings = ctx.settings || SETTINGS;
    const kind = isExam ? 'exam' : 'class';
    const prefix = isExam ? 'tdtu-lichthi.' : 'tdtu-lichhoc.';
    dialog?.close?.();
    if (format === 'ics') {
      downloadFile(prefix + 'ics', generateICS(items, settings, kind), 'text/calendar;charset=utf-8');
      onStatus?.('success', tr('popup.exportedIcs'));
    } else {
      downloadFile(prefix + 'csv', '\uFEFF' + generateCSV(items, settings, kind), 'text/csv;charset=utf-8');
      onStatus?.('success', tr('popup.exportedCsv'));
    }
  }

  icsBtn?.addEventListener('click', () => exportTabular('ics'));
  csvBtn?.addEventListener('click', () => exportTabular('csv'));
  pngBtn?.addEventListener('click', async () => {
    const ctx = getContext?.('png');
    const items = ctx?.items;
    if (!ctx || ctx.isExam || !Array.isArray(items) || !items.length) return;
    dialog?.close?.();
    const settings = ctx.settings || SETTINGS;
    const range = ctx.range || weekRange(items);
    const lang = ctx.settings && ctx.settings !== SETTINGS && ctx.settings.language
      ? ctx.settings.language
      : getCurrentLanguage();
    const dayNames = scheduleDayNames(lang);
    const dayLabels = [...dayNames.slice(1), dayNames[0]];
    try {
      const blob = await renderTimetablePngBlob({
        classes: items,
        range,
        title: ctx.title || '',
        subtitle: ctx.subtitle || '',
        dayLabels,
        settings,
        theme: ctx.pngTheme
      });
      downloadBlob(`tdtu-week-${range?.from || 'schedule'}.png`, blob);
      onStatus?.('success', tr('popup.exportedPng'));
    } catch (err) {
      onStatus?.('error', tr('common.errorPrefix', { msg: err?.message || 'PNG export failed' }));
    }
  });
}

export function hydrateVersionBadges(root = document) {
  const version = ext?.runtime?.getManifest?.()?.version;
  if (!version || !root?.querySelectorAll) return;
  const label = 'v' + version;
  root.querySelectorAll('.version').forEach(el => {
    el.textContent = label;
  });
}

export function wireSegmentedKeys(buttons) {
  const list = Array.from(buttons || []).filter(Boolean);
  if (list.length < 2) return;
  list.forEach(btn => {
    btn.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const enabled = list.filter(el => !el.disabled && !el.hidden);
      const idx = enabled.indexOf(btn);
      if (idx < 0 || enabled.length < 2) return;
      event.preventDefault();
      const step = event.key === 'ArrowRight' ? 1 : -1;
      enabled[(idx + step + enabled.length) % enabled.length]?.focus();
    });
  });
}

export function groupClassesByDate(data) {
  const map = new Map();
  for (const cls of data) {
    const key = classDateIso(cls);
    let bucket = map.get(key);
    if (!bucket) { bucket = []; map.set(key, bucket); }
    bucket.push(cls);
  }
  return map;
}

export function renderScheduleDays(strip, listId, dayBuckets, range, selectedDay, selectDay, disabled = false) {
  if (!range) { strip.replaceChildren(); return; }
  const fmt = getDateFormatters();
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 7; i++) {
    const key = offsetCalendarDate(range.from, i);
    const date = new Date(key + 'T00:00:00Z');
    const matches = dayBuckets.get(key) || [];
    const day = h('button', {
      type: 'button',
      class: 'week-day' + (matches.length ? ' has-classes' : ''),
      'data-date': key,
      'aria-pressed': String(selectedDay === key),
      'aria-controls': listId
    });
    day.disabled = disabled;
    day.addEventListener('click', () => selectDay(key));
    day.addEventListener('keydown', event => {
      const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const days = Array.from(strip.querySelectorAll('.week-day'));
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 6 : (i + (event.key === 'ArrowRight' ? 1 : -1) + 7) % 7;
      days[next].focus();
    });
    day.setAttribute('aria-label', fmt.longDate.format(date) + ': ' + classCount(matches.length));
    day.setAttribute('title', fmt.numericDate.format(date) + ': ' + classCount(matches.length));
    day.append(
      h('span', { class: 'week-day-name', text: fmt.weekdayShort.format(date) }),
      h('span', { class: 'week-day-date', text: key.slice(8, 10) })
    );
    const dots = h('span', { class: 'week-day-dots' });
    matches.forEach(() => dots.appendChild(h('span', { class: 'week-day-dot' })));
    day.appendChild(dots);
    frag.append(day);
  }
  strip.replaceChildren(frag);
}

export function renderScheduleConflicts(warn, overlaps, hintKey = 'collection.conflictHint') {
  const days = scheduleDayNames();
  const clashing = new Set();
  overlaps.forEach(o => { clashing.add(o.a); clashing.add(o.b); });
  warn.replaceChildren();
  if (overlaps.length) {
    warn.style.display = 'block';
    const countKey = overlaps.length === 1 ? 'popup.conflictCount' : 'popup.conflictCountPlural';
    warn.appendChild(h('strong', { text: tr(countKey, { count: overlaps.length }) }));
    const ranges = new Map();
    overlaps.forEach(o => {
      const iso = classDateIso(o.a);
      const when = (days[o.a.dayOfWeek] || '') + ' ' + fmtShortIso(iso);
      ranges.set(iso + '|' + o.from + '|' + o.to, when + ' · ' + tr('common.periodShort', { from: o.from, to: o.to }));
    });
    const lines = h('div', { class: 'conflict-ranges' });
    ranges.forEach(text => lines.appendChild(h('div', { text })));
    warn.append(lines, h('span', { class: 'conflict-hint', text: tr(hintKey) }));
  } else {
    warn.style.display = 'none';
  }
  return clashing;
}

export function wireExportDialog({ dialog, trigger, primaryBtn, shouldRestoreFocus = () => true }) {
  dialog.addEventListener('close', () => {
    if (shouldRestoreFocus() && !trigger.disabled && !trigger.hidden) {
      trigger.focus({ preventScroll: true });
    }
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) {
      dialog.close();
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = Array.from(dialog.querySelectorAll('button:not(:disabled):not([hidden])'));
    if (!controls.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  return {
    open() {
      dialog.showModal();
      primaryBtn?.focus();
    }
  };
}

export function applyAppearancePrefs(settings = SETTINGS, root = globalThis.document?.documentElement) {
  const pref = settings?.uiTheme;
  let resolvedTheme = 'dark';
  if (pref === 'light') {
    resolvedTheme = 'light';
  } else if (pref === 'system') {
    const prefersLight = Boolean(globalThis.matchMedia?.('(prefers-color-scheme: light)')?.matches);
    resolvedTheme = prefersLight ? 'light' : 'dark';
  }
  const minimal = Boolean(settings?.minimalMode);
  if (root) {
    if (root.dataset) root.dataset.theme = resolvedTheme;
    root.classList?.toggle?.('minimal-mode', minimal);
  }
  return { resolvedTheme, minimal };
}

export function bindSystemThemeListener(getSettings, root = globalThis.document?.documentElement) {
  const mq = globalThis.matchMedia?.('(prefers-color-scheme: light)');
  if (!mq) return () => {};
  const onChange = () => {
    const current = typeof getSettings === 'function' ? getSettings() : SETTINGS;
    if (current?.uiTheme === 'system') applyAppearancePrefs(current, root);
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  if (typeof mq.addListener === 'function') {
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }
  return () => {};
}
