// lib/options-portal.mjs — shared secret reveal control and Collection & Student Portal section controller.
import { DEFAULTS, FRESHNESS_DAYS_OPTIONS, MAX_WEEKS_TO_COLLECT } from './config.mjs';
import { SETTINGS } from './shared.mjs';
import {
  clearPortalCredentials, getPortalVaultStatus, lockPortalVault, markPortalLoginFailed, savePortalCredentials
} from './portal-vault.mjs';
import { tr } from './i18n.mjs';
import { uiIcon } from './icons.mjs';

const $ = id => document.getElementById(id);

export function bindSecretReveal({ input, button, showKey, hideKey }) {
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
    const iconHost = button.querySelector('[data-icon]');
    if (iconHost) {
      iconHost.dataset.icon = iconName;
      iconHost.replaceChildren(uiIcon(iconName));
    } else {
      button.replaceChildren(uiIcon(iconName));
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

export function createPortalSectionController({
  scheduleSave,
  flushSave,
  cancelPendingSave,
  hasPendingSave,
  showNotice,
  passwordReveal
}) {
  function syncWeeksControl() {
    const enabled = $('automaticTimetable').checked;
    const input = $('weeksToCollect');
    const val = input.valueAsNumber;
    const valid = input.checkValidity();
    input.disabled = !enabled;
    input.setAttribute('aria-invalid', String(enabled && !valid));
    $('weeksSetting').classList.toggle('is-disabled', !enabled);
    $('weeksDec').disabled = !enabled || (Number.isFinite(val) && val <= 1);
    $('weeksInc').disabled = !enabled || (Number.isFinite(val) && val >= MAX_WEEKS_TO_COLLECT);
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
    if (!sel) return;
    for (const opt of sel.options) {
      const days = Number(opt.value);
      if (days > 0) {
        opt.textContent = tr('settings.freshnessDays', { days });
      }
    }
  }
  function clearPortalLoginError() {
    const err = $('portalLoginError');
    if (err) err.hidden = true;
    for (const id of ['portalStudentId', 'portalPassword', 'portalPin']) {
      $(id)?.removeAttribute('aria-invalid');
    }
  }

  function showPortalLoginError(msg, invalidIds = [], focusId = '') {
    const err = $('portalLoginError');
    if (err) {
      err.textContent = msg;
      err.hidden = false;
    }
    for (const id of invalidIds) {
      $(id)?.setAttribute('aria-invalid', 'true');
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
    $('automaticTimetable').checked = s.automaticTimetable;
    $('weeksToCollect').value = s.weeksToCollect;
    syncWeeksControl();
    $('autoPortalLogin').checked = !!s.autoPortalLogin;
    const freshnessVal = Number(s.freshnessDays);
    $('freshnessDays').value = String(FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays);
  }

  function render() {
    renderFreshnessOptions();
  }

  function getValues() {
    const freshnessVal = Number($('freshnessDays').value);
    return {
      automaticTimetable: $('automaticTimetable').checked,
      weeksToCollect: $('weeksToCollect').checkValidity() ? $('weeksToCollect').valueAsNumber : SETTINGS.weeksToCollect,
      autoPortalLogin: $('autoPortalLogin').checked,
      freshnessDays: FRESHNESS_DAYS_OPTIONS.includes(freshnessVal) ? freshnessVal : DEFAULTS.freshnessDays
    };
  }

  $('automaticTimetable').addEventListener('change', () => { syncWeeksControl(); flushSave(); });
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
      // Flush or cancel any pending autosave timer before PBKDF2 runs to avoid a 350ms race.
      if (hasPendingSave()) {
        await flushSave({ silent: true });
      } else {
        cancelPendingSave();
      }
      await savePortalCredentials({ studentId, password, pin });
      $('portalPassword').value = '';
      $('portalPin').value = '';
      passwordReveal?.mask();
      if (!$('autoPortalLogin').checked) {
        $('autoPortalLogin').checked = true;
        await flushSave({ silent: true });
      }
      await renderStatus();
      showNotice(tr('settings.portalSaved'));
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
    if (!confirm(tr('settings.portalClearConfirm'))) return;
    cancelPendingSave();
    await clearPortalCredentials();
    resetFields();
    $('autoPortalLogin').checked = false;
    await flushSave({ silent: true });
    await renderStatus();
    showNotice(tr('settings.portalCleared'));
  });

  return { load, render, renderStatus, resetFields, getValues };
}
