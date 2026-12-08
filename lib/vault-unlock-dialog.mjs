// lib/vault-unlock-dialog.mjs — accessible PIN unlock modal for Student Portal vault with Tab focus trap, focus restoration, immediate PIN wipe, and AbortSignal cleanup.
import { tr } from './i18n.mjs';
import { unlockPortalVault } from './portal-vault.mjs';

const FOCUSABLE_SELECTOR = 'input:not(:disabled):not([hidden]), button:not(:disabled):not([hidden])';

export function createVaultUnlockDialog({ dialog, form, input, errorEl, submitBtn, manualBtn } = {}) {
  function getFocusables() {
    return dialog ? Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)) : [];
  }

  function requestUnlock(signal) {
    if (!dialog || !form || !input || signal?.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      let settled = false;
      let unlocking = false;
      const previouslyFocused = typeof document !== 'undefined' ? document.activeElement : null;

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
        input.value = '';
        setBusy(false);
        setError('');
        form.removeEventListener('submit', onSubmit);
        manualBtn?.removeEventListener('click', onManual);
        dialog.removeEventListener('close', onClose);
        dialog.removeEventListener('click', onBackdropClick);
        dialog.removeEventListener('keydown', onKeydown);
        signal?.removeEventListener('abort', onAbort);
        if (dialog.open) dialog.close();
        if (previouslyFocused && previouslyFocused !== document.body && previouslyFocused.isConnected) {
          previouslyFocused.focus?.({ preventScroll: true });
        }
        resolve(unlocked);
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

      const onKeydown = event => {
        if (event.key !== 'Tab') return;
        const controls = getFocusables();
        if (!controls.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !dialog.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      };

      const onManual = () => finish(false);
      const onClose = () => finish(false);
      const onAbort = () => finish(false);
      const onBackdropClick = event => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) {
          finish(false);
        }
      };

      input.value = '';
      setBusy(false);
      setError('');
      form.addEventListener('submit', onSubmit);
      manualBtn?.addEventListener('click', onManual);
      dialog.addEventListener('close', onClose);
      dialog.addEventListener('click', onBackdropClick);
      dialog.addEventListener('keydown', onKeydown);
      signal?.addEventListener('abort', onAbort, { once: true });

      if (!dialog.open) dialog.showModal();
      input.focus();
    });
  }

  return { requestUnlock };
}
