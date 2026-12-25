// lib/tdtu-api.mjs — MV3 TDTU Student Mobile API HTTPS client, RAM-only session persistence, and single-flight vault re-auth.
import {
  MOBILE_API_BASE,
  MOBILE_API_CLIENT,
  MOBILE_API_DEVICE_ID_KEY,
  MOBILE_API_SESSION_KEY,
  MOBILE_API_TIMEOUT_MS
} from './config.mjs';
import {
  markPortalLoginFailed,
  readPortalCredentials,
  reservePortalLogin,
  waitForPortalLogin
} from './portal-vault.mjs';
import { ext, loadSettings, SETTINGS } from './shared.mjs';
import {
  normalizeStudentProfile,
  stripControlChars,
  toPublicSession
} from './tdtu-session.mjs';

const MAX_TOKEN_LEN = 8192;
const MAX_RESPONSE_CHARS = 5 * 1024 * 1024;
const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;
const HOST_FAILURE_THRESHOLD = 2;
const HOST_COOLDOWN_MS = 30_000;
const FORCE_BURST_DEDUP_MS = 5_000;
const OUTAGE_CODES = new Set(['TIMEOUT', 'NETWORK_ERROR', 'CAPTIVE_PORTAL', 'RATE_LIMITED', 'SERVER_DOWN']);
const NON_OUTAGE_CODES = new Set(['ABORTED', 'INVALID_CREDENTIALS', 'RESPONSE_TOO_LARGE']);
const NON_OUTAGE_STATUSES = new Set([400, 401, 404]);
const CAPTIVE_PORTAL_PREFIXES = ['<!doctype', '<html', '<head', '<body'];

let deviceIdPromise = null;
let reloginPromise = null;
let sessionEpoch = 0;
let hostCircuit = {
  consecutiveFailures: 0,
  openedAt: 0,
  lastCode: 'NETWORK_ERROR',
  lastStatus: 0
};

export function looksLikeCaptivePortalHtml(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim().toLowerCase();
  if (!trimmed) return false;
  return CAPTIVE_PORTAL_PREFIXES.some(prefix => trimmed.startsWith(prefix));
}

export function isOutageFailure(code, status = 0) {
  if (NON_OUTAGE_STATUSES.has(status)) return false;
  if (typeof code === 'string' && NON_OUTAGE_CODES.has(code)) return false;
  if (typeof code === 'string' && OUTAGE_CODES.has(code)) return true;
  if (typeof status === 'number' && Number.isFinite(status)) {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }
  return false;
}

export function resetHostCircuitForTests() {
  hostCircuit = {
    consecutiveFailures: 0,
    openedAt: 0,
    lastCode: 'NETWORK_ERROR',
    lastStatus: 0
  };
}

export function checkHostOutage(nowMs = Date.now(), { force = false } = {}) {
  if (!hostCircuit.openedAt) return null;
  const elapsed = nowMs - hostCircuit.openedAt;
  const windowMs = force ? FORCE_BURST_DEDUP_MS : HOST_COOLDOWN_MS;
  if (elapsed >= 0 && elapsed < windowMs) {
    return { code: hostCircuit.lastCode, status: hostCircuit.lastStatus };
  }
  return null;
}

export function recordHostOutage(code, status = 0, nowMs = Date.now()) {
  if (!isOutageFailure(code, status)) return;
  hostCircuit.consecutiveFailures++;
  hostCircuit.lastCode = code || 'NETWORK_ERROR';
  hostCircuit.lastStatus = typeof status === 'number' ? status : 0;
  if (hostCircuit.consecutiveFailures >= HOST_FAILURE_THRESHOLD) {
    hostCircuit.openedAt = nowMs;
  }
}

export function recordHostSuccess() {
  hostCircuit.consecutiveFailures = 0;
  hostCircuit.openedAt = 0;
  hostCircuit.lastCode = 'NETWORK_ERROR';
  hostCircuit.lastStatus = 0;
}

function recordIfTracked(skipCircuit, code, status = 0) {
  if (!skipCircuit) recordHostOutage(code, status);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstNonEmptyString(values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function firstCleanString(values, max) {
  for (const value of values) {
    const cleaned = stripControlChars(value, max);
    if (cleaned) return cleaned;
  }
  return '';
}

function stripBearerPrefix(value) {
  return typeof value === 'string' ? value.replace(/^\s*Bearer(?:\s+|$)/i, '').trim() : '';
}

function sanitizeToken(value) {
  if (typeof value !== 'string' || CTRL_CHAR_RE.test(value)) return '';
  const cleaned = stripBearerPrefix(value);
  if (!cleaned || cleaned.length > MAX_TOKEN_LEN) return '';
  return cleaned;
}

function isMalformedTokenCandidate(value) {
  if (typeof value !== 'string') return false;
  if (CTRL_CHAR_RE.test(value)) return true;
  return stripBearerPrefix(value).length > MAX_TOKEN_LEN;
}

function sanitizeErrorMessage(raw, secret = '') {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/[\x00-\x1F\x7F]/g, ' ');
  if (secret) {
    const cleanSecret = secret.replace(/[\x00-\x1F\x7F]/g, ' ');
    if (text.includes(secret)) text = text.split(secret).join('***');
    if (cleanSecret && cleanSecret !== secret && text.includes(cleanSecret)) {
      text = text.split(cleanSecret).join('***');
    }
  }
  return text.trim().slice(0, 200);
}

export function createApiError(code, message, options = {}) {
  const errOptions = options && options.cause !== undefined ? { cause: options.cause } : undefined;
  const err = new Error(message, errOptions);
  err.code = code;
  if (typeof options?.status === 'number') err.status = options.status;
  return err;
}

function assertSessionEpoch(epoch, cause) {
  if (epoch !== sessionEpoch) {
    throw createApiError('ABORTED', 'Request aborted', cause !== undefined ? { cause } : undefined);
  }
}

function mapSilentError(err, silent) {
  if (!silent || !err || typeof err.code !== 'string') return err;
  if (err.code === 'VAULT_LOCKED') {
    return createApiError('SILENT_VAULT_LOCKED', err.message, { status: err.status, cause: err });
  }
  if (err.code === 'VAULT_FAILED' || err.code === 'VAULT_KEY_MISSING' || err.code === 'AUTH_REQUIRED') {
    return createApiError('SILENT_AUTH_REQUIRED', err.message, { status: err.status, cause: err });
  }
  return err;
}

function buildTimeoutSignal(signal) {
  const timeoutSignal = AbortSignal.timeout(MOBILE_API_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function awaitWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createApiError('ABORTED', 'Request aborted', { cause: signal.reason }));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(createApiError('ABORTED', 'Request aborted', { cause: signal.reason }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function getLocalStorage() {
  const local = ext.storage?.local;
  if (!local || typeof local.get !== 'function' || typeof local.set !== 'function') {
    throw createApiError('API_ERROR', 'Extension local storage is unavailable');
  }
  return local;
}

function getSessionStorage() {
  const session = ext.storage?.session;
  return session && typeof session.get === 'function' && typeof session.set === 'function' ? session : null;
}

export async function getOrCreateDeviceId() {
  const local = getLocalStorage();
  const stored = await local.get(MOBILE_API_DEVICE_ID_KEY);
  const existing = firstNonEmptyString([stored?.[MOBILE_API_DEVICE_ID_KEY]]);
  if (existing) return existing;

  if (!deviceIdPromise) {
    deviceIdPromise = (async () => {
      const recheck = await local.get(MOBILE_API_DEVICE_ID_KEY);
      const found = firstNonEmptyString([recheck?.[MOBILE_API_DEVICE_ID_KEY]]);
      if (found) return found;
      const generated = globalThis.crypto.randomUUID();
      await local.set({ [MOBILE_API_DEVICE_ID_KEY]: generated });
      return generated;
    })().finally(() => {
      deviceIdPromise = null;
    });
  }
  return deviceIdPromise;
}

function normalizeStoredSession(raw) {
  if (!isPlainObject(raw)) return null;
  const token = sanitizeToken(raw.token);
  if (!token) return null;
  return {
    token,
    mssv: stripControlChars(raw.mssv, 32),
    fullName: stripControlChars(raw.fullName, 120),
    email: stripControlChars(raw.email, 120),
    hasSecondMajor: Boolean(raw.hasSecondMajor),
    authenticatedAt: Number.isFinite(raw.authenticatedAt) ? raw.authenticatedAt : 0
  };
}

export async function readApiSession() {
  const session = getSessionStorage();
  if (!session) return null;
  const stored = await session.get(MOBILE_API_SESSION_KEY);
  return normalizeStoredSession(stored?.[MOBILE_API_SESSION_KEY]);
}

async function writeApiSession(sessionData) {
  const session = getSessionStorage();
  if (!session) throw createApiError('API_ERROR', 'Extension session storage is unavailable');
  const normalized = normalizeStoredSession(sessionData);
  if (!normalized) throw createApiError('API_ERROR', 'Invalid Mobile API session payload');
  await session.set({ [MOBILE_API_SESSION_KEY]: normalized });
  return normalized;
}

async function clearApiSession() {
  const session = getSessionStorage();
  if (session && typeof session.remove === 'function') {
    await session.remove(MOBILE_API_SESSION_KEY);
  }
}

async function clearApiSessionIfMatches(token) {
  if (!token) return;
  const current = await readApiSession();
  if (current?.token === token) {
    await clearApiSession();
  }
}

function encodeFormFields(fields) {
  const params = new URLSearchParams();
  if (isPlainObject(fields)) {
    for (const [key, value] of Object.entries(fields)) {
      params.set(key, value === undefined || value === null ? '' : String(value));
    }
  }
  return params.toString();
}

async function rawPost(endpoint, fields = {}, {
  token = '',
  signal,
  parseJson = true,
  force = false,
  skipCircuit = false
} = {}) {
  if (signal?.aborted) {
    throw createApiError('ABORTED', 'Request aborted', { cause: signal.reason });
  }
  if (!skipCircuit) {
    const outage = checkHostOutage(Date.now(), { force });
    if (outage) {
      const opts = outage.status > 0 ? { status: outage.status } : {};
      throw createApiError(outage.code, `Mobile API temporarily unavailable (${outage.code})`, opts);
    }
  }

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json'
  };
  const cleanToken = sanitizeToken(token);
  if (cleanToken) headers.Authorization = 'Bearer ' + cleanToken;

  let response;
  try {
    response = await fetch(MOBILE_API_BASE + endpoint, {
      method: 'POST',
      credentials: 'omit',
      headers,
      body: encodeFormFields(fields),
      signal: buildTimeoutSignal(signal)
    });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createApiError('ABORTED', 'Request aborted', { cause: err });
    }
    if (err?.name === 'TimeoutError') {
      recordIfTracked(skipCircuit, 'TIMEOUT', 0);
      throw createApiError('TIMEOUT', 'Mobile API request timed out', { cause: err });
    }
    recordIfTracked(skipCircuit, 'NETWORK_ERROR', 0);
    throw createApiError('NETWORK_ERROR', 'Mobile API network request failed', { cause: err });
  }

  if (response.status === 401) {
    return { unauthorized: true, status: 401, data: null };
  }
  if (!response.ok) {
    const status = response.status;
    if (status === 408 || status === 504) {
      recordIfTracked(skipCircuit, 'TIMEOUT', status);
      throw createApiError('TIMEOUT', `Mobile API HTTP ${status}`, { status });
    }
    if (status === 429) {
      recordIfTracked(skipCircuit, 'RATE_LIMITED', status);
      throw createApiError('RATE_LIMITED', `Mobile API HTTP ${status}`, { status });
    }
    if (status >= 500 && status <= 599) {
      recordIfTracked(skipCircuit, 'SERVER_DOWN', status);
      throw createApiError('SERVER_DOWN', `Mobile API HTTP ${status}`, { status });
    }
    throw createApiError('API_ERROR', `Mobile API HTTP ${status}`, { status });
  }

  const contentLengthHeader = response.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_CHARS) {
      response.body?.cancel?.().catch?.(() => {});
      throw createApiError('API_ERROR', 'Mobile API response too large', { status: response.status });
    }
  }

  let text = '';
  try {
    text = await response.text();
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createApiError('ABORTED', 'Request aborted', { cause: err });
    }
    if (err?.name === 'TimeoutError') {
      recordIfTracked(skipCircuit, 'TIMEOUT', 0);
      throw createApiError('TIMEOUT', 'Mobile API response timed out', { cause: err });
    }
    recordIfTracked(skipCircuit, 'NETWORK_ERROR', 0);
    throw createApiError('NETWORK_ERROR', 'Failed to read Mobile API response', { cause: err });
  }

  if (text.length > MAX_RESPONSE_CHARS) {
    throw createApiError('API_ERROR', 'Mobile API response too large', { status: response.status });
  }

  if (parseJson === false) {
    return { unauthorized: false, status: response.status, data: text };
  }

  const trimmed = text.trim();
  if (!trimmed) {
    if (parseJson === 'lenient') {
      if (!skipCircuit) recordHostSuccess();
      return { unauthorized: false, status: response.status, data: null };
    }
    throw createApiError('API_ERROR', 'Empty JSON response from Mobile API', { status: response.status });
  }

  if (looksLikeCaptivePortalHtml(trimmed)) {
    recordIfTracked(skipCircuit, 'CAPTIVE_PORTAL', response.status);
    throw createApiError('CAPTIVE_PORTAL', 'Mobile API returned HTML instead of JSON', { status: response.status });
  }

  try {
    let parsed = JSON.parse(trimmed);
    if (typeof parsed === 'string') {
      const inner = parsed.trim();
      if (/^[\[{]/.test(inner)) {
        try {
          parsed = JSON.parse(inner);
        } catch {
          // Keep original string if inner text is not valid JSON.
        }
      }
    }
    if (!skipCircuit) recordHostSuccess();
    return { unauthorized: false, status: response.status, data: parsed };
  } catch (err) {
    if (parseJson === 'lenient') {
      if (!skipCircuit) recordHostSuccess();
      return { unauthorized: false, status: response.status, data: trimmed };
    }
    throw createApiError('API_ERROR', 'Invalid JSON response from Mobile API', {
      status: response.status,
      cause: err
    });
  }
}

export async function apiLogin({ username, password, signal } = {}) {
  const cleanUser = stripControlChars(username, 64);
  const rawPass = typeof password === 'string' ? password : '';
  if (!cleanUser || !rawPass) {
    throw createApiError('INVALID_CREDENTIALS', 'Student ID and password are required');
  }

  const epoch = sessionEpoch;
  const deviceid = await getOrCreateDeviceId();
  const res = await rawPost('login/checklogin', {
    username: cleanUser,
    password: rawPass,
    deviceid,
    model: MOBILE_API_CLIENT.model,
    systemversion: MOBILE_API_CLIENT.systemversion,
    devicetype: MOBILE_API_CLIENT.devicetype,
    deviceName: MOBILE_API_CLIENT.deviceName
  }, { signal, parseJson: true, force: true });

  if (res.unauthorized) {
    throw createApiError('INVALID_CREDENTIALS', 'Invalid username or password', { status: 401 });
  }

  const data = res.data;
  if (!isPlainObject(data)) {
    throw createApiError('API_ERROR', 'Invalid login response from Mobile API', { status: res.status });
  }

  const tokenCandidates = [data.id_token, data.token, data.Token, data.access_token];
  const token = tokenCandidates.map(sanitizeToken).find(Boolean) || '';
  if (data.login === false || (!data.login && !token && !tokenCandidates.some(isMalformedTokenCandidate))) {
    const serverMsg = sanitizeErrorMessage(data.message, rawPass);
    throw createApiError('INVALID_CREDENTIALS', serverMsg || 'Invalid username or password');
  }
  if (!token) {
    throw createApiError('API_ERROR', 'Login response missing or invalid id_token', { status: res.status });
  }
  if (signal?.aborted) {
    throw createApiError('ABORTED', 'Request aborted', { cause: signal.reason });
  }
  assertSessionEpoch(epoch, signal?.reason);

  let session = {
    token,
    mssv: firstCleanString([data.username, cleanUser], 32),
    fullName: firstCleanString([data.fullName, data.FullName, data.HoTen], 120),
    email: firstCleanString([data.email, data.Email], 120),
    hasSecondMajor: false,
    authenticatedAt: Date.now()
  };

  try {
    const infoRes = await rawPost('StudentInfo/GetInfo', { deviceid }, { token, signal, parseJson: true });
    if (!infoRes.unauthorized && infoRes.data) {
      const profile = normalizeStudentProfile(infoRes.data);
      session = {
        ...session,
        mssv: profile.mssv || session.mssv,
        fullName: profile.fullName || session.fullName,
        email: profile.email || session.email,
        hasSecondMajor: Boolean(profile.hasSecondMajor)
      };
    }
  } catch (err) {
    if (signal?.aborted || err?.code === 'ABORTED' || err?.name === 'AbortError') {
      throw err?.code === 'ABORTED' ? err : createApiError('ABORTED', 'Request aborted', { cause: err });
    }
    // StudentInfo/GetInfo enrichment is best-effort.
  }

  if (signal?.aborted) {
    throw createApiError('ABORTED', 'Request aborted', { cause: signal.reason });
  }
  assertSessionEpoch(epoch, signal?.reason);
  const saved = await writeApiSession(session);
  if (epoch !== sessionEpoch) {
    await clearApiSessionIfMatches(saved.token);
    assertSessionEpoch(epoch);
  }
  return { session: toPublicSession(saved) };
}

export async function apiValidateToken({ signal } = {}) {
  const epoch = sessionEpoch;
  const session = await readApiSession();
  if (!session || epoch !== sessionEpoch) return { valid: false, session: null };

  const deviceid = await getOrCreateDeviceId();
  const res = await rawPost('Login/RefeshValidateToken', {
    deviceid,
    model: MOBILE_API_CLIENT.model,
    systemVersion: MOBILE_API_CLIENT.systemversion,
    deviceType: MOBILE_API_CLIENT.devicetype,
    deviceName: MOBILE_API_CLIENT.deviceName
  }, { token: session.token, signal, parseJson: 'lenient' });

  if (epoch !== sessionEpoch) {
    return { valid: false, session: null };
  }

  if (res.unauthorized) {
    await clearApiSessionIfMatches(session.token);
    return { valid: false, session: null };
  }

  if (res.data === false || (typeof res.data === 'string' && res.data.trim().toLowerCase() === 'false')) {
    await clearApiSessionIfMatches(session.token);
    return { valid: false, session: null };
  }

  if (isPlainObject(res.data)) {
    if (res.data.valid === false || res.data.isValid === false || res.data.login === false) {
      await clearApiSessionIfMatches(session.token);
      return { valid: false, session: null };
    }
    const tokenCandidates = [res.data.id_token, res.data.token, res.data.Token, res.data.access_token];
    const rotated = tokenCandidates.map(sanitizeToken).find(Boolean) || '';
    if (!rotated && tokenCandidates.some(isMalformedTokenCandidate)) {
      throw createApiError('API_ERROR', 'Invalid rotated token from Mobile API', { status: res.status });
    }
    if (rotated && rotated !== session.token) {
      if (epoch !== sessionEpoch) return { valid: false, session: null };
      const updated = await writeApiSession({ ...session, token: rotated });
      if (epoch !== sessionEpoch) {
        await clearApiSessionIfMatches(updated.token);
        return { valid: false, session: null };
      }
      return { valid: true, session: toPublicSession(updated) };
    }
  }

  return { valid: true, session: toPublicSession(session) };
}

export async function apiLogout({ signal } = {}) {
  sessionEpoch++;
  let token = '';
  try {
    const session = await readApiSession();
    token = session?.token || '';
  } catch {
    // Still clear local session below.
  }
  try {
    await clearApiSession();
  } catch {
    // Best-effort session clear.
  }
  if (token) {
    try {
      const deviceid = await getOrCreateDeviceId();
      await rawPost('Login/Logout', { deviceid }, {
        token,
        signal,
        parseJson: 'lenient',
        skipCircuit: true
      });
    } catch {
      // Best-effort remote revoke; local session is already cleared.
    }
  }
  return { ok: true };
}

async function runVaultRecovery(failedToken, epoch = sessionEpoch) {
  await loadSettings();
  assertSessionEpoch(epoch);

  const current = await readApiSession();
  assertSessionEpoch(epoch);
  if (current?.token && current.token !== failedToken) {
    return current;
  }

  if (!SETTINGS.autoPortalLogin) {
    await clearApiSessionIfMatches(failedToken);
    throw createApiError('AUTH_REQUIRED', 'Automatic re-login is disabled', { status: 401 });
  }

  const creds = await readPortalCredentials();
  assertSessionEpoch(epoch);
  if (!creds.ok) {
    await clearApiSessionIfMatches(failedToken);
    if (creds.reason === 'locked') {
      throw createApiError('VAULT_LOCKED', 'Credential vault is locked');
    }
    if (creds.reason === 'failed') {
      throw createApiError('VAULT_FAILED', 'Saved vault credentials previously failed');
    }
    if (creds.reason === 'key_missing') {
      throw createApiError('VAULT_KEY_MISSING', 'Credential vault device key is missing');
    }
    throw createApiError('AUTH_REQUIRED', 'Authentication required', { status: 401 });
  }

  const release = await reservePortalLogin();
  if (!release) {
    await waitForPortalLogin();
    assertSessionEpoch(epoch);
    const afterWait = await readApiSession();
    assertSessionEpoch(epoch);
    if (afterWait?.token && afterWait.token !== failedToken) {
      return afterWait;
    }
    await clearApiSessionIfMatches(failedToken);
    throw createApiError('AUTH_REQUIRED', 'Authentication already in progress');
  }

  try {
    assertSessionEpoch(epoch);
    const afterLock = await readApiSession();
    assertSessionEpoch(epoch);
    if (afterLock?.token && afterLock.token !== failedToken) {
      return afterLock;
    }

    await apiLogin({ username: creds.studentId, password: creds.password });
    assertSessionEpoch(epoch);
    await markPortalLoginFailed(false, creds.revision);

    const fresh = await readApiSession();
    assertSessionEpoch(epoch);
    if (!fresh?.token) {
      throw createApiError('AUTH_REQUIRED', 'Session unavailable after login');
    }
    return fresh;
  } catch (err) {
    if (err?.code === 'ABORTED') throw err;
    assertSessionEpoch(epoch, err);
    await clearApiSessionIfMatches(failedToken);
    if (err?.code === 'INVALID_CREDENTIALS') {
      await markPortalLoginFailed(true, creds.revision);
      throw createApiError('VAULT_FAILED', 'Saved vault credentials were rejected', { cause: err });
    }
    throw err;
  } finally {
    release();
  }
}

async function recoverSession({ failedToken, silent, signal, epoch = sessionEpoch }) {
  if (signal?.aborted) {
    throw createApiError('ABORTED', 'Request aborted', { cause: signal.reason });
  }
  assertSessionEpoch(epoch, signal?.reason);

  const existing = await readApiSession();
  assertSessionEpoch(epoch, signal?.reason);
  if (existing?.token && existing.token !== failedToken) {
    return existing;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const joined = Boolean(reloginPromise);
    if (!reloginPromise) {
      const active = runVaultRecovery(failedToken, epoch).finally(() => {
        if (reloginPromise === active) reloginPromise = null;
      });
      active.catch(() => {});
      reloginPromise = active;
    }

    const inFlight = reloginPromise;
    let recovered;
    try {
      recovered = await awaitWithAbort(inFlight, signal);
    } catch (err) {
      if (err?.code === 'ABORTED') throw err;
      assertSessionEpoch(epoch, err);
      await clearApiSessionIfMatches(failedToken);
      throw mapSilentError(err, silent);
    }

    assertSessionEpoch(epoch, signal?.reason);
    if (recovered?.token && recovered.token !== failedToken) {
      return recovered;
    }

    // Joined an earlier recovery that resolved to the token we just failed with; retry once.
    if (joined && attempt === 0) {
      await inFlight.catch(() => {});
      assertSessionEpoch(epoch, signal?.reason);
      const refreshed = await readApiSession();
      assertSessionEpoch(epoch, signal?.reason);
      if (refreshed?.token && refreshed.token !== failedToken) {
        return refreshed;
      }
      continue;
    }
    break;
  }

  throw mapSilentError(createApiError('AUTH_REQUIRED', 'Authentication required', { status: 401 }), silent);
}

export async function apiPost(endpoint, fields = {}, opts = {}) {
  const { signal, silent = false, allowVaultRelogin = true } = opts || {};
  if (signal?.aborted) {
    throw createApiError('ABORTED', 'Request aborted', { cause: signal.reason });
  }
  const epoch = sessionEpoch;

  let session = await readApiSession();
  assertSessionEpoch(epoch, signal?.reason);
  let recovered = false;
  if (!session) {
    if (!allowVaultRelogin) {
      throw mapSilentError(createApiError('AUTH_REQUIRED', 'Authentication required', { status: 401 }), silent);
    }
    session = await recoverSession({ failedToken: null, silent, signal, epoch });
    recovered = true;
  }

  const deviceid = await getOrCreateDeviceId();
  assertSessionEpoch(epoch, signal?.reason);
  const formFields = { ...(isPlainObject(fields) ? fields : {}), deviceid };

  const force = !silent;
  let res = await rawPost(endpoint, formFields, { token: session.token, signal, parseJson: true, force });
  if (res.unauthorized) {
    assertSessionEpoch(epoch, signal?.reason);
    if (recovered || !allowVaultRelogin) {
      await clearApiSessionIfMatches(session.token);
      throw mapSilentError(createApiError('AUTH_REQUIRED', 'Authentication required', { status: 401 }), silent);
    }

    session = await recoverSession({ failedToken: session.token, silent, signal, epoch });
    res = await rawPost(endpoint, formFields, { token: session.token, signal, parseJson: true, force });
    if (res.unauthorized) {
      await clearApiSessionIfMatches(session.token);
      throw mapSilentError(createApiError('AUTH_REQUIRED', 'Authentication required', { status: 401 }), silent);
    }
  }

  return res.data;
}

export async function fetchTimetableTerms(opts = {}) {
  return apiPost('ThoiKhoaBieu/GetListTerm', {}, opts);
}

export async function fetchTimetable({ termID, year, cn } = {}, opts = {}) {
  return apiPost('ThoiKhoaBieu/GetThoiKhoaBieuV2', {
    termID: termID === undefined || termID === null ? '' : String(termID),
    year: year === undefined || year === null ? '' : String(year),
    cn: cn === undefined || cn === null ? '1' : String(cn)
  }, opts);
}

export async function fetchExamTerms(opts = {}) {
  return apiPost('LichThi/GetListTerm', {}, opts);
}

export async function fetchExams({ termID } = {}, opts = {}) {
  return apiPost('LichThi/GetLichThi', {
    termID: termID === undefined || termID === null ? '' : String(termID)
  }, opts);
}
