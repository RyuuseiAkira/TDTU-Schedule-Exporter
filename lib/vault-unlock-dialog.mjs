// lib/vault-unlock-dialog.mjs — accessible PIN unlock modal for TDTU login vault with native dialog modal semantics, immediate PIN wipe, and AbortController cleanup.
import { tr } from './i18n.mjs';
import { unlockPortalVault } from './portal-vault.mjs';
import { bindLightDismissFallback } from './schedule-ui.mjs';

export function createVaultUnlockDialog({ dialog, form, input, errorEl, submitBtn, manualBtn } = {}) {
  let pendingFinish = null;

  function requestUnlock(signal) {
    if (!dialog || !form || !input || signal?.aborted) return Promise.resolve(false);
    pendingFinish?.(false);
    return new Promise(resolve => {
      let settled = false;
      let unlocking = false;
      const ac = new AbortController();
      const listenerSignal = ac.signal;

      const setError = msg => {
        if (!errorEl) return;
        errorEl.textContent = msg || '';
        errorEl.hidden = !msg;
      };

      const setBusy = busy => {
        unlocking = busy;
        if (submitBtn) submitBtn.disabled = busy;
        if (manualBtn) manualBtn.disabled = busy;
      };

      const finish = unlocked => {
        if (settled) return;
        settled = true;
        if (pendingFinish === finish) pendingFinish = null;
        input.value = '';
        setBusy(false);
        setError('');
        ac.abort();
        if (dialog.open) dialog.close();
        resolve(unlocked);
      };
      pendingFinish = finish;

      const wipeSecret = () => {
        input.value = '';
      };

      const onSubmit = async event => {
        event.preventDefault();
        if (settled || unlocking) return;
        const pin = input.value;
        input.value = '';
        if (!pin) {
          setError(tr('collection.vaultUnlockWrongPin'));
          input.focus();
          return;
        }
        setBusy(true);
        setError('');
        try {
          await unlockPortalVault(pin);
          finish(true);
        } catch (err) {
          if (settled) return;
          setBusy(false);
          const msg = err?.code === 'WRONG_PIN'
            ? tr('collection.vaultUnlockWrongPin')
            : (err?.message || tr('collection.vaultUnlockWrongPin'));
          setError(msg);
          input.focus();
        }
      };

      const onManual = () => finish(false);
      const onClose = () => finish(false);
      const onAbort = () => finish(false);
      const onVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.hidden) wipeSecret();
      };

      input.value = '';
      setBusy(false);
      setError('');
      form.addEventListener('submit', onSubmit, { signal: listenerSignal });
      manualBtn?.addEventListener('click', onManual, { signal: listenerSignal });
      dialog.addEventListener('close', onClose, { signal: listenerSignal });
      bindLightDismissFallback(dialog, () => finish(false), { signal: listenerSignal });
      signal?.addEventListener('abort', onAbort, { once: true, signal: listenerSignal });
      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', onVisibilityChange, { signal: listenerSignal });
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pagehide', wipeSecret, { signal: listenerSignal });
      }

      if (!dialog.open) dialog.showModal();
      input.focus();
    });
  }

  return { requestUnlock };
}
