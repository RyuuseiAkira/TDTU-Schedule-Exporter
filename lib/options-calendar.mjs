// lib/options-calendar.mjs — Settings Google Calendar credentials, calendar pickers, synced event purge, and sync history.
import { CALENDAR_ID_RE, CLIENT_ID_RE } from './config.mjs';
import { ext } from './shared.mjs';
import { getCurrentLanguage, tr } from './i18n.mjs';

const $ = id => document.getElementById(id);

function formatHistoryTimestamp(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '';
  try {
    const locale = getCurrentLanguage() === 'vi' ? 'vi-VN' : 'en-GB';
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }).format(new Date(num));
  } catch {
    return new Date(num).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function createCalendarSectionController({ scheduleSave, flushSave, showNotice, confirmAction }) {
  let syncHistory = [];
  let lastPurgeScan = null;
  let purgeScanSeq = 0;
  let connTestSeq = 0;
  let redirectCopied = false;
  let connectionVerified = false;
  let hasLoaded = false;

  function invalidateConnTest() {
    connTestSeq++;
    connectionVerified = false;
    setConnStatus('');
    const btn = $('testCalendarConnBtn');
    if (btn && btn.dataset.busy) {
      delete btn.dataset.busy;
      btn.textContent = tr('settings.testConnBtn');
    }
  }

  function setConnStatus(msg, state = '') {
    const el = $('calendarConnStatus');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('is-ok', state === 'ok');
    el.classList.toggle('is-error', state === 'error');
    el.hidden = !msg;
  }

  function syncWizardState() {
    const validClient = CLIENT_ID_RE.test($('clientId').value.trim());
    $('wizardStep1')?.classList.toggle('is-done', redirectCopied || validClient);
    $('wizardStep2')?.classList.toggle('is-done', validClient);
    $('wizardStep3')?.classList.toggle('is-done', validClient);
    $('wizardStep4')?.classList.toggle('is-done', validClient && connectionVerified);
    const testBtn = $('testCalendarConnBtn');
    if (testBtn && !testBtn.dataset.busy) {
      testBtn.disabled = !validClient;
    }
  }

  function validateClientId() {
    const value = $('clientId').value.trim();
    const invalid = !!value && !CLIENT_ID_RE.test(value);
    $('clientIdHint').hidden = !invalid;
    $('clientId').setAttribute('aria-invalid', String(invalid));
    if (invalid) $('clientId').setAttribute('aria-describedby', 'clientIdHint');
    else $('clientId').removeAttribute('aria-describedby');
    syncWizardState();
  }

  function validateCalendarIds() {
    const cal = $('calendarId').value.trim() || 'primary';
    $('calendarId').setAttribute('aria-invalid', String(!CALENDAR_ID_RE.test(cal)));
    const examCal = $('examCalendarId').value.trim();
    $('examCalendarId').setAttribute('aria-invalid', String(!!examCal && !CALENDAR_ID_RE.test(examCal)));
  }

  function resetPurgePreview() {
    purgeScanSeq++;
    lastPurgeScan = null;
    $('executePurgeBtn').hidden = true;
    $('executePurgeBtn').textContent = '';
  }

  function setPurgeStatus(msg, error = false) {
    const el = $('purgeStatus');
    el.textContent = msg;
    el.classList.toggle('is-error', error);
    el.hidden = !msg;
  }

  function renderSyncHistory() {
    const list = $('syncHistoryList');
    const badge = $('historyCountBadge');
    const clearBtn = $('clearHistoryBtn');
    if (!list || !badge || !clearBtn) return;

    const entries = Array.isArray(syncHistory) ? syncHistory : [];
    badge.textContent = String(entries.length);
    clearBtn.disabled = entries.length === 0;

    const frag = document.createDocumentFragment();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'history-empty';
      empty.textContent = tr('settings.historyEmpty');
      frag.appendChild(empty);
    } else {
      entries.forEach(entry => {
        const item = document.createElement('div');
        item.className = 'history-item';
        item.setAttribute('role', 'listitem');

        const head = document.createElement('div');
        head.className = 'history-item-head';

        const isPurge = entry?.action === 'purge';
        const isExam = !isPurge && (entry?.kind === 'exam' || entry?.kind === 'exams');
        const kindBadge = document.createElement('span');
        kindBadge.className = 'history-kind ' + (isPurge ? 'is-purge' : isExam ? 'is-exam' : 'is-class');
        kindBadge.textContent = tr(isPurge ? 'settings.historyKindPurge' : isExam ? 'settings.historyKindExams' : 'settings.historyKindClasses');

        const state = entry?.state === 'cancelled' ? 'cancelled' : entry?.state === 'error' ? 'error' : 'done';
        const statusBadge = document.createElement('span');
        statusBadge.className = 'history-status is-' + state;
        statusBadge.textContent = tr(
          state === 'cancelled' ? 'settings.historyStatusCancelled'
            : state === 'error' ? 'settings.historyStatusError'
            : 'settings.historyStatusDone'
        );

        const timeEl = document.createElement('span');
        timeEl.className = 'history-time';
        timeEl.textContent = formatHistoryTimestamp(entry?.ts);

        head.append(kindBadge, statusBadge, timeEl);

        const meta = document.createElement('div');
        meta.className = 'history-item-meta';
        const counts = entry?.counts || {};
        const countsEl = document.createElement('span');
        countsEl.className = 'history-counts';
        countsEl.textContent = isPurge
          ? tr('settings.historyPurgeCount', { deleted: Number(counts.deleted) || 0 })
          : tr('settings.historyCounts', {
            created: Number(counts.created) || 0,
            updated: Number(counts.updated) || 0,
            deleted: Number(counts.deleted) || 0
          });
        meta.appendChild(countsEl);

        if (entry?.calendarId) {
          const calEl = document.createElement('span');
          calEl.className = 'history-cal';
          calEl.textContent = String(entry.calendarId);
          meta.appendChild(calEl);
        }

        item.append(head, meta);
        if (entry?.error) {
          const errEl = document.createElement('div');
          errEl.className = 'history-item-error';
          errEl.textContent = String(entry.error);
          item.appendChild(errEl);
        }
        frag.appendChild(item);
      });
    }
    list.replaceChildren(frag);
  }

  async function loadSyncHistory() {
    try {
      const res = await ext.storage.local.get('syncHistory');
      syncHistory = Array.isArray(res?.syncHistory) ? res.syncHistory : [];
    } catch {
      syncHistory = [];
    }
    renderSyncHistory();
  }

  function setSyncHistory(entries) {
    syncHistory = Array.isArray(entries) ? entries : [];
    renderSyncHistory();
  }

  async function openCalendarPicker({ btnId, inputId, rowId, pickerId }) {
    const btn = $(btnId);
    const original = tr('settings.browseCalendars');
    btn.disabled = true;
    btn.textContent = tr('settings.loadingCalendars');
    try {
      await flushSave({ silent: true });
      const res = await ext.runtime.sendMessage({ type: 'calendar:list' });
      if (!res || res.error || !Array.isArray(res.calendars)) {
        throw new Error(res?.error || tr('settings.calendarsFailed'));
      }
      const picker = $(pickerId);
      picker.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = tr('settings.pickCalendar');
      picker.appendChild(placeholder);
      const current = $(inputId).value.trim();
      res.calendars.forEach(cal => {
        const opt = document.createElement('option');
        opt.value = cal.id;
        opt.textContent = cal.primary ? cal.summary + ' (primary)' : cal.summary;
        if (cal.id === current) opt.selected = true;
        picker.appendChild(opt);
      });
      $(rowId).hidden = false;
      picker.focus();
    } catch (err) {
      showNotice(err.message || tr('settings.calendarsFailed'), true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function bindPicker(btnId, inputId, rowId, pickerId) {
    $(btnId).addEventListener('click', () => openCalendarPicker({ btnId, inputId, rowId, pickerId }));
    $(pickerId).addEventListener('change', () => {
      const chosen = $(pickerId).value;
      if (!chosen) return;
      $(inputId).value = chosen;
      invalidateConnTest();
      validateCalendarIds();
      syncWizardState();
      resetPurgePreview();
      setPurgeStatus('');
      flushSave();
    });
  }

  $('clientId').addEventListener('input', () => {
    invalidateConnTest();
    validateClientId();
    scheduleSave();
  });
  for (const id of ['calendarId', 'examCalendarId']) {
    $(id).addEventListener('input', () => {
      invalidateConnTest();
      validateCalendarIds();
      syncWizardState();
      resetPurgePreview();
      setPurgeStatus('');
      scheduleSave();
    });
  }

  bindPicker('browseCalendars', 'calendarId', 'calendarPickerRow', 'calendarPicker');
  bindPicker('browseExamCalendars', 'examCalendarId', 'examCalendarPickerRow', 'examCalendarPicker');

  $('createCalendarBtn')?.addEventListener('click', async () => {
    const btn = $('createCalendarBtn');
    btn.disabled = true;
    btn.textContent = tr('settings.creatingCalendar');
    try {
      await flushSave({ silent: true });
      const res = await ext.runtime.sendMessage({ type: 'calendar:create', summary: 'TDTU Schedule' });
      if (!res || res.error || !res.calendar?.id) {
        throw new Error(res?.error || tr('settings.calendarsFailed'));
      }
      $('calendarId').value = res.calendar.id;
      invalidateConnTest();
      validateCalendarIds();
      syncWizardState();
      resetPurgePreview();
      setPurgeStatus('');
      const ok = await flushSave({ silent: true });
      if (ok) showNotice(tr('settings.calendarCreated', { name: res.calendar.summary || 'TDTU Schedule' }));
    } catch (err) {
      showNotice(err?.message || tr('settings.calendarsFailed'), true);
    } finally {
      btn.disabled = false;
      btn.textContent = tr('settings.createCalendarBtn');
    }
  });

  const copyTimers = new WeakMap();

  async function copyRedirectUri(btn, defaultKey) {
    try {
      await navigator.clipboard.writeText($('redirect').value);
    } catch {
      showNotice(tr('settings.copyFailed'), true);
      return;
    }
    redirectCopied = true;
    syncWizardState();
    const prevTimer = copyTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);
    btn.textContent = tr('common.copied');
    const baseMsg = tr('settings.copied');
    const suffix = $('saved')?.textContent === baseMsg ? '\u00A0' : '';
    showNotice(baseMsg + suffix);
    copyTimers.set(btn, setTimeout(() => {
      copyTimers.delete(btn);
      btn.textContent = tr(defaultKey);
    }, 1200));
  }

  $('copyRedirect').addEventListener('click', () => copyRedirectUri($('copyRedirect'), 'common.copy'));
  $('wizardCopyRedirectBtn')?.addEventListener('click', () => copyRedirectUri($('wizardCopyRedirectBtn'), 'settings.wizardCopyUriBtn'));

  $('testCalendarConnBtn')?.addEventListener('click', async () => {
    const seq = ++connTestSeq;
    const btn = $('testCalendarConnBtn');
    btn.dataset.busy = '1';
    btn.disabled = true;
    btn.textContent = tr('settings.testingConn');
    setConnStatus(tr('settings.testingConn'));
    try {
      await flushSave({ silent: true });
      if (seq !== connTestSeq) return;
      const calId = $('calendarId').value.trim() || 'primary';
      const res = await ext.runtime.sendMessage({ type: 'calendar:test', calendarId: calId });
      if (seq !== connTestSeq) return;
      if (!res || res.error || !res.ok) {
        throw new Error(res?.error || tr('settings.connFailed'));
      }
      connectionVerified = true;
      setConnStatus(tr('settings.connSuccess', { summary: res.summary, tz: res.timeZone }), 'ok');
      showNotice(tr('settings.connSuccess', { summary: res.summary, tz: res.timeZone }));
    } catch (err) {
      if (seq !== connTestSeq) return;
      connectionVerified = false;
      setConnStatus(err?.message || tr('settings.connFailed'), 'error');
    } finally {
      if (seq === connTestSeq) {
        delete btn.dataset.busy;
        btn.textContent = tr('settings.testConnBtn');
        syncWizardState();
      }
    }
  });

  $('purgeScope').addEventListener('change', () => { resetPurgePreview(); setPurgeStatus(''); });
  $('purgeKind').addEventListener('change', () => { resetPurgePreview(); setPurgeStatus(''); });

  $('scanPurgeBtn').addEventListener('click', async () => {
    const seq = ++purgeScanSeq;
    const btn = $('scanPurgeBtn');
    const execBtn = $('executePurgeBtn');
    lastPurgeScan = null;
    btn.disabled = true;
    execBtn.hidden = true;
    execBtn.textContent = '';
    setPurgeStatus(tr('settings.purgeScanning'));
    try {
      await flushSave({ silent: true });
      if (seq !== purgeScanSeq) return;
      const scope = $('purgeScope').value;
      const kind = $('purgeKind').value;
      const res = await ext.runtime.sendMessage({ type: 'sync:purgePreview', scope, kind });
      if (seq !== purgeScanSeq) return;
      if (!res || res.error) throw new Error(res?.error || tr('settings.calendarsFailed'));
      const total = Number(res.total) || 0;
      if (!total) {
        resetPurgePreview();
        setPurgeStatus(tr('settings.purgeNoneFound'));
        return;
      }
      lastPurgeScan = { scope, kind, total, perCalendar: res.perCalendar, seq };
      setPurgeStatus(tr('settings.purgeFoundCount', { count: total }));
      execBtn.textContent = tr('settings.purgeExecuteBtn', { count: total });
      execBtn.hidden = false;
    } catch (err) {
      if (seq !== purgeScanSeq) return;
      resetPurgePreview();
      setPurgeStatus(err.message || tr('settings.calendarsFailed'), true);
    } finally {
      btn.disabled = false;
    }
  });

  $('executePurgeBtn').addEventListener('click', async () => {
    if (!lastPurgeScan || !lastPurgeScan.total || lastPurgeScan.seq !== purgeScanSeq) return;
    const scan = lastPurgeScan;
    const confirmed = await confirmAction({
      title: tr('settings.purgeTitle'),
      message: tr('settings.purgeConfirm', { count: scan.total }),
      confirmLabel: tr('settings.purgeExecuteBtn', { count: scan.total })
    });
    if (!confirmed || lastPurgeScan !== scan || scan.seq !== purgeScanSeq) return;
    const scanBtn = $('scanPurgeBtn');
    const execBtn = $('executePurgeBtn');
    scanBtn.disabled = true;
    execBtn.disabled = true;
    setPurgeStatus(tr('settings.purgeRunning'));
    try {
      const res = await ext.runtime.sendMessage({
        type: 'sync:purge',
        scope: scan.scope,
        kind: scan.kind,
        perCalendar: scan.perCalendar
      });
      if (!res || res.error) throw new Error(res?.error || tr('settings.calendarsFailed'));
      const deleted = Number(res.deleted) || 0;
      resetPurgePreview();
      setPurgeStatus(tr('settings.purgeDone', { count: deleted }));
      showNotice(tr('settings.purgeDone', { count: deleted }));
    } catch (err) {
      setPurgeStatus(err.message || tr('settings.calendarsFailed'), true);
    } finally {
      scanBtn.disabled = false;
      execBtn.disabled = false;
    }
  });

  $('clearHistoryBtn').addEventListener('click', async () => {
    try {
      const res = await ext.runtime?.sendMessage?.({ type: 'history:clear' }).catch(() => null);
      if (!res || !res.cleared) {
        await ext.storage.local.remove('syncHistory');
      }
    } catch {
      await ext.storage.local.remove('syncHistory').catch(() => {});
    }
    syncHistory = [];
    renderSyncHistory();
    showNotice(tr('settings.historyCleared'));
  });

  function initRedirectUrl() {
    $('redirect').value = ext.identity.getRedirectURL();
  }

  function load(s, { resetVerification = false } = {}) {
    const nextClientId = String(s.clientId || '').trim();
    const nextCalendarId = String(s.calendarId || 'primary').trim() || 'primary';
    const nextExamCalendarId = String(s.examCalendarId || '').trim();
    const prevClientId = $('clientId').value.trim();
    const prevCalendarId = $('calendarId').value.trim() || 'primary';
    const prevExamCalendarId = $('examCalendarId').value.trim();
    const calendarChanged = !hasLoaded || resetVerification ||
      nextClientId !== prevClientId ||
      nextCalendarId !== prevCalendarId ||
      nextExamCalendarId !== prevExamCalendarId;
    hasLoaded = true;

    $('clientId').value = nextClientId;
    $('calendarId').value = nextCalendarId;
    $('examCalendarId').value = nextExamCalendarId;
    if (calendarChanged) {
      invalidateConnTest();
      resetPurgePreview();
      setPurgeStatus('');
    }
    validateClientId();
    validateCalendarIds();
    const wizard = $('oauthWizard');
    if (wizard && calendarChanged) wizard.open = !CLIENT_ID_RE.test(nextClientId);
  }

  function render() {
    renderSyncHistory();
  }

  function getValues() {
    return {
      clientId: $('clientId').value.trim(),
      calendarId: $('calendarId').value.trim() || 'primary',
      examCalendarId: $('examCalendarId').value.trim()
    };
  }

  function getClientId() {
    return $('clientId').value.trim();
  }

  return { initRedirectUrl, load, render, getValues, getClientId, loadSyncHistory, setSyncHistory };
}
