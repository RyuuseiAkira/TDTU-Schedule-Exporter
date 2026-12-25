// lib/tdtu-auth-dialog.mjs — accessible TDTU Student Mobile API sign-in modal with client-side PIN validation, immediate secret wipe, and AbortController cleanup.
import { ext } from './shared.mjs';
import { tr } from './i18n.mjs';
import { bindLightDismissFallback, bindSecretReveal } from './schedule-ui.mjs';
import { reportDiagnostic } from './diagnostics.mjs';
import { localizeApiError } from './tdtu-session.mjs';

const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;

export async function submitTdtuLogin({ username, password, saveToVault = false, pin = '' } = {}) {
  const cleanUsername = typeof username === 'string' ? username.trim() : '';
  const cleanPassword = typeof password === 'string' ? password : '';
  const persist = Boolean(saveToVault);
  const cleanPin = persist && typeof pin === 'string' ? pin : '';

  if (!cleanUsername || !cleanPassword) {
    return { ok: false, code: 'EMPTY_FIELDS', error: tr('auth.errEmpty') };
  }

  if (
    persist && (
      cleanUsername.length < 3 ||
      cleanUsername.length > 32 ||
      CTRL_CHAR_RE.test(cleanUsername) ||
      cleanPassword.length > 128 ||
      CTRL_CHAR_RE.test(cleanPassword)
    )
  ) {
    return { ok: false, code: 'INVALID_CREDENTIALS', error: tr('auth.errInvalid') };
  }

  if (persist && cleanPin.length > 0 && (cleanPin.length < 4 || cleanPin.length > 64 || CTRL_CHAR_RE.test(cleanPin))) {
    return { ok: false, code: 'INVALID_PIN', error: tr('settings.portalErrPinShort') };
  }

  let res;
  try {
    res = await ext.runtime.sendMessage({
      type: 'tdtu:login',
      username: cleanUsername,
      password: cleanPassword,
      saveToVault: persist,
      pin: cleanPin
    });
  } catch {
    reportDiagnostic('auth.login-failed');
    return { ok: false, code: 'NETWORK_ERROR', error: tr('auth.errNetwork') };
  }

  if (res?.ok === true) {
    reportDiagnostic('auth.login-ok');
    return { ok: true, session: res.session ?? null, vault: res.vault ?? null };
  }

  reportDiagnostic('auth.login-failed');
  if (!res) {
    return { ok: false, code: 'NETWORK_ERROR', error: tr('auth.errNetwork') };
  }
  const code = typeof res.code === 'string' && res.code ? res.code : 'LOGIN_FAILED';
  const customMsg = typeof res.error === 'string' && res.error.trim() ? res.error.trim() : '';
  const error = (code === 'NETWORK_ERROR' || code === 'ABORTED')
    ? tr('auth.errNetwork')
    : code === 'INVALID_PIN'
      ? tr('settings.portalErrPinShort')
      : localizeApiError({ code, status: res.status, message: customMsg, fallback: tr('auth.errInvalid') }, tr);
  return { ok: false, code, error };
}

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
        setBusy(true);
        setError('');

        const res = await submitTdtuLogin({ username, password, saveToVault, pin });
        if (settled) return;

        if (res.ok) {
          finish({ ok: true, session: res.session });
          return;
        }

        setBusy(false);
        setError(res.error);
        if (res.code === 'EMPTY_FIELDS') {
          (!username ? studentIdInput : passwordInput).focus?.();
        } else if (res.code === 'INVALID_PIN') {
          pinInput?.focus?.();
        } else {
          passwordInput.focus?.();
        }
      };

      const onCancel = () => finish({ ok: false, session: null });
      const onClose = () => { if (!dialog.open) finish({ ok: false, session: null }); };
      const onAbort = () => finish({ ok: false, session: null });
      const onVisibilityChange = () => { if (globalThis.document?.hidden) clearSecrets(); };
      const onPageHide = () => { clearSecrets(); };

      clearSecrets();
      if (saveVaultCheckbox) saveVaultCheckbox.checked = false;
      syncPinWrap();
      setBusy(false);
      setError(typeof opts?.message === 'string' ? opts.message : '');

      form.addEventListener('submit', onSubmit, { signal: listenerSignal });
      saveVaultCheckbox?.addEventListener('change', syncPinWrap, { signal: listenerSignal });
      cancelBtn?.addEventListener('click', onCancel, { signal: listenerSignal });
      dialog.addEventListener('close', onClose, { signal: listenerSignal });
      globalThis.document?.addEventListener?.('visibilitychange', onVisibilityChange, { signal: listenerSignal });
      globalThis.window?.addEventListener?.('pagehide', onPageHide, { signal: listenerSignal });
      bindLightDismissFallback(dialog, () => finish({ ok: false, session: null }), { signal: listenerSignal });
      signal?.addEventListener('abort', onAbort, { once: true, signal: listenerSignal });

      if (!dialog.open) dialog.showModal();
      (studentIdInput.value ? passwordInput : studentIdInput).focus?.();
    });
  }

  return { requestSignIn };
}
