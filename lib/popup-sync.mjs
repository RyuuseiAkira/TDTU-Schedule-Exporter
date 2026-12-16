// lib/popup-sync.mjs — popup sync controller: hydrates activeJobId from storage.local.syncJob and manages start/cancel UI.
import { ext, h, loadSettings, markUIFeedback, SETTINGS } from './shared.mjs';
import { applyLanguage, tr } from './i18n.mjs';
import { buildGoogleEvents, buildGoogleExamEvents } from './export.mjs';
import { newJobId, recoverExpiredSyncJob } from './schedule-ui.mjs';

const RUNNING_MAX_AGE_MS = 5 * 60 * 1000;
const FINISHED_MAX_AGE_MS = 10 * 60 * 1000;

export function createPopupSyncController({ els, getState, onSyncRunningChange, setStatus, onSettingsRefreshed }) {
  let activeJobId = null;
  let starting = false;

  function isRunning() {
    return els.syncStatusEl.dataset.syncState === 'running';
  }

  function setSyncUI(state, msg) {
    const previousState = els.syncStatusEl.dataset.syncState;
    const running = state === 'running';
    els.syncStatusEl.dataset.syncState = state;
    els.syncStatusEl.className = 'sync-status ' + (state === 'cancelled' ? 'idle' : state);
    els.syncStatusEl.replaceChildren(
      running ? h('div', { class: 'spinner' }) : h('span', { text: state === 'done' ? '✓' : '!' }),
      h('span', { class: 'msg', text: msg })
    );
    els.syncStatusEl.hidden = false;

    const { examSchedule, scheduleRange, visibleExams, settings } = getState();
    const s = settings || SETTINGS;
    els.syncGoogleBtn.disabled = running || (examSchedule ? !examSchedule.complete || !visibleExams().length : !scheduleRange);
    els.cancelSyncBtn.hidden = !running;
    els.fetchBtn.disabled = running;
    els.staleCacheRefreshBtn.disabled = running;
    onSyncRunningChange?.(running);

    els.syncGoogleBtn.replaceChildren();
    if (running) {
      els.syncGoogleBtn.append(h('div', { class: 'spinner' }), document.createTextNode(' ' + tr('sync.syncing')));
    } else {
      activeJobId = null;
      els.syncGoogleBtn.textContent = s.clientId ? tr('popup.syncGoogleBtn') : tr('popup.connectGoogleBtn');
    }

    if (previousState !== state) {
      markUIFeedback(els.syncStatusEl);
      const motion = s.animateMascot !== false && !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
      els.syncStatusEl.scrollIntoView?.({ block: 'nearest', behavior: motion ? 'smooth' : 'auto' });
    }
  }

  function showSyncStatus(s, { fromJob = false } = {}) {
    if (!s || !s.state) return;
    const now = Date.now();
    const ts = Number(s.ts) || 0;
    const age = ts > 0 ? now - ts : 0;

    if (s.state === 'running') {
      if (s.leaseUntil && now > s.leaseUntil) return;
      if (ts > 0 && age > RUNNING_MAX_AGE_MS) return;
      if (s.jobId) activeJobId = s.jobId;
      setSyncUI('running', s.msg || tr('sync.syncing'));
      return;
    }

    if (ts > 0 && (age < 0 || age > FINISHED_MAX_AGE_MS)) return;
    const msg = s.msg || s.summary || (
      s.state === 'cancelled' ? tr('sync.cancelled')
        : s.error ? tr('common.errorPrefix', { msg: s.error })
        : ''
    );
    if (!msg) return;

    const exportVisible = !els.exportBtns.hidden;
    const statusShown = isRunning() || !els.syncStatusEl.hidden;
    if (exportVisible || statusShown) {
      setSyncUI(s.state, msg);
    } else {
      activeJobId = null;
      els.cancelSyncBtn.hidden = true;
      setStatus?.(s.state === 'done' ? 'success' : s.state === 'cancelled' ? 'idle' : 'error', msg);
    }
  }

  function hydrate(stored) {
    const job = stored?.syncJob;
    const status = stored?.syncStatus;

    if (recoverExpiredSyncJob(job)) return;
    if (job?.state === 'running') {
      showSyncStatus({ ...job, msg: job.msg || status?.msg || tr('sync.syncing') }, { fromJob: true });
      return;
    }
    if (job && (!status || (job.ts || 0) >= (status.ts || 0))) {
      showSyncStatus(job, { fromJob: true });
      return;
    }
    if (status) showSyncStatus(status);
  }

  function handleStorageChange(ch) {
    if (ch.syncJob) showSyncStatus(ch.syncJob.newValue, { fromJob: true });
    if (ch.syncStatus) showSyncStatus(ch.syncStatus.newValue);
  }

  function hideStatus() {
    els.syncStatusEl.hidden = true;
    els.cancelSyncBtn.hidden = true;
  }

  els.cancelSyncBtn.addEventListener('click', () => {
    ext.runtime.sendMessage({ type: 'sync:cancel', jobId: activeJobId }).catch(() => {});
  });

  els.syncGoogleBtn.addEventListener('click', async () => {
    if (starting || isRunning() || els.syncGoogleBtn.disabled) return;
    starting = true;
    els.syncGoogleBtn.disabled = true;
    try {
      await loadSettings();
      applyLanguage(SETTINGS.language, SETTINGS.animateMascot);
      onSettingsRefreshed?.();

      const { examSchedule, scheduleData, scheduleRange, visibleData, visibleExams } = getState();
      const exams = examSchedule ? visibleExams() : null;
      if (exams ? !examSchedule.complete || !exams.length : !scheduleData.length) return;
      if (!exams && !scheduleRange) {
        setStatus?.('error', tr('popup.partialWeek'));
        return;
      }
      if (!SETTINGS.clientId) {
        ext.runtime.openOptionsPage();
        return;
      }

      const jobId = newJobId('popup');
      activeJobId = jobId;
      setSyncUI('running', tr('sync.openingAuth'));
      const message = exams
        ? {
            type: 'sync:start',
            jobId,
            kind: 'exams',
            tabs: [{ index: 0, termId: examSchedule.termId, examKind: examSchedule.kind,
              complete: examSchedule.complete === true, events: buildGoogleExamEvents(exams, SETTINGS) }]
          }
        : {
            type: 'sync:start',
            jobId,
            kind: 'classWeek',
            complete: false,
            events: buildGoogleEvents(visibleData(), SETTINGS),
            range: scheduleRange
          };

      const result = await Promise.resolve(ext.runtime.sendMessage(message));
      if (!result || result.started !== true) {
        if (result?.started === false && result.reason === 'busy') {
          const cur = await ext.storage?.local?.get?.('syncJob').catch(() => null);
          const job = cur?.syncJob;
          const now = Date.now();
          const ts = Number(job?.ts) || 0;
          const leaseExpired = Boolean(job?.leaseUntil && now > job.leaseUntil);
          const ageExpired = ts > 0 && (now - ts) > RUNNING_MAX_AGE_MS;
          if (job?.state === 'running' && !leaseExpired && !ageExpired) {
            activeJobId = job.jobId || null;
            setSyncUI('running', tr('sync.alreadyRunning'));
          } else {
            if (job?.state) showSyncStatus(job, { fromJob: true });
            if (isRunning()) setSyncUI('error', tr('sync.cannotStart'));
          }
        } else {
          setSyncUI('error', tr('sync.cannotStart'));
        }
      }
    } catch {
      setSyncUI('error', tr('sync.cannotStart'));
    } finally {
      starting = false;
      if (!isRunning()) {
        const { examSchedule, scheduleRange, visibleExams } = getState();
        els.syncGoogleBtn.disabled = examSchedule ? !examSchedule.complete || !visibleExams().length : !scheduleRange;
      }
    }
  });

  return { hydrate, handleStorageChange, hideStatus, isRunning };
}
