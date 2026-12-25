// lib/schedule-ui.mjs — shared Intl date/age/countdown/room formatters, color dot, badges, floating popover positioning, sync job helpers, export wiring, 7-day strip, conflict banner, and accessible dialog/segmented helpers.
import { shiftRangeForClass } from './dates.mjs';
import {
  classDateIso, ext, h, offsetCalendarDate, parseRoomInfo, saveSettings, SETTINGS, toStorageSettings
} from './shared.mjs';
import { classCount, getCurrentLanguage, tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';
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

export function formatRoomText(room, showHelper = Boolean(SETTINGS.showRoomHelper), lang = getCurrentLanguage()) {
  const text = room || '';
  if (!text || !showHelper) return { text, hint: '' };
  const info = parseRoomInfo(text);
  const hint = lang === 'vi' ? info?.labelVi : info?.labelEn;
  if (!hint || (info.online && /\bonline\b/i.test(text))) {
    return { text, hint: '' };
  }
  return { text, hint };
}

export function formatShiftBadge(cls, lang = getCurrentLanguage()) {
  const range = shiftRangeForClass(cls);
  if (!range) return '';
  return range.startShift === range.endShift
    ? tr('common.shiftSingle', { shift: range.startShift }, lang)
    : tr('common.shiftRange', { from: range.startShift, to: range.endShift }, lang);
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
  return Map.groupBy(data, cls => classDateIso(cls));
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
    warn.hidden = false;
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
    warn.hidden = true;
  }
  return clashing;
}

export function bindLightDismissFallback(dialog, onDismiss, { signal } = {}) {
  if (!dialog || typeof onDismiss !== 'function') return;
  if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;
  let pointerDownOutside = false;
  const isOutside = event => {
    const rect = dialog.getBoundingClientRect?.();
    if (!rect) return false;
    return event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom;
  };
  const opts = signal ? { signal } : undefined;
  dialog.addEventListener('pointerdown', event => {
    pointerDownOutside = event.target === dialog && isOutside(event);
  }, opts);
  dialog.addEventListener('pointerup', event => {
    const shouldDismiss = pointerDownOutside && event.target === dialog && isOutside(event);
    pointerDownOutside = false;
    if (shouldDismiss) onDismiss();
  }, opts);
  dialog.addEventListener('pointercancel', () => {
    pointerDownOutside = false;
  }, opts);
}

export function bindSecretReveal({ input, button, showKey, hideKey } = {}) {
  if (!input || !button) {
    return { mask() {}, syncLabels() {} };
  }

  function syncLabels() {
    const revealed = input.type !== 'password';
    const label = tr(revealed ? hideKey : showKey);
    button.setAttribute('aria-pressed', String(revealed));
    button.setAttribute('aria-label', label);
    button.title = label;
    const iconName = revealed ? 'eyeOff' : 'eye';
    const iconHost = button.querySelector?.('[data-icon]');
    if (iconHost) {
      iconHost.dataset.icon = iconName;
      iconHost.replaceChildren(uiIcon(iconName));
    } else {
      button.replaceChildren?.(uiIcon(iconName));
    }
  }

  function mask() {
    input.type = 'password';
    syncLabels();
  }

  button.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    syncLabels();
  });

  syncLabels();
  return { mask, syncLabels };
}

export function wireExportDialog({ dialog, trigger, primaryBtn, shouldRestoreFocus = () => true }) {
  dialog.addEventListener('close', () => {
    if (shouldRestoreFocus() && !trigger.disabled && !trigger.hidden) {
      trigger.focus({ preventScroll: true });
    }
  });
  bindLightDismissFallback(dialog, () => dialog.close());
  return {
    open() {
      dialog.showModal();
      primaryBtn?.focus();
    }
  };
}

export function createConfirmDialog({ dialog, titleEl, messageEl, confirmBtn, cancelBtn } = {}) {
  let pendingFinish = null;

  function confirm({ title = '', message = '', confirmLabel, danger = true } = {}) {
    if (!dialog) return Promise.resolve(false);
    pendingFinish?.(false);

    return new Promise(resolve => {
      let settled = false;
      const ac = new AbortController();
      const { signal } = ac;

      if (titleEl) titleEl.textContent = title;
      if (messageEl) messageEl.textContent = message;
      if (confirmBtn) {
        confirmBtn.textContent = confirmLabel ?? tr('common.confirm');
        confirmBtn.classList?.toggle?.('btn-danger', Boolean(danger));
      }
      dialog.returnValue = '';

      const finish = result => {
        if (settled) return;
        settled = true;
        if (pendingFinish === finish) pendingFinish = null;
        ac.abort();
        dialog.returnValue = '';
        if (dialog.open) dialog.close();
        resolve(Boolean(result));
      };
      pendingFinish = finish;

      dialog.addEventListener('close', () => {
        if (dialog.open) return;
        finish(dialog.returnValue === 'confirm');
      }, { signal });
      dialog.addEventListener('cancel', () => {
        dialog.returnValue = '';
      }, { signal });
      bindLightDismissFallback(dialog, () => {
        dialog.returnValue = '';
        dialog.close();
      }, { signal });

      if (!dialog.open) dialog.showModal();
      cancelBtn?.focus?.();
    });
  }

  return { confirm };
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
  if (!mq || typeof mq.addEventListener !== 'function') return () => {};
  const onChange = () => {
    const current = typeof getSettings === 'function' ? getSettings() : SETTINGS;
    if (current?.uiTheme === 'system') applyAppearancePrefs(current, root);
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

export function buildDiffBadges(diff, currentRoom) {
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

export function createSkipButton(cls, onSkipSession) {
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

export function appendRoomBadges(meta, room, settings) {
  const { text, hint } = formatRoomText(room, Boolean(settings?.showRoomHelper));
  if (!text) return;
  const roomAttrs = { class: 'badge room' };
  if (hint) roomAttrs.title = text + ' — ' + hint;
  meta.appendChild(h('span', roomAttrs, [uiIcon('pin'), document.createTextNode(text)]));
  if (hint) {
    meta.appendChild(h('span', { class: 'badge room-hint', text: hint, title: hint }));
  }
}

export function attachFloatingPopover({
  popover,
  onClose,
  defaultWidth = 260,
  defaultHeight = 110,
  margin = 10,
  gap = 8
} = {}) {
  const nativePopover = typeof popover?.showPopover === 'function';
  let activeAnchor = null;
  let boundDoc = null;
  let boundWin = null;
  let armController = null;
  let toggleController = null;
  let scrollArmed = true;
  let openedScrollX = 0;
  let openedScrollY = 0;
  let rafId = 0;
  let restoreFocusOnToggleClose = false;
  let nativeOpenState = false;

  function isOpen() {
    if (!popover) return false;
    if (nativePopover) {
      if (typeof popover.matches === 'function') {
        try {
          return popover.matches(':popover-open');
        } catch {
          return nativeOpenState;
        }
      }
      return nativeOpenState;
    }
    return !popover.hidden;
  }

  const onDocClick = event => {
    if (!isOpen()) return;
    if (!popover.contains?.(event.target) && !activeAnchor?.contains?.(event.target)) {
      onClose?.(false);
    }
  };
  const onDocKeydown = event => {
    if (event.key !== 'Escape' || !isOpen()) return;
    if (nativePopover) {
      if (!event.defaultPrevented) restoreFocusOnToggleClose = true;
      return;
    }
    event.preventDefault();
    onClose?.(true);
  };
  const onResize = () => {
    if (isOpen()) onClose?.(false);
  };
  const onDocScroll = event => {
    if (!isOpen() || !scrollArmed) return;
    if (event.target && event.target !== boundDoc && popover.contains?.(event.target)) return;
    if (event.target === boundDoc && boundWin && boundWin.scrollX === openedScrollX && boundWin.scrollY === openedScrollY) return;
    onClose?.(false);
  };

  if (nativePopover && typeof popover.addEventListener === 'function') {
    toggleController = new AbortController();
    popover.addEventListener('toggle', event => {
      if (event?.newState === 'open') {
        nativeOpenState = true;
        return;
      }
      if (event?.newState !== 'closed') return;
      const wasOpen = nativeOpenState;
      nativeOpenState = false;
      const restoreFocus = restoreFocusOnToggleClose;
      restoreFocusOnToggleClose = false;
      if (!wasOpen) return;
      disarm();
      onClose?.(restoreFocus);
    }, { signal: toggleController.signal });
  }

  function position(anchor, opts = {}) {
    if (!popover) return { left: margin, top: margin };
    activeAnchor = anchor || null;
    const win = typeof window !== 'undefined' ? window : null;
    const rect = anchor?.getBoundingClientRect?.() || { left: margin, top: margin, bottom: margin, right: margin };
    const pw = popover.offsetWidth || opts.defaultWidth || defaultWidth;
    const ph = popover.offsetHeight || opts.defaultHeight || defaultHeight;
    const vw = win?.innerWidth || 1024;
    const vh = win?.innerHeight || 768;
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - pw - margin));
    const maxTop = Math.max(margin, vh - ph - margin);
    const preferredTop = rect.bottom + gap + ph > vh - margin
      ? rect.top - ph - gap
      : rect.bottom + gap;
    const top = Math.min(Math.max(margin, preferredTop), maxTop);
    if (popover.style) {
      popover.style.left = left + 'px';
      popover.style.top = top + 'px';
    }
    return { left, top };
  }

  function arm() {
    const win = typeof window !== 'undefined' ? window : null;
    const doc = typeof document !== 'undefined' ? document : null;
    openedScrollX = win?.scrollX ?? 0;
    openedScrollY = win?.scrollY ?? 0;
    if (typeof cancelAnimationFrame === 'function' && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (typeof requestAnimationFrame === 'function') {
      scrollArmed = false;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        scrollArmed = true;
      });
    } else {
      scrollArmed = true;
    }
    if (!armController) {
      armController = new AbortController();
      const { signal } = armController;
      boundDoc = doc;
      boundWin = win;
      if (!nativePopover) {
        boundDoc?.addEventListener?.('click', onDocClick, { signal });
      }
      boundDoc?.addEventListener?.('keydown', onDocKeydown, { signal });
      boundDoc?.addEventListener?.('scroll', onDocScroll, { capture: true, signal });
      boundWin?.addEventListener?.('resize', onResize, { signal });
    }
  }

  function disarm() {
    if (typeof cancelAnimationFrame === 'function' && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    activeAnchor = null;
    scrollArmed = true;
    restoreFocusOnToggleClose = false;
    if (armController) {
      armController.abort();
      armController = null;
      boundDoc = null;
      boundWin = null;
    }
  }

  function open(anchor, opts = {}) {
    if (!popover) return { left: margin, top: margin };
    restoreFocusOnToggleClose = false;
    if (nativePopover) {
      if (!isOpen()) popover.showPopover();
      nativeOpenState = true;
    } else {
      popover.hidden = false;
    }
    arm();
    return position(anchor, opts);
  }

  function close() {
    if (!popover) return;
    restoreFocusOnToggleClose = false;
    const currentlyOpen = isOpen();
    if (nativePopover) {
      nativeOpenState = false;
      disarm();
      if (currentlyOpen) {
        try { popover.hidePopover(); } catch {}
      }
    } else {
      popover.hidden = true;
      disarm();
    }
  }

  function destroy() {
    disarm();
    if (toggleController) {
      toggleController.abort();
      toggleController = null;
    }
  }

  return { open, close, position, isOpen, arm, disarm, destroy };
}

export async function clearActionBadgeIf(shouldClear, { fallbackClear = true } = {}) {
  if (!ext.action?.setBadgeText) return;
  if (typeof ext.action.getBadgeText === 'function') {
    let current = '';
    try {
      current = await Promise.resolve(ext.action.getBadgeText({})).catch(() => '');
    } catch {
      current = '';
    }
    if (shouldClear(current)) {
      await Promise.resolve(ext.action.setBadgeText({ text: '' })).catch(() => {});
    }
    return;
  }
  if (fallbackClear) {
    await Promise.resolve(ext.action.setBadgeText({ text: '' })).catch(() => {});
  }
}

export function recoverExpiredSyncJob(syncJob) {
  if (syncJob?.state === 'running' && syncJob.leaseUntil && Date.now() > syncJob.leaseUntil) {
    ext.storage?.local?.set?.({
      syncJob: { ...syncJob, state: 'error', error: 'Worker restarted', leaseUntil: 0 }
    })?.catch?.(() => {});
    return true;
  }
  return false;
}

let jobIdCounter = 0;
export function newJobId(prefix = 'job') {
  const rand = typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : `${++jobIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${Date.now()}-${rand}`;
}

export function snapshotSettings(settings) {
  return JSON.stringify(toStorageSettings(settings));
}

export function createLocalSettingsSaver(initialSettings = null) {
  let lastSavedSnapshot = initialSettings ? snapshotSettings(initialSettings) : '';
  return {
    getSnapshot: () => lastSavedSnapshot,
    setSnapshot: next => {
      lastSavedSnapshot = typeof next === 'string' ? next : snapshotSettings(next);
      return lastSavedSnapshot;
    },
    async save(next = SETTINGS) {
      const prevSnapshot = lastSavedSnapshot;
      lastSavedSnapshot = snapshotSettings(next);
      try {
        const saved = await saveSettings(next);
        lastSavedSnapshot = snapshotSettings(saved);
        return saved;
      } catch (err) {
        lastSavedSnapshot = prevSnapshot;
        throw err;
      }
    }
  };
}
