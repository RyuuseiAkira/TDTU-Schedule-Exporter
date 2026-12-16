// lib/google-auth.mjs — OAuth token cache, auth-retry wrapper, calendar list, and opt-in dedicated calendar creation.
import {
  CALENDAR_ID_RE, CALENDAR_LIST_SCOPE, CALENDAR_MANAGE_SCOPE, CLIENT_ID_RE,
  SCOPE, TOKEN_EXPIRY_BUFFER_MS, TZ
} from './config.mjs';
import { cleanStr, ext, loadSettings, SETTINGS } from './shared.mjs';
import { tr } from './i18n.mjs';
import { calendarRequest } from './sync-engine.mjs';

let memoryAuth = null; // fallback when storage.session is unavailable

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (typeof DOMException === 'function') {
    throw new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  throw err;
}

function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function hasRequiredScopes(grantedList, requiredScopes) {
  const set = new Set(grantedList || []);
  return requiredScopes.every(s => set.has(s));
}

export async function readCachedAuth(clientId, requiredScopes = [SCOPE]) {
  let stored = memoryAuth;
  if (ext.storage?.session?.get) {
    try {
      const r = await ext.storage.session.get('cachedAuth');
      if (r && r.cachedAuth) {
        stored = r.cachedAuth;
      } else {
        memoryAuth = null;
        return null;
      }
    } catch {}
  }
  if (!stored || stored.clientId !== clientId || Date.now() >= stored.expiresAt ||
      !hasRequiredScopes(stored.scopes, requiredScopes)) {
    return null;
  }
  memoryAuth = stored;
  return stored.token;
}

export async function writeCachedAuth(entry) {
  memoryAuth = entry;
  if (ext.storage?.session?.set) {
    try {
      if (entry) await ext.storage.session.set({ cachedAuth: entry });
      else await ext.storage.session.remove('cachedAuth');
    } catch {}
  }
}

export async function clearCachedToken() {
  await writeCachedAuth(null);
}

export async function launchWebAuthFlowCompat(details) {
  if (typeof ext.identity?.launchWebAuthFlow !== 'function') {
    throw new Error(tr('sync.errInvalidAuth'));
  }
  let res;
  let useCallback = false;
  try {
    res = ext.identity.launchWebAuthFlow(details);
    if (!res || typeof res.then !== 'function') {
      useCallback = true;
    }
  } catch {
    useCallback = true;
  }
  if (!useCallback) return await res;
  return await new Promise((resolve, reject) => {
    try {
      ext.identity.launchWebAuthFlow(details, responseUrl => {
        const lastError = ext.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)));
          return;
        }
        resolve(responseUrl);
      });
    } catch (err) {
      reject(err);
    }
  });
}

export async function getToken(forceInteractive = false, requiredScopes = [SCOPE]) {
  if (!forceInteractive) {
    const reusable = await readCachedAuth(SETTINGS.clientId, requiredScopes);
    if (reusable) return reusable;
  }
  const redirect = ext.identity.getRedirectURL();
  const state = randomState();
  const scopeStr = requiredScopes.join(' ');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: SETTINGS.clientId,
    response_type: 'token',
    redirect_uri: redirect,
    scope: scopeStr,
    state
  });
  const res = await launchWebAuthFlowCompat({ url, interactive: true });
  if (!res || !res.startsWith(redirect)) throw new Error(tr('sync.errInvalidAuth'));

  const params = new URLSearchParams(new URL(res).hash.replace(/^#/, ''));
  if (params.get('error')) throw new Error(tr('sync.errDenied', { reason: params.get('error') }));
  if (params.get('state') !== state) throw new Error(tr('sync.errState'));
  const token = params.get('access_token');
  if (!token) throw new Error(tr('sync.errNoToken'));
  if ((params.get('token_type') || 'Bearer').toLowerCase() !== 'bearer') throw new Error(tr('sync.errTokenType'));
  const granted = (params.get('scope') || '').split(/\s+/).filter(Boolean);
  if (!hasRequiredScopes(granted, requiredScopes)) throw new Error(tr('sync.errScope'));
  const parsedExpiry = Number.parseInt(params.get('expires_in') || '', 10);
  const expiresInSec = Number.isFinite(parsedExpiry) ? Math.min(86400, Math.max(60, parsedExpiry)) : 3600;
  const ttlMs = expiresInSec * 1000 - TOKEN_EXPIRY_BUFFER_MS;
  if (ttlMs > 0) {
    await writeCachedAuth({ token, expiresAt: Date.now() + ttlMs, clientId: SETTINGS.clientId, scopes: granted });
  } else {
    await writeCachedAuth(null);
  }
  return token;
}

export async function withAuthRetry(work, { requiredScopes = [SCOPE], silent = false, onStatus = null, signal = undefined } = {}) {
  throwIfAborted(signal);
  const cachedToken = await readCachedAuth(SETTINGS.clientId, requiredScopes);
  throwIfAborted(signal);
  let usedCache = Boolean(cachedToken);
  if (!silent && typeof onStatus === 'function') {
    onStatus(usedCache ? 'sync.checking' : 'sync.signingIn');
  }
  let token = cachedToken || await getToken(true, requiredScopes);
  throwIfAborted(signal);
  try {
    return await work(token);
  } catch (err) {
    if (err && err.status === 401 && usedCache) {
      throwIfAborted(signal);
      await clearCachedToken();
      usedCache = false;
      throwIfAborted(signal);
      if (!silent && typeof onStatus === 'function') {
        onStatus('sync.signingIn');
      }
      token = await getToken(true, requiredScopes);
      throwIfAborted(signal);
      return await work(token);
    }
    throw err;
  }
}

export async function listWritableCalendars() {
  await loadSettings();
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  const data = await withAuthRetry(
    token => calendarRequest(
      fetch, '', token, 'GET',
      'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer&fields=items(id,summary,primary,backgroundColor,accessRole)'
    ),
    { requiredScopes: [SCOPE, CALENDAR_LIST_SCOPE], silent: true }
  );

  return (data.items || []).map(item => ({
    id: item.primary ? 'primary' : item.id,
    summary: item.summary || item.id,
    primary: Boolean(item.primary),
    backgroundColor: item.backgroundColor || ''
  }));
}

export async function createDedicatedCalendar(summary = 'TDTU Schedule') {
  await loadSettings();
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  const title = cleanStr(summary, 200) || 'TDTU Schedule';
  const data = await withAuthRetry(
    token => calendarRequest(
      fetch, '', token, 'POST',
      'https://www.googleapis.com/calendar/v3/calendars',
      { summary: title, timeZone: TZ },
      undefined,
      0
    ),
    { requiredScopes: [SCOPE, CALENDAR_MANAGE_SCOPE], silent: true }
  );
  if (!data || typeof data.id !== 'string' || !data.id) {
    throw new Error('Invalid calendar response');
  }
  return {
    id: data.id,
    summary: data.summary || title
  };
}

export async function testCalendarConnection(calendarId = '') {
  await loadSettings();
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('sync.errClientId'));
  const calId = cleanStr(calendarId, 255) || cleanStr(SETTINGS.calendarId, 255) || 'primary';
  if (!CALENDAR_ID_RE.test(calId)) throw new Error(tr('sync.errCalendarId'));
  const data = await withAuthRetry(
    token => calendarRequest(
      fetch, '', token, 'GET',
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?maxResults=1&fields=summary,timeZone,accessRole`
    ),
    { requiredScopes: [SCOPE], silent: true }
  );
  const accessRole = String(data?.accessRole || '').trim();
  if (accessRole !== 'owner' && accessRole !== 'writer') {
    throw new Error(tr('settings.connReadOnly'));
  }
  return {
    ok: true,
    id: calId,
    summary: String(data?.summary || calId),
    timeZone: String(data?.timeZone || TZ),
    accessRole
  };
}
