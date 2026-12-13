// eink/config.mjs — Node.js ESM / config loader & validator (defaults -> config.json -> .env -> CLI flags) + atomic JSON store.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_CONFIG = Object.freeze({
  host: '127.0.0.1',
  port: 8787,
  dataDir: path.join(__dirname, 'data'),
  tz: 'Asia/Ho_Chi_Minh',
  scrape: {
    weeksToCollect: 3,
    collectExams: true,
    intervalMinutes: 180,
    activeStartHour: 5,
    activeEndHour: 23,
    timeoutMs: 45000,
    headless: true,
    loginSelectors: {
      user: 'input[name*="user" i], input[id*="user" i], input[name*="mssv" i], input[id*="mssv" i], input[type="text"]',
      pass: 'input[type="password"]',
      submit: 'button[type="submit"], input[type="submit"]'
    }
  },
  display: {
    width: 400,
    height: 300,
    threshold: 160,
    invertBits: false,
    language: 'vi',
    titleFormat: 'vi',
    ignoreAbsent: true,
    blacklist: [
      { match: '000000', name: 'Lịch học Tiếng Anh dự kiến' }
    ],
    eveningSwitchHour: 18,
    examWindowDays: 14,
    maxRows: 5
  },
  sleep: {
    dayRefreshSec: 1800,
    examDayRefreshSec: 900,
    nightStartHour: 23,
    nightEndHour: 6,
    minSec: 60,
    maxSec: 28800
  },
  override: {
    mode: 'auto',
    noteTitle: '',
    noteBody: '',
    expiresAt: ''
  },
  firmware: {
    version: '1.0.0',
    binPath: ''
  }
});

const VALID_MODES = new Set(['auto', 'classes', 'exams', 'note']);
const VALID_LANGS = new Set(['vi', 'en']);
const VALID_TITLES = new Set(['vi', 'en', 'code-vi']);

function isObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clampInt(val, fallback, min, max) {
  const n = Number.parseInt(String(val), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function boolOf(val, fallback) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
    if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  }
  return fallback;
}

function strOf(val, fallback, maxLen = 512) {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function deepMerge(base, patch) {
  if (!isObj(patch)) return base;
  const out = isObj(base) ? { ...base } : {};
  for (const key of Object.keys(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const pv = patch[key];
    if (pv === undefined) continue;
    out[key] = isObj(pv) && isObj(out[key]) ? deepMerge(out[key], pv) : pv;
  }
  return out;
}

export function loadDotEnv(envPath) {
  const target = envPath || path.join(__dirname, '.env');
  if (!fs.existsSync(target)) return {};
  const loaded = {};
  const raw = fs.readFileSync(target, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;
    loaded[key] = val;
    if (process.env[key] === undefined) process.env[key] = val;
  }
  return loaded;
}

export function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function readConfigFile(filePath) {
  try {
    const config = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isObj(config)) throw new Error('Expected a JSON object');
    return config;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Cannot read config: ' + filePath, { cause: error });
  }
}

export function resolveConfigPath(cliConfigPath) {
  if (cliConfigPath) return path.resolve(cliConfigPath);
  if (process.env.CONFIG_PATH) return path.resolve(process.env.CONFIG_PATH);
  const local = path.join(__dirname, 'config.json');
  if (fs.existsSync(local)) return local;
  const inData = path.join(resolveDataDir(null), 'config.json');
  if (fs.existsSync(inData)) return inData;
  return local;
}

export function resolveDataDir(configDataDir, configFileDir = __dirname, { useEnv = true } = {}) {
  if (useEnv && process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (configDataDir) return path.resolve(configFileDir, configDataDir);
  return path.join(__dirname, 'data');
}

export function sanitizeConfig(raw, baseDir = __dirname) {
  const m = deepMerge(deepClone(DEFAULT_CONFIG), isObj(raw) ? raw : {});
  const blacklist = Array.isArray(m.display.blacklist)
    ? m.display.blacklist
        .filter(item => isObj(item) && typeof item.match === 'string' && item.match.trim())
        .slice(0, 64)
        .map(item => ({
          match: item.match.trim().slice(0, 80),
          name: strOf(item.name, '', 120),
          type: item.type === 'code' || item.type === 'name' ? item.type : undefined
        }))
    : deepClone(DEFAULT_CONFIG.display.blacklist);

  const minSec = clampInt(m.sleep.minSec, 60, 30, 3600);
  const maxSec = clampInt(m.sleep.maxSec, 28800, minSec, 86400);

  return {
    host: strOf(m.host, DEFAULT_CONFIG.host, 64),
    port: clampInt(m.port, 8787, 0, 65535),
    dataDir: resolveDataDir(m.dataDir, baseDir, { useEnv: false }),
    tz: strOf(m.tz, 'Asia/Ho_Chi_Minh', 64),
    scrape: {
      weeksToCollect: clampInt(m.scrape.weeksToCollect, 3, 1, 12),
      collectExams: boolOf(m.scrape.collectExams, true),
      intervalMinutes: clampInt(m.scrape.intervalMinutes, 180, 10, 1440),
      activeStartHour: clampInt(m.scrape.activeStartHour, 5, 0, 23),
      activeEndHour: clampInt(m.scrape.activeEndHour, 23, 0, 23),
      timeoutMs: clampInt(m.scrape.timeoutMs, 45000, 5000, 180000),
      headless: boolOf(m.scrape.headless, true),
      loginSelectors: {
        user: strOf(m.scrape.loginSelectors?.user, DEFAULT_CONFIG.scrape.loginSelectors.user, 512),
        pass: strOf(m.scrape.loginSelectors?.pass, DEFAULT_CONFIG.scrape.loginSelectors.pass, 512),
        submit: strOf(m.scrape.loginSelectors?.submit, DEFAULT_CONFIG.scrape.loginSelectors.submit, 512)
      }
    },
    display: {
      width: DEFAULT_CONFIG.display.width,
      height: DEFAULT_CONFIG.display.height,
      threshold: clampInt(m.display.threshold, 160, 16, 240),
      invertBits: boolOf(m.display.invertBits, false),
      language: VALID_LANGS.has(m.display.language) ? m.display.language : 'vi',
      titleFormat: VALID_TITLES.has(m.display.titleFormat) ? m.display.titleFormat : 'vi',
      ignoreAbsent: boolOf(m.display.ignoreAbsent, true),
      blacklist,
      eveningSwitchHour: clampInt(m.display.eveningSwitchHour, 18, 12, 23),
      examWindowDays: clampInt(m.display.examWindowDays, 14, 1, 60),
      maxRows: clampInt(m.display.maxRows, 5, 2, 8)
    },
    sleep: {
      dayRefreshSec: clampInt(m.sleep.dayRefreshSec, 1800, minSec, maxSec),
      examDayRefreshSec: clampInt(m.sleep.examDayRefreshSec, 900, minSec, maxSec),
      nightStartHour: clampInt(m.sleep.nightStartHour, 23, 0, 23),
      nightEndHour: clampInt(m.sleep.nightEndHour, 6, 0, 23),
      minSec,
      maxSec
    },
    override: {
      mode: VALID_MODES.has(m.override.mode) ? m.override.mode : 'auto',
      noteTitle: strOf(m.override.noteTitle, '', 80),
      noteBody: strOf(m.override.noteBody, '', 500),
      expiresAt: strOf(m.override.expiresAt, '', 40)
    },
    firmware: {
      version: strOf(m.firmware.version, '1.0.0', 32),
      binPath: strOf(m.firmware.binPath, '', 256)
    }
  };
}

export function loadPersistedConfig(configPath = null) {
  const resolvedPath = resolveConfigPath(configPath);
  const config = sanitizeConfig(readConfigFile(resolvedPath), path.dirname(resolvedPath));
  return { config, configPath: resolvedPath };
}

const MUTABLE_SECTIONS = new Set(['scrape', 'display', 'sleep', 'override']);
const IMMUTABLE_KEYS = new Set(['host', 'port', 'dataDir']);

export function applyMutableConfigPatch(baseConfig, rawPatch, baseDir = __dirname) {
  if (!isObj(rawPatch)) {
    throw Object.assign(new Error('Config patch must be a JSON object'), { status: 400 });
  }
  for (const key of Object.keys(rawPatch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (IMMUTABLE_KEYS.has(key)) {
      throw Object.assign(new Error(`Config key "${key}" cannot be modified via API`), { status: 403 });
    }
    if (key === 'firmware') {
      if (!isObj(rawPatch.firmware)) {
        throw Object.assign(new Error('Config key "firmware" must be an object'), { status: 400 });
      }
      for (const fk of Object.keys(rawPatch.firmware)) {
        if (fk === '__proto__' || fk === 'constructor' || fk === 'prototype') continue;
        if (fk !== 'version') {
          throw Object.assign(new Error(`Config key "firmware.${fk}" cannot be modified via API`), { status: 403 });
        }
      }
    } else if (!MUTABLE_SECTIONS.has(key)) {
      throw Object.assign(new Error(`Config key "${key}" is not mutable via API`), { status: 400 });
    }
  }

  const safePatch = {};
  for (const sec of MUTABLE_SECTIONS) {
    if (Object.prototype.hasOwnProperty.call(rawPatch, sec)) {
      if (!isObj(rawPatch[sec])) {
        throw Object.assign(new Error(`Config section "${sec}" must be an object`), { status: 400 });
      }
      safePatch[sec] = rawPatch[sec];
    }
  }
  if (isObj(rawPatch.firmware) && Object.prototype.hasOwnProperty.call(rawPatch.firmware, 'version')) {
    if (typeof rawPatch.firmware.version !== 'string') {
      throw Object.assign(new Error('Config key "firmware.version" must be a string'), { status: 400 });
    }
    safePatch.firmware = { version: rawPatch.firmware.version };
  }

  return sanitizeConfig(deepMerge(deepClone(baseConfig), safePatch), baseDir);
}

export function loadConfig({ configPath = null, envPath = null, cliOverrides = {} } = {}) {
  loadDotEnv(envPath);
  const resolvedPath = resolveConfigPath(configPath);
  const fromFile = readConfigFile(resolvedPath);
  const envPatch = {};
  if (process.env.HOST) envPatch.host = process.env.HOST;
  if (process.env.PORT) envPatch.port = Number(process.env.PORT);
  if (process.env.DATA_DIR) envPatch.dataDir = path.resolve(process.env.DATA_DIR);
  if (process.env.TZ) envPatch.tz = process.env.TZ;
  if (process.env.WEEKS_TO_COLLECT) {
    envPatch.scrape = { ...(envPatch.scrape || {}), weeksToCollect: Number(process.env.WEEKS_TO_COLLECT) };
  }
  if (process.env.SYNC_INTERVAL_MINUTES) {
    envPatch.scrape = { ...(envPatch.scrape || {}), intervalMinutes: Number(process.env.SYNC_INTERVAL_MINUTES) };
  }
  if (process.env.LOGIN_USER_SELECTOR) {
    envPatch.scrape = {
      ...(envPatch.scrape || {}),
      loginSelectors: { ...(envPatch.scrape?.loginSelectors || {}), user: process.env.LOGIN_USER_SELECTOR }
    };
  }
  if (process.env.LOGIN_PASS_SELECTOR) {
    envPatch.scrape = {
      ...(envPatch.scrape || {}),
      loginSelectors: { ...(envPatch.scrape?.loginSelectors || {}), pass: process.env.LOGIN_PASS_SELECTOR }
    };
  }
  if (process.env.LOGIN_SUBMIT_SELECTOR) {
    envPatch.scrape = {
      ...(envPatch.scrape || {}),
      loginSelectors: { ...(envPatch.scrape?.loginSelectors || {}), submit: process.env.LOGIN_SUBMIT_SELECTOR }
    };
  }
  if (process.env.DISPLAY_LANGUAGE) {
    envPatch.display = { ...(envPatch.display || {}), language: process.env.DISPLAY_LANGUAGE };
  }
  if (process.env.DISPLAY_INVERT_BITS) {
    envPatch.display = { ...(envPatch.display || {}), invertBits: boolOf(process.env.DISPLAY_INVERT_BITS, false) };
  }
  if (process.env.FIRMWARE_VERSION) {
    envPatch.firmware = { ...(envPatch.firmware || {}), version: process.env.FIRMWARE_VERSION };
  }

  const merged = deepMerge(deepMerge(fromFile, envPatch), cliOverrides || {});
  const config = sanitizeConfig(merged, path.dirname(resolvedPath));
  return {
    config,
    configPath: resolvedPath,
    secrets: {
      tdtuUser: process.env.TDTU_USER || '',
      tdtuPass: process.env.TDTU_PASS || '',
      apiToken: process.env.API_TOKEN || '',
      deviceToken: process.env.DEVICE_TOKEN || '',
      chromiumPath: process.env.CHROMIUM_PATH || ''
    }
  };
}

export function setConfigKey(config, dotKey, rawValue, baseDir = __dirname) {
  const parts = String(dotKey).split('.').filter(Boolean);
  if (!parts.length || parts.some(p => p === '__proto__' || p === 'constructor' || p === 'prototype')) {
    throw new Error(`Invalid config key: ${dotKey}`);
  }
  const clone = deepClone(config);
  let cur = clone;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!isObj(cur[k])) throw new Error(`Unknown config path: ${dotKey}`);
    cur = cur[k];
  }
  const leaf = parts[parts.length - 1];
  if (!(leaf in cur)) throw new Error(`Unknown config key: ${dotKey}`);

  let parsed = rawValue;
  if (typeof rawValue === 'string') {
    const t = rawValue.trim();
    if (t === 'true') parsed = true;
    else if (t === 'false') parsed = false;
    else if (/^-?\d+$/.test(t) && typeof cur[leaf] === 'number') parsed = Number.parseInt(t, 10);
    else if ((t.startsWith('[') && t.endsWith(']')) || (t.startsWith('{') && t.endsWith('}'))) {
      parsed = JSON.parse(t);
    }
  }
  cur[leaf] = parsed;
  return sanitizeConfig(clone, baseDir);
}

export function getConfigKey(config, dotKey) {
  const parts = String(dotKey).split('.').filter(Boolean);
  let cur = config;
  for (const p of parts) {
    if (!isObj(cur) || !(p in cur)) return undefined;
    cur = cur[p];
  }
  return cur;
}

export function persistConfig(configPath, config) {
  atomicWriteJson(configPath, sanitizeConfig(config, path.dirname(configPath)));
}
