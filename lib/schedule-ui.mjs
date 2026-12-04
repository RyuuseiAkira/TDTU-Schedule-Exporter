// lib/schedule-ui.mjs — shared Intl date formatters, 7-day strip, conflict banner, and accessible export dialog.
import { classDateIso, h, offsetCalendarDate } from './shared.mjs';
import { classCount, getCurrentLanguage, tr } from './i18n.mjs';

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
    const controls = Array.from(dialog.querySelectorAll('button:not(:disabled)'));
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
