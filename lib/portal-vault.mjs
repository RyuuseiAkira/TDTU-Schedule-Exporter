// lib/portal-vault.mjs — Web Crypto AES-GCM-256 credential vault for opt-in TDTU Portal auto-login.
// Zero external dependencies; Node & Browser MV3 compatible; strict CSP; never stores plaintext on disk.
import { ext } from './shared.mjs';

export const VAULT_STORAGE_KEY = 'portalVault';
export const VAULT_SESSION_KEY = 'portalVaultSessionKey';
export const PBKDF2_ITERATIONS = 310000;
export const IDB_NAME = 'tdtu-portal-vault';
export const IDB_STORE = 'keys';
export const IDB_KEY_ID = 'device-aes-gcm';

const VAULT_VERSION = 1;
const MIN_PBKDF2_ITERATIONS = 100000;
export const MAX_PBKDF2_ITERATIONS = 2000000;
const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;

let testKeyStore = null;
const memKeyStore = new Map();
let memSessionKeyB64 = null;

function createCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function getCrypto() {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw createCodedError('CRYPTO_UNAVAILABLE', 'Web Crypto API is unavailable');
  }
  return c;
}

function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < view.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, view.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || !b64) {
    throw createCodedError('INVALID_ENCODING', 'Invalid base64 payload');
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ─── Pure Helpers ────────────────────────────────────────────────────────────

export function maskStudentId(id) {
  if (typeof id !== 'string') return '';
  const s = id.trim();
  const len = s.length;
  if (len === 0) return '';
  if (len <= 2) return '•'.repeat(len);
  if (len <= 4) return s[0] + '••' + s[len - 1];
  if (len === 5) return s.slice(0, 2) + '••' + s.slice(-1);
  if (len === 6) return s.slice(0, 2) + '•••' + s.slice(-2);
  return s.slice(0, 3) + '•••' + s.slice(-2);
}

export function isExactPortalLoginUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.hostname === 'stdportal.tdtu.edu.vn' &&
      u.port === '' &&
      /^\/login(?:\/|$)/i.test(u.pathname)
    );
  } catch {
    return false;
  }
}

// ─── Pluggable Device Key Store (IndexedDB / In-Memory Fallback / Test Adapter)

export function setVaultKeyStoreForTests(adapter) {
  if (adapter === null || adapter === undefined) {
    testKeyStore = null;
    memKeyStore.clear();
    memSessionKeyB64 = null;
    return;
  }
  if (
    typeof adapter !== 'object' ||
    typeof adapter.get !== 'function' ||
    typeof adapter.set !== 'function' ||
    (typeof adapter.del !== 'function' && typeof adapter.delete !== 'function')
  ) {
    throw createCodedError('INVALID_KEY_STORE', 'Key store adapter must implement get, set, and del');
  }
  testKeyStore = adapter;
}

function openKeyDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open vault IndexedDB'));
    req.onblocked = () => reject(new Error('Vault IndexedDB upgrade blocked'));
  });
}

async function idbGet(id) {
  const db = await openKeyDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error || new Error('Failed to read vault key'));
      tx.onabort = () => reject(tx.error || new Error('Vault key read aborted'));
    });
  } finally {
    db.close();
  }
}

async function idbSet(id, key) {
  const db = await openKeyDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(key, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write vault key'));
      tx.onabort = () => reject(tx.error || new Error('Vault key write aborted'));
    });
  } finally {
    db.close();
  }
}

async function idbDel(id) {
  const db = await openKeyDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete vault key'));
      tx.onabort = () => reject(tx.error || new Error('Vault key delete aborted'));
    });
  } finally {
    db.close();
  }
}

async function keyStoreGet(id) {
  if (testKeyStore) return (await testKeyStore.get(id)) ?? null;
  if (typeof indexedDB !== 'undefined') return idbGet(id);
  return memKeyStore.get(id) ?? null;
}

async function keyStoreSet(id, key) {
  if (testKeyStore) {
    await testKeyStore.set(id, key);
    return;
  }
  if (typeof indexedDB !== 'undefined') {
    await idbSet(id, key);
    return;
  }
  memKeyStore.set(id, key);
}

async function keyStoreDel(id) {
  if (testKeyStore) {
    if (typeof testKeyStore.del === 'function') await testKeyStore.del(id);
    else await testKeyStore.delete(id);
    return;
  }
  if (typeof indexedDB !== 'undefined') {
    await idbDel(id);
    return;
  }
  memKeyStore.delete(id);
}

// ─── Storage Helpers (local ciphertext + RAM-only session key) ───────────────

function getLocalStorage() {
  const local = ext.storage?.local;
  if (!local) throw createCodedError('STORAGE_UNAVAILABLE', 'Extension local storage is unavailable');
  return local;
}

function getSessionStorage() {
  const session = ext.storage?.session;
  return session && typeof session.get === 'function' && typeof session.set === 'function' ? session : null;
}

function isValidVaultRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (raw.v !== VAULT_VERSION) return false;
  if (raw.mode !== 'pin' && raw.mode !== 'device') return false;
  if (typeof raw.iv !== 'string' || !raw.iv || typeof raw.ct !== 'string' || !raw.ct) return false;
  if (raw.mode === 'pin') {
    if (typeof raw.salt !== 'string' || !raw.salt) return false;
    if (!Number.isInteger(raw.iterations) || raw.iterations < MIN_PBKDF2_ITERATIONS || raw.iterations > MAX_PBKDF2_ITERATIONS) return false;
  }
  return true;
}

async function readVaultRecord() {
  const res = await getLocalStorage().get(VAULT_STORAGE_KEY);
  const raw = res?.[VAULT_STORAGE_KEY];
  return isValidVaultRecord(raw) ? raw : null;
}

async function writeVaultRecord(record) {
  await getLocalStorage().set({ [VAULT_STORAGE_KEY]: record });
}

async function removeVaultRecord() {
  await getLocalStorage().remove(VAULT_STORAGE_KEY);
}

async function readSessionKeyB64() {
  const session = getSessionStorage();
  if (session) {
    const res = await session.get(VAULT_SESSION_KEY);
    const val = res?.[VAULT_SESSION_KEY];
    return typeof val === 'string' && val.length > 0 ? val : null;
  }
  return memSessionKeyB64;
}

async function writeSessionKeyB64(b64) {
  const session = getSessionStorage();
  if (session) {
    memSessionKeyB64 = null;
    await session.set({ [VAULT_SESSION_KEY]: b64 });
  } else {
    memSessionKeyB64 = b64;
  }
}

async function clearSessionKey() {
  memSessionKeyB64 = null;
  const session = getSessionStorage();
  if (session && typeof session.remove === 'function') {
    await session.remove(VAULT_SESSION_KEY);
  }
}

// ─── Web Crypto Primitives ───────────────────────────────────────────────────

async function derivePinAesKey(pin, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const c = getCrypto();
  const pinBytes = new TextEncoder().encode(pin);
  try {
    const baseKey = await c.subtle.importKey('raw', pinBytes, 'PBKDF2', false, ['deriveKey']);
    return await c.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      true, // extractable only to serialize raw key bytes into RAM-only ext.storage.session
      ['encrypt', 'decrypt']
    );
  } finally {
    pinBytes.fill(0);
  }
}

async function exportKeyToBase64(key) {
  const c = getCrypto();
  const raw = new Uint8Array(await c.subtle.exportKey('raw', key));
  try {
    return bytesToBase64(raw);
  } finally {
    raw.fill(0);
  }
}

async function importSessionAesKey(rawB64) {
  const c = getCrypto();
  const raw = base64ToBytes(rawB64);
  try {
    if (raw.byteLength !== 32) throw createCodedError('INVALID_KEY', 'Invalid session key length');
    return await c.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  } finally {
    raw.fill(0);
  }
}

async function generateDeviceAesKey() {
  const c = getCrypto();
  return c.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptCredentials(key, ivBytes, studentId, password) {
  const c = getCrypto();
  const ptBytes = new TextEncoder().encode(JSON.stringify({ studentId, password }));
  try {
    const ctBuf = await c.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, key, ptBytes);
    return new Uint8Array(ctBuf);
  } finally {
    ptBytes.fill(0);
  }
}

async function decryptCredentials(key, ivB64, ctB64) {
  const c = getCrypto();
  const ivBytes = base64ToBytes(ivB64);
  const ctBytes = base64ToBytes(ctB64);
  const ptBuf = await c.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, key, ctBytes);
  const ptBytes = new Uint8Array(ptBuf);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(ptBytes));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.studentId !== 'string' ||
      typeof parsed.password !== 'string'
    ) {
      throw createCodedError('INVALID_PAYLOAD', 'Decrypted vault payload is invalid');
    }
    return { studentId: parsed.studentId, password: parsed.password };
  } finally {
    ptBytes.fill(0);
  }
}

// ─── Input Validation ────────────────────────────────────────────────────────

function validateSaveInputs(studentId, password, pin) {
  if (typeof studentId !== 'string' || CTRL_CHAR_RE.test(studentId)) {
    throw createCodedError('INVALID_STUDENT_ID', 'Student ID must be 3 to 32 valid characters');
  }
  const cleanId = studentId.trim();
  if (cleanId.length < 3 || cleanId.length > 32) {
    throw createCodedError('INVALID_STUDENT_ID', 'Student ID must be 3 to 32 valid characters');
  }

  if (typeof password !== 'string' || password.length < 1 || password.length > 128 || CTRL_CHAR_RE.test(password)) {
    throw createCodedError('INVALID_PASSWORD', 'Password must be 1 to 128 valid characters');
  }

  const normalizedPin = pin === undefined || pin === null ? '' : pin;
  if (typeof normalizedPin !== 'string') {
    throw createCodedError('INVALID_PIN', 'Vault PIN must be a string');
  }
  if (normalizedPin.length > 0 && (normalizedPin.length < 4 || normalizedPin.length > 64 || CTRL_CHAR_RE.test(normalizedPin))) {
    throw createCodedError('INVALID_PIN', 'Vault PIN must be 4 to 64 valid characters');
  }

  return { cleanId, password, pin: normalizedPin };
}

// ─── Public Vault API ────────────────────────────────────────────────────────

export async function getPortalVaultStatus() {
  const vault = await readVaultRecord();
  if (!vault) {
    return {
      configured: false,
      mode: 'none',
      unlocked: false,
      studentIdMask: '',
      failed: false,
      updatedAt: 0
    };
  }

  let unlocked = false;
  if (vault.mode === 'pin') {
    unlocked = Boolean(await readSessionKeyB64());
  } else {
    try {
      unlocked = Boolean(await keyStoreGet(IDB_KEY_ID));
    } catch {
      unlocked = false;
    }
  }

  return {
    configured: true,
    mode: vault.mode,
    unlocked,
    studentIdMask: typeof vault.studentIdMask === 'string' ? vault.studentIdMask : '',
    failed: Boolean(vault.failed),
    updatedAt: Number.isFinite(vault.updatedAt) ? vault.updatedAt : 0
  };
}

export async function savePortalCredentials({ studentId, password, pin = '' } = {}) {
  const validated = validateSaveInputs(studentId, password, pin);
  const c = getCrypto();
  const iv = c.getRandomValues(new Uint8Array(12));
  const studentIdMask = maskStudentId(validated.cleanId);
  const updatedAt = Date.now();

  if (validated.pin.length > 0) {
    const salt = c.getRandomValues(new Uint8Array(16));
    const key = await derivePinAesKey(validated.pin, salt, PBKDF2_ITERATIONS);
    const ct = await encryptCredentials(key, iv, validated.cleanId, validated.password);
    const rawKeyB64 = await exportKeyToBase64(key);

    await writeVaultRecord({
      v: VAULT_VERSION,
      mode: 'pin',
      kdf: 'PBKDF2-SHA256',
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(ct),
      studentIdMask,
      updatedAt,
      failed: false
    });
    await writeSessionKeyB64(rawKeyB64);
    try {
      await keyStoreDel(IDB_KEY_ID);
    } catch {
      // Best-effort cleanup of prior device key when switching to PIN mode.
    }
  } else {
    const deviceKey = await generateDeviceAesKey();
    const ct = await encryptCredentials(deviceKey, iv, validated.cleanId, validated.password);

    await keyStoreSet(IDB_KEY_ID, deviceKey);
    await writeVaultRecord({
      v: VAULT_VERSION,
      mode: 'device',
      iv: bytesToBase64(iv),
      ct: bytesToBase64(ct),
      studentIdMask,
      updatedAt,
      failed: false
    });
    await clearSessionKey();
  }

  return getPortalVaultStatus();
}

export async function unlockPortalVault(pin) {
  if (typeof pin !== 'string' || pin.length === 0) {
    throw createCodedError('WRONG_PIN', 'Incorrect vault PIN');
  }
  const vault = await readVaultRecord();
  if (!vault || vault.mode !== 'pin') {
    throw createCodedError('VAULT_NOT_PIN_MODE', 'Vault is not configured in PIN mode');
  }

  const salt = base64ToBytes(vault.salt);
  const key = await derivePinAesKey(pin, salt, vault.iterations);

  try {
    await decryptCredentials(key, vault.iv, vault.ct);
  } catch {
    throw createCodedError('WRONG_PIN', 'Incorrect vault PIN');
  }

  const rawKeyB64 = await exportKeyToBase64(key);
  await writeSessionKeyB64(rawKeyB64);
  return { unlocked: true };
}

export async function lockPortalVault() {
  await clearSessionKey();
  return { unlocked: false };
}

export async function readPortalCredentials() {
  const vault = await readVaultRecord();
  if (!vault) return { ok: false, reason: 'unconfigured' };
  if (vault.failed === true) return { ok: false, reason: 'failed' };

  if (vault.mode === 'pin') {
    const rawKeyB64 = await readSessionKeyB64();
    if (!rawKeyB64) return { ok: false, reason: 'locked' };
    try {
      const key = await importSessionAesKey(rawKeyB64);
      const { studentId, password } = await decryptCredentials(key, vault.iv, vault.ct);
      return { ok: true, studentId, password };
    } catch {
      await clearSessionKey();
      return { ok: false, reason: 'locked' };
    }
  }

  let deviceKey = null;
  try {
    deviceKey = await keyStoreGet(IDB_KEY_ID);
  } catch {
    deviceKey = null;
  }
  if (!deviceKey) return { ok: false, reason: 'key_missing' };

  try {
    const { studentId, password } = await decryptCredentials(deviceKey, vault.iv, vault.ct);
    return { ok: true, studentId, password };
  } catch {
    return { ok: false, reason: 'key_missing' };
  }
}

export async function markPortalLoginFailed(failed = true) {
  const vault = await readVaultRecord();
  if (!vault) return getPortalVaultStatus();
  const nextFailed = Boolean(failed);
  if (Boolean(vault.failed) !== nextFailed) {
    await writeVaultRecord({ ...vault, failed: nextFailed });
  }
  return getPortalVaultStatus();
}

export async function clearPortalCredentials() {
  await removeVaultRecord();
  await clearSessionKey();
  try {
    await keyStoreDel(IDB_KEY_ID);
  } catch {
    // Ignore missing key store errors during wipe.
  }
  return getPortalVaultStatus();
}
