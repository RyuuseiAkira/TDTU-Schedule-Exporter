// background.js — service worker for TDTU Schedule Exporter
// Bảo mật: chỉ nhận lệnh từ popup của chính extension; kiểm tra chặt mọi dữ liệu
// trước khi gửi lên Google; chỉ xoá đúng các sự kiện do extension tạo.
// Chrome/Edge: service worker → importScripts. Firefox: event page → các file nạp qua
// background.scripts trong manifest (importScripts không tồn tại).
if (typeof importScripts === 'function') importScripts('config.js', 'shared.js', 'i18n.js');

const TZ = 'Asia/Ho_Chi_Minh';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const MAX_EVENTS = 300;        // tối đa số sự kiện / lần đồng bộ
const MAX_DELETE = 60;         // tối đa số sự kiện được phép xoá / lần
const MAX_RANGE_DAYS = 62;     // tối đa khoảng ngày được phép dọn
const SYNC_CONCURRENCY = 5;    // giới hạn request song song tới Google Calendar API
const API_TIMEOUT_MS = 15000;  // timeout mỗi HTTP request
const MAX_RETRIES = 3;         // thử lại khi gặp HTTP 429 / 5xx
const STATUS_THROTTLE_MS = 120;
const TOKEN_EXPIRY_BUFFER_MS = 60 * 1000;
const OWN_ID_RE = /^tdtu[0-9a-f]{40}$/;   // id do extension sinh ra (xem eventId)

let syncing = false;           // khoá: không chạy 2 lần đồng bộ cùng lúc
let lastRunningSyncWrite = 0;
let cachedAuth = null;         // chỉ giữ trong RAM của service worker, không lưu xuống storage

ext.runtime.onInstalled.addListener(() => {
  console.log('TDTU Schedule Exporter installed');
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Chỉ chấp nhận tin nhắn từ popup.html của chính extension (content script, trang web
  // và extension khác có sender.url / sender.id khác nên bị bỏ qua).
  const popupUrl = ext.runtime.getURL('popup.html');
  if (sender.id !== ext.runtime.id || !sender.url || sender.url.split(/[?#]/)[0] !== popupUrl) {
    return false;
  }
  if (message?.type === 'syncWeeks') {
    if (syncing || !Array.isArray(message.weeks) || !message.weeks.length || message.weeks.length > 8) {
      sendResponse({ completed: 0, error: tr('Không bắt đầu được đồng bộ. Vui lòng thử lại.') });
      return false;
    }
    syncing = true;
    let completed = 0;
    (async () => {
      for (const week of message.weeks) {
        await syncToGoogle(week.events, week.range);
        completed++;
      }
      return { completed };
    })().catch(error => {
      setSync('error', tr('Lỗi: ') + error.message, true, true);
      return { completed, error: error.message };
    }).then(result => {
      syncing = false;
      sendResponse(result);
    });
    return true;
  }
  if (message && message.type === 'syncGoogle') {
    if (syncing) { sendResponse({ started: false, reason: 'busy' }); return false; }
    syncing = true;
    syncToGoogle(message.events, message.range, message.kind === 'exam')
      .catch(err => setSync('error', tr('Lỗi: ') + err.message, true, true))
      .finally(() => { syncing = false; });
    sendResponse({ started: true });
  }
  return false;
});

function setSync(state, msg, badge, force = false) {
  const now = Date.now();
  if (state === 'running' && !badge && !force && now - lastRunningSyncWrite < STATUS_THROTTLE_MS) {
    return;
  }
  lastRunningSyncWrite = state === 'running' ? now : 0;
  ext.storage.local.set({ syncStatus: { state, msg, ts: now } });
  if (ext.action && typeof ext.action.setBadgeText === 'function') {
    if (badge) ext.action.setBadgeText({ text: state === 'done' ? '✓' : '!' });
    else if (state === 'running') ext.action.setBadgeText({ text: '' });
  }
}

// ── Kiểm tra dữ liệu nhận từ popup ──────────────────────────────────────────
const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/;

// Reject calendar rollover (e.g. February 30), not just malformed strings.
function validDateTime(value) {
  if (typeof value !== 'string' || !DT_RE.test(value)) return false;
  const time = Date.parse(value + 'Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value;
}

// Dựng lại body từ danh sách trường được phép (không chuyển tiếp dữ liệu lạ)
function buildSafeBody(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw.start && raw.start.dateTime, e = raw.end && raw.end.dateTime;
  if (typeof s !== 'string' || typeof e !== 'string' || !validDateTime(s) || !validDateTime(e) || e <= s) return null;
  const colorId = String(raw.colorId);
  if (!/^(?:[1-9]|1[01])$/.test(colorId)) return null;
  const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const summary = clip(raw.summary, 200);
  if (!summary) return null;
  const body = { summary, start: { dateTime: s, timeZone: TZ }, end: { dateTime: e, timeZone: TZ }, colorId };
  const loc = clip(raw.location, 200);      if (loc)  body.location = loc;
  const desc = clip(raw.description, 1000); if (desc) body.description = desc;
  return body;
}

function validRange(r) {
  if (!r || typeof r.from !== 'string' || typeof r.to !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.from) || !/^\d{4}-\d{2}-\d{2}$/.test(r.to)) return null;
  const a = Date.parse(r.from + 'T00:00:00Z'), b = Date.parse(r.to + 'T00:00:00Z');
  if (!validDateTime(r.from + 'T00:00:00') || !validDateTime(r.to + 'T00:00:00')) return null;
  if (!(b > a) || (b - a) / 864e5 > MAX_RANGE_DAYS) return null;
  return { from: r.from, to: r.to };
}

// ── Đăng nhập Google (OAuth implicit flow; giữ token trong RAM phiên làm việc) ─
function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

function getCachedToken(clientId) {
  if (!cachedAuth || cachedAuth.clientId !== clientId || Date.now() >= cachedAuth.expiresAt) {
    cachedAuth = null;
    return null;
  }
  return cachedAuth.token;
}

function clearCachedToken() {
  cachedAuth = null;
}

async function getToken(forceInteractive = false) {
  if (!forceInteractive) {
    const reusable = getCachedToken(SETTINGS.clientId);
    if (reusable) return reusable;
  }
  const redirect = ext.identity.getRedirectURL();
  const state = randomState();                       // chống CSRF / phản hồi giả
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: SETTINGS.clientId,
    response_type: 'token',
    redirect_uri: redirect,
    scope: SCOPE,
    state
  });
  const res = await ext.identity.launchWebAuthFlow({ url, interactive: true });
  if (!res || !res.startsWith(redirect)) throw new Error(tr('Phản hồi đăng nhập không hợp lệ'));

  const params = new URLSearchParams(new URL(res).hash.replace(/^#/, ''));
  if (params.get('error')) throw new Error(tr('Google từ chối: ') + params.get('error'));
  if (params.get('state') !== state) throw new Error(tr('Phản hồi đăng nhập không khớp (state)'));
  const token = params.get('access_token');
  if (!token) throw new Error(tr('Không lấy được token đăng nhập Google'));
  if ((params.get('token_type') || 'Bearer').toLowerCase() !== 'bearer') throw new Error(tr('Loại token không hợp lệ'));
  const granted = (params.get('scope') || '').split(/\s+/);
  if (!granted.includes(SCOPE)) throw new Error(tr('Bạn chưa cấp quyền quản lý sự kiện lịch'));
  const parsedExpiry = Number.parseInt(params.get('expires_in') || '', 10);
  const expiresInSec = Number.isFinite(parsedExpiry) ? Math.min(86400, Math.max(60, parsedExpiry)) : 3600;
  const ttlMs = expiresInSec * 1000 - TOKEN_EXPIRY_BUFFER_MS;
  cachedAuth = ttlMs > 0 ? { token, expiresAt: Date.now() + ttlMs, clientId: SETTINGS.clientId } : null;
  return token;
}

// Google event IDs allow a–v and 0–9. Keep exam IDs distinct from weekly timetable IDs.
async function eventId(key, isExam = false) {
  const prefix = isExam ? 'tdtue' : 'tdtu';
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(prefix + '|' + key));
  return prefix + Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    }
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function retryDelayMs(res, attempt) {
  const raw = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : null;
  if (raw != null) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(10000, secs * 1000);
  }
  return Math.min(5000, 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 150));
}

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function api(token, method, path, body, signal) {
  const url = 'https://www.googleapis.com/calendar/v3/calendars/' +
    encodeURIComponent(SETTINGS.calendarId || 'primary') + '/events' + path;
  const serialized = body ? JSON.stringify(body) : undefined;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal && signal.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const onParentAbort = () => { if (ac) ac.abort(); };
    if (ac && signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = ac ? setTimeout(() => { timedOut = true; ac.abort(); }, API_TIMEOUT_MS) : null;

    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: serialized,
        signal: ac ? ac.signal : undefined
      });
    } catch (err) {
      if (timedOut) {
        if (attempt < MAX_RETRIES) {
          await sleepAbortable(250 * Math.pow(2, attempt), signal);
          continue;
        }
        throw new Error('HTTP timeout');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (ac && signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onParentAbort);
      }
    }

    if (!res.ok) {
      if (isRetryableStatus(res.status) && attempt < MAX_RETRIES) {
        await sleepAbortable(retryDelayMs(res, attempt), signal);
        continue;
      }
      let detail = '';
      try { detail = (await res.json()).error.message; } catch (e) {}
      const err = new Error('HTTP ' + res.status + (detail ? ' – ' + detail : ''));
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;   // DELETE thành công, không có nội dung
    return res.json();
  }
}

async function runPool(items, limit, worker) {
  if (!items.length) return;
  const count = Math.min(limit, items.length);
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  let next = 0;
  let firstErr = null;
  const workers = [];
  for (let w = 0; w < count; w++) {
    workers.push((async () => {
      while (!firstErr && (!ac || !ac.signal.aborted)) {
        const idx = next++;
        if (idx >= items.length) break;
        try {
          await worker(items[idx], idx, ac ? ac.signal : undefined);
        } catch (err) {
          if (!firstErr) {
            firstErr = err;
            if (ac) ac.abort();
          }
          break;
        }
      }
    })());
  }
  await Promise.all(workers);
  if (firstErr) throw firstErr;
}

// So sánh sự kiện trên Google Calendar với dữ liệu mới để bỏ qua nếu không có gì thay đổi
function isSameEvent(ex, body) {
  if (!ex || ex.status !== 'confirmed') return false;
  if ((ex.summary || '') !== (body.summary || '')) return false;
  if ((ex.location || '') !== (body.location || '')) return false;
  if ((ex.description || '') !== (body.description || '')) return false;
  if (String(ex.colorId || '') !== String(body.colorId || '')) return false;
  const s = ex.start && ex.start.dateTime, e = ex.end && ex.end.dateTime;
  if (typeof s !== 'string' || typeof e !== 'string') return false;
  return Date.parse(s) === Date.parse(body.start.dateTime + '+07:00') &&
         Date.parse(e) === Date.parse(body.end.dateTime + '+07:00');
}

// Đọc danh sách sự kiện do extension tạo trong khoảng tuần (kể cả sự kiện từng bị xoá)
async function fetchExisting(token, range) {
  const map = new Map();
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      timeMin: range.from + 'T00:00:00+07:00',
      timeMax: range.to + 'T00:00:00+07:00',
      singleEvents: 'true',
      showDeleted: 'true',
      maxResults: '250',
      fields: 'items(id,status,summary,location,description,start,end,colorId),nextPageToken'
    });
    if (pageToken) q.set('pageToken', pageToken);
    const res = await api(token, 'GET', '?' + q.toString());
    for (const ev of (res && res.items || [])) {
      if (ev && typeof ev.id === 'string' && OWN_ID_RE.test(ev.id)) map.set(ev.id, ev);
    }
    pageToken = (res && res.nextPageToken) || '';
  } while (pageToken);
  return map;
}

// Xoá các sự kiện DO EXTENSION TẠO (id đúng mẫu tdtu + 40 hex) trong khoảng tuần
// mà không còn nằm trong danh sách mới (lớp báo vắng / blacklist / đổi giờ).
// Sự kiện bạn tự tạo hoặc import từ .ics (id khác) không bao giờ bị đụng tới.
async function cleanupStale(token, keepIds, range, existingMap, cutoff = '') {
  const map = existingMap || await fetchExisting(token, range);
  const stale = [];
  for (const [id, ev] of map.entries()) {
    if (cutoff) {
      const start = Date.parse(ev.start?.dateTime);
      if (!Number.isFinite(start) || vietnamDate(new Date(start)) < cutoff) continue;
    }
    if (ev.status !== 'cancelled' && !keepIds.has(id)) stale.push(id);
  }

  // Chốt an toàn: nếu số sự kiện cần xoá bất thường thì dừng, không xoá gì cả
  if (stale.length > MAX_DELETE) {
    throw new Error(tr('Có ') + stale.length + tr(' sự kiện cần xoá (> ') + MAX_DELETE + tr('), đã dừng để an toàn. Kiểm tra lại lịch.'));
  }
  let deleted = 0;
  await runPool(stale, SYNC_CONCURRENCY, async (id, _idx, signal) => {
    try {
      await api(token, 'DELETE', '/' + id, undefined, signal);
      deleted++;
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
    }
  });
  return deleted;
}

async function syncToGoogle(rawEvents, rawRange, isExam = false) {
  await loadSettings();
  const cutoff = dateCutoff();
  if (!CLIENT_ID_RE.test(SETTINGS.clientId || '')) throw new Error(tr('Google Client ID chưa nhập hoặc sai định dạng — mở ⚙️ Settings'));
  if (!CALENDAR_ID_RE.test(SETTINGS.calendarId || 'primary')) throw new Error(tr('Calendar ID không hợp lệ — mở ⚙️ Settings'));

  if (!Array.isArray(rawEvents)) throw new Error(tr('Dữ liệu đồng bộ không hợp lệ'));
  if (rawEvents.length > MAX_EVENTS) throw new Error(tr('Quá nhiều sự kiện (') + rawEvents.length + ' > ' + MAX_EVENTS + ')');
  if (isExam && rawRange != null) throw new Error(tr('Khoảng ngày đồng bộ không hợp lệ'));
  let range = rawRange == null ? null : validRange(rawRange);
  if (rawRange != null && !range) throw new Error(tr('Khoảng ngày đồng bộ không hợp lệ'));

  const events = [];
  for (const ev of rawEvents) {
    const body = buildSafeBody(ev && ev.body);
    if (!ev || typeof ev.key !== 'string' || ev.key.length > 600 || !body) throw new Error(tr('Có sự kiện sai định dạng, đã dừng'));
    if (range && (body.start.dateTime.slice(0, 10) < range.from || body.end.dateTime > range.to + 'T00:00:00')) {
      throw new Error(tr('Khoảng ngày đồng bộ không hợp lệ'));
    }
    if (eligibleDate(body.start.dateTime.slice(0, 10), cutoff)) events.push({ key: ev.key, body });
  }
  if (range && cutoff) {
    if (range.to <= cutoff) return;
    range = { ...range, from: range.from < cutoff ? cutoff : range.from };
  }
  if (cutoff && isExam && rawEvents.length && !events.length) return;
  if (!events.length && !range) throw new Error(tr('Không có sự kiện để đồng bộ'));

  let usedCache = Boolean(getCachedToken(SETTINGS.clientId));
  setSync('running', tr(usedCache ? 'Đang kiểm tra lịch hiện tại...' : 'Đang đăng nhập Google...'), false, true);
  let token = await getToken(false);

  const idsPromise = Promise.all(events.map(ev => eventId(ev.key, isExam)));

  let existingMap = null;
  if (range) {
    setSync('running', tr('Đang kiểm tra lịch hiện tại...'), false, true);
    try {
      existingMap = await fetchExisting(token, range);
    } catch (err) {
      if (err.status === 401 && usedCache) {
        clearCachedToken();
        usedCache = false;
        setSync('running', tr('Đang đăng nhập Google...'), false, true);
        token = await getToken(true);
        existingMap = await fetchExisting(token, range);
      } else {
        throw err;
      }
    }
  }

  const ids = await idsPromise;
  const keepIds = new Set(ids);
  let created = 0, updated = 0, unchanged = 0, deleted = 0, completed = 0;

  async function upsertAll(activeToken) {
    created = 0; updated = 0; unchanged = 0; completed = 0;
    await runPool(events, SYNC_CONCURRENCY, async (ev, i, signal) => {
      const id = ids[i];
      const body = Object.assign({ id }, ev.body);
      let ex = existingMap ? existingMap.get(id) : null;
      // Exam dates can span a semester. Look up each exam by ID instead of using a weekly sweep.
      if (isExam) {
        try {
          ex = await api(activeToken, 'GET', '/' + id, undefined, signal);
        } catch (err) {
          if (err.status !== 404 && err.status !== 410) throw err;
        }
      }

      if (ex && typeof ex.status === 'string') {
        if (isSameEvent(ex, body)) {
          unchanged++;
        } else {
          body.status = 'confirmed';
          await api(activeToken, 'PUT', '/' + id, body, signal);
          updated++;
        }
      } else {
        try {
          await api(activeToken, 'POST', '', body, signal);
          created++;
        } catch (err) {
          if (err.status !== 409) throw err;
          // Đã tồn tại (hoặc từng bị xoá) → ghi đè để cập nhật màu/phòng/giờ
          body.status = 'confirmed';
          await api(activeToken, 'PUT', '/' + id, body, signal);
          updated++;
        }
      }
      completed++;
      setSync('running', tr('Đang đồng bộ ') + completed + '/' + events.length + '...');
    });
  }

  try {
    await upsertAll(token);
  } catch (err) {
    if (err.status === 401 && usedCache) {
      clearCachedToken();
      usedCache = false;
      setSync('running', tr('Đang đăng nhập Google...'), false, true);
      token = await getToken(true);
      await upsertAll(token);
    } else {
      throw err;
    }
  }

  if (range) {
    setSync('running', tr('Đang dọn sự kiện cũ...'), false, true);
    deleted = await cleanupStale(token, keepIds, range, existingMap, cutoff);
  }
  const summary = tr('Xong ✓ Tạo mới ') + created + tr(', cập nhật ') + updated +
    (unchanged ? tr(', giữ nguyên ') + unchanged : '') + tr(', xoá ') + deleted + tr(' sự kiện');
  setSync('done', summary, true, true);
}
