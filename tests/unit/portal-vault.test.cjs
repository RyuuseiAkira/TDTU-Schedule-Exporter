// tests/unit/portal-vault.test.cjs — PBKDF2 310k + AES-GCM-256 PIN/Device vault, anti-lockout fuse, iteration DoS cap.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, reset } = installChromeMock();

const modPromise = (async () => {
  const vault = await import('../../lib/portal-vault.mjs');
  const settings = await import('../../lib/settings.mjs');
  const dialog = await import('../../lib/vault-unlock-dialog.mjs');
  return { vault, settings, dialog };
})();

beforeEach(async () => {
  reset();
  const { vault, settings } = await modPromise;
  settings.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

afterEach(async () => {
  reset();
  const { vault, settings } = await modPromise;
  settings.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

test('auto-login vault: PIN mode (PBKDF2 310k + AES-GCM-256), tamper resistance, Device non-extractable key, anti-lockout fuse, wipe, helpers', async () => {
  const { vault, settings } = await modPromise;
  const localData = {};
  const sessionData = {};
  const keyMap = new Map();
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  try {
    // Pure helpers: maskStudentId (legacy isExactPortalLoginUrl removed)
    assert.equal(vault.maskStudentId('52200123'), '522•••23');
    assert.equal(vault.maskStudentId('1234'), '1••4');
    assert.equal(vault.maskStudentId('abc'), 'a••c');
    assert.equal(vault.isExactPortalLoginUrl, undefined);

    // Exported settings ALWAYS strip autoPortalLogin to false and never include vault credentials
    const exported = settings.buildExportableSettings({ autoPortalLogin: true, weeksToCollect: 4 });
    assert.equal(exported.settings.autoPortalLogin, false);
    assert.equal('portalVault' in exported.settings, false);

    // 1) PIN mode: PBKDF2-SHA256 (310,000 iters) + AES-GCM-256, zero plaintext on disk
    const secretId = '52200123';
    const secretPw = 'S3cur3!TdtuPass#99';
    const pinStatus = await vault.savePortalCredentials({ studentId: secretId, password: secretPw, pin: '7391' });
    assert.equal(pinStatus.configured, true);
    assert.equal(pinStatus.mode, 'pin');
    assert.equal(pinStatus.unlocked, true);
    assert.equal(pinStatus.studentIdMask, '522•••23');
    assert.equal(pinStatus.failed, false);
    assert.equal('password' in pinStatus, false);
    assert.equal('studentId' in pinStatus, false);

    const rawStoredPin = JSON.stringify(localData[vault.VAULT_STORAGE_KEY]);
    assert.equal(localData[vault.VAULT_STORAGE_KEY].kdf, 'PBKDF2-SHA256');
    assert.equal(localData[vault.VAULT_STORAGE_KEY].iterations, 310000);
    assert.equal(rawStoredPin.includes(secretId), false);
    assert.equal(rawStoredPin.includes(secretPw), false);

    // Decrypts while unlocked
    assert.deepEqual(await vault.readPortalCredentials(), {
      ok: true, studentId: secretId, password: secretPw, revision: localData[vault.VAULT_STORAGE_KEY].iv
    });

    const saveSession = mockChrome.storage.session.set;
    try {
      mockChrome.storage.session.set = async () => { throw new Error('Session write failed'); };
      await assert.rejects(vault.savePortalCredentials({ studentId: secretId, password: 'replacement', pin: '7391' }),
        /Session write failed/);
    } finally {
      mockChrome.storage.session.set = saveSession;
    }
    assert.equal((await vault.readPortalCredentials()).password, secretPw);

    // Lock clears session key -> read returns locked
    const scopedKey = vault.VAULT_SESSION_KEY + ':' + localData[vault.VAULT_STORAGE_KEY].iv;
    assert.equal(scopedKey in sessionData, true);
    assert.equal(vault.VAULT_SESSION_KEY in sessionData, false);
    await vault.lockPortalVault();
    assert.equal(scopedKey in sessionData, false);
    assert.equal(vault.VAULT_SESSION_KEY in sessionData, false);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'locked' });

    // Wrong PIN throws WRONG_PIN
    await assert.rejects(() => vault.unlockPortalVault('0000'), err => err.code === 'WRONG_PIN');

    // Tampered ciphertext and tampered IV fail GCM authentication
    const savedCt = localData[vault.VAULT_STORAGE_KEY].ct;
    const savedIv = localData[vault.VAULT_STORAGE_KEY].iv;
    const flipFirstChar = b64 => (b64[0] === 'A' ? 'B' : 'A') + b64.slice(1);
    localData[vault.VAULT_STORAGE_KEY].ct = flipFirstChar(savedCt);
    await assert.rejects(() => vault.unlockPortalVault('7391'), err => err.code === 'WRONG_PIN');
    localData[vault.VAULT_STORAGE_KEY].ct = savedCt;
    localData[vault.VAULT_STORAGE_KEY].iv = flipFirstChar(savedIv);
    await assert.rejects(() => vault.unlockPortalVault('7391'), err => err.code === 'WRONG_PIN');
    localData[vault.VAULT_STORAGE_KEY].iv = savedIv;

    // Correct PIN unlocks and decrypts cleanly
    assert.deepEqual(await vault.unlockPortalVault('7391'), { unlocked: true });
    assert.deepEqual(await vault.readPortalCredentials(), {
      ok: true, studentId: secretId, password: secretPw, revision: localData[vault.VAULT_STORAGE_KEY].iv
    });

    // Anti-lockout fuse: markPortalLoginFailed(true) keeps ciphertext/IV untouched and blocks reads
    const fuseStatus = await vault.markPortalLoginFailed(true);
    assert.equal(fuseStatus.failed, true);
    assert.equal(localData[vault.VAULT_STORAGE_KEY].ct, savedCt);
    assert.equal(localData[vault.VAULT_STORAGE_KEY].iv, savedIv);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'failed', revision: savedIv });

    // 2) Device mode: non-extractable CryptoKey, zero plaintext in storage.local, key_missing handled
    const devStatus = await vault.savePortalCredentials({ studentId: secretId, password: secretPw, pin: '' });
    assert.equal(devStatus.configured, true);
    assert.equal(devStatus.mode, 'device');
    assert.equal(devStatus.unlocked, true);
    assert.equal(vault.VAULT_SESSION_KEY in sessionData, false);
    const deviceRecord = localData[vault.VAULT_STORAGE_KEY];
    const storedKey = keyMap.get(deviceRecord.keyId);
    assert(storedKey, 'device key stored');
    assert.equal(storedKey.extractable, false);
    await assert.rejects(() => globalThis.crypto.subtle.exportKey('raw', storedKey));
    const rawStoredDev = JSON.stringify(localData[vault.VAULT_STORAGE_KEY]);
    assert.equal(rawStoredDev.includes(secretId), false);
    assert.equal(rawStoredDev.includes(secretPw), false);
    assert.deepEqual(await vault.readPortalCredentials(), {
      ok: true, studentId: secretId, password: secretPw, revision: localData[vault.VAULT_STORAGE_KEY].iv
    });

    // A failed replacement preserves the old record and legacy device key.
    keyMap.set(vault.IDB_KEY_ID, storedKey);
    keyMap.delete(deviceRecord.keyId);
    delete deviceRecord.keyId;
    const saveLocal = mockChrome.storage.local.set;
    mockChrome.storage.local.set = async () => { throw new Error('Write failed'); };
    try {
      await assert.rejects(vault.savePortalCredentials({ studentId: secretId, password: 'replacement' }), /Write failed/);
    } finally {
      mockChrome.storage.local.set = saveLocal;
    }
    assert.deepEqual([...keyMap.keys()], [vault.IDB_KEY_ID]);
    assert.deepEqual(await vault.readPortalCredentials(), {
      ok: true, studentId: secretId, password: secretPw, revision: localData[vault.VAULT_STORAGE_KEY].iv
    });

    // Delayed failure for the previous password must neither clobber nor pause the new one.
    const oldRevision = deviceRecord.iv;
    const failureStarted = Promise.withResolvers();
    const finishFailure = Promise.withResolvers();
    mockChrome.storage.local.set = async obj => {
      if (obj[vault.VAULT_FAILURE_PREFIX + oldRevision]) {
        failureStarted.resolve();
        await finishFailure.promise;
      }
      return saveLocal(obj);
    };
    const failure = vault.markPortalLoginFailed(true, oldRevision);
    try {
      await failureStarted.promise;
      await vault.savePortalCredentials({ studentId: secretId, password: 'replacement' });
    } finally {
      finishFailure.resolve();
      await failure;
      mockChrome.storage.local.set = saveLocal;
    }
    await vault.markPortalLoginFailed(true, oldRevision);
    assert.equal((await vault.getPortalVaultStatus()).failed, false);
    assert.equal((await vault.readPortalCredentials()).password, 'replacement');
    assert.equal(vault.VAULT_FAILURE_PREFIX + oldRevision in localData, false);

    // Missing device key -> key_missing gracefully
    keyMap.delete(localData[vault.VAULT_STORAGE_KEY].keyId);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'key_missing' });

    // 3) clearPortalCredentials wipes local, session, and key store
    const saving = vault.savePortalCredentials({ studentId: secretId, password: secretPw, pin: '7391' });
    const clearing = vault.clearPortalCredentials();
    await saving;
    const cleared = await clearing;
    assert.equal(cleared.configured, false);
    assert.equal(cleared.mode, 'none');
    assert.equal(vault.VAULT_STORAGE_KEY in localData, false);
    assert.deepEqual(sessionData, {});
    assert.equal(keyMap.has(vault.IDB_KEY_ID), false);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'unconfigured' });
  } finally {
    vault.setVaultKeyStoreForTests(null);
  }
});

test('Task 1: portal-vault rejects PBKDF2 iterations > 2_000_000 against DoS tampering', async () => {
  const { vault } = await modPromise;
  const localData = {
    [vault.VAULT_STORAGE_KEY]: {
      v: 1,
      mode: 'pin',
      kdf: 'PBKDF2-SHA256',
      iterations: 2000001,
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      iv: 'AAAAAAAAAAAAAAAA',
      ct: 'AAAAAAAAAAAAAAAAAAAAAA==',
      studentIdMask: '522•••23',
      updatedAt: Date.now(),
      failed: false
    }
  };
  const sessionData = {};
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  const statusOver = await vault.getPortalVaultStatus();
  assert.equal(statusOver.configured, false);
  assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'unconfigured' });

  localData[vault.VAULT_STORAGE_KEY].iterations = 2000000;
  const statusMax = await vault.getPortalVaultStatus();
  assert.equal(statusMax.configured, true);
});

test('portal-vault validates save inputs and rejects unlock in non-PIN mode', async () => {
  const { vault } = await modPromise;
  const localData = {};
  const keyMap = new Map();
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  // Invalid studentId (control chars, length, type)
  for (const studentId of [12345, 'ab', 'x'.repeat(33), '522\n0123', '522\x00123']) {
    await assert.rejects(
      () => vault.savePortalCredentials({ studentId, password: 'pw' }),
      err => err.code === 'INVALID_STUDENT_ID'
    );
  }
  // Invalid password (empty, >128, control chars, type)
  for (const password of [null, '', 'p'.repeat(129), 'pw\r\n', 'pw\x7f']) {
    await assert.rejects(
      () => vault.savePortalCredentials({ studentId: '52200123', password }),
      err => err.code === 'INVALID_PASSWORD'
    );
  }
  // Invalid PIN (non-string, 1..3 chars, >64 chars, control chars)
  for (const pin of [1234, '123', '1'.repeat(65), '12\x1f34']) {
    await assert.rejects(
      () => vault.savePortalCredentials({ studentId: '52200123', password: 'pw', pin }),
      err => err.code === 'INVALID_PIN'
    );
  }

  // VAULT_NOT_PIN_MODE when unconfigured and when in device mode
  await assert.rejects(() => vault.unlockPortalVault('1234'), err => err.code === 'VAULT_NOT_PIN_MODE');
  await vault.savePortalCredentials({ studentId: '52200123', password: 'pw', pin: '' });
  await assert.rejects(() => vault.unlockPortalVault('1234'), err => err.code === 'VAULT_NOT_PIN_MODE');
});

test('createVaultUnlockDialog handles empty PIN, non-PIN error, backdrop click, abort mid-PBKDF2, and happy unlock', async () => {
  const { vault, dialog: dialogMod } = await modPromise;
  const localData = {};
  const sessionData = {};
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  function makeTarget(extra = {}) {
    const listeners = new Map();
    return {
      listeners,
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      async emit(type, event = {}) {
        for (const fn of [...(listeners.get(type) || [])]) {
          await fn(event);
        }
      },
      ...extra
    };
  }

  function makeDialogEnv() {
    let focusCalls = 0;
    const prevFocusTarget = { isConnected: true, focusCalls: 0, focus() { this.focusCalls++; } };
    const input = makeTarget({ value: '', disabled: false, hidden: false, focus() { focusCalls++; } });
    const submitBtn = makeTarget({ disabled: false, hidden: false });
    const manualBtn = makeTarget({ disabled: false, hidden: false });
    const form = makeTarget();
    const errorEl = { textContent: '', hidden: true };
    const dialog = makeTarget({
      open: false,
      showModal() { this.open = true; },
      close() { this.open = false; },
      contains(el) { return el === input || el === submitBtn || el === manualBtn; },
      querySelectorAll() { return [input, submitBtn, manualBtn]; },
      getBoundingClientRect() { return { left: 100, right: 300, top: 100, bottom: 300 }; }
    });
    const prevDoc = globalThis.document;
    globalThis.document = { body: {}, activeElement: prevFocusTarget };
    const ctl = dialogMod.createVaultUnlockDialog({ dialog, form, input, errorEl, submitBtn, manualBtn });
    return {
      ctl, dialog, form, input, errorEl, submitBtn, manualBtn, prevFocusTarget,
      getFocusCalls: () => focusCalls,
      restore: () => { globalThis.document = prevDoc; }
    };
  }

  // 1) Empty PIN shows error and keeps dialog open; non-PIN error surfaces err.message; backdrop click closes with false
  {
    const env = makeDialogEnv();
    try {
      const ac = new AbortController();
      const pending = env.ctl.requestUnlock(ac.signal);
      assert.equal(env.dialog.open, true);

      // Empty PIN
      await env.form.emit('submit', { preventDefault() {} });
      assert.equal(env.errorEl.hidden, false);
      assert(env.errorEl.textContent.length > 0);
      assert.equal(env.dialog.open, true);

      // Non-PIN error (vault unconfigured -> VAULT_NOT_PIN_MODE)
      env.input.value = '7391';
      await env.form.emit('submit', { preventDefault() {} });
      assert.equal(env.input.value, '');
      assert.equal(env.errorEl.hidden, false);
      assert.match(env.errorEl.textContent, /PIN mode/i);
      assert.equal(env.submitBtn.disabled, false);
      assert.equal(env.dialog.open, true);

      // Pointer inside rect does NOT close
      await env.dialog.emit('pointerdown', { target: env.dialog, clientX: 150, clientY: 150 });
      await env.dialog.emit('pointerup', { target: env.dialog, clientX: 150, clientY: 150 });
      assert.equal(env.dialog.open, true);

      // Backdrop pointerdown + pointerup outside rect resolves false and closes dialog
      await env.dialog.emit('pointerdown', { target: env.dialog, clientX: 20, clientY: 150 });
      await env.dialog.emit('pointerup', { target: env.dialog, clientX: 20, clientY: 150 });
      assert.equal(await pending, false);
      assert.equal(env.dialog.open, false);
    } finally {
      env.restore();
    }
  }

  // 2) Abort mid-PBKDF2 resolves false immediately, cleans up UI, and ignores late PBKDF2 completion
  await vault.savePortalCredentials({ studentId: '52200123', password: 'pw', pin: '7391' });
  await vault.lockPortalVault();
  {
    const env = makeDialogEnv();
    try {
      const ac = new AbortController();
      const pending = env.ctl.requestUnlock(ac.signal);
      env.input.value = '0000';
      const submitPromise = env.form.emit('submit', { preventDefault() {} });
      assert.equal(env.submitBtn.disabled, true);
      ac.abort();
      assert.equal(await pending, false);
      assert.equal(env.dialog.open, false);
      assert.equal(env.submitBtn.disabled, false);
      assert.equal(env.errorEl.hidden, true);
      await submitPromise;
      // Late wrong-PIN rejection after abort must not reopen error banner
      assert.equal(env.errorEl.hidden, true);
      assert.equal(env.errorEl.textContent, '');
    } finally {
      env.restore();
    }
  }

  // 3) Happy unlock resolves true and writes scoped session key
  {
    const env = makeDialogEnv();
    try {
      const pending = env.ctl.requestUnlock(new AbortController().signal);
      env.input.value = '7391';
      await env.form.emit('submit', { preventDefault() {} });
      assert.equal(await pending, true);
      assert.equal(env.dialog.open, false);
      assert.equal((await vault.readPortalCredentials()).ok, true);
    } finally {
      env.restore();
    }
  }
});

test('v9 Task 2: createVaultUnlockDialog cleans up all listeners via AbortController and ignores drag-out clicks', async () => {
  const { dialog: dialogMod } = await modPromise;

  function makeSignalTarget(extra = {}) {
    const listeners = new Map();
    return {
      listeners,
      listenerCount() {
        let total = 0;
        for (const set of listeners.values()) total += set.size;
        return total;
      },
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      async emit(type, event = {}) {
        for (const fn of [...(listeners.get(type) || [])]) {
          await fn(event);
        }
      },
      ...extra
    };
  }

  const input = makeSignalTarget({ value: '', disabled: false, hidden: false, focus() {} });
  const submitBtn = makeSignalTarget({ disabled: false, hidden: false });
  const manualBtn = makeSignalTarget({ disabled: false, hidden: false });
  const form = makeSignalTarget();
  const errorEl = { textContent: '', hidden: true };
  const dialog = makeSignalTarget({
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; },
    getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 300 })
  });

  const ctl = dialogMod.createVaultUnlockDialog({ dialog, form, input, errorEl, submitBtn, manualBtn });

  // 1) Drag-out from inside dialog to backdrop must NOT dismiss; outside pointerdown + pointerup DOES dismiss and cleans all listeners
  const ac1 = new AbortController();
  const p1 = ctl.requestUnlock(ac1.signal);
  assert.equal(dialog.open, true);
  assert.equal(dialog.listeners.get('keydown')?.size || 0, 0, 'manual Tab keydown trap must be removed');

  await dialog.emit('pointerdown', { target: dialog, clientX: 150, clientY: 150 });
  await dialog.emit('pointerup', { target: dialog, clientX: 20, clientY: 150 });
  await dialog.emit('click', { target: dialog, clientX: 20, clientY: 150 });
  assert.equal(dialog.open, true, 'drag-out must not close vault unlock dialog');

  await dialog.emit('pointerdown', { target: dialog, clientX: 20, clientY: 150 });
  await dialog.emit('pointerup', { target: dialog, clientX: 20, clientY: 150 });
  assert.equal(await p1, false);
  assert.equal(dialog.open, false);
  assert.equal(form.listenerCount(), 0);
  assert.equal(manualBtn.listenerCount(), 0);
  assert.equal(dialog.listenerCount(), 0);

  // 2) External AbortSignal cleans up all listeners via internal AbortController
  const ac2 = new AbortController();
  const p2 = ctl.requestUnlock(ac2.signal);
  assert.equal(dialog.open, true);
  ac2.abort();
  assert.equal(await p2, false);
  assert.equal(form.listenerCount(), 0);
  assert.equal(manualBtn.listenerCount(), 0);
  assert.equal(dialog.listenerCount(), 0);
});

test('v2.1.10 Task 1: defaultVaultStatus returns fresh unconfigured shape and waitForPortalLogin coordinates with reservePortalLogin', async () => {
  const { vault } = await modPromise;

  const s1 = vault.defaultVaultStatus();
  const s2 = vault.defaultVaultStatus();
  assert.deepEqual(s1, {
    configured: false,
    mode: 'none',
    unlocked: false,
    studentIdMask: '',
    failed: false,
    updatedAt: 0
  });
  assert.notEqual(s1, s2, 'defaultVaultStatus must return a fresh object each call');

  // When unconfigured, getPortalVaultStatus matches defaultVaultStatus
  mockChrome.storage.local = {
    get: async () => ({}),
    set: async () => {},
    remove: async () => {}
  };
  assert.deepEqual(await vault.getPortalVaultStatus(), vault.defaultVaultStatus());

  // In-memory fallback: waitForPortalLogin resolves immediately when idle, and waits until release when reserved
  await vault.waitForPortalLogin();
  const release = await vault.reservePortalLogin();
  assert.equal(typeof release, 'function');
  assert.equal(await vault.reservePortalLogin(), null);

  let waiterResolved = false;
  const waiter = vault.waitForPortalLogin().then(() => { waiterResolved = true; });
  await Promise.resolve();
  assert.equal(waiterResolved, false);
  release();
  await waiter;
  assert.equal(waiterResolved, true);

  // Web Locks API path: waitForPortalLogin uses the same lock name as reservePortalLogin
  const lockNames = [];
  const prevNavigator = globalThis.navigator;
  let held = false;
  const pendingWaiters = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        async request(name, optsOrCb, maybeCb) {
          lockNames.push(name);
          const opts = typeof optsOrCb === 'function' ? {} : optsOrCb;
          const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
          if (opts.ifAvailable && held) return cb(null);
          if (held) await new Promise(r => pendingWaiters.push(r));
          held = true;
          try {
            return await cb({ name });
          } finally {
            held = false;
            while (pendingWaiters.length) pendingWaiters.shift()();
          }
        }
      }
    }
  });
  try {
    const releaseLock = await vault.reservePortalLogin();
    assert.equal(typeof releaseLock, 'function');
    let lockWaiterDone = false;
    const lockWaiter = vault.waitForPortalLogin().then(() => { lockWaiterDone = true; });
    await Promise.resolve();
    assert.equal(lockWaiterDone, false);
    releaseLock();
    await lockWaiter;
    assert.equal(lockWaiterDone, true);
    assert.equal(lockNames.length, 2);
    assert.equal(lockNames[0], lockNames[1]);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: prevNavigator
    });
  }
});

test('markPortalLoginFailed serializes concurrent true/false updates through writeVault', async () => {
  const { vault } = await modPromise;
  const localData = {};
  const keyMap = new Map();
  let setCalls = 0;
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => {
      setCalls++;
      await new Promise(r => setTimeout(r, setCalls === 2 ? 25 : 0));
      Object.assign(localData, obj);
    },
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  try {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'pw' });
    const rev = localData[vault.VAULT_STORAGE_KEY].iv;
    await Promise.all([
      vault.markPortalLoginFailed(true, rev),
      vault.markPortalLoginFailed(false, rev)
    ]);
    assert.equal((await vault.getPortalVaultStatus()).failed, false);
    assert.equal(localData[vault.VAULT_FAILURE_PREFIX + rev], false);
  } finally {
    vault.setVaultKeyStoreForTests(null);
  }
});
