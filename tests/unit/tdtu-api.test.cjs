// tests/unit/tdtu-api.test.cjs — Mobile API client transport, session hygiene, single-flight vault re-auth, and endpoints.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, reset } = installChromeMock();
const realFetch = globalThis.fetch;

function installMemoryStorage(localData = {}, sessionData = {}) {
  mockChrome.storage.local = {
    get: async k => {
      if (k === undefined || k === null) return { ...localData };
      if (typeof k === 'string') return { [k]: localData[k] };
      if (Array.isArray(k)) return Object.fromEntries(k.map(x => [x, localData[x]]));
      return Object.fromEntries(Object.keys(k).map(x => [x, x in localData ? localData[x] : k[x]]));
    },
    set: async o => Object.assign(localData, o),
    remove: async k => { for (const x of [k].flat()) delete localData[x]; }
  };
  mockChrome.storage.session = {
    get: async k => {
      if (k === undefined || k === null) return { ...sessionData };
      if (typeof k === 'string') return { [k]: sessionData[k] };
      if (Array.isArray(k)) return Object.fromEntries(k.map(x => [x, sessionData[x]]));
      return Object.fromEntries(Object.keys(k).map(x => [x, x in sessionData ? sessionData[x] : k[x]]));
    },
    set: async o => Object.assign(sessionData, o),
    remove: async k => { for (const x of [k].flat()) delete sessionData[x]; }
  };
  return { localData, sessionData };
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  reset();
  const vault = await import('../../lib/portal-vault.mjs');
  const settings = await import('../../lib/settings.mjs');
  vault.setVaultKeyStoreForTests(null);
  settings.applyRawSettings(null);
});

test('apiLogin sends exact 7 form fields with credentials:omit, persists deviceid in local & token in session, never stores password', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const calls = [];
  const { localData, sessionData } = installMemoryStorage();

  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, id_token: 'tok-1', username: '52200123', email: '52200123@student.tdtu.edu.vn' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123', HoTen: 'NGUYEN VAN A', LopCN2: '22060101' } }), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const { session } = await api.apiLogin({ username: '52200123', password: 'SecretPassword!9' });
  assert.equal(calls[0].url, 'https://mobile-api.tdtu.edu.vn/TDT/login/checklogin');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  const params = new URLSearchParams(calls[0].init.body);
  assert.deepEqual([...params.keys()].sort(), ['deviceName', 'deviceid', 'devicetype', 'model', 'password', 'systemversion', 'username']);
  assert.equal(params.get('devicetype'), 'Android');
  assert.equal(params.get('username'), '52200123');
  assert.equal(params.get('password'), 'SecretPassword!9');

  assert.equal(typeof localData.tdtuDeviceId, 'string');
  assert.ok(localData.tdtuDeviceId.length >= 16);
  assert.equal(params.get('deviceid'), localData.tdtuDeviceId);

  assert.equal(sessionData.tdtuApiSession.token, 'tok-1');
  assert.equal(JSON.stringify(localData).includes('SecretPassword!9'), false);
  assert.equal(JSON.stringify(sessionData).includes('SecretPassword!9'), false);
  assert.equal(session.mssv, '52200123');
  assert.equal(session.fullName, 'NGUYEN VAN A');
  assert.equal(session.email, '52200123@student.tdtu.edu.vn');
  assert.equal(session.hasSecondMajor, true);
  assert.equal(typeof session.authenticatedAt, 'number');
  assert.equal('token' in session, false);
});

test('apiLogin handles best-effort GetInfo failure, invalid credentials, token field fallbacks, and never leaks password in errors', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const { sessionData } = installMemoryStorage();

  // Empty credentials
  await assert.rejects(
    () => api.apiLogin({ username: '   ', password: 'SecretPassword!9' }),
    err => err.code === 'INVALID_CREDENTIALS' && !err.message.includes('SecretPassword!9')
  );

  // login: false -> INVALID_CREDENTIALS
  globalThis.fetch = async () => new Response(JSON.stringify({ login: false, message: 'Sai mật khẩu' }), { status: 200 });
  await assert.rejects(
    () => api.apiLogin({ username: '52200123', password: 'SecretPassword!9' }),
    err => err.code === 'INVALID_CREDENTIALS' && !err.message.includes('SecretPassword!9')
  );
  assert.equal(sessionData.tdtuApiSession, undefined);

  // Alternative `Token` key + failing StudentInfo/GetInfo still succeeds best-effort
  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, Token: 'tok-alt', username: '52200123', fullName: 'TRAN VAN B' }), { status: 200 });
    }
    return new Response('Internal error', { status: 500 });
  };
  const { session } = await api.apiLogin({ username: '52200123', password: 'SecretPassword!9' });
  assert.equal(sessionData.tdtuApiSession.token, 'tok-alt');
  assert.equal(session.fullName, 'TRAN VAN B');
  assert.equal(session.hasSecondMajor, false);
  assert.equal('token' in session, false);

  // Missing token when login: true -> API_ERROR
  globalThis.fetch = async () => new Response(JSON.stringify({ login: true }), { status: 200 });
  await assert.rejects(
    () => api.apiLogin({ username: '52200123', password: 'SecretPassword!9' }),
    err => err.code === 'API_ERROR'
  );
});

test('Review Focus #3 & cold-start SW: session===null loads settings & vault without bogus pre-login fetch; concurrent 401s coalesce onto one re-login and trip fuse on login:false', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const settings = await import('../../lib/settings.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  const { sessionData } = installMemoryStorage({ settings: { schemaVersion: 6, autoPortalLogin: true } }, {});
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  settings.applyRawSettings(null); // Simulate cold SW where in-memory SETTINGS.autoPortalLogin === false

  const seenUrls = [];
  let loginCalls = 0;
  let failLogin = false;
  globalThis.fetch = async (url, init) => {
    seenUrls.push({ url, auth: init.headers?.Authorization || '' });
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      if (failLogin) return new Response(JSON.stringify({ login: false, message: 'Wrong password' }), { status: 200 });
      return new Response(JSON.stringify({ login: true, id_token: 'tok-' + loginCalls, username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    if (init.headers?.Authorization === 'Bearer old-tok') return new Response('', { status: 401 });
    return new Response(JSON.stringify({ lstThoiKhoaBieu: [] }), { status: 200 });
  };

  // Cold start (session === null): must NOT send Bearer undefined before checklogin
  await api.fetchTimetable({ termID: '20251', year: '2025-2026', cn: '1' });
  assert.equal(seenUrls[0].url.endsWith('login/checklogin'), true);
  assert.equal(seenUrls.some(c => c.auth.includes('undefined')), false);
  assert.equal(loginCalls, 1);

  // Concurrent 401 stampede across cn=1 and cn=2 coalesces to ONE login/checklogin
  sessionData.tdtuApiSession.token = 'old-tok';
  await Promise.all([
    api.fetchTimetable({ termID: '20251', year: '2025-2026', cn: '1' }),
    api.fetchTimetable({ termID: '20251', year: '2025-2026', cn: '2' })
  ]);
  assert.equal(loginCalls, 2);

  // login:false trips vault failure fuse and clears session
  sessionData.tdtuApiSession.token = 'old-tok';
  failLogin = true;
  await assert.rejects(
    () => api.fetchTimetable({ termID: '20251', year: '2025-2026', cn: '1' }),
    err => err.code === 'VAULT_FAILED'
  );
  assert.equal((await vault.getPortalVaultStatus()).failed, true);
  assert.equal(sessionData.tdtuApiSession, undefined);
});

test('apiPost retries at most once on persistent 401 and clears session', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  const { sessionData } = installMemoryStorage(
    { settings: { schemaVersion: 6, autoPortalLogin: true } },
    { tdtuApiSession: { token: 'expired-tok', mssv: '52200123', fullName: '', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });

  let loginCalls = 0;
  let endpointCalls = 0;
  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      return new Response(JSON.stringify({ login: true, id_token: 'fresh-tok-' + loginCalls, username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    endpointCalls++;
    return new Response('', { status: 401 });
  };

  await assert.rejects(
    () => api.fetchExamTerms(),
    err => err.code === 'AUTH_REQUIRED' && err.status === 401
  );
  assert.equal(loginCalls, 1);
  assert.equal(endpointCalls, 2); // initial 401 + single retry 401
  assert.equal(sessionData.tdtuApiSession, undefined);
});

test('vault state error codes map accurately for both interactive and silent modes including mixed concurrent callers', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  // 1) autoPortalLogin === false -> AUTH_REQUIRED / SILENT_AUTH_REQUIRED
  installMemoryStorage({ settings: { schemaVersion: 6, autoPortalLogin: false } }, {});
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  await assert.rejects(() => api.fetchTimetableTerms(), err => err.code === 'AUTH_REQUIRED');
  await assert.rejects(() => api.fetchTimetableTerms({ silent: true }), err => err.code === 'SILENT_AUTH_REQUIRED');

  // 2) unconfigured vault -> AUTH_REQUIRED / SILENT_AUTH_REQUIRED
  installMemoryStorage({ settings: { schemaVersion: 6, autoPortalLogin: true } }, {});
  await assert.rejects(() => api.fetchTimetableTerms(), err => err.code === 'AUTH_REQUIRED');
  await assert.rejects(() => api.fetchTimetableTerms({ silent: true }), err => err.code === 'SILENT_AUTH_REQUIRED');

  // 3) locked PIN vault -> VAULT_LOCKED / SILENT_VAULT_LOCKED (including concurrent mixed callers)
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9', pin: '7391' });
  await vault.lockPortalVault();
  const [resInteractive, resSilent] = await Promise.allSettled([
    api.fetchTimetableTerms({ silent: false }),
    api.fetchTimetableTerms({ silent: true })
  ]);
  assert.equal(resInteractive.status, 'rejected');
  assert.equal(resInteractive.reason.code, 'VAULT_LOCKED');
  assert.equal(resSilent.status, 'rejected');
  assert.equal(resSilent.reason.code, 'SILENT_VAULT_LOCKED');

  // 4) failed vault fuse -> VAULT_FAILED / SILENT_AUTH_REQUIRED
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  await vault.markPortalLoginFailed(true);
  await assert.rejects(() => api.fetchTimetableTerms(), err => err.code === 'VAULT_FAILED');
  await assert.rejects(() => api.fetchTimetableTerms({ silent: true }), err => err.code === 'SILENT_AUTH_REQUIRED');

  // 5) key_missing device vault -> VAULT_KEY_MISSING / SILENT_AUTH_REQUIRED
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  keyMap.clear();
  await assert.rejects(() => api.fetchTimetableTerms(), err => err.code === 'VAULT_KEY_MISSING');
  await assert.rejects(() => api.fetchTimetableTerms({ silent: true }), err => err.code === 'SILENT_AUTH_REQUIRED');

  // 6) allowVaultRelogin: false -> AUTH_REQUIRED / SILENT_AUTH_REQUIRED without calling checklogin
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  let fetchCalled = false;
  globalThis.fetch = async () => { fetchCalled = true; return new Response('{}', { status: 200 }); };
  await assert.rejects(() => api.fetchTimetableTerms({ allowVaultRelogin: false }), err => err.code === 'AUTH_REQUIRED');
  await assert.rejects(() => api.fetchTimetableTerms({ allowVaultRelogin: false, silent: true }), err => err.code === 'SILENT_AUTH_REQUIRED');
  assert.equal(fetchCalled, false);
});

test('Review Focus #5: apiLogout clears session in finally even on network failure or empty body; RefeshValidateToken handles literal spelling and rotation', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const { sessionData } = installMemoryStorage(
    { tdtuDeviceId: 'dev-1' },
    { tdtuApiSession: { token: 'tok-1', mssv: '52200123', fullName: 'NGUYEN VAN A', email: 'a@tdtu.edu.vn', hasSecondMajor: false, authenticatedAt: 1 } }
  );

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('Login/RefeshValidateToken')) return new Response(JSON.stringify({ id_token: 'tok-rotated' }), { status: 200 });
    throw new Error('offline');
  };

  const validated = await api.apiValidateToken();
  assert.equal(calls[0].url, 'https://mobile-api.tdtu.edu.vn/TDT/Login/RefeshValidateToken');
  const valParams = new URLSearchParams(calls[0].init.body);
  assert.deepEqual([...valParams.keys()].sort(), ['deviceName', 'deviceType', 'deviceid', 'model', 'systemVersion']);
  assert.equal(validated.valid, true);
  assert.equal('token' in validated.session, false);
  assert.equal(sessionData.tdtuApiSession.token, 'tok-rotated');

  const out = await api.apiLogout();
  assert.equal(calls[1].url, 'https://mobile-api.tdtu.edu.vn/TDT/Login/Logout');
  assert.deepEqual(out, { ok: true });
  assert.equal(sessionData.tdtuApiSession, undefined);

  // apiValidateToken with empty session returns { valid: false, session: null } without fetch
  const prevLen = calls.length;
  const noSess = await api.apiValidateToken();
  assert.deepEqual(noSess, { valid: false, session: null });
  assert.equal(calls.length, prevLen);

  // apiValidateToken on 401 clears session
  sessionData.tdtuApiSession = { token: 'tok-dead', mssv: '52200123', fullName: '', email: '', hasSecondMajor: false, authenticatedAt: 2 };
  globalThis.fetch = async () => new Response('', { status: 401 });
  const dead = await api.apiValidateToken();
  assert.deepEqual(dead, { valid: false, session: null });
  assert.equal(sessionData.tdtuApiSession, undefined);

  // apiLogout tolerates empty/plain-text 200 body and clears session
  sessionData.tdtuApiSession = { token: 'tok-plain', mssv: '52200123', fullName: '', email: '', hasSecondMajor: false, authenticatedAt: 3 };
  globalThis.fetch = async () => new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  assert.deepEqual(await api.apiLogout(), { ok: true });
  assert.equal(sessionData.tdtuApiSession, undefined);
});

test('endpoint wrappers, deviceid persistence, toPublicSession sanitization, AbortSignal, and HTTP/JSON error codes', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const sessionMod = await import('../../lib/tdtu-session.mjs');
  const { localData } = installMemoryStorage(
    {},
    { tdtuApiSession: { token: 'tok-live', mssv: '52200123', fullName: 'A', email: 'a@tdtu.edu.vn', hasSecondMajor: false, authenticatedAt: 100 } }
  );

  // getOrCreateDeviceId coalesces concurrent creation and persists
  const [d1, d2] = await Promise.all([api.getOrCreateDeviceId(), api.getOrCreateDeviceId()]);
  assert.equal(d1, d2);
  assert.equal(localData.tdtuDeviceId, d1);

  // toPublicSession lives in tdtu-session.mjs (temporary re-export removed from tdtu-api.mjs)
  assert.equal(api.toPublicSession, undefined);
  assert.equal(sessionMod.toPublicSession(null), null);
  const pub = sessionMod.toPublicSession({ token: 'secret', mssv: '52200123', fullName: 'A', email: 'e', hasSecondMajor: 1, authenticatedAt: 42 });
  assert.deepEqual(pub, { mssv: '52200123', fullName: 'A', email: 'e', hasSecondMajor: true, authenticatedAt: 42 });
  assert.equal('token' in pub, false);

  // createApiError attaches code, status, cause
  const cause = new Error('root');
  const err = api.createApiError('API_ERROR', 'boom', { status: 503, cause });
  assert.equal(err.code, 'API_ERROR');
  assert.equal(err.status, 503);
  assert.equal(err.cause, cause);

  // Endpoint wrappers send exact paths, Bearer token, and form parameters (unused fetchStudentInfo & clearApiSession removed)
  assert.equal(api.fetchStudentInfo, undefined);
  assert.equal(api.clearApiSession, undefined);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization, body: Object.fromEntries(new URLSearchParams(init.body)) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  await api.fetchTimetableTerms();
  await api.fetchTimetable({ termID: '20251', year: '2025-2026', cn: '2' });
  await api.fetchExamTerms();
  await api.fetchExams({ termID: '20251' });

  assert.deepEqual(seen.map(s => s.url.replace('https://mobile-api.tdtu.edu.vn/TDT/', '')), [
    'ThoiKhoaBieu/GetListTerm',
    'ThoiKhoaBieu/GetThoiKhoaBieuV2',
    'LichThi/GetListTerm',
    'LichThi/GetLichThi'
  ]);
  for (const s of seen) {
    assert.equal(s.auth, 'Bearer tok-live');
    assert.equal(s.body.deviceid, d1);
  }
  assert.deepEqual(seen[1].body, { deviceid: d1, termID: '20251', year: '2025-2026', cn: '2' });
  assert.deepEqual(seen[3].body, { deviceid: d1, termID: '20251' });

  // Caller AbortSignal -> ABORTED
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => api.fetchExamTerms({ signal: ac.signal }), err => err.code === 'ABORTED');

  // HTTP 500 -> API_ERROR with status
  globalThis.fetch = async () => new Response('Server error', { status: 500 });
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'API_ERROR' && err.status === 500);

  // Malformed JSON -> API_ERROR
  globalThis.fetch = async () => new Response('<html>oops</html>', { status: 200 });
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'API_ERROR');

  // Network failure -> NETWORK_ERROR
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'NETWORK_ERROR');

  // TimeoutError -> NETWORK_ERROR
  globalThis.fetch = async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); };
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'NETWORK_ERROR');
});

test('single-flight recovery reuses already-rotated token, isolates per-caller abort, and apiValidateToken handles empty/false bodies', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  const { sessionData } = installMemoryStorage(
    { settings: { schemaVersion: 6, autoPortalLogin: true } },
    { tdtuApiSession: { token: 'stale-tok', mssv: '52200123', fullName: '', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });

  // 1) Mid-recovery abort on caller A must not abort sibling caller B
  let releaseLogin;
  let loginCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      await new Promise(r => { releaseLogin = r; });
      return new Response(JSON.stringify({ login: true, id_token: 'tok-shared', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    if (init.headers?.Authorization === 'Bearer stale-tok') return new Response('', { status: 401 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const acA = new AbortController();
  const pA = api.fetchExamTerms({ signal: acA.signal });
  const pB = api.fetchTimetableTerms();
  while (!releaseLogin) await new Promise(r => setTimeout(r, 5));
  acA.abort();
  await assert.rejects(() => pA, err => err.code === 'ABORTED');
  releaseLogin();
  assert.deepEqual(await pB, { ok: true });
  assert.equal(loginCalls, 1);

  // 2) If token rotates in storage while a stale request is in-flight, stale 401 reuses rotated token without checklogin
  sessionData.tdtuApiSession.token = 'tok-old';
  let firstRequest = true;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      return new Response(JSON.stringify({ login: true, id_token: 'unexpected', username: '52200123' }), { status: 200 });
    }
    if (firstRequest && init.headers?.Authorization === 'Bearer tok-old') {
      firstRequest = false;
      sessionData.tdtuApiSession.token = 'tok-already-rotated';
      return new Response('', { status: 401 });
    }
    if (init.headers?.Authorization === 'Bearer tok-already-rotated') {
      return new Response(JSON.stringify({ reused: true }), { status: 200 });
    }
    return new Response('', { status: 401 });
  };
  assert.deepEqual(await api.fetchExamTerms(), { reused: true });
  assert.equal(loginCalls, 1);

  // 3) apiValidateToken tolerates empty 200 body and rejects explicit { valid: false }
  globalThis.fetch = async () => new Response('', { status: 200 });
  const okEmpty = await api.apiValidateToken();
  assert.equal(okEmpty.valid, true);
  assert.equal(sessionData.tdtuApiSession.token, 'tok-already-rotated');

  globalThis.fetch = async () => new Response(JSON.stringify({ valid: false }), { status: 200 });
  const explicitInvalid = await api.apiValidateToken();
  assert.deepEqual(explicitInvalid, { valid: false, session: null });
  assert.equal(sessionData.tdtuApiSession, undefined);
});

test('Final Review Fixes: apiLogout clears immediately and sessionEpoch prevents stale apiValidateToken/runVaultRecovery/apiLogin resurrection, aborted GetInfo, and secret straddling char 200', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  // 1) sanitizeErrorMessage scrubs secret BEFORE slicing to 200 chars (straddling char 200)
  installMemoryStorage();
  const straddlingPass = 'MySecretPass99!';
  const rawServerMsg = 'X'.repeat(195) + straddlingPass + ' extra details';
  globalThis.fetch = async () => new Response(JSON.stringify({ login: false, message: rawServerMsg }), { status: 200 });
  await assert.rejects(
    () => api.apiLogin({ username: '52200123', password: straddlingPass }),
    err => err.code === 'INVALID_CREDENTIALS' && !err.message.includes('MySec') && !err.message.includes(straddlingPass) && err.message.includes('***') && err.message.length <= 200
  );

  // 2) Aborted StudentInfo/GetInfo inside apiLogin rethrows ABORTED and does NOT persist session
  const { sessionData: abortSession } = installMemoryStorage();
  const ac = new AbortController();
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, id_token: 'tok-aborted-info', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      ac.abort();
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  await assert.rejects(
    () => api.apiLogin({ username: '52200123', password: 'SecretPassword!9', signal: ac.signal }),
    err => err.code === 'ABORTED'
  );
  assert.equal(abortSession.tdtuApiSession, undefined);

  // 3) apiLogout clears local session IMMEDIATELY before slow/hung Login/Logout finishes
  const { sessionData: logoutSession } = installMemoryStorage(
    { tdtuDeviceId: 'dev-logout-1' },
    { tdtuApiSession: { token: 'tok-live', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  let releaseLogoutFetch;
  globalThis.fetch = async url => {
    if (url.endsWith('Login/Logout')) {
      await new Promise(r => { releaseLogoutFetch = r; });
      return new Response('OK', { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const logoutPromise = api.apiLogout();
  while (!releaseLogoutFetch) await new Promise(r => setTimeout(r, 5));
  assert.equal(logoutSession.tdtuApiSession, undefined, 'tdtuApiSession must be cleared before Login/Logout network call completes');
  releaseLogoutFetch();
  assert.deepEqual(await logoutPromise, { ok: true });

  // 4) apiLogout racing in-flight apiValidateToken rotation must NOT resurrect logged-out session
  const { sessionData: valSession } = installMemoryStorage(
    { tdtuDeviceId: 'dev-val-race' },
    { tdtuApiSession: { token: 'tok-before-logout', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  let releaseValidate;
  globalThis.fetch = async url => {
    if (url.endsWith('Login/RefeshValidateToken')) {
      await new Promise(r => { releaseValidate = r; });
      return new Response(JSON.stringify({ id_token: 'tok-rotated-stale' }), { status: 200 });
    }
    if (url.endsWith('Login/Logout')) {
      return new Response('OK', { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const valPromise = api.apiValidateToken();
  while (!releaseValidate) await new Promise(r => setTimeout(r, 5));
  await api.apiLogout();
  assert.equal(valSession.tdtuApiSession, undefined);
  releaseValidate();
  const valRes = await valPromise;
  assert.deepEqual(valRes, { valid: false, session: null });
  assert.equal(valSession.tdtuApiSession, undefined, 'stale apiValidateToken rotation must not resurrect session after apiLogout');

  // 5) apiLogout racing in-flight runVaultRecovery must NOT resurrect session or trip failure fuse
  const { sessionData: recSession } = installMemoryStorage(
    { tdtuDeviceId: 'dev-rec-race', settings: { schemaVersion: 6, autoPortalLogin: true } },
    { tdtuApiSession: { token: 'tok-expired-race', mssv: '52200123', fullName: '', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  let releaseRecoveryLogin;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('login/checklogin')) {
      await new Promise(r => { releaseRecoveryLogin = r; });
      return new Response(JSON.stringify({ login: true, id_token: 'tok-resurrected', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    }
    if (url.endsWith('Login/Logout')) {
      return new Response('OK', { status: 200 });
    }
    if (init.headers?.Authorization === 'Bearer tok-expired-race') {
      return new Response('', { status: 401 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const recPromise = api.fetchTimetableTerms();
  while (!releaseRecoveryLogin) await new Promise(r => setTimeout(r, 5));
  await api.apiLogout();
  assert.equal(recSession.tdtuApiSession, undefined);
  releaseRecoveryLogin();
  await assert.rejects(() => recPromise, err => err.code === 'ABORTED');
  assert.equal(recSession.tdtuApiSession, undefined, 'stale runVaultRecovery must not resurrect session after apiLogout');
  assert.equal((await vault.getPortalVaultStatus()).failed, false, 'logout race must not trip vault failure fuse');
});

test('rawPost unwraps double-encoded JSON strings, strips duplicate Bearer prefix, and apiLogin accepts access_token fallback', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const { sessionData } = installMemoryStorage(
    { tdtuDeviceId: 'dev-dbl-1' },
    {}
  );

  const authHeaders = [];
  globalThis.fetch = async (url, init) => {
    authHeaders.push(init.headers?.Authorization || '');
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, access_token: 'Bearer tok-prefixed', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify(JSON.stringify({ SinhVien: { MSSV: '52200123', HoTen: 'NGUYEN C' } })), { status: 200 });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      return new Response(JSON.stringify(JSON.stringify({ lstThoiKhoaBieu: [{ MaMH: '502044' }] })), { status: 200 });
    }
    if (url.endsWith('Login/RefeshValidateToken')) {
      return new Response(JSON.stringify({ access_token: 'bearer  tok-rotated-2' }), { status: 200 });
    }
    if (url.endsWith('LichThi/GetListTerm')) {
      return new Response(JSON.stringify(JSON.stringify([{ ID: 501 }])), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const { session } = await api.apiLogin({ username: '52200123', password: 'SecretPassword!9' });
  assert.equal(session.fullName, 'NGUYEN C');
  assert.equal(sessionData.tdtuApiSession.token, 'tok-prefixed');

  const tt = await api.fetchTimetable({ termID: '136', year: '2026', cn: '1' });
  assert.deepEqual(tt, { lstThoiKhoaBieu: [{ MaMH: '502044' }] });
  assert.equal(authHeaders.at(-1), 'Bearer tok-prefixed');

  // Stored session with accidental Bearer prefix is stripped on rawPost Authorization header
  sessionData.tdtuApiSession.token = 'Bearer tok-stored-prefixed';
  const terms = await api.fetchExamTerms();
  assert.deepEqual(terms, [{ ID: 501 }]);
  assert.equal(authHeaders.at(-1), 'Bearer tok-stored-prefixed');

  // apiValidateToken accepts access_token fallback and strips Bearer prefix
  const validated = await api.apiValidateToken();
  assert.equal(validated.valid, true);
  assert.equal(sessionData.tdtuApiSession.token, 'tok-rotated-2');

  // Bare 'Bearer ' in id_token must strip to '' and fall through to access_token
  globalThis.fetch = async (url, init) => {
    authHeaders.push(init.headers?.Authorization || '');
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, id_token: 'Bearer ', access_token: 'tok-real', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  await api.apiLogin({ username: '52200123', password: 'SecretPassword!9' });
  assert.equal(sessionData.tdtuApiSession.token, 'tok-real');
  assert.equal(authHeaders.at(-1), 'Bearer tok-real');

  // Bare 'Bearer' with no fallback token rejects as API_ERROR instead of storing 'Bearer'
  globalThis.fetch = async () => new Response(JSON.stringify({ login: true, id_token: 'Bearer ' }), { status: 200 });
  await assert.rejects(
    () => api.apiLogin({ username: '52200123', password: 'SecretPassword!9' }),
    err => err.code === 'API_ERROR'
  );
});

test('v2.1.10 Task 1: cold-start immediate 401 no-retry, bare false validation, token/field sanitization, and 5 MB response cap', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({ get: async id => keyMap.get(id) ?? null, set: async (id, v) => keyMap.set(id, v), del: async id => keyMap.delete(id) });

  // 1) Mutation #2: cold-start apiPost (session === null, autoPortalLogin: true) -> vault login succeeds, immediate endpoint 401 -> no retry, clears session
  const { sessionData: coldSession } = installMemoryStorage(
    { settings: { schemaVersion: 6, autoPortalLogin: true } },
    {}
  );
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  let loginCalls = 0;
  let endpointCalls = 0;
  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      return new Response(JSON.stringify({ login: true, id_token: 'cold-tok-' + loginCalls, username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123' } }), { status: 200 });
    }
    endpointCalls++;
    return new Response('', { status: 401 });
  };
  await assert.rejects(
    () => api.fetchExamTerms(),
    err => err.code === 'AUTH_REQUIRED' && err.status === 401
  );
  assert.equal(loginCalls, 1);
  assert.equal(endpointCalls, 1);
  assert.equal(coldSession.tdtuApiSession, undefined);

  // 2) apiValidateToken with bare JSON false and "false" clears session and returns { valid: false, session: null }
  const { sessionData: valSession } = installMemoryStorage(
    { tdtuDeviceId: 'dev-false-1' },
    { tdtuApiSession: { token: 'tok-live', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 } }
  );
  globalThis.fetch = async () => new Response('false', { status: 200 });
  assert.deepEqual(await api.apiValidateToken(), { valid: false, session: null });
  assert.equal(valSession.tdtuApiSession, undefined);

  valSession.tdtuApiSession = { token: 'tok-live-2', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 2 };
  globalThis.fetch = async () => new Response(JSON.stringify(' False '), { status: 200 });
  assert.deepEqual(await api.apiValidateToken(), { valid: false, session: null });
  assert.equal(valSession.tdtuApiSession, undefined);

  valSession.tdtuApiSession = { token: 'tok-live-3', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 3 };
  globalThis.fetch = async () => new Response('False', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  assert.deepEqual(await api.apiValidateToken(), { valid: false, session: null });
  assert.equal(valSession.tdtuApiSession, undefined);

  // 3) Oversized / control-char token rejected in apiLogin, apiValidateToken, and readApiSession; session fields stripped/capped
  const { sessionData: sanSession } = installMemoryStorage({ tdtuDeviceId: 'dev-san-1' }, {});
  for (const badToken of ['x'.repeat(8193), 'tok\r\nInjected: 1', 'tok\x00null']) {
    globalThis.fetch = async () => new Response(JSON.stringify({ login: true, id_token: badToken, username: '52200123' }), { status: 200 });
    await assert.rejects(
      () => api.apiLogin({ username: '52200123', password: 'SecretPassword!9' }),
      err => err.code === 'API_ERROR'
    );
    assert.equal(sanSession.tdtuApiSession, undefined);

    sanSession.tdtuApiSession = { token: badToken, mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 };
    assert.equal(await api.readApiSession(), null);
    delete sanSession.tdtuApiSession;
  }

  sanSession.tdtuApiSession = { token: 'tok-ok', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 };
  globalThis.fetch = async () => new Response(JSON.stringify({ id_token: 'bad\r\ntok' }), { status: 200 });
  await assert.rejects(() => api.apiValidateToken(), err => err.code === 'API_ERROR');
  assert.equal(sanSession.tdtuApiSession.token, 'tok-ok');

  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({
        login: true,
        id_token: 'tok-clean',
        username: '522\x00' + '9'.repeat(50),
        fullName: 'Nguyen\r\n' + 'A'.repeat(200),
        email: 'a\x07@' + 'b'.repeat(200)
      }), { status: 200 });
    }
    return new Response('', { status: 500 });
  };
  const { session: cappedSess } = await api.apiLogin({ username: '52200123', password: 'SecretPassword!9' });
  assert.equal(sanSession.tdtuApiSession.mssv.length, 32);
  assert.equal(sanSession.tdtuApiSession.mssv.includes('\x00'), false);
  assert.equal(sanSession.tdtuApiSession.fullName.length, 120);
  assert.equal(sanSession.tdtuApiSession.fullName.includes('\r'), false);
  assert.equal(sanSession.tdtuApiSession.email.length, 120);
  assert.equal(sanSession.tdtuApiSession.email.includes('\x07'), false);
  assert.equal(cappedSess.fullName.length, 120);

  // 4) Oversized > 5 MB response rejected with API_ERROR (both Content-Length header and actual body)
  globalThis.fetch = async () => new Response('ok', {
    status: 200,
    headers: { 'Content-Length': String(5 * 1024 * 1024 + 1) }
  });
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'API_ERROR');

  globalThis.fetch = async () => new Response('"' + 'a'.repeat(5 * 1024 * 1024 + 10) + '"', { status: 200 });
  await assert.rejects(() => api.fetchExamTerms(), err => err.code === 'API_ERROR');
});

test('apiPost aborts instead of silently re-logging in when apiLogout runs during in-flight 401', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const { sessionData } = installMemoryStorage({
    tdtuDeviceId: 'dev-logout-race',
    settings: { autoPortalLogin: true }
  }, {});
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  sessionData.tdtuApiSession = { token: 'tok-old', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 };

  let loginCalls = 0;
  let release401;
  const first401 = new Promise(resolve => { release401 = resolve; });
  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      return new Response(JSON.stringify({ login: true, id_token: 'tok-new', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('Login/Logout')) {
      return new Response('', { status: 200 });
    }
    await first401;
    return new Response('', { status: 401 });
  };

  try {
    const req = api.fetchExamTerms();
    await new Promise(r => setTimeout(r, 15));
    await api.apiLogout();
    release401();
    await assert.rejects(() => req, err => err.code === 'ABORTED');
    assert.equal(loginCalls, 0, 'must not silently re-login after apiLogout');
    assert.equal(sessionData.tdtuApiSession, undefined);
  } finally {
    vault.setVaultKeyStoreForTests(null);
  }
});

test('recoverSession retries once when joined single-flight relogin resolves to the caller failedToken', async () => {
  const api = await import('../../lib/tdtu-api.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const { sessionData } = installMemoryStorage({
    tdtuDeviceId: 'dev-relogin-stale',
    settings: { autoPortalLogin: true }
  }, {});
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!9' });
  sessionData.tdtuApiSession = { token: 'tok-a', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 };

  let loginCalls = 0;
  let releaseFirstLogin;
  const firstLoginGate = new Promise(r => { releaseFirstLogin = r; });
  globalThis.fetch = async (url, init) => {
    const auth = init?.headers?.Authorization || '';
    if (url.endsWith('login/checklogin')) {
      loginCalls++;
      if (loginCalls === 1) {
        await firstLoginGate;
        return new Response(JSON.stringify({ login: true, id_token: 'tok-b', username: '52200123' }), { status: 200 });
      }
      return new Response(JSON.stringify({ login: true, id_token: 'tok-c', username: '52200123' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response('', { status: 500 });
    }
    if (auth === 'Bearer tok-a') return new Response('', { status: 401 });
    if (auth === 'Bearer tok-b') {
      if (url.endsWith('LichThi/GetListTerm')) {
        return new Response(JSON.stringify({ ok: 'from-a' }), { status: 200 });
      }
      return new Response('', { status: 401 });
    }
    if (auth === 'Bearer tok-c') return new Response(JSON.stringify({ ok: 'from-c' }), { status: 200 });
    return new Response('', { status: 401 });
  };

  try {
    const reqA = api.fetchExamTerms();
    await new Promise(r => setTimeout(r, 15));
    // Simulate token-b already written while reqA's recovery is finishing; reqB fails with tok-b and joins reqA's reloginPromise.
    sessionData.tdtuApiSession = { token: 'tok-b', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 2 };
    const reqB = api.fetchTimetableTerms();
    await new Promise(r => setTimeout(r, 15));
    releaseFirstLogin();
    const [resA, resB] = await Promise.all([reqA, reqB]);
    assert.equal(loginCalls, 2, 'reqB must retry recovery once after joined recovery returned tok-b');
    assert.deepEqual(resA, { ok: 'from-a' });
    assert.deepEqual(resB, { ok: 'from-c' });
  } finally {
    vault.setVaultKeyStoreForTests(null);
  }
});
