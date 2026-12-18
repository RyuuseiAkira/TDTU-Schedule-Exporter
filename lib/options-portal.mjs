// lib/options-portal.mjs — shared secret reveal control and Collection & TDTU Account section controller.
import {
  AUTO_RECHECK_HOURS_OPTIONS, DEFAULTS, FRESHNESS_DAYS_OPTIONS, MAX_WEEKS_TO_COLLECT
} from './config.mjs';
import { ext, SETTINGS } from './shared.mjs';
import { bindSecretReveal, formatAge } from './schedule-ui.mjs';
import {
  clearPortalCredentials, getPortalVaultStatus, lockPortalVault, markPortalLoginFailed, savePortalCredentials
} from './portal-vault.mjs';
import { reportDiagnostic } from './diagnostics.mjs';
import { tr } from './i18n.mjs';

export { bindSecretReveal };

const $ = id => document.getElementById(id);

function toPublicSessionSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mssv = typeof raw.mssv === 'string' ? raw.mssv.trim() : '';
  const fullName = typeof raw.fullName === 'string' ? raw.fullName.trim() : '';
  if (!mssv && !fullName) return null;
  return {
    mssv,
    fullName,
    email: typeof raw.email === 'string' ? raw.email.trim() : '',
    hasSecondMajor: Boolean(raw.hasSecondMajor),
    authenticatedAt: Number.isFinite(raw.authenticatedAt) ? raw.authenticatedAt : 0
  };
}

export function createPortalSectionController({
  scheduleSave,
  flushSave,
  cancelPendingSave,
  hasPendingSave,
  showNotice,
  passwordReveal,
  confirmAction,
  authDialog = null
}) {
  let currentSession = null;
  let signingOut = false;

  function syncWeeksControl() {
    const input = $('weeksToCollect');
    const val = input.valueAsNumber;
    const valid = input.checkValidity();
    input.disabled = false;
    input.setAttribute('aria-invalid', String(!valid));
    $('weeksSetting').classList.remove('is-disabled');
    $('weeksDec').disabled = Number.isFinite(val) && val <= 1;
    $('weeksInc').disabled = Number.isFinite(val) && val >= MAX_WEEKS_TO_COLLECT;
  }

  function stepWeeks(delta) {
    const input = $('weeksToCollect');
    if (input.disabled) return;
    const current = Number.isFinite(input.valueAsNumber) ? Math.trunc(input.valueAsNumber) : SETTINGS.weeksToCollect;
    const next = Math.min(MAX_WEEKS_TO_COLLECT, Math.max(1, current + delta));
    input.value = String(next);
    syncWeeksControl();
    scheduleSave();
  }

  function renderFreshnessOptions() {
    const sel = $('freshnessDays');
    if (sel) {
      for (const opt of sel.options) {
        const days = Number(opt.value);
        if (days > 0) {
          opt.textContent = tr('settings.freshnessDays', { days });
        }
      }
    }
    const rSel = $('autoRecheckHours');
    if (rSel) {
      for (const opt of rSel.options) {
        const hours = Number(opt.value);
        if (hours > 0) {
          opt.textContent = tr('settings.autoRecheckEvery', { hours });
        }
      }
    }
  }

  function syncAccountLabels() {
    const statusEl = $('tdtuAccountStatus');
    const dualBadge = $('tdtuAccountDualMajor');
    const signInBtn = $('tdtuAccountSignInBtn');
    const signOutBtn = $('tdtuAccountSignOutBtn');
    if (!statusEl) return;

    if (currentSession) {
      const label = currentSession.fullName && currentSession.mssv
        ? `${currentSession.fullName} (${currentSession.mssv})`
        : (currentSession.fullName || currentSession.mssv);
      statusEl.textContent = tr('account.signedInAs', { name: label });
      statusEl.classList.add('is-signed-in');
      if (dualBadge) dualBadge.hidden = !currentSession.hasSecondMajor;
      if (signInBtn) {
        signInBtn.hidden = true;
        signInBtn.disabled = signingOut;
      }
      if (signOutBtn) {
        signOutBtn.hidden = false;
        signOutBtn.disabled = signingOut;
      }
    } else {
      statusEl.textContent = tr('account.notSignedIn');
      statusEl.classList.remove('is-signed-in');
      if (dualBadge) dualBadge.hidden = true;
      if (signInBtn) {
        signInBtn.hidden = false;
        signInBtn.disabled = signingOut;
      }
      if (signOutBtn) {
        signOutBtn.hidden = true;
        signOutBtn.disabled = signingOut;
      }
    }
  }

  async function renderAccountStatus(sessionOverride) {
    if (sessionOverride !== undefined) {
      currentSession = toPublicSessionSummary(sessionOverride);
      syncAccountLabels();
      return;
    }
    try {
      const res = await ext.runtime?.sendMessage?.({ type: 'tdtu:session' });
      currentSession = res?.authenticated ? toPublicSessionSummary(res.session) : null;
    } catch {
      currentSession = null;
    }
    syncAccountLabels();
  }

  async function renderRecheckStatus() {
    const statusEl = $('autoRecheckStatus');
    if (!statusEl) return;
    let rec = null;
    try {
      const stored = await ext.storage?.local?.get?.('lastAutoRecheck');
      rec = stored?.lastAutoRecheck || null;
    } catch {}
    if (!rec || !rec.ts) {
      statusEl.textContent = tr('settings.recheckNever');
      return;
    }
    const age = formatAge(rec.ts);
    if (rec.status === 'ok') {
      statusEl.textContent = rec.changesCount > 0
        ? tr('settings.recheckFoundChanges', { age, details: rec.summary || String(rec.changesCount) })
        : tr('settings.recheckNoChanges', { age });
    } else if (rec.status === 'skipped') {
      const reasonKey = rec.reason === 'vault_locked'
        ? 'settings.recheckSkippedLocked'
        : 'settings.recheckSkippedAuth';
      statusEl.textContent = tr(reasonKey, { age });
    } else {
      statusEl.textContent = tr('settings.recheckFailed', { age });
    }
  }

  function clearPortalLoginError() {
    const err = $('portalLoginError');
    if (err) err.hidden = true;
    for (const id of ['portalStudentId', 'portalPassword', 'portalPin']) {
      $(id)?.removeAttribute('aria-invalid');
      $(id)?.removeAttribute('aria-describedby');
    }
  }

  function showPortalLoginError(msg, invalidIds = [], focusId = '') {
    const err = $('portalLoginError');
    if (err) {
      err.textContent = msg;
      err.hidden = false;
    }
    for (const id of invalidIds) {
      const el = $(id);
      if (el) {
        el.setAttribute('aria-invalid', 'true');
        el.setAttribute('aria-describedby', 'portalLoginError');
      }
    }
    if (focusId) $(focusId)?.focus();
  }

  async function renderStatus() {
    const badge = $('portalVaultStatus');
    const resumeBtn = $('resumePortalLoginBtn');
    const lockBtn = $('lockPortalVaultBtn');
    const clearBtn = $('clearPortalLoginBtn');
    const passInput = $('portalPassword');
    if (!badge || !lockBtn || !clearBtn || !passInput) return;

    let status;
    try {
      status = await getPortalVaultStatus();
    } catch {
      status = { configured: false, mode: 'none', unlocked: false, studentIdMask: '', failed: false, updatedAt: 0 };
    }

    let label = tr('settings.portalStatusNone');
    if (status.configured) {
      if (status.failed) {
        label = tr('settings.portalStatusFailed', { id: status.studentIdMask });
      } else if (status.mode === 'device') {
        label = tr('settings.portalStatusDevice', { id: status.studentIdMask });
      } else if (status.unlocked) {
        label = tr('settings.portalStatusPinUnlocked', { id: status.studentIdMask });
      } else {
        label = tr('settings.portalStatusPinLocked', { id: status.studentIdMask });
      }
    }
    badge.textContent = label;
    badge.classList.toggle('is-warn', Boolean(status.configured && (status.failed || (status.mode === 'pin' && !status.unlocked))));
    badge.classList.toggle('is-ready', Boolean(status.configured && !status.failed && (status.mode === 'device' || status.unlocked)));

    if (resumeBtn) resumeBtn.hidden = !(status.configured && status.failed === true);
    lockBtn.hidden = !(status.configured && status.mode === 'pin' && status.unlocked);
    clearBtn.hidden = !status.configured;
    passInput.placeholder = tr(status.configured ? 'settings.portalPasswordSavedPlaceholder' : 'settings.portalPasswordPlaceholder');
  }

  function resetFields() {
    $('portalStudentId').value = '';
    $('portalPassword').value = '';
    $('portalPin').value = '';
    passwordReveal?.mask();
    clearPortalLoginError();
  }

  function load(s) {
    $('showPastSemesters').checked = s.showPastSemesters;
    $('weeksToCollect').value = s.weeksToCollect;
    syncWeeksControl();
    $('autoPortalLogin').checked = !!s.autoPortalLogin;
    const freshnessVal = Number(s.freshnessDays);
    $('freshnessDays').value = String(FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays);
    const recheckVal = Number(s.autoRecheckHours);
    if ($('autoRecheckHours')) {
      $('autoRecheckHours').value = String(AUTO_RECHECK_HOURS_OPTIONS.includes(recheckVal) ? recheckVal : DEFAULTS.autoRecheckHours);
    }
    if ($('autoRecheckNotify')) {
      $('autoRecheckNotify').checked = Boolean(s.autoRecheckNotify);
    }
  }

  function render() {
    renderFreshnessOptions();
    renderRecheckStatus();
    syncAccountLabels();
  }

  function getValues() {
    const freshnessVal = Number($('freshnessDays').value);
    const recheckVal = Number($('autoRecheckHours')?.value);
    return {
      showPastSemesters: $('showPastSemesters').checked,
      weeksToCollect: $('weeksToCollect').checkValidity() ? $('weeksToCollect').valueAsNumber : SETTINGS.weeksToCollect,
      autoPortalLogin: $('autoPortalLogin').checked,
      freshnessDays: FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays,
      autoRecheckHours: AUTO_RECHECK_HOURS_OPTIONS.includes(recheckVal) ? recheckVal : DEFAULTS.autoRecheckHours,
      autoRecheckNotify: $('autoRecheckNotify') ? $('autoRecheckNotify').checked : DEFAULTS.autoRecheckNotify
    };
  }

  $('tdtuAccountSignInBtn')?.addEventListener('click', async () => {
    if (signingOut || typeof authDialog?.requestSignIn !== 'function') return;
    const res = await authDialog.requestSignIn();
    if (signingOut) return;
    if (res?.ok) {
      currentSession = toPublicSessionSummary(res.session);
      syncAccountLabels();
      await renderStatus();
      showNotice(tr('settings.accountSignedIn'));
    }
  });

  $('tdtuAccountSignOutBtn')?.addEventListener('click', async () => {
    if (signingOut) return;
    signingOut = true;
    // Clear local UI state immediately before awaiting tdtu:logout.
    currentSession = null;
    syncAccountLabels();
    try {
      await ext.runtime?.sendMessage?.({ type: 'tdtu:logout' })?.catch?.(() => {});
      reportDiagnostic('auth.logout');
      showNotice(tr('account.signedOut'));
    } finally {
      signingOut = false;
      syncAccountLabels();
    }
  });

  $('showPastSemesters').addEventListener('change', () => { flushSave(); });
  $('weeksDec').addEventListener('click', () => stepWeeks(-1));
  $('weeksInc').addEventListener('click', () => stepWeeks(1));
  $('weeksToCollect').addEventListener('input', () => {
    syncWeeksControl();
    if ($('weeksToCollect').checkValidity()) scheduleSave();
  });
  $('weeksToCollect').addEventListener('change', () => {
    syncWeeksControl();
    if ($('weeksToCollect').reportValidity()) flushSave();
  });
  $('freshnessDays').addEventListener('change', () => { flushSave(); });
  $('autoRecheckHours')?.addEventListener('change', () => { flushSave(); });
  $('autoRecheckNotify')?.addEventListener('change', async () => {
    const toggle = $('autoRecheckNotify');
    let permissionDenied = false;
    if (toggle.checked && typeof ext.permissions?.request === 'function') {
      try {
        const granted = await ext.permissions.request({ permissions: ['notifications'] });
        if (!granted) {
          permissionDenied = true;
          toggle.checked = false;
          showNotice(tr('settings.notifPermissionDenied'), true);
        }
      } catch {
        permissionDenied = true;
        toggle.checked = false;
        showNotice(tr('settings.notifPermissionDenied'), true);
      }
    }
    flushSave({ silent: permissionDenied });
  });
  $('recheckNowBtn')?.addEventListener('click', async () => {
    const btn = $('recheckNowBtn');
    btn.disabled = true;
    btn.textContent = tr('settings.recheckRunning');
    try {
      await flushSave({ silent: true });
      const res = await ext.runtime.sendMessage({ type: 'recheck:now' });
      await renderRecheckStatus();
      if (res?.status === 'ok') {
        showNotice(res.changesCount > 0
          ? tr('settings.recheckFoundChanges', { age: tr('common.ageJustNow'), details: res.summary || String(res.changesCount) })
          : tr('settings.recheckNoChanges', { age: tr('common.ageJustNow') }));
      } else if (res?.status === 'skipped') {
        showNotice(tr(res.reason === 'busy' ? 'settings.recheckBusyToast' : 'settings.recheckSkippedToast'), true);
      } else {
        showNotice(res?.reason || tr('settings.saveFailed'), true);
      }
    } catch (err) {
      showNotice(err?.message || tr('settings.saveFailed'), true);
    } finally {
      btn.disabled = false;
      btn.textContent = tr('settings.recheckNowBtn');
    }
  });
  $('autoPortalLogin').addEventListener('change', () => { flushSave(); });
  for (const id of ['portalStudentId', 'portalPassword', 'portalPin']) {
    $(id).addEventListener('input', clearPortalLoginError);
  }

  $('portalLoginForm').addEventListener('submit', async event => {
    event.preventDefault();
    clearPortalLoginError();
    const studentId = $('portalStudentId').value.trim();
    const password = $('portalPassword').value;
    const pin = $('portalPin').value;

    if (!studentId || !password) {
      const invalidIds = [];
      if (!studentId) invalidIds.push('portalStudentId');
      if (!password) invalidIds.push('portalPassword');
      showPortalLoginError(tr('settings.portalErrEmpty'), invalidIds, !studentId ? 'portalStudentId' : 'portalPassword');
      return;
    }
    if (pin.length > 0 && pin.length < 4) {
      showPortalLoginError(tr('settings.portalErrPinShort'), ['portalPin'], 'portalPin');
      return;
    }

    const saveBtn = $('savePortalLoginBtn');
    saveBtn.disabled = true;
    try {
      const pendingSave = hasPendingSave() ? flushSave({ silent: true }) : null;
      if (!pendingSave) cancelPendingSave();
      await Promise.all([pendingSave, savePortalCredentials({ studentId, password, pin })]);
      $('portalPassword').value = '';
      $('portalPin').value = '';
      passwordReveal?.mask();
      let savedOk = true;
      if (!$('autoPortalLogin').checked) {
        $('autoPortalLogin').checked = true;
        savedOk = await flushSave({ silent: true });
      }
      await renderStatus();
      if (savedOk) showNotice(tr('settings.portalSaved'));
    } catch (err) {
      const msg = err?.code === 'INVALID_PIN'
        ? tr('settings.portalErrPinShort')
        : (err?.code === 'INVALID_STUDENT_ID' || err?.code === 'INVALID_PASSWORD')
          ? tr('settings.portalErrEmpty')
          : (err?.message || tr('settings.saveFailed'));
      showPortalLoginError(msg);
    } finally {
      saveBtn.disabled = false;
    }
  });

  $('resumePortalLoginBtn')?.addEventListener('click', async () => {
    const btn = $('resumePortalLoginBtn');
    btn.disabled = true;
    try {
      await markPortalLoginFailed(false);
      await renderStatus();
      showNotice(tr('settings.portalResumed'));
    } catch (err) {
      showPortalLoginError(err?.message || tr('settings.saveFailed'));
    } finally {
      btn.disabled = false;
    }
  });

  $('lockPortalVaultBtn').addEventListener('click', async () => {
    await lockPortalVault();
    await renderStatus();
    showNotice(tr('settings.portalLocked'));
  });

  $('clearPortalLoginBtn').addEventListener('click', async () => {
    const confirmed = await confirmAction({
      title: tr('settings.portalClearBtn'),
      message: tr('settings.portalClearConfirm'),
      confirmLabel: tr('settings.portalClearBtn')
    });
    if (!confirmed) return;
    const btn = $('clearPortalLoginBtn');
    btn.disabled = true;
    try {
      cancelPendingSave();
      await clearPortalCredentials();
      resetFields();
      $('autoPortalLogin').checked = false;
      const savedOk = await flushSave({ silent: true });
      await renderStatus();
      if (savedOk) showNotice(tr('settings.portalCleared'));
    } catch (err) {
      showPortalLoginError(err?.message || tr('settings.saveFailed'));
    } finally {
      btn.disabled = false;
    }
  });

  return {
    load,
    render,
    renderStatus,
    renderAccountStatus,
    syncAccountLabels,
    isSigningOut: () => signingOut,
    renderRecheckStatus,
    resetFields,
    getValues
  };
}
