// lib/options-portal.mjs — shared secret reveal control and Student Portal credential vault section controller.
import {
  clearPortalCredentials, getPortalVaultStatus, lockPortalVault, savePortalCredentials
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
  flushSave,
  cancelPendingSave,
  hasPendingSave,
  showNotice,
  passwordReveal
}) {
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
    $('autoPortalLogin').checked = !!s.autoPortalLogin;
  }

  function getAutoPortalLogin() {
    return $('autoPortalLogin').checked;
  }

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

  return { load, renderStatus, resetFields, getAutoPortalLogin };
}
