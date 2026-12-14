// eink/server.mjs — minimal headless HTTP API & cron scheduler for 4.2" E-Ink thin client (zero web GUI).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mondayOfIso, offsetCalendarDate, vietnamDate } from '../lib/dates.mjs';
import { computeEtag } from './bitmap.mjs';
import { applyMutableConfigPatch, loadConfig, loadPersistedConfig, persistConfig, sanitizeConfig } from './config.mjs';
import { renderFrame } from './renderer.mjs';
import { buildViewModel, isHourInWindow, nowParts } from './schedule-logic.mjs';
import { loadScheduleStore, runPortalSync, saveIngestedSchedule } from './scraper.mjs';
import { buildStudioPayload, withoutAccents } from './studio.mjs';

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB cap on JSON POSTs
const MAX_FIRMWARE_BYTES = 16 * 1024 * 1024;
const frameMinute = time => Math.floor(time / 60000);
const secondsUntilRefresh = frame => Math.max(1, Math.ceil(
  (Date.parse(frame.renderedAt) + frame.refreshAfterSec * 1000 - Date.now()) / 1000
));

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(Object.assign(new Error('Payload too large'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400, code: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function isInsideDir(targetPath, dirPath) {
  const resolvedDir = path.resolve(dirPath);
  const resolvedTarget = path.resolve(targetPath);
  const prefix = resolvedDir.endsWith(path.sep) ? resolvedDir : resolvedDir + path.sep;
  if (process.platform === 'win32') {
    return resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return resolvedTarget.startsWith(prefix);
}

function parseWeekParam(url) {
  const raw = url.searchParams.get('week');
  if (raw === null || raw === '') return 0;
  if (!/^\d{1,2}$/.test(raw)) return null;
  const week = Number.parseInt(raw, 10);
  return week >= 0 && week <= 11 ? week : null;
}

function parseClockFormat(url) {
  const raw = url.searchParams.get('clock');
  return raw === null || raw === '24' ? 24 : raw === '12' ? 12 : null;
}

function asciiHeader(value, maxLen = 64) {
  return withoutAccents(String(value ?? ''))
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(data) + '\n', 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function sendError(res, status, code, message, extraHeaders = {}) {
  if (res.headersSent || res.writableEnded) return;
  const errorCode = asciiHeader(code || 'ERROR', 64) || 'ERROR';
  const errorMessage = String(message ?? 'Error');
  const sanitizedExtra = {};
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) sanitizedExtra[k] = asciiHeader(v, 64);
  }
  const body = Buffer.from(JSON.stringify({ ok: false, error: errorMessage, code: errorCode }) + '\n', 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Error-Code': errorCode,
    'X-Error-Message': asciiHeader(errorMessage, 64),
    ...sanitizedExtra
  });
  res.end(body);
}

export function createEinkServer({ configPath = null, envPath = null, cliOverrides = {} } = {}) {
  let state = loadConfig({ configPath, envPath, cliOverrides });
  const frames = new Map();
  const rendering = new Map();
  let cachedFrame = null;
  let renderInFlight = false;
  let syncInFlight = null;
  let cronTimer = null;

  function reloadFromDisk() {
    const interval = state.config.scrape.intervalMinutes;
    state = loadConfig({ configPath: state.configPath, envPath, cliOverrides });
    if (cronTimer && interval !== state.config.scrape.intervalMinutes) startScheduler();
  }

  function invalidateCache() {
    cachedFrame = null;
    frames.clear();
    rendering.clear();
  }

  function checkApiAuth(req) {
    const expected = state.secrets.apiToken;
    if (!expected) return false; // Refuse mutating endpoints when API_TOKEN is unset.
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-api-token'] || '').trim();
    return timingSafeEqualStr(token, expected);
  }

  function checkDeviceAuth(req) {
    const expected = state.secrets.deviceToken;
    if (!expected) return true;
    const token = String(req.headers['x-device-token'] || '').trim();
    return timingSafeEqualStr(token, expected);
  }

  function checkReadAuth(req) {
    const hasDevice = Boolean(state.secrets.deviceToken);
    const hasApi = Boolean(state.secrets.apiToken);
    if (!hasDevice && !hasApi) return true;
    if (hasDevice && checkDeviceAuth(req)) return true;
    if (hasApi && checkApiAuth(req)) return true;
    return false;
  }

  async function getFreshFrame({ force = false, modeOverride = '', atIso = '', view = '', weekOffset = 0, clockFormat = 24, store } = {}) {
    const customQuery = Boolean(modeOverride || atIso);
    if (!store) reloadFromDisk();
    store ??= loadScheduleStore(state.config.dataDir);
    // CLI imports and configuration changes can happen between requests in the same minute.
    const revision = computeEtag(JSON.stringify([frameMinute(Date.now()), store, state.config]));
    const frameKey = `${view}:${weekOffset}:${clockFormat}`;
    const saved = frames.get(frameKey);
    if (!force && !customQuery && saved?.revision === revision) {
      return saved.frame;
    }
    const running = rendering.get(frameKey);
    if (!customQuery && running?.revision === revision) return running.task;
    if (renderInFlight) {
      throw Object.assign(new Error('Frame rendering is busy. Retry shortly.'), {
        status: 503,
        code: 'RENDER_BUSY',
        retryAfterSec: 15
      });
    }

    renderInFlight = true;
    const task = (async () => {
      const effectiveConfig = modeOverride
        ? sanitizeConfig({
            ...state.config,
            override: { ...state.config.override, mode: modeOverride, expiresAt: '' }
          }, path.dirname(state.configPath))
        : state.config;
      const now = atIso ? new Date(atIso) : new Date();
      return renderFrame({
        store,
        config: effectiveConfig,
        secrets: state.secrets,
        now: Number.isFinite(now.getTime()) ? now : new Date(),
        view,
        weekOffset,
        clockFormat
      });
    })().finally(() => { renderInFlight = false; });

    if (!customQuery) {
      const entry = { revision, task };
      rendering.set(frameKey, entry);
      try {
        const frame = await task;
        if (rendering.get(frameKey) === entry) {
          frames.set(frameKey, { revision, frame });
          cachedFrame = frame;
        }
        return frame;
      } finally {
        if (rendering.get(frameKey) === entry) rendering.delete(frameKey);
      }
    }
    return task;
  }

  async function triggerSync(reason = 'manual') {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      reloadFromDisk();
      const res = await runPortalSync({ config: state.config, secrets: state.secrets });
      invalidateCache();
      console.log(`[sync:${reason}] ok=${res.ok} classes=${res.store.classes.length} exams=${res.store.exams.length}${res.error ? ` err=${res.error}` : ''}`);
      return res;
    })();
    try {
      return await syncInFlight;
    } finally {
      syncInFlight = null;
    }
  }

  function inActiveScrapeWindow(now = new Date()) {
    const t = nowParts(now, state.config.tz);
    const { activeStartHour, activeEndHour } = state.config.scrape;
    return activeStartHour === activeEndHour + 1 || isHourInWindow(t.hour, activeStartHour, activeEndHour + 1);
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    let pathname = req.url || '/';

    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://localhost');
      } catch {
        return sendError(res, 400, 'BAD_REQUEST', 'Malformed request URL');
      }
      pathname = url.pathname;

      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
      }

      if (method === 'GET' && pathname === '/api/ready') {
        if (!checkReadAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized');
        reloadFromDisk();
        const store = loadScheduleStore(state.config.dataDir);
        const lastSync = Date.parse(store.lastSuccessAt);
        const maxAge = Math.max(24 * 60, state.config.scrape.intervalMinutes * 2) * 60000;
        if (store.syncStatus !== 'ok' || !Number.isFinite(lastSync) || Date.now() - lastSync > maxAge) {
          const readyCode = store.syncStatus === 'blocked'
            ? 'PORTAL_BLOCKED'
            : store.syncStatus === 'error'
              ? 'SYNC_FAILED'
              : (store.syncStatus === 'ok' && Number.isFinite(lastSync))
                ? 'STALE_SCHEDULE'
                : 'AWAITING_SYNC';
          return sendError(res, 503, readyCode, 'Schedule sync is missing, failed or stale', { 'Retry-After': '60' });
        }
        try {
          const vm = buildViewModel(store, state.config, new Date());
          buildStudioPayload(vm, 'agenda', state.config.tz);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          console.error('[ready] schedule build failed:', err?.message || err);
          return sendError(res, 503, 'BUILD_FAILED', 'Schedule build failed');
        }
      }

      if (method === 'GET' && pathname === '/api/status') {
        if (!checkReadAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized');
        reloadFromDisk();
        const store = loadScheduleStore(state.config.dataDir);
        const monday = mondayOfIso(vietnamDate());
        const counts = new Map();
        for (const cls of store.classes) {
          const from = mondayOfIso(cls.exactDate);
          counts.set(from, (counts.get(from) || 0) + 1);
        }
        const weeks = Array.from({ length: Math.max(3, state.config.scrape.weeksToCollect) }, (_, index) => {
          const from = offsetCalendarDate(monday, index * 7);
          const count = counts.get(from) || 0;
          const saved = store.weeks.find(week => week.from === from);
          const state = saved?.state === 'verified' ? (count ? 'verified' : 'empty') :
            (saved || count ? 'cached' : 'missing');
          return { from, last: offsetCalendarDate(from, 6), count, state };
        });
        return sendJson(res, 200, {
          ok: true,
          syncStatus: store.syncStatus,
          lastSavedAt: store.lastSavedAt,
          lastSuccessAt: store.lastSuccessAt,
          lastAttemptAt: store.lastAttemptAt,
          lastError: store.lastError,
          lastErrorCode: store.lastErrorCode || '',
          classesCount: store.classes.length,
          examsCount: store.exams.length,
          weeks,
          examTerm: store.examTerm,
          override: state.config.override,
          firmwareVersion: state.config.firmware.version,
          cachedEtag: cachedFrame?.etag || null,
          cachedMode: cachedFrame?.mode || null,
          cachedRefreshAfterSec: cachedFrame?.refreshAfterSec || null
        });
      }

      if (method === 'GET' && ['/api/schedule.bin', '/api/schedule.json'].includes(pathname)) {
        const native = pathname === '/api/schedule.json';
        if (!checkDeviceAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized device token');
        reloadFromDisk();
        const view = url.searchParams.get('view') || '';
        if ((native || view) && view !== 'agenda' && view !== 'weekly') return sendError(res, 400, 'BAD_REQUEST', 'Unknown view');
        const weekOffset = parseWeekParam(url);
        if (weekOffset === null) return sendError(res, 400, 'BAD_REQUEST', 'Invalid week offset');
        const clockFormat = parseClockFormat(url);
        if (clockFormat === null) return sendError(res, 400, 'BAD_REQUEST', 'Invalid clock format');
        const store = loadScheduleStore(state.config.dataDir);
        if (!Number.isFinite(Date.parse(store.lastSavedAt))) {
          if (store.syncStatus === 'blocked') {
            return sendError(res, 503, 'PORTAL_BLOCKED', store.lastError || 'Portal survey or CAPTCHA', { 'Retry-After': '300' });
          }
          if (store.syncStatus === 'error') {
            return sendError(res, 503, 'SYNC_FAILED', store.lastError || 'Portal sync failed', { 'Retry-After': '120' });
          }
          return sendError(res, 503, 'AWAITING_SYNC', 'Waiting for first saved schedule', { 'Retry-After': '30' });
        }
        let frame;
        if (native) {
          const now = new Date();
          const vm = buildViewModel(store, state.config, now);
          const daysParam = url.searchParams.get('days');
          const agendaMode = daysParam === 'dynamic' ? 'dynamic' : daysParam === '4' ? '4' : 'legacy';
          const bin = Buffer.from(buildStudioPayload(vm, view, state.config.tz, { weekOffset, agendaMode, clockFormat }));
          const rolloverAfterSec = view === 'weekly' && vm.now.dow === 0
            ? 86400 - vm.now.minutesOfDay * 60 - vm.now.second : 0;
          frame = { bin, etag: computeEtag(bin), mode: view, renderedAt: now.toISOString(), refreshAfterSec: vm.refreshAfterSec, rolloverAfterSec };
        } else {
          frame = await getFreshFrame({ view, weekOffset, clockFormat, store });
        }
        const syncErrorHeader = (store.syncStatus === 'blocked' || store.syncStatus === 'error')
          ? asciiHeader(store.lastError, 64)
          : '';
        const headers = {
          'ETag': frame.etag,
          'X-Refresh-After': String(secondsUntilRefresh(frame)),
          ...(frame.rolloverAfterSec ? { 'X-Week-Rollover-After': String(frame.rolloverAfterSec) } : {}),
          'X-Display-Mode': frame.mode,
          'X-Firmware-Version': state.config.firmware.version,
          'X-Sync-Status': store.syncStatus || 'idle',
          ...(syncErrorHeader ? { 'X-Sync-Error': syncErrorHeader } : {}),
          'Cache-Control': 'no-cache'
        };
        const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();
        if (ifNoneMatch && ifNoneMatch === frame.etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        res.writeHead(200, {
          ...headers,
          'Content-Type': native ? 'application/json; charset=utf-8' : 'application/octet-stream',
          'Content-Length': frame.bin.length
        });
        res.end(frame.bin);
        return;
      }

      if (method === 'GET' && pathname === '/api/preview.png') {
        if (!checkReadAuth(req)) {
          return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized');
        }
        const modeOverride = url.searchParams.get('mode') || '';
        const atIso = url.searchParams.get('at') || '';
        if (atIso && !Number.isFinite(Date.parse(atIso))) {
          return sendError(res, 400, 'BAD_REQUEST', 'Invalid at timestamp');
        }
        const view = url.searchParams.get('view') || '';
        if (view && view !== 'agenda' && view !== 'weekly') return sendError(res, 400, 'BAD_REQUEST', 'Unknown view');
        const weekOffset = parseWeekParam(url);
        if (weekOffset === null) return sendError(res, 400, 'BAD_REQUEST', 'Invalid week offset');
        const clockFormat = parseClockFormat(url);
        if (clockFormat === null) return sendError(res, 400, 'BAD_REQUEST', 'Invalid clock format');
        const frame = await getFreshFrame({ modeOverride, atIso, view, weekOffset, clockFormat });
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': String(frame.png.length),
          'ETag': frame.etag,
          'X-Refresh-After': String(frame.refreshAfterSec),
          'X-Display-Mode': frame.mode,
          'Cache-Control': 'no-store'
        });
        res.end(frame.png);
        return;
      }

      if (method === 'GET' && pathname === '/api/firmware.bin') {
        if (!checkDeviceAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized device token');
        reloadFromDisk();
        const resolvedDataDir = path.resolve(state.config.dataDir);
        const rawBinPath = state.config.firmware.binPath;
        const binPath = rawBinPath
          ? path.resolve(resolvedDataDir, rawBinPath)
          : path.join(resolvedDataDir, 'firmware.bin');
        if (!isInsideDir(binPath, resolvedDataDir)) {
          return sendError(res, 403, 'FORBIDDEN', 'Firmware path outside dataDir');
        }
        if (!fs.existsSync(binPath)) return sendError(res, 404, 'NOT_FOUND', 'No firmware binary staged');
        const realDataDir = fs.realpathSync(resolvedDataDir);
        const realBinPath = fs.realpathSync(binPath);
        if (!isInsideDir(realBinPath, realDataDir)) {
          return sendError(res, 403, 'FORBIDDEN', 'Firmware path outside dataDir');
        }
        const stat = fs.statSync(realBinPath);
        if (!stat.isFile()) return sendError(res, 404, 'NOT_FOUND', 'No firmware binary staged');
        if (stat.size === 0 || stat.size > MAX_FIRMWARE_BYTES) {
          return sendError(res, 422, 'INVALID_FIRMWARE', 'Invalid firmware binary size');
        }
        const version = state.config.firmware.version;
        const binary = await fs.promises.readFile(realBinPath);
        const etag = '"' + crypto.createHash('sha256').update(binary).digest('hex') + '"';
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(binary.length),
          'ETag': etag,
          'X-Firmware-Version': version
        });
        res.end(binary);
        return;
      }

      if (method === 'POST' && pathname === '/api/sync') {
        if (!checkApiAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized API token');
        const resSync = await triggerSync('api');
        const syncErrorCode = asciiHeader(resSync.code || 'SYNC_FAILED', 64) || 'SYNC_FAILED';
        const syncHeaders = resSync.ok
          ? {}
          : {
              'X-Error-Code': syncErrorCode,
              'X-Error-Message': asciiHeader(resSync.error || 'Sync failed', 64)
            };
        return sendJson(res, resSync.ok ? 200 : 502, {
          ok: resSync.ok,
          status: resSync.status || 'ok',
          reusedSession: Boolean(resSync.reusedSession),
          classesCount: resSync.store.classes.length,
          examsCount: resSync.store.exams.length,
          error: resSync.error || '',
          code: resSync.code || ''
        }, syncHeaders);
      }

      if (method === 'POST' && pathname === '/api/override') {
        if (!checkApiAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized API token');
        const body = await readBody(req);
        const persisted = loadPersistedConfig(state.configPath);
        const nextPersisted = sanitizeConfig({
          ...persisted.config,
          override: {
            mode: body.mode || 'auto',
            noteTitle: body.noteTitle !== undefined ? String(body.noteTitle) : persisted.config.override.noteTitle,
            noteBody: body.noteBody !== undefined ? String(body.noteBody) : persisted.config.override.noteBody,
            expiresAt: body.expiresAt !== undefined ? String(body.expiresAt) : ''
          }
        }, path.dirname(state.configPath));
        persistConfig(state.configPath, nextPersisted);
        reloadFromDisk();
        invalidateCache();
        return sendJson(res, 200, { ok: true, override: state.config.override });
      }

      if (method === 'POST' && pathname === '/api/config') {
        if (!checkApiAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized API token');
        const body = await readBody(req);
        const persisted = loadPersistedConfig(state.configPath);
        const nextPersisted = applyMutableConfigPatch(persisted.config, body, path.dirname(state.configPath));
        persistConfig(state.configPath, nextPersisted);
        reloadFromDisk();
        invalidateCache();
        return sendJson(res, 200, { ok: true, config: state.config });
      }

      if (method === 'POST' && pathname === '/api/ingest') {
        if (!checkApiAuth(req)) return sendError(res, 401, 'AUTH_FAILED', 'Unauthorized API token');
        const body = await readBody(req);
        const saved = saveIngestedSchedule(state.config.dataDir, body);
        invalidateCache();
        return sendJson(res, 200, {
          ok: true,
          classesCount: saved.classes.length,
          examsCount: saved.exams.length,
          lastSuccessAt: saved.lastSuccessAt
        });
      }

      return sendError(res, 404, 'NOT_FOUND', 'Not found');
    } catch (err) {
      const status = err?.status || 500;
      const code = err?.code || (
        status === 400 ? 'BAD_REQUEST'
        : status === 403 ? 'FORBIDDEN'
        : status === 404 ? 'NOT_FOUND'
        : status === 413 ? 'PAYLOAD_TOO_LARGE'
        : status === 503 ? 'SERVICE_UNAVAILABLE'
        : 'INTERNAL_ERROR'
      );
      const extraHeaders = err?.retryAfterSec ? { 'Retry-After': String(err.retryAfterSec) } : {};
      console.error(`[http] ${method} ${pathname} -> ${status}:`, err?.message || err);
      const clientMessage = status >= 500 && !err?.status ? 'Internal server error' : (err?.message || 'Internal error');
      return sendError(res, status, code, clientMessage, extraHeaders);
    }
  });
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 10_000;

  function startScheduler() {
    if (cronTimer) clearInterval(cronTimer);
    const intervalMs = state.config.scrape.intervalMinutes * 60 * 1000;
    cronTimer = setInterval(() => {
      if (inActiveScrapeWindow()) {
        triggerSync('cron').catch(err => console.error('[cron] error:', err?.message || err));
      }
    }, intervalMs);
    cronTimer.unref?.();
  }

  async function start({ runInitialSync = false } = {}) {
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(state.config.host);
    if ((!loopback || process.env.NODE_ENV === 'production') && process.env.ALLOW_UNAUTHENTICATED_DEVICE !== '1' &&
        !state.secrets.deviceToken.trim()) {
      throw new Error('DEVICE_TOKEN is required for network-facing or production servers. Set ALLOW_UNAUTHENTICATED_DEVICE=1 only on a trusted LAN.');
    }
    fs.mkdirSync(state.config.dataDir, { recursive: true });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(state.config.port, state.config.host, resolve);
    });
    startScheduler();
    const bound = server.address();
    const shownPort = typeof bound === 'object' && bound ? bound.port : state.config.port;
    console.log(`[eink-server] listening on http://${state.config.host}:${shownPort} (dataDir=${state.config.dataDir}, syncEvery=${state.config.scrape.intervalMinutes}m)`);
    if (runInitialSync && state.secrets.tdtuUser && state.secrets.tdtuPass) {
      triggerSync('startup').catch(err => console.error('[startup-sync] error:', err?.message || err));
    }
    return bound;
  }

  async function stop() {
    if (cronTimer) {
      clearInterval(cronTimer);
      cronTimer = null;
    }
    await new Promise(resolve => server.close(resolve));
  }

  return { server, start, stop, triggerSync, getFreshFrame };
}
