// tests/unit/portal-vault.test.cjs — PBKDF2 310k + AES-GCM-256 PIN/Device vault, anti-lockout fuse, iteration DoS cap.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome } = installChromeMock();

const modPromise = (async () => {
  const vault = await import('../../lib/portal-vault.mjs');
  const settings = await import('../../lib/settings.mjs');
  return { vault, settings };
})();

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
    // Pure helpers: maskStudentId & isExactPortalLoginUrl
    assert.equal(vault.maskStudentId('52200123'), '522•••23');
    assert.equal(vault.maskStudentId('1234'), '1••4');
    assert.equal(vault.maskStudentId('abc'), 'a••c');
    assert.equal(vault.isExactPortalLoginUrl('https://stdportal.tdtu.edu.vn/Login/Index'), true);
    assert.equal(vault.isExactPortalLoginUrl('https://stdportal.tdtu.edu.vn/login'), true);
    assert.equal(vault.isExactPortalLoginUrl('http://stdportal.tdtu.edu.vn/Login/Index'), false);
    assert.equal(vault.isExactPortalLoginUrl('https://stdportal.tdtu.edu.vn:8443/Login/Index'), false);
    assert.equal(vault.isExactPortalLoginUrl('https://evil.stdportal.tdtu.edu.vn/Login/Index'), false);
    assert.equal(vault.isExactPortalLoginUrl('https://stdportal.tdtu.edu.vn/Home/Index'), false);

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
    await vault.lockPortalVault();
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
