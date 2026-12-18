import { ext } from './shared.mjs';

const LOG_KEY = 'diagnosticLog';
const MAX_ENTRIES = 100;
const EVENTS = new Set([
  'settings.load-failed', 'settings.save-failed', 'settings.import-failed',
  'settings.reset-failed', 'settings.reset-login-failed',
  'auth.login-ok', 'auth.login-failed', 'auth.logout', 'auth.token-expired', 'auth.vault-relogin',
  'collection.classes-started', 'collection.exams-started', 'collection.portal-opened',
  'collection.schedule-opened', 'collection.survey-opened', 'collection.worker-unavailable',
  'collection.classes-read', 'collection.exams-read', 'collection.cache-unavailable',
  'collection.cancelled', 'collection.failed', 'collection.api-error'
]);

let writes = Promise.resolve();

export async function reportDiagnostic(event, count) {
  if (!EVENTS.has(event)) return;
  const details = Number.isSafeInteger(count) && count >= 0 ? { event, count } : { event };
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

export function recordDiagnostic(event, count) {
  if (!EVENTS.has(event)) return Promise.resolve(false);
  const entry = { ts: new Date().toISOString(), event };
  if (Number.isSafeInteger(count) && count >= 0) entry.count = count;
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
