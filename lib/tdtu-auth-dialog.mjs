// lib/tdtu-auth-dialog.mjs — accessible TDTU Student Mobile API sign-in modal with client-side PIN validation, immediate secret wipe, and AbortController cleanup.
import { ext } from './shared.mjs';
import { tr } from './i18n.mjs';
import { bindLightDismissFallback, bindSecretReveal } from './schedule-ui.mjs';
import { reportDiagnostic } from './diagnostics.mjs';

const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;

export function createTdtuAuthDialog({
  dialog,
  form,
  studentIdInput,
  passwordInput,
  togglePasswordBtn = null,
  saveVaultCheckbox = null,
  pinWrap = null,
  pinInput = null,
  errorEl = null,
  submitBtn = null,
  cancelBtn = null
} = {}) {
  const passwordReveal = bindSecretReveal({
    input: passwordInput,
    button: togglePasswordBtn,
    showKey: 'settings.showPassword',
    hideKey: 'settings.hidePassword'
  });

  let pendingFinish = null;

  function requestSignIn(signal, opts = {}) {
    if (!dialog || !form || !studentIdInput || !passwordInput || signal?.aborted) {
      return Promise.resolve({ ok: false, session: null });
    }
    pendingFinish?.({ ok: false, session: null });

    return new Promise(resolve => {
      let settled = false;
      let submitting = false;
      const ac = new AbortController();
      const listenerSignal = ac.signal;

      const clearSecrets = () => {
        passwordInput.value = '';
        if (pinInput) pinInput.value = '';
        passwordReveal.mask();
      };

      const syncPinWrap = () => {
        const showPin = Boolean(saveVaultCheckbox?.checked);
        if (pinWrap) pinWrap.hidden = !showPin;
        if (!showPin && pinInput) pinInput.value = '';
      };

      const setError = msg => {
        if (!errorEl) return;
        errorEl.textContent = msg || '';
        errorEl.hidden = !msg;
      };

      const setBusy = busy => {
        submitting = busy;
        if (submitBtn) {
          submitBtn.disabled = busy;
          submitBtn.textContent = tr(busy ? 'auth.signingIn' : 'auth.signInBtn');
        }
        if (cancelBtn) cancelBtn.disabled = busy;
        studentIdInput.disabled = busy;
        passwordInput.disabled = busy;
        if (togglePasswordBtn) togglePasswordBtn.disabled = busy;
        if (saveVaultCheckbox) saveVaultCheckbox.disabled = busy;
        if (pinInput) pinInput.disabled = busy;
      };

      const finish = result => {
        if (settled) return;
        settled = true;
        if (pendingFinish === finish) pendingFinish = null;
        clearSecrets();
        setBusy(false);
        setError('');
        ac.abort();
        if (dialog.open) dialog.close();
        resolve(result);
      };
      pendingFinish = finish;

      const onSubmit = async event => {
        event.preventDefault();
        if (settled || submitting) return;

        const username = typeof studentIdInput.value === 'string' ? studentIdInput.value.trim() : '';
        const password = typeof passwordInput.value === 'string' ? passwordInput.value : '';
        const saveToVault = Boolean(saveVaultCheckbox?.checked);
        const pin = saveToVault && typeof pinInput?.value === 'string' ? pinInput.value : '';

        // Immediately wipe secret inputs from the DOM before validation return or async IPC.
        clearSecrets();

        if (!username || !password) {
          setError(tr('auth.errEmpty'));
          (!username ? studentIdInput : passwordInput).focus?.();
          return;
        }

        if (saveToVault && (username.length < 3 || username.length > 32 || CTRL_CHAR_RE.test(username) || password.length > 128 || CTRL_CHAR_RE.test(password))) {
          setError(tr('auth.errInvalid'));
          studentIdInput.focus?.();
          return;
        }

        if (saveToVault && pin.length > 0 && (pin.length < 4 || pin.length > 64 || CTRL_CHAR_RE.test(pin))) {
          setError(tr('settings.portalErrPinShort'));
          pinInput?.focus?.();
          return;
        }

        setBusy(true);
        setError('');
        try {
          const res = await ext.runtime.sendMessage({
            type: 'tdtu:login',
            username,
            password,
            saveToVault,
            pin
          });
          if (settled) return;

          if (res?.ok === true) {
            reportDiagnostic('auth.login-ok');
            finish({ ok: true, session: res.session ?? null });
            return;
          }

          reportDiagnostic('auth.login-failed');
          setBusy(false);
          const msg = !res
            ? tr('auth.errNetwork')
            : (typeof res.error === 'string' && res.error.trim())
              ? res.error
              : res.code === 'NETWORK_ERROR'
                ? tr('auth.errNetwork')
                : tr('auth.errInvalid');
          setError(msg);
          passwordInput.focus?.();
        } catch {
          if (settled) return;
          reportDiagnostic('auth.login-failed');
          setBusy(false);
          setError(tr('auth.errNetwork'));
          passwordInput.focus?.();
        }
      };

      const onCancel = () => finish({ ok: false, session: null });
      const onClose = () => { if (!dialog.open) finish({ ok: false, session: null }); };
      const onAbort = () => finish({ ok: false, session: null });

      clearSecrets();
      if (saveVaultCheckbox) saveVaultCheckbox.checked = false;
      syncPinWrap();
      setBusy(false);
      setError(typeof opts?.message === 'string' ? opts.message : '');

      form.addEventListener('submit', onSubmit, { signal: listenerSignal });
      saveVaultCheckbox?.addEventListener('change', syncPinWrap, { signal: listenerSignal });
      cancelBtn?.addEventListener('click', onCancel, { signal: listenerSignal });
      dialog.addEventListener('close', onClose, { signal: listenerSignal });
      bindLightDismissFallback(dialog, () => finish({ ok: false, session: null }), { signal: listenerSignal });
      signal?.addEventListener('abort', onAbort, { once: true, signal: listenerSignal });

      if (!dialog.open) dialog.showModal();
      (studentIdInput.value ? passwordInput : studentIdInput).focus?.();
    });
  }

  return { requestSignIn };
}
