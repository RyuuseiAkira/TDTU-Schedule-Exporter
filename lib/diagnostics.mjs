import { ext } from './shared.mjs';
import { isPlainObj } from './settings.mjs';

const LOG_KEY = 'diagnosticLog';
const MAX_ENTRIES = 100;
const META_KEYS = ['rawCount', 'parsedCount', 'weekCount'];
const EVENTS = new Set([
  'settings.load-failed', 'settings.save-failed', 'settings.import-failed',
  'settings.reset-failed', 'settings.reset-login-failed',
  'auth.login-ok', 'auth.login-failed', 'auth.logout', 'auth.token-expired', 'auth.vault-relogin',
  'collection.classes-started', 'collection.exams-started',
  'collection.classes-read', 'collection.exams-read', 'collection.cache-unavailable',
  'collection.cancelled', 'collection.failed', 'collection.api-error',
  'collection.api-parse-summary'
]);

let writes = Promise.resolve();

function pickSafeMeta(meta) {
  if (!isPlainObj(meta)) return null;
  let out = null;
  for (const key of META_KEYS) {
    if (!Object.hasOwn(meta, key)) continue;
    const value = meta[key];
    if (Number.isSafeInteger(value) && value >= 0) {
      if (!out) out = {};
      out[key] = value;
    }
  }
  return out;
}

export async function reportDiagnostic(event, count, meta) {
  if (!EVENTS.has(event)) return;
  const details = Number.isSafeInteger(count) && count >= 0 ? { event, count } : { event };
  const safeMeta = pickSafeMeta(meta);
  if (safeMeta) Object.assign(details, safeMeta);
  console.info('[TDTU]', details);
  try {
    await ext.runtime?.sendMessage?.({ type: 'diagnostics:record', ...details });
  } catch {
    // The page console remains available if the background worker cannot respond.
  }
}

async function readEntries(storage) {
  const stored = (await storage.get(LOG_KEY))?.[LOG_KEY];
  return Array.isArray(stored) ? stored.slice(-MAX_ENTRIES) : [];
}

export async function readDiagnostics() {
  await writes;
  const storages = [ext.storage.local, ext.storage.session].filter(Boolean);
  const results = await Promise.allSettled(storages.map(readEntries));
  const logs = results.filter(result => result.status === 'fulfilled');
  if (!logs.length) throw results[0]?.reason || new Error('Diagnostic storage unavailable');
  return logs.flatMap(result => result.value)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts))).slice(-MAX_ENTRIES);
}

async function appendEntry(storage, entry) {
  const entries = await readEntries(storage);
  await storage.set({ [LOG_KEY]: [...entries.slice(1 - MAX_ENTRIES), entry] });
}

export function recordDiagnostic(event, count, meta) {
  if (!EVENTS.has(event)) return Promise.resolve(false);
  const entry = { ts: new Date().toISOString(), event };
  if (Number.isSafeInteger(count) && count >= 0) entry.count = count;
  const safeMeta = pickSafeMeta(meta);
  if (safeMeta) Object.assign(entry, safeMeta);
  const write = writes.then(async () => {
    try {
      await appendEntry(ext.storage.local, entry);
    } catch {
      if (!ext.storage.session) return false;
      await appendEntry(ext.storage.session, entry);
    }
    return true;
  });
  writes = write.catch(() => false);
  return writes;
}
