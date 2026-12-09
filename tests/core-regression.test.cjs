// tests/core-regression.test.cjs — v3 regression & unit suite using native ES module imports.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');

let messageListener = null;
let alarmListener = null;
let storageChangeListener = null;
const alarmCalls = { created: [], cleared: [] };
let currentBadgeText = '';
const mockChrome = {
  runtime: {
    id: 'ext1',
    getURL: p => 'chrome-extension://ext1/' + p,
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    onMessage: { addListener(fn) { messageListener = fn; } }
  },
  action: {
    setBadgeText(details) { currentBadgeText = details?.text ?? ''; },
    getBadgeText: async () => currentBadgeText
  },
  alarms: {
    create: async (name, info) => { alarmCalls.created.push({ name, info }); },
    clear: async name => { alarmCalls.cleared.push(name); return true; },
    onAlarm: { addListener(fn) { alarmListener = fn; } }
  },
  identity: {
    getRedirectURL: () => 'https://demo.chromiumapp.org/',
    launchWebAuthFlow: async () => ''
  },
  storage: {
    local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    onChanged: { addListener(fn) { storageChangeListener = fn; } }
  }
};
globalThis.chrome = mockChrome;

const modPromise = (async () => {
  const config = await import('../lib/config.mjs');
  const settings = await import('../lib/settings.mjs');
  const shared = await import('../lib/shared.mjs');
  const i18n = await import('../lib/i18n.mjs');
  const scrapers = await import('../lib/scrapers.mjs');
  const exp = await import('../lib/export.mjs');
  const sync = await import('../lib/sync-engine.mjs');
  const analytics = await import('../lib/analytics.mjs');
  const png = await import('../lib/timetable-png.mjs');
  const vault = await import('../lib/portal-vault.mjs');
  const collector = await import('../lib/collector.mjs');
  const bg = await import('../background.js');
  const icons = await import('../lib/icons.mjs');
  const scheduleUi = await import('../lib/schedule-ui.mjs');
  const colorPopover = await import('../lib/color-popover.mjs');
  return { config, settings, shared, i18n, scrapers, exp, sync, analytics, png, vault, collector, bg, icons, scheduleUi, colorPopover };
})();

test('Schema v6 migrates legacy subjectColors/subjectNames cleanly and rejects prototype pollution', async () => {
  const { config, settings } = await modPromise;
  for (const key of ['constructor', '__proto__', 'toString']) {
    assert.equal(settings.lookupColor(key), null);
  }
  assert.equal(settings.lookupColor('11').id, '11');

  const legacy = JSON.parse('{"subjectColors":{"ttsh01":"peacock","D02031":"tomato","__proto__":"grape"},"subjectNames":{"ttsh01":"Sinh hoạt","ORPHAN":"Should drop"}}');
  const clean = settings.sanitizeSettings(legacy);
  assert.equal(clean.schemaVersion, config.SETTINGS_SCHEMA_VERSION);
  assert.equal(clean.schemaVersion, 6);
  assert.deepEqual(clean.subjects.TTSH01, { color: 'peacock', name: 'Sinh hoạt' });
  assert.deepEqual(clean.subjects.D02031, { color: 'tomato', name: '' });
  assert.equal('ORPHAN' in clean.subjects, false);
  assert.equal(settings.colorForClass({ code: 'ttsh01' }, clean).id, '7');
  assert.equal(settings.colorForClass({ code: 'd02031' }, clean).id, '11');
  assert.equal(settings.colorForClass({ code: 'toString' }, clean).assigned, false);
});

test('Settings JSON export strips clientId and imports v2, v4, v5, and v6 backups', async () => {
  const { config, settings } = await modPromise;
  const exported = settings.buildExportableSettings({
    clientId: 'secret-123.apps.googleusercontent.com',
    calendarId: 'tdtu@group.calendar.google.com',
    examCalendarId: 'tdtu-exams@group.calendar.google.com',
    titleFormat: 'code-vi',
    classReminder: '15',
    examReminder: '60',
    weeksToCollect: 16,
    subjects: { '501042': { color: 'banana', name: 'PPLT', reminder: '30', note: 'Lab seat 14' } }
  });
  assert.equal(exported.version, config.SETTINGS_SCHEMA_VERSION);
  assert.equal(exported.version, 6);
  assert.equal('clientId' in exported.settings, false);

  const restored = settings.parseImportedSettings(JSON.stringify(exported), 'existing-999.apps.googleusercontent.com');
  assert.equal(restored.clientId, 'existing-999.apps.googleusercontent.com');
  assert.equal(restored.titleFormat, 'code-vi');
  assert.equal(restored.classReminder, '15');
  assert.equal(restored.examReminder, '60');
  assert.equal(restored.weeksToCollect, 16);
  assert.equal(restored.examCalendarId, 'tdtu-exams@group.calendar.google.com');
  assert.equal(restored.subjects['501042'].color, 'banana');
  assert.equal(restored.subjects['501042'].reminder, '30');
  assert.equal(restored.subjects['501042'].note, 'Lab seat 14');

  // Legacy v2 backup JSON auto-migrates cleanly on import
  const legacyBackup = JSON.stringify({
    version: 2,
    settings: { subjectColors: { '502044': 'sage' }, subjectNames: { '502044': 'Computer Org' }, weeksToCollect: 5 }
  });
  const importedV2 = settings.parseImportedSettings(legacyBackup, 'keep-id.apps.googleusercontent.com');
  assert.equal(importedV2.schemaVersion, config.SETTINGS_SCHEMA_VERSION);
  assert.deepEqual(importedV2.subjects['502044'], { color: 'sage', name: 'Computer Org' });
  assert.equal(importedV2.weeksToCollect, 5);
  assert.equal(importedV2.clientId, 'keep-id.apps.googleusercontent.com');
});

test('event title format and reminders propagate to Google payloads and ICS VALARM', async () => {
  const { settings, exp } = await modPromise;
  const s = settings.sanitizeSettings({
    titleFormat: 'code-vi',
    classReminder: '15',
    examReminder: '60',
    subjects: { '501042': { color: 'tomato', name: 'PPLT' } }
  });
  const cls = [{ name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09', room: 'F307' }];
  const gEvents = exp.buildGoogleEvents(cls, s);
  assert.equal(gEvents[0].body.summary, '501042 · Phương pháp lập trình');
  assert.deepEqual(gEvents[0].body.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] });

  const enSettings = settings.sanitizeSettings({ titleFormat: 'en', classReminder: 'none' });
  const enEvents = exp.buildGoogleEvents(cls, enSettings);
  assert.equal(enEvents[0].body.summary, 'Programming Methodology');
  assert.deepEqual(enEvents[0].body.reminders, { useDefault: false, overrides: [] });

  const ics = exp.generateICS(cls, s);
  assert.match(ics, /BEGIN:VALARM[\s\S]*TRIGGER:-PT15M[\s\S]*END:VALARM/);
});

test('unified CalendarItem exports Exam schedules to RFC 5545 ICS (+VTIMEZONE/+VALARM) and CSV', async () => {
  const { settings, exp } = await modPromise;
  const s = settings.sanitizeSettings({ language: 'en', examReminder: '60' });
  const exams = [{
    key: '136|final|D02031|Nhóm 5|1',
    name: 'Giải thuật',
    engName: 'Algorithms',
    code: 'D02031',
    group: 'Nhóm 5',
    room: 'A707',
    start: '2026-12-20T08:00:00',
    end: '2026-12-20T09:30:00',
    examKind: 'final'
  }];
  const ics = exp.generateICS(exams, s, 'exam');
  assert.match(ics, /X-WR-CALNAME:Lich thi TDTU/);
  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Ho_Chi_Minh/);
  assert.match(ics, /DTSTART;TZID=Asia\/Ho_Chi_Minh:20261220T080000/);
  assert.match(ics, /DTEND;TZID=Asia\/Ho_Chi_Minh:20261220T093000/);
  assert.match(ics, /SUMMARY:Thi: Giải thuật/);
  assert.match(ics, /TRIGGER:-PT60M/);

  const csv = exp.generateCSV(exams, s, 'exam');
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /"Exam type","Subject name"/);
  assert.match(lines[1], /"Finals","Giải thuật","Algorithms","D02031"/);
});

test('parseClassCell handles 3-16 char codes, rooms, groups, absent/makeup notes', async () => {
  const { scrapers } = await modPromise;
  const cell = scrapers.parseClassCell(
    'Pháp luật đại cương | General Law (LAW1002345 - Nhóm|Groups: 3 - Tổ|Sub-group: 2)\nRoom: C305\nGV báo vắng',
    2, 7, 3
  );
  assert.equal(cell.name, 'Pháp luật đại cương');
  assert.equal(cell.engName, 'General Law');
  assert.equal(cell.code, 'LAW1002345');
  assert.equal(cell.group, 'Nhóm 3 - Tổ 2');
  assert.equal(cell.room, 'C305');
  assert.equal(cell.periodStart, 7);
  assert.equal(cell.periodEnd, 9);
  assert.equal(cell.absent, true);
  assert.equal(cell.note, 'GV báo vắng');
});

test('sync validation rejects rollover dates and accepts leap days', async () => {
  const { sync } = await modPromise;
  for (const date of ['2026-02-29T06:50:00', '2026-04-31T06:50:00', '2026-11-12T24:00:00']) {
    assert.equal(sync.validDateTime(date), false);
  }
  assert.equal(sync.validDateTime('2028-02-29T06:50:00'), true);
  assert.equal(sync.validRange({ from: '2026-02-30', to: '2026-03-05' }), null);
  assert.deepEqual(sync.validRange({ from: '2026-11-09', to: '2026-11-16' }), { from: '2026-11-09', to: '2026-11-16' });
});

test('pure ISO exactDate works without timezone shift and supports legacy numeric timestamps', async () => {
  const { shared } = await modPromise;
  const isoClass = shared.sanitizeClass({ name: 'Algorithms', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' });
  assert.equal(isoClass.exactDate, '2026-11-09');
  assert.equal(shared.classDateIso(isoClass), '2026-11-09');
  const legacyMs = Date.UTC(2026, 10, 9, 5, 0, 0);
  assert.equal(shared.sanitizeClass({ name: 'Algorithms', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: legacyMs }).exactDate, '2026-11-09');
  assert.equal(shared.sanitizeClass({ name: 'Bad', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2026-02-29' }).exactDate, null);
});

test('date-less Monday belongs to the preceding Monday when today is Sunday', async () => {
  const { shared } = await modPromise;
  const RealDate = Date;
  const fixedNow = new RealDate('2026-11-15T05:00:00Z');
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixedNow.getTime()])); }
    static now() { return fixedNow.getTime(); }
  };
  try {
    assert.equal(shared.vietnamDate(), '2026-11-15');
    assert.equal(shared.classDateIso({ dayOfWeek: 1 }), '2026-11-09');
    assert.equal(shared.localDateTime(shared.classBaseDate({ dayOfWeek: 1 }), '06:50'), '2026-11-09T06:50:00');
  } finally {
    globalThis.Date = RealDate;
  }
});

test('out-of-range events are rejected before requesting OAuth or changing calendars', async () => {
  const { bg } = await modPromise;
  let oauthRequested = false;
  mockChrome.storage.local.get = async () => ({
    settings: { clientId: '12345-test.apps.googleusercontent.com', upcomingOnly: false, language: 'en' }
  });
  mockChrome.identity.launchWebAuthFlow = async () => { oauthRequested = true; return ''; };
  const result = await bg.runSyncJob('bad-range', {
    kind: 'classWeek',
    range: { from: '2026-11-09', to: '2026-11-16' },
    events: [{ key: 'test', body: { summary: 'Class', colorId: '1', start: { dateTime: '2026-11-16T06:50:00' }, end: { dateTime: '2026-11-16T09:20:00' } } }]
  });
  assert.match(result.error, /Invalid sync date range/);
  assert.equal(oauthRequested, false);
});

test('ICS uses VTIMEZONE Asia/Ho_Chi_Minh and folds multi-byte UTF-8 + 4-byte emoji within 75 bytes', async () => {
  const { exp } = await modPromise;
  const output = exp.generateICS([{
    name: 'Lập trình '.repeat(30), code: '501042', dayOfWeek: 1, periodStart: 13, periodEnd: 16, exactDate: '2026-11-09'
  }]);
  assert.match(output, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Ho_Chi_Minh/);
  assert.match(output, /DTSTART;TZID=Asia\/Ho_Chi_Minh:20261109T180500/);
  assert.match(output, /DTEND;TZID=Asia\/Ho_Chi_Minh:20261109T212500/);
  assert(output.endsWith('\r\n'));
  for (const line of output.split('\r\n')) assert(Buffer.byteLength(line, 'utf8') <= 75);

  const input = 'SUMMARY:' + 'Tiếng Việt 🚀 '.repeat(15);
  const folded = exp.icsFold(input);
  for (const line of folded.split('\r\n')) assert(Buffer.byteLength(line, 'utf8') <= 75);
  assert.equal(folded.includes('\uFFFD'), false);
  assert.equal(folded.replace(/\r\n /g, ''), input);
});

test('typed filters distinguish exact codes from name keywords and preserve legacy rules', async () => {
  const { shared } = await modPromise;
  const cls = { code: 'TTSH01', name: 'Sinh hoạt TTSH01 - Nhóm 5' };
  assert.equal(shared.matchesFilter(cls, { type: 'code', match: 'ttsh01' }), true);
  assert.equal(shared.matchesFilter(cls, { type: 'code', match: 'sinh hoạt' }), false);
  assert.equal(shared.matchesFilter(cls, { type: 'name', match: 'NHÓM 5' }), true);
  assert.equal(shared.matchesFilter(cls, { match: 'sinh hoạt' }), true);
  assert.equal(shared.matchesFilter(cls, { match: '01' }), false);
});

test('blockText extracts lines across <br> and nested elements without cloning', async () => {
  const { scrapers } = await modPromise;
  const t = v => ({ nodeType: 3, nodeValue: v, nextSibling: null });
  const el = (name, children) => {
    for (let i = 0; i < children.length - 1; i++) children[i].nextSibling = children[i + 1];
    return { nodeType: 1, nodeName: name, firstChild: children[0] || null, nextSibling: null };
  };
  const node = el('TD', [el('SPAN', [t('Lập trình')]), el('BR', []), t('Room: F307'), el('BR', []), el('B', [t('GV báo vắng')])]);
  assert.equal(scrapers.blockText(node), 'Lập trình\nRoom: F307\nGV báo vắng');
});

test('pure computeClassSyncPlan diffs creates, non-destructive PATCH, legacy migration, reschedules, and cutoff-safe deletes', async () => {
  const { sync } = await modPromise;
  const keyA = '501042|Lập trình|Nhóm 5|2026-11-09T06:50:00|2026-11-09T09:20:00';
  const keyB = '502044|Giải thuật|Nhóm 1|2026-11-11T09:30:00|2026-11-11T12:00:00';
  const keyC = '302053|Pháp luật|Nhóm 2|2026-11-12T12:45:00|2026-11-12T15:15:00';

  const prep = sync.prepareClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: [
      { key: keyA, subjectKey: '501042|Lập trình|Nhóm 5', body: { summary: 'Lập trình', location: 'F307', colorId: '11', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } } },
      { key: keyB, subjectKey: '502044|Giải thuật|Nhóm 1', body: { summary: 'Giải thuật', location: 'B204', colorId: '7', start: { dateTime: '2026-11-11T09:30:00' }, end: { dateTime: '2026-11-11T12:00:00' } } },
      { key: keyC, subjectKey: '302053|Pháp luật|Nhóm 2', body: { summary: 'Pháp luật', location: 'C305', colorId: '10', start: { dateTime: '2026-11-12T12:45:00' }, end: { dateTime: '2026-11-12T15:15:00' } } }
    ]
  });
  const legacyIds = await Promise.all(prep.items.map(it => sync.eventId(it.key, false)));
  const existingMap = new Map([
    // A: legacy SHA-1 id with old color '8' -> PATCH in place
    [legacyIds[0], { id: legacyIds[0], status: 'confirmed', summary: 'Lập trình', location: 'F307', colorId: '8', start: { dateTime: '2026-11-09T06:50:00+07:00' }, end: { dateTime: '2026-11-09T09:20:00+07:00' } }],
    // B: same-week reschedule (was Monday 06:50, moved to Wed 09:30) -> PATCH in place keeping server id!
    ['gcal_resched_1', {
      id: 'gcal_resched_1', status: 'confirmed', summary: 'Giải thuật', location: 'OLD', colorId: '7',
      start: { dateTime: '2026-11-09T06:50:00+07:00' }, end: { dateTime: '2026-11-09T09:20:00+07:00' },
      extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuSubject: '502044|Giải thuật|Nhóm 1', tdtuKey: 'old-key' } }
    }],
    // Stale event to delete
    ['tdtu' + 'a'.repeat(40), { id: 'tdtu' + 'a'.repeat(40), status: 'confirmed', summary: 'Dropped', start: { dateTime: '2026-11-10T06:50:00+07:00' } }]
  ]);

  const plan = sync.computeClassSyncPlan({ items: prep.items, legacyIds, existingMap, allowDelete: true, cutoff: '' });
  assert.deepEqual(plan.counts, { created: 1, updated: 2, unchanged: 0, deleted: 1 });
  assert.equal(plan.patch.some(p => p.id === legacyIds[0] && p.body.colorId === '11'), true);
  assert.equal(plan.patch.some(p => p.id === 'gcal_resched_1' && p.body.location === 'B204'), true);
  assert.deepEqual(plan.remove, ['tdtu' + 'a'.repeat(40)]);
});

test('unified Job Protocol supports sync:preview (zero writes), sync:start (pool<=5, 429 retry, session token, 401), and sync:cancel', async () => {
  const { bg } = await modPromise;
  const storageData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', upcomingOnly: false, language: 'en' }
  };
  const sessionData = {};
  let authCalls = 0, currentToken = 'tok_1';
  let inFlight = 0, maxInFlight = 0, retried429 = false, invalidatedOnce = false;
  const writes = [];

  mockChrome.storage.local = {
    get: async key => ({ [key]: storageData[key] }),
    set: async obj => Object.assign(storageData, obj)
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };
  mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
    authCalls++;
    currentToken = 'tok_' + authCalls;
    const state = new URL(url).searchParams.get('state');
    return `https://demo.chromiumapp.org/#access_token=${currentToken}&token_type=Bearer&expires_in=3600&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events&state=${state}`;
  };
  await bg.clearCachedToken();

  const events = Array.from({ length: 10 }, (_, i) => ({
    key: `50104${i}|Mon ${i}|Nhóm 1|2026-11-09T06:50:00|2026-11-09T09:20:00`,
    subjectKey: `50104${i}|Môn ${i}|Nhóm 1`,
    body: {
      summary: `Môn ${i}`, location: `F30${i % 5}`, colorId: '1',
      start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' }
    }
  }));
  const staleId = 'tdtu' + 'a'.repeat(40);
  const realFetch = globalThis.fetch;
  let slowMode = false;

  globalThis.fetch = async (url, opts) => {
    inFlight++;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, slowMode ? 120 : 12);
      opts.signal?.addEventListener('abort', () => { clearTimeout(t); const e = new Error('Aborted'); e.name = 'AbortError'; reject(e); }, { once: true });
    });
    inFlight--;

    if (invalidatedOnce && opts.headers.Authorization === 'Bearer tok_1') {
      return { ok: false, status: 401, headers: new Map(), json: async () => ({ error: { message: 'Expired' } }) };
    }
    if (opts.method === 'GET') {
      return {
        ok: true, status: 200, headers: new Map(),
        json: async () => ({ items: [{ id: staleId, status: 'confirmed', summary: 'Old' }] })
      };
    }
    writes.push(opts.method);
    if (opts.method === 'POST' && !retried429) {
      retried429 = true;
      return { ok: false, status: 429, headers: new Map([['Retry-After', '0']]), json: async () => ({ error: { message: 'Rate limit' } }) };
    }
    return { ok: true, status: opts.method === 'DELETE' ? 204 : 200, headers: new Map(), json: async () => ({ id: 'gcal_1' }) };
  };

  try {
    // 1) sync:preview performs ZERO write operations
    const preview = await new Promise(resolve => {
      messageListener(
        { type: 'sync:preview', kind: 'classes', weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, events }] },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    assert.deepEqual(preview.counts, { created: 10, updated: 0, unchanged: 0, deleted: 1 });
    assert.equal(writes.length, 0);
    assert.equal(authCalls, 1);

    // 2) sync:start reuses cached session token, respects concurrency <= 5, retries 429, sets lease
    const res = await new Promise(resolve => {
      messageListener(
        { type: 'sync:start', awaitResult: true, kind: 'classes', weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, events }] },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    assert.equal(authCalls, 1);
    assert(maxInFlight > 1 && maxInFlight <= 5);
    assert.equal(retried429, true);
    assert.equal(res.created, 10);
    assert.equal(res.deleted, 1);
    assert.equal(storageData.syncJob.state, 'done');
    assert.equal(storageData.syncJob.leaseUntil, 0);
    assert.equal(JSON.stringify(storageData).includes('tok_1'), false);

    // 3) 401 recovery clears session token and re-authenticates once
    invalidatedOnce = true;
    await bg.previewSync({ kind: 'classWeek', range: { from: '2026-11-09', to: '2026-11-16' }, events: [events[0]] });
    assert.equal(authCalls, 2);
    assert.equal(sessionData.cachedAuth.token, 'tok_2');

    // 4) sync:cancel aborts an in-flight job cleanly
    slowMode = true;
    const jobPromise = new Promise(resolve => {
      messageListener(
        { type: 'sync:start', awaitResult: true, jobId: 'cancel-me', kind: 'classes', weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, events }] },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    await new Promise(r => setTimeout(r, 30));
    const cancelAck = await new Promise(resolve => {
      messageListener(
        { type: 'sync:cancel', jobId: 'cancel-me' },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    assert.equal(cancelAck.cancelled, true);
    const cancelledRes = await jobPromise;
    assert.equal(cancelledRes.cancelled, true);
    assert.equal(storageData.syncJob.state, 'cancelled');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('upcoming sync protects past Calendar events using Vietnam midnight cutoff', async () => {
  const { shared, sync } = await modPromise;
  const RealDate = Date;
  const now = new RealDate('2026-12-02T17:00:00Z');
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  };
  try {
    shared.applyRawSettings({ upcomingOnly: true });
    assert.equal(shared.vietnamDate(), '2026-12-03');
    const requests = [];
    const old = 'tdtu' + 'a'.repeat(40);
    const upcoming = 'tdtu' + 'b'.repeat(40);
    const apiCall = async (method, path) => {
      requests.push([method, path]);
      if (method === 'GET') {
        return {
          items: [
            { id: old, status: 'confirmed', start: { dateTime: '2026-12-02T23:30:00+07:00' } },
            { id: upcoming, status: 'confirmed', start: { dateTime: '2026-12-03T06:50:00+07:00' } }
          ]
        };
      }
      return null;
    };
    await sync.executeClassSync({ rawEvents: [], rawRange: { from: '2026-11-23', to: '2026-11-30' }, cutoff: '2026-12-03', apiCall });
    assert.equal(requests.length, 0);
    await sync.executeClassSync({ rawEvents: [], rawRange: { from: '2026-11-30', to: '2026-12-07' }, cutoff: '2026-12-03', apiCall });
    assert.deepEqual(requests.map(([m]) => m), ['GET', 'DELETE']);
    assert(requests[0][1].includes('timeMin=2026-12-03T00%3A00%3A00%2B07%3A00'));
    assert.equal(requests[1][1], '/' + upcoming);
  } finally {
    globalThis.Date = RealDate;
  }
});

test('mid-batch 401 retry resumes from failing chunk without double-counting totals or indices', async () => {
  const { bg } = await modPromise;
  const storageData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', upcomingOnly: false, language: 'en' }
  };
  const sessionData = {
    cachedAuth: {
      token: 'stale_tok',
      expiresAt: Date.now() + 600_000,
      clientId: '12345-test.apps.googleusercontent.com',
      scopes: ['https://www.googleapis.com/auth/calendar.events']
    }
  };
  mockChrome.storage.local = {
    get: async key => ({ [key]: storageData[key] }),
    set: async obj => Object.assign(storageData, obj)
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };
  let authCalls = 0;
  mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
    authCalls++;
    const state = new URL(url).searchParams.get('state');
    return `https://demo.chromiumapp.org/#access_token=fresh_tok&token_type=Bearer&expires_in=3600&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events&state=${state}`;
  };

  let getCount = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (opts.method === 'GET') {
      getCount++;
      // Chunk 1 succeeds with stale_tok; Chunk 2 fails with 401 -> retry should ONLY run Chunk 2!
      if (getCount === 2 && opts.headers.Authorization === 'Bearer stale_tok') {
        return { ok: false, status: 401, headers: new Map(), json: async () => ({ error: { message: 'Expired' } }) };
      }
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) };
    }
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ id: 'gcal_x' }) };
  };

  const makeEv = date => ({
    key: `501042|PPLT|Nhóm 1|${date}T06:50:00|${date}T09:20:00`,
    subjectKey: '501042|PPLT|Nhóm 1',
    body: { summary: 'PPLT', location: 'F307', colorId: '11', start: { dateTime: `${date}T06:50:00` }, end: { dateTime: `${date}T09:20:00` } }
  });

  try {
    // Non-contiguous weeks -> 2 separate chunks (W1 and W3)
    const res = await bg.runSyncJob('retry-mid-batch', {
      kind: 'classes',
      weeks: [
        { index: 0, range: { from: '2026-11-09', to: '2026-11-16' }, events: [makeEv('2026-11-09')] },
        { index: 2, range: { from: '2026-11-23', to: '2026-11-30' }, events: [makeEv('2026-11-23')] }
      ]
    });
    assert.equal(authCalls, 1);
    assert.equal(getCount, 3); // chunk0 GET + chunk1 401 GET + chunk1 retry GET (chunk0 NOT re-run!)
    assert.deepEqual(res.completedIndices, [0, 2]);
    assert.equal(res.created, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('UTC Sunday-night timestamp (Monday morning Vietnam) matches same-week reschedule + malformed weeks fail before OAuth', async () => {
  const { sync, bg, exp, shared } = await modPromise;
  // 2026-11-08T23:50:00Z is Monday 2026-11-09 06:50 +07:00 (same Vietnam week as Wed 2026-11-11!)
  const incoming = [{
    key: '501042|PPLT|Nhóm 5|2026-11-11T09:30:00|2026-11-11T12:00:00',
    subjectKey: '501042|PPLT|Nhóm 5',
    body: { summary: 'PPLT', location: 'B204', colorId: '11', start: { dateTime: '2026-11-11T09:30:00' }, end: { dateTime: '2026-11-11T12:00:00' } }
  }];
  const existing = [{
    id: 'gcal_utc_mon',
    status: 'confirmed',
    summary: 'PPLT',
    start: { dateTime: '2026-11-08T23:50:00Z' },
    end: { dateTime: '2026-11-09T02:20:00Z' },
    extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuSubject: '501042|PPLT|Nhóm 5' } }
  }];
  const matches = sync.matchRescheduledEvents(incoming, existing);
  assert.equal(matches.get(incoming[0])?.id, 'gcal_utc_mon');

  // Malformed week payload rejected with localized range error before OAuth
  const bad = await bg.runSyncJob('bad-week', { kind: 'classes', weeks: [{ range: null, events: [] }] });
  assert.match(bad.error, /Invalid sync date range/);

  // weekRange([]) returns null safely; findOverlaps buckets per day accurately
  assert.equal(exp.weekRange([]), null);
  const overlaps = shared.findOverlaps([
    { exactDate: '2026-11-09', dayOfWeek: 1, periodStart: 1, periodEnd: 3 },
    { exactDate: '2026-11-09', dayOfWeek: 1, periodStart: 3, periodEnd: 5 },
    { exactDate: '2026-11-10', dayOfWeek: 2, periodStart: 1, periodEnd: 3 }
  ]);
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].from, 3);
  assert.equal(overlaps[0].to, 3);
});

test('v4: per-subject reminder overrides global class/exam reminders and preserves reminder on color edit', async () => {
  const { settings, exp } = await modPromise;
  const s = settings.sanitizeSettings({
    classReminder: '15',
    examReminder: '60',
    examCalendarId: 'exams@group.calendar.google.com',
    subjects: {
      '501042': { color: 'tomato', name: 'PPLT', reminder: '30' },
      '502044': { color: 'peacock', name: 'Algorithms', reminder: 'none' }
    }
  });
  assert.equal(settings.resolveCalendarId('class', s), 'primary');
  assert.equal(settings.resolveCalendarId('exam', s), 'exams@group.calendar.google.com');
  assert.equal(settings.resolveCalendarId('exam', { calendarId: 'main-cal', examCalendarId: '' }), 'main-cal');

  const classes = [
    { name: 'PPLT', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'Algorithms', code: '502044', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09' },
    { name: 'Unconfigured', code: '999999', dayOfWeek: 2, periodStart: 1, periodEnd: 3, exactDate: '2026-11-10' }
  ];
  const gEvs = exp.buildGoogleEvents(classes, s);
  assert.deepEqual(gEvs[0].body.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] });
  assert.deepEqual(gEvs[1].body.reminders, { useDefault: false, overrides: [] });
  assert.deepEqual(gEvs[2].body.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] });

  const ics = exp.generateICS(classes, s);
  assert.match(ics, /TRIGGER:-PT30M/);
  assert.match(ics, /TRIGGER:-PT15M/);

  // Updating color via inline popover preserves the per-subject reminder
  settings.setSubjectEntry(s, '501042', 'banana', 'PPLT');
  assert.equal(s.subjects['501042'].color, 'banana');
  assert.equal(s.subjects['501042'].reminder, '30');
});

test('v4: 20-week mergeContiguousWeeks chunks cleanly within 62-day API range limit', async () => {
  const { sync, shared } = await modPromise;
  const weeks = Array.from({ length: 20 }, (_, i) => {
    const from = shared.offsetCalendarDate('2026-09-07', i * 7);
    const to = shared.offsetCalendarDate(from, 7);
    return { index: i, range: { from, to }, events: [{ key: 'k' + i, body: {} }] };
  });
  const chunks = sync.mergeContiguousWeeks(weeks);
  assert.equal(chunks.length, 3); // 8w (56d) + 8w (56d) + 4w (28d)
  for (const ch of chunks) {
    const span = (Date.parse(ch.range.to + 'T00:00:00Z') - Date.parse(ch.range.from + 'T00:00:00Z')) / 864e5;
    assert(span <= 62);
  }
  assert.equal(chunks.flatMap(c => c.weekIndices).length, 20);
});

test('v4: describeEventDiff & computeClassSyncPlan breakdown + itemDiffs classify field-level changes', async () => {
  const { sync } = await modPromise;
  const keyA = '501042|PPLT|Nhóm 1|2026-11-09T06:50:00|2026-11-09T09:20:00';
  const keyB = '502044|Algo|Nhóm 2|2026-11-10T09:30:00|2026-11-10T12:00:00';
  const prep = sync.prepareClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: [
      { key: keyA, subjectKey: '501042|PPLT|Nhóm 1', body: { summary: 'PPLT', location: 'F307', description: 'Note 2', colorId: '11', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } } },
      { key: keyB, subjectKey: '502044|Algo|Nhóm 2', body: { summary: 'Algo', location: 'B201', colorId: '7', start: { dateTime: '2026-11-10T09:30:00' }, end: { dateTime: '2026-11-10T12:00:00' } } }
    ]
  });
  const legacyIds = await Promise.all(prep.items.map(it => sync.eventId(it.key, false)));
  const existingMap = new Map([
    ['gcal_a', {
      id: 'gcal_a', status: 'confirmed', summary: 'PPLT', location: 'F301', description: 'Note 1', colorId: '11',
      start: { dateTime: '2026-11-09T06:50:00+07:00' }, end: { dateTime: '2026-11-09T09:20:00+07:00' },
      extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: keyA } }
    }]
  ]);
  const plan = sync.computeClassSyncPlan({ items: prep.items, legacyIds, existingMap, allowDelete: true, cutoff: '' });
  assert.equal(plan.breakdown.room, 1);
  assert.equal(plan.breakdown.note, 1);
  assert.equal(plan.itemDiffs[keyA].status, 'updated');
  assert.deepEqual(plan.itemDiffs[keyA].changes, ['room', 'note']);
  assert.equal(plan.itemDiffs[keyA].prevLocation, 'F301');
  assert.equal(plan.itemDiffs[keyB].status, 'new');
});

test('v4: scanSyncedEvents & executePurgeSyncedEvents touch only TDTU-owned events across separate class/exam calendars', async () => {
  const { bg } = await modPromise;
  const storageData = {
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'class-cal@group.calendar.google.com',
      examCalendarId: 'exam-cal@group.calendar.google.com',
      language: 'en'
    }
  };
  const sessionData = {
    cachedAuth: {
      token: 'purge_tok',
      expiresAt: Date.now() + 600_000,
      clientId: '12345-test.apps.googleusercontent.com',
      scopes: ['https://www.googleapis.com/auth/calendar.events']
    }
  };
  mockChrome.storage.local = {
    get: async key => ({ [key]: storageData[key] }),
    set: async obj => Object.assign(storageData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete storageData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };

  const deletedCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (opts.method === 'GET') {
      if (url.includes(encodeURIComponent('class-cal@group.calendar.google.com'))) {
        return {
          ok: true, status: 200, headers: new Map(),
          json: async () => ({
            items: [
              { id: 'personal_event_1', status: 'confirmed', summary: 'Dentist', start: { dateTime: '2026-12-10T09:00:00+07:00' } },
              { id: 'tdtu' + '1'.repeat(40), status: 'confirmed', summary: 'PPLT', start: { dateTime: '2026-12-10T06:50:00+07:00' } }
            ]
          })
        };
      }
      return {
        ok: true, status: 200, headers: new Map(),
        json: async () => ({
          items: [
            { id: 'personal_exam_note', status: 'confirmed', summary: 'Study with friends', start: { dateTime: '2026-12-20T08:00:00+07:00' } },
            { id: 'gcal_exam_1', status: 'confirmed', summary: 'Thi: Algo', start: { dateTime: '2026-12-20T08:00:00+07:00' }, extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'exam' } } }
          ]
        })
      };
    }
    if (opts.method === 'DELETE') {
      deletedCalls.push(url);
      return { ok: true, status: 204, headers: new Map(), json: async () => null };
    }
    throw new Error('Unexpected ' + opts.method);
  };

  try {
    // Reject non-options sender for purge
    const denied = messageListener({ type: 'sync:purge', scope: 'all', kind: 'all' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {});
    assert.equal(denied, false);

    const preview = await bg.scanSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal(preview.total, 2);
    assert.equal(preview.classes, 1);
    assert.equal(preview.exams, 1);

    const purged = await bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal(purged.deleted, 2);
    assert.equal(deletedCalls.some(u => u.includes('personal_event_1')), false);
    assert.equal(deletedCalls.some(u => u.includes('personal_exam_note')), false);
    assert.equal(deletedCalls.some(u => u.includes('tdtu' + '1'.repeat(40))), true);
    assert.equal(deletedCalls.some(u => u.includes('gcal_exam_1')), true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('v4: analytics Up Next, weekly workload summary, and exam-vs-class overlap detection', async () => {
  const { analytics } = await modPromise;
  const cache = {
    classes: [
      { name: 'Morning Class', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
      { name: 'Afternoon Class', code: '502044', room: 'B204', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09' },
      { name: 'Tue Class', code: '302053', room: 'C305', dayOfWeek: 2, periodStart: 1, periodEnd: 2, exactDate: '2026-11-10' }
    ],
    exams: [
      { name: 'Algorithms Midterm', code: '502044', room: 'A707', start: '2026-11-09T08:00:00', end: '2026-11-09T09:30:00' }
    ]
  };

  // Happening now at 07:30 +07:00 -> Morning Class (06:50-09:20)
  const nowSession = analytics.findNextUpcomingSession(cache, {}, new Date('2026-11-09T07:30:00+07:00'));
  assert.equal(nowSession.state, 'now');
  assert.equal(nowSession.name, 'Morning Class');
  assert.equal(nowSession.minutesLeft, 110);

  // Upcoming at 06:20 +07:00 -> Morning Class in 30m
  const upSession = analytics.findNextUpcomingSession(cache, {}, new Date('2026-11-09T06:20:00+07:00'));
  assert.equal(upSession.state, 'upcoming');
  assert.equal(upSession.minutesUntil, 30);
  assert.equal(upSession.isToday, true);

  // Weekly load summary: 3 sessions, 8 periods, 2 active days, Mon busiest (6p), 1 long break (09:20 -> 12:45 = 205m)
  const summary = analytics.computeWeekSummary(cache.classes);
  assert.equal(summary.sessionCount, 3);
  assert.equal(summary.totalPeriods, 8);
  assert.equal(summary.activeDays, 2);
  assert.equal(summary.busiestDay.dayOfWeek, 1);
  assert.equal(summary.busiestDay.periods, 6);
  assert.equal(summary.breakCount, 1);

  // Exam 08:00-09:30 overlaps Morning Class 06:50-09:20 on 2026-11-09 from 08:00 to 09:20
  const clashes = analytics.findExamClassOverlaps(cache.exams, cache.classes);
  assert.equal(clashes.length, 1);
  assert.equal(clashes[0].fromHM, '08:00');
  assert.equal(clashes[0].toHM, '09:20');

  // Active overlapping exam takes precedence over an active regular class at 08:15 +07:00
  const overlapNow = analytics.findNextUpcomingSession(cache, {}, new Date('2026-11-09T08:15:00+07:00'));
  assert.equal(overlapNow.kind, 'exam');
  assert.equal(overlapNow.name, 'Algorithms Midterm');
  assert.equal(overlapNow.state, 'now');

  // Cancelled (GV báo vắng) or blacklisted classes do not trigger false exam-vs-class clashes
  const absentCache = [
    { ...cache.classes[0], absent: true }
  ];
  assert.equal(
    analytics.findExamClassOverlaps(cache.exams, absentCache, { ignoreAbsent: true, blacklist: [] }, '').length,
    0
  );
});

test('v4 review fixes: saveCachedSchedule replaces stale classes/exams in range and purge invalidates session snapshot', async () => {
  const { analytics, bg } = await modPromise;
  const localData = {};
  const sessionData = { lastCollection: { ts: Date.now(), weeks: [] } };
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };

  const now = new Date('2026-11-09T06:00:00+07:00');
  await analytics.saveCachedSchedule({
    classes: [
      { name: 'Dropped Class', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
      { name: 'Next Week Class', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }
    ],
    exams: [
      { key: '136|midterm|501042||1', name: 'Old Midterm', code: '501042', start: '2026-11-12T08:00:00', end: '2026-11-12T09:00:00', examKind: 'midterm' },
      { key: '136|final|502044||1', name: 'Keep Final', code: '502044', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' }
    ],
    now
  });

  // Re-collecting Week 1 (2026-11-09..16) with empty classes drops 'Dropped Class' while preserving Week 2!
  // Re-collecting midterm exams drops 'Old Midterm' while preserving 'Keep Final'!
  await analytics.saveCachedSchedule({
    classes: [],
    replaceRanges: [{ from: '2026-11-09', to: '2026-11-16' }],
    exams: [],
    replaceExamKinds: ['midterm'],
    now
  });
  const after = await analytics.loadCachedSchedule();
  assert.deepEqual(after.classes.map(c => c.name), ['Next Week Class']);
  assert.deepEqual(after.exams.map(e => e.name), ['Keep Final']);

  // Purge clears storage.session.lastCollection and sets purgeEpoch in storage.local
  localData.settings = { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', language: 'en' };
  sessionData.cachedAuth = {
    token: 'p_tok',
    expiresAt: Date.now() + 600_000,
    clientId: '12345-test.apps.googleusercontent.com',
    scopes: ['https://www.googleapis.com/auth/calendar.events']
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    if (opts.method === 'GET') {
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) };
    }
    return { ok: true, status: 204, headers: new Map(), json: async () => null };
  };
  try {
    await bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal('lastCollection' in sessionData, false);
    assert.equal(typeof localData.purgeEpoch, 'number');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ─── v5 Feature Pack Unit Tests ──────────────────────────────────────────────

test('v5: Schema sanitizes subject notes, skippedSessions (+30d auto-prune & cap), freshnessDays, showRoomHelper', async () => {
  const { settings, config } = await modPromise;
  assert.equal(config.SETTINGS_SCHEMA_VERSION, 6);

  const refNow = new Date('2026-12-01T08:00:00+07:00');
  const raw = {
    schemaVersion: 4,
    subjects: {
      '501042': { color: 'tomato', name: 'PPLT', reminder: '15', note: '  Bring laptop · ' + 'x'.repeat(200) }
    },
    skippedSessions: [
      '2026-10-15|501042|1|3', // >30 days before 2026-12-01 -> pruned
      '2026-11-25|501042|1|3', // within 30d -> kept
      '2026-11-25|501042|1|3', // duplicate -> deduped
      '2026-12-05|ttsh01|7|9', // lowercase code -> normalized upper
      '2026-02-29|501042|1|3', // invalid leap date -> dropped
      '2026-12-05|501042|5|3', // periodEnd < periodStart -> dropped
      'malformed-key'
    ],
    freshnessDays: 3,
    showRoomHelper: false
  };
  const clean = settings.sanitizeSettings(raw, refNow);
  assert.equal(clean.schemaVersion, config.SETTINGS_SCHEMA_VERSION);
  assert.equal(clean.subjects['501042'].note.length, 160);
  assert.match(clean.subjects['501042'].note, /^Bring laptop/);
  assert.deepEqual(clean.skippedSessions, [
    '2026-11-25|501042|1|3',
    '2026-12-05|TTSH01|7|9'
  ]);
  assert.equal(clean.freshnessDays, 3);
  assert.equal(clean.showRoomHelper, false);

  // Invalid freshnessDays falls back to default (7); 0 disables freshness alerts
  assert.equal(settings.sanitizeSettings({ freshnessDays: 99 }, refNow).freshnessDays, 7);
  assert.equal(settings.sanitizeSettings({ freshnessDays: 0 }, refNow).freshnessDays, 0);

  // Cap at MAX_SKIPPED_SESSIONS (200)
  const many = Array.from({ length: 220 }, (_, i) => `2026-12-${String((i % 20) + 1).padStart(2, '0')}|C${i}|1|2`);
  assert.equal(settings.sanitizeSettings({ skippedSessions: many }, refNow).skippedSessions.length, config.MAX_SKIPPED_SESSIONS);

  // Export/import round-trips v5 fields while keeping clientId stripped
  const exported = settings.buildExportableSettings({
    clientId: 'secret.apps.googleusercontent.com',
    freshnessDays: 3,
    showRoomHelper: false,
    skippedSessions: ['2099-12-05|501042|1|3'],
    subjects: { '501042': { color: 'peacock', name: 'PPLT', reminder: '30', note: 'Dr. Minh · Room F307' } }
  });
  assert.equal(exported.version, config.SETTINGS_SCHEMA_VERSION);
  const imported = settings.parseImportedSettings(JSON.stringify(exported), 'keep.apps.googleusercontent.com');
  assert.equal(imported.freshnessDays, 3);
  assert.equal(imported.showRoomHelper, false);
  assert.deepEqual(imported.skippedSessions, ['2099-12-05|501042|1|3']);
  assert.equal(imported.subjects['501042'].note, 'Dr. Minh · Room F307');
  assert.equal(imported.clientId, 'keep.apps.googleusercontent.com');
});

test('v5: sessionSkipKey + toggleSkippedSession + isExcluded skip only the exact session', async () => {
  const { settings, shared, exp } = await modPromise;
  const s = settings.sanitizeSettings({ upcomingOnly: false });
  const mon = { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' };
  const wed = { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 3, periodStart: 1, periodEnd: 3, exactDate: '2026-11-11' };
  const undated = { name: 'Algorithms', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3 };

  assert.equal(settings.sessionSkipKey(mon), '2026-11-09|502044|1|3');
  assert.equal(settings.sessionSkipKey(undated), '');

  // Toggle skip ON for Monday only
  assert.equal(settings.toggleSkippedSession(s, mon), true);
  assert.equal(settings.isSessionSkipped(mon, s), true);
  assert.equal(settings.isSessionSkipped(wed, s), false);
  assert.equal(shared.isExcluded(mon, '', s), true);
  assert.equal(shared.isExcluded(wed, '', s), false);

  // Eligible export excludes only Monday's session
  const eligible = [mon, wed].filter(c => !shared.isExcluded(c, '', s));
  assert.equal(eligible.length, 1);
  assert.equal(eligible[0].exactDate, '2026-11-11');
  assert.equal(exp.buildGoogleEvents(eligible, s).length, 1);

  // Toggle skip OFF restores Monday
  assert.equal(settings.toggleSkippedSession(s, mon), false);
  assert.equal(shared.isExcluded(mon, '', s), false);
});

test('v5: parseRoomInfo + buildDescription append personal subject note and room helper', async () => {
  const { analytics, shared, settings, exp } = await modPromise;
  assert.deepEqual(analytics.parseRoomInfo('F307'), { building: 'F', floor: '3', online: false, label: 'Bldg F · Fl 3' });
  assert.deepEqual(analytics.parseRoomInfo('A0702'), { building: 'A', floor: '7', online: false, label: 'Bldg A · Fl 7' });
  assert.deepEqual(analytics.parseRoomInfo('E0201'), { building: 'E', floor: '2', online: false, label: 'Bldg E · Fl 2' });
  assert.deepEqual(analytics.parseRoomInfo('Zoom Online'), { building: '', floor: '', online: true, label: 'Online' });
  assert.equal(analytics.parseRoomInfo('Stadium Field'), null);
  assert.equal(analytics.parseRoomInfo(''), null);

  const sWithHelper = settings.sanitizeSettings({
    showRoomHelper: true,
    subjects: { '501042': { color: 'tomato', name: 'PPLT', note: 'Lecturer: Dr. Lan' } }
  });
  const cls = {
    name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042',
    group: 'Nhóm 5', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09'
  };
  const descOn = shared.buildDescription(cls, sWithHelper);
  assert(descOn.includes('Lecturer: Dr. Lan'));
  assert(descOn.includes('Bldg F · Fl 3'));

  const sNoHelper = settings.sanitizeSettings({
    showRoomHelper: false,
    subjects: { '501042': { color: 'tomato', name: 'PPLT', note: 'Lecturer: Dr. Lan' } }
  });
  const descOff = shared.buildDescription(cls, sNoHelper);
  assert(descOff.includes('Lecturer: Dr. Lan'));
  assert.equal(descOff.includes('Bldg F · Fl 3'), false);

  // Propagates into Google Calendar payloads and ICS DESCRIPTION
  const gEv = exp.buildGoogleEvents([cls], sWithHelper)[0];
  assert(gEv.body.description.includes('Lecturer: Dr. Lan'));
  assert(gEv.body.description.includes('Bldg F · Fl 3'));
  const ics = exp.generateICS([cls], sWithHelper);
  const unfoldedIcs = ics.replace(/\r\n /g, '');
  assert(unfoldedIcs.includes('Lecturer: Dr. Lan'));
  assert(unfoldedIcs.includes('Bldg F · Fl 3'));
});

test('v5: computeFreeSlots finds free days & >=90m windows; computeExamCountdown calculates Today/Tomorrow/D-N', async () => {
  const { analytics, settings } = await modPromise;
  // Week 2026-11-09 (Mon) .. 2026-11-16 (next Mon, half-open)
  // Mon: P1-P3 (06:50-09:20) and P10-P12 (15:25-17:55) -> gap 09:20-15:25 (365m >= 90m)
  // Tue: P1-P3 (06:50-09:20) and P4-P5 (09:30-11:10) -> gap 10m (<90m ignored), afternoon 11:10-17:55 (405m >= 90m)
  // Wed..Sat: completely free (4 free days); Sun ignored
  const classes = [
    { name: 'A', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'B', code: '502044', dayOfWeek: 1, periodStart: 10, periodEnd: 12, exactDate: '2026-11-09' },
    { name: 'C', code: '302053', dayOfWeek: 2, periodStart: 1, periodEnd: 3, exactDate: '2026-11-10' },
    { name: 'D', code: '302054', dayOfWeek: 2, periodStart: 4, periodEnd: 5, exactDate: '2026-11-10' }
  ];
  const free = analytics.computeFreeSlots(classes, { from: '2026-11-09', to: '2026-11-16' });
  assert.equal(free.freeDays, 4);
  assert.equal(free.slots.length, 2);
  assert.deepEqual(free.slots[0], { dateIso: '2026-11-09', dayOfWeek: 1, fromHM: '09:20', toHM: '15:25', minutes: 365 });
  assert.deepEqual(free.slots[1], { dateIso: '2026-11-10', dayOfWeek: 2, fromHM: '11:10', toHM: '17:55', minutes: 405 });
  assert.equal(free.longestSlot.minutes, 405);

  // computeExamCountdown at 2026-11-10 07:00 +07:00
  const now = new Date('2026-11-10T07:00:00+07:00');
  const s = settings.sanitizeSettings({ blacklist: [{ type: 'code', match: 'SKIP01' }] });
  const exams = [
    { key: 'past', name: 'Past Exam', code: '000001', start: '2026-11-09T08:00:00', end: '2026-11-09T09:30:00' },
    { key: 'hidden', name: 'Blacklisted', code: 'SKIP01', start: '2026-11-10T08:00:00', end: '2026-11-10T09:00:00' },
    { key: 'today', name: 'Today Exam', code: '501042', start: '2026-11-10T09:00:00', end: '2026-11-10T10:30:00' },
    { key: 'tomorrow', name: 'Tomorrow Exam', code: '502044', start: '2026-11-11T08:00:00', end: '2026-11-11T09:30:00' },
    { key: 'later', name: 'Final Exam', code: '302053', start: '2026-11-17T13:30:00', end: '2026-11-17T15:00:00' }
  ];
  const cd = analytics.computeExamCountdown(exams, s, now);
  assert.equal(cd.nextExam.key, 'today');
  assert.equal(cd.nextExam.daysUntil, 0);
  assert.equal(cd.byKey.get('today'), 0);
  assert.equal(cd.byKey.get('tomorrow'), 1);
  assert.equal(cd.byKey.get('later'), 7);
  assert.equal(cd.byKey.has('past'), false);
  assert.equal(cd.byKey.has('hidden'), false);
});

test('v5: diffCachedSchedules detects room change, newly absent (GV báo vắng), and newly makeup (GV dạy bù)', async () => {
  const { analytics } = await modPromise;
  const prev = [
    { name: 'PPLT', code: '501042', room: 'F301', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09', absent: false, note: '' },
    { name: 'Algo', code: '502044', room: 'B204', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09', absent: false, note: '' },
    { name: 'Old Only Week', code: '999001', room: 'C101', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-02', absent: false, note: '' }
  ];
  const next = [
    { name: 'PPLT', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09', absent: false, note: '' },
    { name: 'Algo', code: '502044', room: 'B204', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09', absent: true, note: 'GV báo vắng' },
    { name: 'DB Lab', code: '302053', room: 'A707', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09', absent: false, note: 'GV dạy bù' }
  ];
  const diff = analytics.diffCachedSchedules(prev, next);
  assert.equal(diff.roomChanges.length, 1);
  assert.equal(diff.roomChanges[0].fromRoom, 'F301');
  assert.equal(diff.roomChanges[0].toRoom, 'F307');
  assert.equal(diff.newlyAbsent.length, 1);
  assert.equal(diff.newlyAbsent[0].code, '502044');
  assert.equal(diff.newlyMakeup.length, 1);
  assert.equal(diff.newlyMakeup[0].code, '302053');
  assert.equal(diff.totalChanges, 3);
});

test('v5: computeGridBlocks splits overlapping blocks side-by-side & autoAssignSubjectColors presets preserve notes/reminders', async () => {
  const { png, settings, config } = await modPromise;
  const grid = png.computeGridBlocks([
    { name: 'A', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'B', code: '502044', dayOfWeek: 1, periodStart: 2, periodEnd: 4, exactDate: '2026-11-09' },
    { name: 'C', code: '302053', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09' }, // reuses subCol 0!
    { name: 'Evening', code: '404001', dayOfWeek: 3, periodStart: 13, periodEnd: 15, exactDate: '2026-11-11' },
    { name: 'OutOfRange', code: '999999', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2026-11-16' }
  ], { from: '2026-11-09', to: '2026-11-16' });

  assert.equal(grid.days.length, 7);
  assert.equal(grid.days[0], '2026-11-09');
  assert.equal(grid.maxPeriod, 15);
  assert.equal(grid.blocks.length, 4); // OutOfRange excluded
  const byCode = Object.fromEntries(grid.blocks.map(b => [b.cls.code, b]));
  assert.equal(byCode['501042'].subCols, 2);
  assert.equal(byCode['502044'].subCols, 2);
  assert.notEqual(byCode['501042'].subCol, byCode['502044'].subCol);
  assert.equal(byCode['302053'].subCol, byCode['501042'].subCol); // optimal column reuse
  assert.equal(byCode['404001'].dayIndex, 2);
  assert.equal(byCode['404001'].subCols, 1);

  // autoAssignSubjectColors: distinct / vibrant / calm presets preserve reminder & note
  const s = settings.sanitizeSettings({
    subjects: {
      '501042': { color: 'tomato', name: 'PPLT', reminder: '30', note: 'Keep this note' }
    }
  });
  const added = settings.autoAssignSubjectColors(s, [
    { code: '501042', name: 'PPLT' },
    { code: '502044', name: 'Algo' },
    { code: '302053', name: 'DB' }
  ], 'distinct');
  assert.equal(added, 2);
  assert.equal(s.subjects['501042'].color, 'tomato'); // untouched
  assert.equal(s.subjects['502044'].color, config.PALETTE_PRESETS.distinct[1]); // peacock (tomato used)
  assert.equal(s.subjects['302053'].color, config.PALETTE_PRESETS.distinct[2]); // basil

  // recolorAll with calm & vibrant presets preserves note & reminder on 501042
  // Note: JS Object.keys orders integer-like keys ascending: 302053 -> [0], 501042 -> [1], 502044 -> [2]
  const recoloredCalm = settings.autoAssignSubjectColors(s, null, 'calm', { recolorAll: true });
  assert.equal(recoloredCalm, 3);
  assert.equal(s.subjects['302053'].color, config.PALETTE_PRESETS.calm[0]);
  assert.equal(s.subjects['501042'].color, config.PALETTE_PRESETS.calm[1]);
  assert.equal(s.subjects['502044'].color, config.PALETTE_PRESETS.calm[2]);
  assert.equal(s.subjects['501042'].reminder, '30');
  assert.equal(s.subjects['501042'].note, 'Keep this note');

  const recoloredVibrant = settings.autoAssignSubjectColors(s, null, 'vibrant', { recolorAll: true });
  assert.equal(recoloredVibrant, 3);
  assert.equal(s.subjects['302053'].color, config.PALETTE_PRESETS.vibrant[0]);
  assert.equal(s.subjects['501042'].color, config.PALETTE_PRESETS.vibrant[1]);
  assert.equal(s.subjects['502044'].color, config.PALETTE_PRESETS.vibrant[2]);
  assert.equal(s.subjects['501042'].reminder, '30');
  assert.equal(s.subjects['501042'].note, 'Keep this note');
});

test('v5: recordSyncHistory ring buffer (<=10) on sync/purge, history:clear auth, and freshness alarm/badge logic', async () => {
  const { bg, config } = await modPromise;
  const localData = {
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'primary',
      freshnessDays: 7,
      upcomingOnly: false,
      language: 'en'
    }
  };
  const sessionData = {
    cachedAuth: {
      token: 'v5_tok',
      expiresAt: Date.now() + 600_000,
      clientId: '12345-test.apps.googleusercontent.com',
      scopes: ['https://www.googleapis.com/auth/calendar.events']
    }
  };
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };

  // Ring buffer cap <= MAX_SYNC_HISTORY (10), newest-first
  for (let i = 1; i <= 12; i++) {
    await bg.recordSyncHistory({ id: `run-${i}`, ts: 1000 + i, kind: 'classes', action: 'sync', counts: { created: i } });
  }
  assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);
  assert.equal(localData.syncHistory[0].id, 'run-12');
  assert.equal(localData.syncHistory[9].id, 'run-3');

  // runSyncJob & executePurgeSyncedEvents both append to syncHistory
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    if (opts.method === 'GET') return { ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) };
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ id: 'g1' }) };
  };
  try {
    await bg.runSyncJob('v5-sync-job', {
      kind: 'classes',
      weeks: [{
        index: 0,
        range: { from: '2026-11-09', to: '2026-11-16' },
        events: [{
          key: '501042|PPLT|G1|2026-11-09T06:50:00|2026-11-09T09:20:00',
          subjectKey: '501042|PPLT|G1',
          body: { summary: 'PPLT', location: 'F307', colorId: '11', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
        }]
      }]
    });
    assert.equal(localData.syncHistory[0].action, 'sync');
    assert.equal(localData.syncHistory[0].counts.created, 1);
    assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);

    await bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal(localData.syncHistory[0].action, 'purge');
    assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);
  } finally {
    globalThis.fetch = realFetch;
  }

  // history:clear rejects non-options sender, accepts options.html
  const deniedClear = messageListener({ type: 'history:clear' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {});
  assert.equal(deniedClear, false);
  assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);

  const clearedRes = await new Promise(resolve => {
    messageListener({ type: 'history:clear' }, { id: 'ext1', url: 'chrome-extension://ext1/options.html' }, resolve);
  });
  assert.equal(clearedRes.cleared, true);
  assert.equal('syncHistory' in localData, false);

  // syncFreshnessAlarm schedules when freshnessDays > 0 and clears when 0
  alarmCalls.created.length = 0;
  alarmCalls.cleared.length = 0;
  const scheduled = await bg.syncFreshnessAlarm();
  assert.equal(scheduled.scheduled, true);
  assert.equal(alarmCalls.created.length, 1);
  assert.equal(alarmCalls.created[0].name, 'tdtu-freshness-check');

  // Stale cache sets scheduleAlert + '•' badge
  const nowMs = Date.parse('2026-12-15T10:00:00Z');
  localData.cachedSchedule = { updatedAt: nowMs - 9 * 86400000, classes: [], exams: [] };
  const staleRes = await bg.checkScheduleFreshness(nowMs);
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.daysOld, 9);
  assert.equal(localData.scheduleAlert.kind, 'stale');
  assert.equal(currentBadgeText, '•');

  // Fresh cache clears scheduleAlert + '•' badge
  localData.cachedSchedule = { updatedAt: nowMs - 2 * 86400000, classes: [], exams: [] };
  const freshRes = await bg.checkScheduleFreshness(nowMs);
  assert.equal(freshRes.stale, false);
  assert.equal('scheduleAlert' in localData, false);
  assert.equal(currentBadgeText, '');

  // Disabling freshnessDays clears alarm and stale alert
  localData.settings.freshnessDays = 0;
  const unscheduled = await bg.syncFreshnessAlarm();
  assert.equal(unscheduled.scheduled, false);
  assert.equal(alarmCalls.cleared.includes('tdtu-freshness-check'), true);
});

// ─── Portal Auto-Login Security Invariant Tests ──────────────────────────────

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
    assert.deepEqual(await vault.readPortalCredentials(), { ok: true, studentId: secretId, password: secretPw });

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
    assert.deepEqual(await vault.readPortalCredentials(), { ok: true, studentId: secretId, password: secretPw });

    // Anti-lockout fuse: markPortalLoginFailed(true) keeps ciphertext/IV untouched and blocks reads
    const fuseStatus = await vault.markPortalLoginFailed(true);
    assert.equal(fuseStatus.failed, true);
    assert.equal(localData[vault.VAULT_STORAGE_KEY].ct, savedCt);
    assert.equal(localData[vault.VAULT_STORAGE_KEY].iv, savedIv);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'failed' });

    // 2) Device mode: non-extractable CryptoKey, zero plaintext in storage.local, key_missing handled
    const devStatus = await vault.savePortalCredentials({ studentId: secretId, password: secretPw, pin: '' });
    assert.equal(devStatus.configured, true);
    assert.equal(devStatus.mode, 'device');
    assert.equal(devStatus.unlocked, true);
    assert.equal(vault.VAULT_SESSION_KEY in sessionData, false);
    const storedKey = keyMap.get(vault.IDB_KEY_ID);
    assert(storedKey, 'device key stored');
    assert.equal(storedKey.extractable, false);
    await assert.rejects(() => globalThis.crypto.subtle.exportKey('raw', storedKey));
    const rawStoredDev = JSON.stringify(localData[vault.VAULT_STORAGE_KEY]);
    assert.equal(rawStoredDev.includes(secretId), false);
    assert.equal(rawStoredDev.includes(secretPw), false);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: true, studentId: secretId, password: secretPw });

    // Missing device key -> key_missing gracefully
    keyMap.delete(vault.IDB_KEY_ID);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'key_missing' });

    // 3) clearPortalCredentials wipes local, session, and key store
    await vault.savePortalCredentials({ studentId: secretId, password: secretPw, pin: '7391' });
    const cleared = await vault.clearPortalCredentials();
    assert.equal(cleared.configured, false);
    assert.equal(cleared.mode, 'none');
    assert.equal(vault.VAULT_STORAGE_KEY in localData, false);
    assert.equal(vault.VAULT_SESSION_KEY in sessionData, false);
    assert.equal(keyMap.has(vault.IDB_KEY_ID), false);
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'unconfigured' });
  } finally {
    vault.setVaultKeyStoreForTests(null);
  }
});

test('auto-login scrapers: origin pinning, cross-origin form rejection, CAPTCHA/OTP bail-out, safe fill & error detection', async () => {
  const { scrapers } = await modPromise;
  const prevLoc = globalThis.location;
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;

  const makeEl = (props = {}) => ({
    disabled: false,
    hidden: false,
    value: '',
    textContent: '',
    attrs: {},
    events: [],
    style: {},
    getAttribute(k) { return this.attrs[k] ?? null; },
    getClientRects() { return this.hidden ? [] : [{ width: 100, height: 24 }]; },
    dispatchEvent(ev) { this.events.push(ev.type); },
    ...props
  });

  const makeDom = ({ formAction = '/Login/Index', hasCaptcha = false, hasOtp = false, errorText = '' } = {}) => {
    const eventsLog = { submitted: 0 };
    const userInput = makeEl({ id: 'txtUser', type: 'text' });
    const pwInput = makeEl({ id: 'txtPass', type: 'password', attrs: { type: 'password' } });
    const submitBtn = makeEl({ id: 'btnLogIn', type: 'submit', click() { eventsLog.submitted++; } });
    const form = {
      action: formAction,
      getAttribute(k) { return k === 'action' ? formAction : null; },
      querySelectorAll(sel) {
        if (sel === '#txtUser') return [userInput];
        if (sel === '#btnLogIn') return [submitBtn];
        if (sel === 'input') return [userInput, pwInput];
        return [];
      },
      requestSubmit() { eventsLog.submitted++; }
    };
    pwInput.closest = sel => (sel === 'form' ? form : null);
    const captchaNode = makeEl({ id: 'captchaBox', hidden: !hasCaptcha });
    const otpNode = makeEl({ id: 'otpInput', attrs: { autocomplete: 'one-time-code' }, hidden: !hasOtp });
    const errorNode = makeEl({ textContent: errorText, hidden: !errorText });
    const doc = {
      querySelectorAll(sel) {
        if (sel.includes('iframe[src*="captcha"')) return [];
        if (sel.includes('.g-recaptcha')) return [captchaNode, otpNode].filter(n => !n.hidden);
        if (sel === 'input[type="password"]') return [pwInput];
        if (sel.includes('.validation-summary-errors')) return errorText ? [errorNode] : [];
        if (sel === '[role="alert"]') return [];
        return [];
      }
    };
    return { doc, userInput, pwInput, eventsLog };
  };

  try {
    globalThis.Event = class { constructor(type) { this.type = type; } };

    // 1) Non-TDTU origin rejected
    globalThis.location = { protocol: 'https:', hostname: 'evil.example', href: 'https://evil.example/Login/Index' };
    globalThis.document = makeDom().doc;
    assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'origin_mismatch' });

    // 2) Cross-origin <form action="https://evil.example/steal"> rejected
    globalThis.location = { protocol: 'https:', hostname: 'stdportal.tdtu.edu.vn', href: 'https://stdportal.tdtu.edu.vn/Login/Index' };
    const evilForm = makeDom({ formAction: 'https://evil.example/steal' });
    globalThis.document = evilForm.doc;
    assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'origin_mismatch' });
    assert.equal(evilForm.userInput.value, '');
    assert.equal(evilForm.pwInput.value, '');
    assert.equal(evilForm.eventsLog.submitted, 0);

    // 3) CAPTCHA / OTP bail-out leaves inputs untouched
    for (const opts of [{ hasCaptcha: true }, { hasOtp: true }]) {
      const ch = makeDom(opts);
      globalThis.document = ch.doc;
      assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'captcha_or_mfa' });
      assert.equal(ch.userInput.value, '');
      assert.equal(ch.pwInput.value, '');
      assert.equal(ch.eventsLog.submitted, 0);
    }

    // 4) Valid TDTU login DOM fills and submits cleanly without leaking credentials in return value
    const valid = makeDom({ formAction: '/Login/Index' });
    globalThis.document = valid.doc;
    const res = scrapers.fillAndSubmitPortalLogin('52200123', 'MySecretPw!');
    assert.deepEqual(res, { status: 'submitted' });
    assert.equal(JSON.stringify(res).includes('52200123'), false);
    assert.equal(JSON.stringify(res).includes('MySecretPw!'), false);
    assert.equal(valid.userInput.value, '52200123');
    assert.equal(valid.pwInput.value, 'MySecretPw!');
    assert.deepEqual(valid.userInput.events, ['input', 'change']);
    assert.deepEqual(valid.pwInput.events, ['input', 'change']);
    assert.equal(valid.eventsLog.submitted, 1);

    // 5) detectPortalLoginError
    globalThis.document = makeDom({ errorText: '' }).doc;
    assert.equal(scrapers.detectPortalLoginError(), false);
    globalThis.document = makeDom({ errorText: 'Sai tên đăng nhập hoặc mật khẩu' }).doc;
    assert.equal(scrapers.detectPortalLoginError(), true);
  } finally {
    globalThis.location = prevLoc;
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
  }
});

test('auto-login collector: allFrames:false happy path, CAPTCHA focus without fuse trip, failed login single-attempt fuse', async () => {
  const { collector, vault, shared } = await modPromise;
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

  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  async function runScenario(mode) {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete', openerTabId: 10 };
    const probeTab = { id: 9, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const updatedListeners = new Set();
    let loggedIn = false;
    let portalCreated = false;
    let fillCalls = [];
    let focusedTabs = [];
    let statuses = [];

    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn ? [scheduleTab] : [])
      ],
      create: async ({ url }) => {
        if (url.includes('/tkb2.aspx')) return probeTab;
        portalCreated = true;
        return portalTab;
      },
      get: async id => {
        if (id === probeTab.id) return probeTab;
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async (id, opts) => {
        if (opts?.active) focusedTabs.push(id);
        return portalTab;
      },
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const ac = new AbortController();
    mockChrome.scripting = {
      executeScript: async ({ target, func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') return [{ result: !loggedIn }];
          if (args[0] === 'portal') {
            loggedIn = true;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls.push({ allFrames: target.allFrames, tabId: target.tabId });
          if (mode === 'happy') {
            loggedIn = true;
            portalTab.url = 'https://stdportal.tdtu.edu.vn/';
            return [{ result: { status: 'submitted' } }];
          }
          if (mode === 'captcha') {
            setTimeout(() => ac.abort(), 30);
            return [{ result: { status: 'captcha_or_mfa' } }];
          }
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'detectPortalLoginError') {
          setTimeout(() => ac.abort(), 30);
          return [{ result: mode === 'fail' }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, fillCalls, focusedTabs, statuses, status };
  }

  try {
    // 1) Happy path: allFrames === false, single fill call, returns schedule tab, fuse stays false
    const happy = await runScenario('happy');
    assert.equal(happy.tab?.id, 20);
    assert.equal(happy.fillCalls.length, 1);
    assert.equal(happy.fillCalls[0].allFrames, false);
    assert.equal(happy.status.failed, false);

    // 2) CAPTCHA bail-out: focuses portal tab, single fill call, does NOT trip failed fuse
    const captcha = await runScenario('captcha');
    assert.equal(captcha.fillCalls.length, 1);
    assert.equal(captcha.fillCalls[0].allFrames, false);
    assert.equal(captcha.focusedTabs.includes(10), true);
    assert.equal(captcha.status.failed, false);
    assert(captcha.statuses.some(s => /Verification required/i.test(s.msg)));

    // 3) Failed login: trips anti-lockout fuse after 1 attempt, focuses portal tab, NEVER retries
    const failed = await runScenario('fail');
    assert.equal(failed.fillCalls.length, 1);
    assert.equal(failed.fillCalls[0].allFrames, false);
    assert.equal(failed.focusedTabs.includes(10), true);
    assert.equal(failed.status.failed, true);
    assert(failed.statuses.some(s => s.type === 'error' && /Auto sign-in failed/i.test(s.msg)));
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

test('auto-login review fixes: IndexedDB onblocked rejects cleanly, 10s silent timeout tolerates slow POST, blown fuse shows paused status', async () => {
  const { collector, vault, shared } = await modPromise;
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

  // 1) IndexedDB onblocked rejects instead of hanging
  const prevIndexedDB = globalThis.indexedDB;
  vault.setVaultKeyStoreForTests(null);
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => req.onblocked?.());
      return req;
    }
  };
  try {
    await assert.rejects(
      () => vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' }),
      /Vault IndexedDB upgrade blocked/
    );
    // Device-mode read also settles cleanly instead of hanging when IndexedDB upgrade is blocked
    localData[vault.VAULT_STORAGE_KEY] = {
      v: 1, mode: 'device', iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAA==', studentIdMask: '522•••23', updatedAt: Date.now(), failed: false
    };
    assert.deepEqual(await vault.readPortalCredentials(), { ok: false, reason: 'key_missing' });
    assert.equal((await vault.getPortalVaultStatus()).unlocked, false);
  } finally {
    globalThis.indexedDB = prevIndexedDB;
    delete localData[vault.VAULT_STORAGE_KEY];
  }

  // 2) Slow TDTU POST (>3s, <10s) does NOT false-trip fuse; silent timeout (>10s) DOES trip fuse; blown fuse surfaces paused notice
  assert.equal(collector.AUTO_LOGIN_SILENT_TIMEOUT_MS, 10000);
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const realDateNow = Date.now;

  async function runTimeoutOrPausedScenario(mode) {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    if (mode === 'paused') await vault.markPortalLoginFailed(true);
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete', openerTabId: 10 };
    const probeTab = { id: 9, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const updatedListeners = new Set();
    let loggedIn = false;
    let portalCreated = false;
    let portalCreatedActive = null;
    let fillCalls = 0;
    let detectCalls = 0;
    let focusedTabs = [];
    let statuses = [];
    let nowOffset = 0;
    Date.now = () => realDateNow() + nowOffset;

    const ac = new AbortController();
    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn ? [scheduleTab] : [])
      ],
      create: async ({ url, active }) => {
        if (url.includes('/tkb2.aspx')) return probeTab;
        portalCreated = true;
        portalCreatedActive = active;
        if (mode === 'paused') setTimeout(() => ac.abort(), 20);
        return portalTab;
      },
      get: async id => {
        if (id === probeTab.id) return probeTab;
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async (id, opts) => {
        if (opts?.active) focusedTabs.push(id);
        return portalTab;
      },
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const wakeLoop = () => setTimeout(() => {
      for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete' });
    }, 5);

    mockChrome.scripting = {
      executeScript: async ({ func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') return [{ result: !loggedIn }];
          if (args[0] === 'portal') {
            loggedIn = true;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls++;
          wakeLoop();
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'detectPortalLoginError') {
          detectCalls++;
          if (mode === 'slow-success') {
            if (detectCalls === 1) {
              // 5s elapsed (>3s old threshold, <10s new threshold) — must NOT trip fuse
              nowOffset += 5000;
              wakeLoop();
              return [{ result: false }];
            }
            // Backend finishes login at ~5.5s
            loggedIn = true;
            portalTab.url = 'https://stdportal.tdtu.edu.vn/';
            wakeLoop();
            return [{ result: false }];
          }
          if (mode === 'silent-timeout') {
            if (detectCalls === 1) {
              // 6s elapsed -> still waiting silently, fuse NOT tripped yet
              nowOffset += 6000;
              wakeLoop();
              return [{ result: false }];
            }
            // >10s elapsed -> silent timeout must trip fuse now
            nowOffset += 5000;
            setTimeout(() => ac.abort(), 20);
            return [{ result: false }];
          }
          return [{ result: false }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    } finally {
      Date.now = realDateNow;
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, fillCalls, detectCalls, portalCreatedActive, focusedTabs, statuses, status };
  }

  try {
    // 2a) Slow TDTU login (5s POST) succeeds without tripping fuse
    const slowOk = await runTimeoutOrPausedScenario('slow-success');
    assert.equal(slowOk.tab?.id, 20);
    assert.equal(slowOk.fillCalls, 1);
    assert(slowOk.detectCalls >= 1);
    assert.equal(slowOk.status.failed, false);
    assert.equal(slowOk.statuses.some(s => s.type === 'error'), false);

    // 2b) Silent no-navigation past 10s trips fuse and focuses portal tab
    const silentFail = await runTimeoutOrPausedScenario('silent-timeout');
    assert.equal(silentFail.fillCalls, 1);
    assert.equal(silentFail.detectCalls, 2);
    assert.equal(silentFail.focusedTabs.includes(10), true);
    assert.equal(silentFail.status.failed, true);
    assert(silentFail.statuses.some(s => s.type === 'error' && /Auto sign-in failed/i.test(s.msg)));

    // 2c) Blown fuse opens portal in foreground with explicit autoLoginPaused notice and zero auto-fill attempts
    const paused = await runTimeoutOrPausedScenario('paused');
    assert.equal(paused.fillCalls, 0);
    assert.equal(paused.portalCreatedActive, true);
    assert.equal(paused.status.failed, true);
    assert(paused.statuses.some(s => s.type === 'loading' && /Auto sign-in is paused/i.test(s.msg)));
  } finally {
    Date.now = realDateNow;
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

// ─── Task 1: Leaf Date Module & Critical Core/Security Bugfixes ──────────────

test('Task 1: lib/dates.mjs pure ISO/Vietnam helpers and config v6 defaults', async () => {
  const { config } = await modPromise;
  const dates = await import('../lib/dates.mjs');

  assert.equal(dates.ISO_DATE_RE.test('2026-11-15'), true);
  assert.equal(dates.ISO_DATE_RE.test('2026-11-15T00:00:00'), false);
  assert.equal(dates.isValidIsoDate('2026-02-29'), false);
  assert.equal(dates.isValidIsoDate('2028-02-29'), true);
  assert.equal(dates.offsetCalendarDate('2026-11-15', -6), '2026-11-09');
  assert.equal(dates.mondayOfIso('2026-11-15'), '2026-11-09');
  assert.equal(dates.mondayOfIso('2026-11-09'), '2026-11-09');
  assert.equal(dates.parseHM('12:45'), 765);
  assert.equal(dates.parseHM('06:50'), 410);
  assert.equal(dates.vietnamDate(new Date('2026-12-02T17:00:00Z')), '2026-12-03');
  assert.deepEqual(dates.vietnamNowParts(new Date('2026-12-02T17:05:00Z')), {
    dateIso: '2026-12-03',
    hm: '00:05',
    ms: Date.parse('2026-12-02T17:05:00Z')
  });

  assert.deepEqual(config.VIEW_MODES, ['agenda', 'grid']);
  assert.deepEqual(config.PNG_THEMES, ['dark', 'light']);
  assert.equal(config.DEFAULTS.defaultViewMode, 'agenda');
  assert.equal(config.DEFAULTS.pngTheme, 'dark');
  assert.equal('SUBJECT_REMINDER_MODES' in config, false);
});

test('Task 1: scrapers.useTimetableControl("signIn") returns null when document.readyState !== "complete"', async () => {
  const { scrapers } = await modPromise;
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  globalThis.document = {
    readyState: 'loading',
    querySelectorAll: () => []
  };
  globalThis.location = { pathname: '/' };
  try {
    assert.equal(scrapers.useTimetableControl('signIn'), null);
    assert.equal(scrapers.useTimetableControl('next'), false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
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

test('Task 1: parseImportedSettings forces autoPortalLogin === false and preserves defaultViewMode/pngTheme', async () => {
  const { settings } = await modPromise;
  const tamperedBackup = JSON.stringify({
    version: 5,
    settings: {
      autoPortalLogin: true,
      defaultViewMode: 'grid',
      pngTheme: 'light',
      weeksToCollect: 4
    }
  });
  const imported = settings.parseImportedSettings(tamperedBackup, 'keep-id.apps.googleusercontent.com');
  assert.equal(imported.autoPortalLogin, false);
  assert.equal(imported.defaultViewMode, 'grid');
  assert.equal(imported.pngTheme, 'light');

  const invalidPrefs = settings.sanitizeSettings({ defaultViewMode: 'kanban', pngTheme: 'neon' });
  assert.equal(invalidPrefs.defaultViewMode, 'agenda');
  assert.equal(invalidPrefs.pngTheme, 'dark');
});

test('Task 1: computeWeekSummary ignores 45m lunch gap (P6 -> P7) and counts >= 60m gaps', async () => {
  const { analytics } = await modPromise;
  const lunchOnly = [
    { name: 'Morning', code: '501042', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09' },
    { name: 'Afternoon', code: '502044', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09' }
  ];
  const lunchSummary = analytics.computeWeekSummary(lunchOnly);
  assert.equal(lunchSummary.breakCount, 0);
  assert.equal(lunchSummary.breakMinutes, 0);

  const hourGap = [
    { name: 'Early', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'LateMorning', code: '502044', dayOfWeek: 1, periodStart: 5, periodEnd: 6, exactDate: '2026-11-09' }
  ];
  const gapSummary = analytics.computeWeekSummary(hourGap);
  assert.equal(gapSummary.breakCount, 1);
  assert.equal(gapSummary.breakMinutes, 60);
});

test('Task 1: collector waits on root portal URL, clears paused fuse on manual sign-in, and surfaces key_missing error', async () => {
  const { collector, vault, shared } = await modPromise;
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

  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  async function runCollectorCase(mode) {
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    if (mode === 'manual-unpause') await vault.markPortalLoginFailed(true);
    if (mode === 'key-missing') keyMap.delete(vault.IDB_KEY_ID);
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });

    const portalTab = { id: 10, url: 'https://stdportal.tdtu.edu.vn/', status: 'complete' };
    const scheduleTab = { id: 20, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete', openerTabId: 10 };
    const probeTab = { id: 9, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const updatedListeners = new Set();
    let loggedIn = false;
    let portalCreated = false;
    let portalCreatedActive = null;
    let signInChecks = 0;
    let fillCalls = 0;
    const statuses = [];

    const wakeLoop = () => setTimeout(() => {
      for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
    }, 5);

    mockChrome.tabs = {
      query: async () => [
        ...(portalCreated ? [portalTab] : []),
        ...(loggedIn ? [scheduleTab] : [])
      ],
      create: async ({ url, active }) => {
        if (url.includes('/tkb2.aspx')) return probeTab;
        portalCreated = true;
        portalCreatedActive = active;
        if (mode === 'manual-unpause') portalTab.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
        return portalTab;
      },
      get: async id => {
        if (id === probeTab.id) return probeTab;
        if (id === portalTab.id) return portalTab;
        if (id === scheduleTab.id) return scheduleTab;
        return null;
      },
      update: async () => portalTab,
      remove: async () => {},
      onUpdated: { addListener: fn => updatedListeners.add(fn), removeListener: fn => updatedListeners.delete(fn) },
      onRemoved: { addListener() {}, removeListener() {} }
    };

    const ac = new AbortController();
    const guardTimer = setTimeout(() => ac.abort(), 1500);
    let scheduledTransition = false;
    mockChrome.scripting = {
      executeScript: async ({ func, args }) => {
        if (func.name === 'useTimetableControl') {
          if (args[0] === 'signIn') {
            signInChecks++;
            if (mode === 'root-redirect' && !scheduledTransition) {
              scheduledTransition = true;
              setTimeout(() => {
                portalTab.url = 'https://stdportal.tdtu.edu.vn/Login/Index';
                for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
              }, 10);
              return [{ result: true }];
            }
            if ((mode === 'manual-unpause' || mode === 'key-missing') && !scheduledTransition) {
              scheduledTransition = true;
              setTimeout(() => {
                loggedIn = true;
                portalTab.url = 'https://stdportal.tdtu.edu.vn/';
                for (const fn of updatedListeners) fn(portalTab.id, { status: 'complete', url: portalTab.url });
              }, 10);
              return [{ result: true }];
            }
            return [{ result: !loggedIn }];
          }
          if (args[0] === 'portal') {
            loggedIn = true;
            return [{ result: true }];
          }
          return [{ result: true }];
        }
        if (func.name === 'fillAndSubmitPortalLogin') {
          fillCalls++;
          loggedIn = true;
          portalTab.url = 'https://stdportal.tdtu.edu.vn/';
          wakeLoop();
          return [{ result: { status: 'submitted' } }];
        }
        if (func.name === 'scrapeWeeklyCalendar') {
          return [{ result: loggedIn ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };

    let tab = null;
    try {
      tab = await collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: function scrapeWeeklyCalendar() {},
        probeArgs: [true],
        onStatus: (type, msg) => statuses.push({ type, msg }),
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
    } catch (err) {
      if (err.name !== 'AbortError') throw err;
    } finally {
      clearTimeout(guardTimer);
    }
    const status = await vault.getPortalVaultStatus();
    return { tab, fillCalls, portalCreatedActive, statuses, status };
  }

  try {
    // 1) Root URL 'https://stdportal.tdtu.edu.vn/' waits for '/Login/Index' without aborting auto-login
    const rootRes = await runCollectorCase('root-redirect');
    assert.equal(rootRes.tab?.id, 20);
    assert.equal(rootRes.fillCalls, 1);

    // 2) Manual login when autoLoginPaused === true clears markPortalLoginFailed(false)
    const unpausedRes = await runCollectorCase('manual-unpause');
    assert.equal(unpausedRes.tab?.id, 20);
    assert.equal(unpausedRes.fillCalls, 0);
    assert.equal(unpausedRes.status.failed, false);

    // 3) Missing device key reports error status before manual fallback
    const keyMissingRes = await runCollectorCase('key-missing');
    assert.equal(keyMissingRes.tab?.id, 20);
    assert.equal(keyMissingRes.fillCalls, 0);
    assert.equal(keyMissingRes.portalCreatedActive, true);
    assert.equal(keyMissingRes.statuses[0]?.type, 'error');
    assert.match(keyMissingRes.statuses[0]?.msg || '', /Auto sign-in failed/i);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    vault.setVaultKeyStoreForTests(null);
    shared.applyRawSettings({ autoPortalLogin: false });
  }
});

// ─── Task 2: Sync Hardening, Google Auth Split, Calendar Create & D-1 Exam ───

test('Task 2: buildGoogleReminders("default") returns { useDefault: true } and computeClassSyncPlan patches reminder revert', async () => {
  const { exp, settings, sync } = await modPromise;
  assert.deepEqual(exp.buildGoogleReminders('default'), { useDefault: true });

  const s = settings.sanitizeSettings({ classReminder: 'default', upcomingOnly: false });
  const cls = [{
    name: 'Algorithms', engName: 'Algorithms', code: '502044', group: 'Nhóm 1',
    room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09'
  }];
  const gEvs = exp.buildGoogleEvents(cls, s);
  assert.deepEqual(gEvs[0].body.reminders, { useDefault: true });

  const prep = sync.prepareClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: gEvs
  });
  const legacyIds = await Promise.all(prep.items.map(it => sync.eventId(it.key, false)));
  const item = prep.items[0];
  const existingMap = new Map([
    ['gcal_rem_1', {
      id: 'gcal_rem_1',
      status: 'confirmed',
      summary: item.body.summary,
      location: item.body.location,
      description: item.body.description,
      colorId: item.body.colorId,
      start: { dateTime: '2026-11-09T06:50:00+07:00' },
      end: { dateTime: '2026-11-09T09:20:00+07:00' },
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] },
      extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: item.key, tdtuSubject: item.subjectKey } }
    }]
  ]);

  const plan = sync.computeClassSyncPlan({
    items: prep.items,
    legacyIds,
    existingMap,
    allowDelete: true,
    cutoff: '',
    range: prep.range
  });
  assert.deepEqual(plan.counts, { created: 0, updated: 1, unchanged: 0, deleted: 0 });
  assert.equal(plan.patch.length, 1);
  assert.deepEqual(plan.patch[0].body.reminders, { useDefault: true });
  assert.equal(plan.breakdown.reminder, 1);
  assert.deepEqual(plan.itemDiffs[item.key].changes, ['reminder']);

  // Existing event with missing reminders or { useDefault: true } is treated as unchanged
  for (const existingRem of [undefined, { useDefault: true }]) {
    const unchangedMap = new Map([
      ['gcal_rem_ok', {
        id: 'gcal_rem_ok',
        status: 'confirmed',
        summary: item.body.summary,
        location: item.body.location,
        description: item.body.description,
        colorId: item.body.colorId,
        start: { dateTime: '2026-11-09T06:50:00+07:00' },
        end: { dateTime: '2026-11-09T09:20:00+07:00' },
        ...(existingRem ? { reminders: existingRem } : {}),
        extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: item.key, tdtuSubject: item.subjectKey } }
      }]
    ]);
    const samePlan = sync.computeClassSyncPlan({
      items: prep.items,
      legacyIds,
      existingMap: unchangedMap,
      allowDelete: true,
      cutoff: '',
      range: prep.range
    });
    assert.deepEqual(samePlan.counts, { created: 0, updated: 0, unchanged: 1, deleted: 0 });
  }
});

test('Task 2: computeClassSyncPlan does NOT delete existing events outside [range.from, range.to)', async () => {
  const { sync } = await modPromise;
  const key = '501042|PPLT|Nhóm 1|2026-11-09T06:50:00|2026-11-09T09:20:00';
  const prep = sync.prepareClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: [{
      key,
      subjectKey: '501042|PPLT|Nhóm 1',
      body: {
        summary: 'PPLT',
        location: 'F307',
        colorId: '11',
        start: { dateTime: '2026-11-09T06:50:00' },
        end: { dateTime: '2026-11-09T09:20:00' }
      }
    }]
  });
  const legacyIds = await Promise.all(prep.items.map(it => sync.eventId(it.key, false)));
  const priorWeekId = 'tdtu' + '1'.repeat(40);
  const nextWeekId = 'tdtu' + '2'.repeat(40);
  const inRangeStaleId = 'tdtu' + '3'.repeat(40);

  const existingMap = new Map([
    [priorWeekId, {
      id: priorWeekId,
      status: 'confirmed',
      summary: 'Sunday Late Class',
      start: { dateTime: '2026-11-08T23:30:00+07:00' },
      end: { dateTime: '2026-11-09T01:00:00+07:00' }
    }],
    [nextWeekId, {
      id: nextWeekId,
      status: 'confirmed',
      summary: 'Next Monday Class',
      start: { dateTime: '2026-11-16T00:00:00+07:00' },
      end: { dateTime: '2026-11-16T02:00:00+07:00' }
    }],
    [inRangeStaleId, {
      id: inRangeStaleId,
      status: 'confirmed',
      summary: 'Dropped In-Range Class',
      start: { dateTime: '2026-11-10T06:50:00+07:00' },
      end: { dateTime: '2026-11-10T09:20:00+07:00' }
    }]
  ]);

  const plan = sync.computeClassSyncPlan({
    items: prep.items,
    legacyIds,
    existingMap,
    allowDelete: true,
    cutoff: '',
    range: prep.range
  });
  assert.deepEqual(plan.remove, [inRangeStaleId]);
  assert.equal(plan.counts.deleted, 1);
});

test('Task 2: readCachedAuth clears stale memoryAuth and returns null when storage.session.get returns {}', async () => {
  const { bg, config } = await modPromise;
  const googleAuth = await import('../lib/google-auth.mjs');
  assert.equal(bg.readCachedAuth, googleAuth.readCachedAuth);

  const prevSession = mockChrome.storage.session;
  const sessionData = {};
  mockChrome.storage.session = {
    get: async key => ({ ...(sessionData[key] !== undefined ? { [key]: sessionData[key] } : {}) }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };

  try {
    await googleAuth.writeCachedAuth({
      token: 'stale_mem_tok',
      expiresAt: Date.now() + 600_000,
      clientId: 'cid-1.apps.googleusercontent.com',
      scopes: [config.SCOPE]
    });
    assert.equal(await googleAuth.readCachedAuth('cid-1.apps.googleusercontent.com'), 'stale_mem_tok');

    // Simulate external session wipe without going through clearCachedToken()
    delete sessionData.cachedAuth;
    assert.equal(await googleAuth.readCachedAuth('cid-1.apps.googleusercontent.com'), null);

    // Even if storage.session disappears afterward, memoryAuth must already be cleared to null
    mockChrome.storage.session = undefined;
    assert.equal(await googleAuth.readCachedAuth('cid-1.apps.googleusercontent.com'), null);
  } finally {
    mockChrome.storage.session = prevSession;
  }
});

test('Task 2: executePurgeSyncedEvents records partial deleted count and error in syncHistory on Calendar 2 failure', async () => {
  const { bg, config } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const realFetch = globalThis.fetch;

  const localData = {
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'class-cal@group.calendar.google.com',
      examCalendarId: 'exam-cal@group.calendar.google.com',
      language: 'en'
    }
  };
  const sessionData = {
    cachedAuth: {
      token: 'purge_err_tok',
      expiresAt: Date.now() + 600_000,
      clientId: '12345-test.apps.googleusercontent.com',
      scopes: [config.SCOPE]
    }
  };

  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };

  globalThis.fetch = async (url, opts) => {
    if (opts.method === 'GET') {
      if (url.includes(encodeURIComponent('class-cal@group.calendar.google.com'))) {
        return {
          ok: true, status: 200, headers: new Map(),
          json: async () => ({
            items: [{ id: 'tdtu' + '1'.repeat(40), status: 'confirmed', summary: 'PPLT', start: { dateTime: '2026-12-10T06:50:00+07:00' } }]
          })
        };
      }
      return {
        ok: true, status: 200, headers: new Map(),
        json: async () => ({
          items: [{ id: 'tdtue' + '2'.repeat(40), status: 'confirmed', summary: 'Thi: Algo', start: { dateTime: '2026-12-20T08:00:00+07:00' } }]
        })
      };
    }
    if (opts.method === 'DELETE') {
      if (url.includes(encodeURIComponent('exam-cal@group.calendar.google.com'))) {
        return { ok: false, status: 403, headers: new Map(), json: async () => ({ error: { message: 'Forbidden' } }) };
      }
      return { ok: true, status: 204, headers: new Map(), json: async () => null };
    }
    throw new Error('Unexpected ' + opts.method);
  };

  try {
    await assert.rejects(() => bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all' }), /HTTP 403/);
    assert.equal(Array.isArray(localData.syncHistory), true);
    assert.equal(localData.syncHistory.length, 1);
    assert.equal(localData.syncHistory[0].action, 'purge');
    assert.equal(localData.syncHistory[0].state, 'error');
    assert.equal(localData.syncHistory[0].counts.deleted, 1);
    assert.match(localData.syncHistory[0].error, /403/);
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('Task 2: createDedicatedCalendar POSTs /calendar/v3/calendars and calendar:create rejects non-options senders', async () => {
  const { bg, config } = await modPromise;
  const googleAuth = await import('../lib/google-auth.mjs');
  assert.equal(config.CALENDAR_MANAGE_SCOPE, 'https://www.googleapis.com/auth/calendar.calendars');
  assert.equal(bg.createDedicatedCalendar, googleAuth.createDedicatedCalendar);

  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const prevAuth = mockChrome.identity.launchWebAuthFlow;
  const realFetch = globalThis.fetch;

  const localData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', language: 'en' }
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
    remove: async key => { delete sessionData[key]; }
  };

  let requestedScopes = [];
  mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
    const u = new URL(url);
    requestedScopes = (u.searchParams.get('scope') || '').split(/\s+/).filter(Boolean);
    const state = u.searchParams.get('state');
    const granted = encodeURIComponent(requestedScopes.join(' '));
    return `https://demo.chromiumapp.org/#access_token=cal_create_tok&token_type=Bearer&expires_in=3600&scope=${granted}&state=${state}`;
  };

  const fetchCalls = [];
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    return {
      ok: true, status: 200, headers: new Map(),
      json: async () => ({ id: 'tdtu-created@group.calendar.google.com', summary: 'TDTU Schedule' })
    };
  };

  try {
    await googleAuth.clearCachedToken();

    // Non-options.html senders must be rejected synchronously
    assert.equal(messageListener({ type: 'calendar:create', summary: 'TDTU Schedule' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {}), false);
    assert.equal(messageListener({ type: 'calendar:create', summary: 'TDTU Schedule' }, { id: 'ext1', url: 'chrome-extension://ext1/collection.html' }, () => {}), false);
    assert.equal(fetchCalls.length, 0);

    // options.html sender triggers calendar creation
    const res = await new Promise(resolve => {
      const asyncFlag = messageListener(
        { type: 'calendar:create', summary: 'TDTU Schedule' },
        { id: 'ext1', url: 'chrome-extension://ext1/options.html' },
        resolve
      );
      assert.equal(asyncFlag, true);
    });

    assert.equal(requestedScopes.includes(config.SCOPE), true);
    assert.equal(requestedScopes.includes(config.CALENDAR_MANAGE_SCOPE), true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://www.googleapis.com/calendar/v3/calendars');
    assert.equal(fetchCalls[0].method, 'POST');
    assert.deepEqual(fetchCalls[0].body, { summary: 'TDTU Schedule', timeZone: config.TZ });
    assert.deepEqual(res, { calendar: { id: 'tdtu-created@group.calendar.google.com', summary: 'TDTU Schedule' } });
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.identity.launchWebAuthFlow = prevAuth;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('Task 2: checkScheduleFreshness sets exam-tomorrow alert and "!" badge on D-1/D-0 exam, and clears durably', async () => {
  const { bg } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const localData = {
    settings: { freshnessDays: 7, language: 'en' }
  };
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };

  try {
    currentBadgeText = '';
    const dec15 = Date.parse('2026-12-15T10:00:00+07:00');
    localData.cachedSchedule = {
      updatedAt: dec15 - 10 * 86400000, // also stale (>7d), exam-tomorrow must take priority!
      classes: [],
      exams: [{
        key: '136|final|502044||1',
        name: 'Algorithms',
        code: '502044',
        start: '2026-12-16T08:00:00',
        end: '2026-12-16T09:30:00',
        examKind: 'final'
      }]
    };

    const res = await bg.checkScheduleFreshness(dec15);
    assert.equal(res.kind, 'exam-tomorrow');
    assert.equal(currentBadgeText, '!');
    assert.deepEqual(localData.scheduleAlert, {
      kind: 'exam-tomorrow',
      name: 'Algorithms',
      daysUntil: 1,
      dateIso: '2026-12-16',
      ts: dec15
    });

    // Once exam finishes and cache is fresh, scheduleAlert & '!' badge clear cleanly
    const afterExam = Date.parse('2026-12-16T12:00:00+07:00');
    localData.cachedSchedule.updatedAt = afterExam - 3600000;
    const cleared = await bg.checkScheduleFreshness(afterExam);
    assert.equal(cleared.stale, false);
    assert.equal('scheduleAlert' in localData, false);
    assert.equal(currentBadgeText, '');

    // Sync error '!' badge without an exam-tomorrow scheduleAlert must NOT be cleared
    currentBadgeText = '!';
    await bg.checkScheduleFreshness(afterExam);
    assert.equal(currentBadgeText, '!');
    currentBadgeText = '';
  } finally {
    mockChrome.storage.local = prevLocal;
  }
});

// ─── Task 3: Serialized Cache Queue, Richer Diffs & Dynamic Light/Dark PNG ───

test('Task 3: concurrent saveCachedSchedule calls serialize cleanly without clobbering classes or exams', async () => {
  const { analytics } = await modPromise;
  const cacheMod = await import('../lib/schedule-cache.mjs');
  assert.equal(analytics.loadCachedSchedule, cacheMod.loadCachedSchedule);
  assert.equal(analytics.saveCachedSchedule, cacheMod.saveCachedSchedule);

  const prevLocal = mockChrome.storage.local;
  const localData = {};
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

  mockChrome.storage.local = {
    get: async key => {
      await delay(15);
      return { [key]: localData[key] ? structuredClone(localData[key]) : undefined };
    },
    set: async obj => {
      await delay(15);
      Object.assign(localData, structuredClone(obj));
    },
    remove: async keys => {
      for (const k of [keys].flat()) delete localData[k];
    }
  };

  try {
    const now = new Date('2026-11-09T07:00:00+07:00');
    await Promise.all([
      cacheMod.saveCachedSchedule({
        classes: [
          { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }
        ],
        now
      }),
      cacheMod.saveCachedSchedule({
        exams: [
          { key: '136|final|502044||1', name: 'Algorithms Final', code: '502044', room: 'A707', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' }
        ],
        now
      })
    ]);

    const cached = await cacheMod.loadCachedSchedule();
    assert.equal(cached.classes.length, 1);
    assert.equal(cached.classes[0].code, '502044');
    assert.equal(cached.exams.length, 1);
    assert.equal(cached.exams[0].code, '502044');
  } finally {
    mockChrome.storage.local = prevLocal;
  }
});

test('Task 3: diffCachedSchedules detects period/added/removed on overlapping dates and diffCachedExams detects room/time shifts', async () => {
  const { analytics } = await modPromise;

  const prevClasses = [
    { name: 'PPLT', code: '501042', room: 'F301', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'Algo', code: '502044', room: 'B204', dayOfWeek: 1, periodStart: 4, periodEnd: 6, exactDate: '2026-11-09' },
    { name: 'Prior Week Class', code: '999001', room: 'C101', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-02' }
  ];
  const nextClasses = [
    { name: 'PPLT', code: '501042', room: 'F301', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09' },
    { name: 'DB Systems', code: '302053', room: 'C305', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
    { name: 'Future Week Class', code: '501042', room: 'F301', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }
  ];

  const classDiff = analytics.diffCachedSchedules(prevClasses, nextClasses);
  assert.equal(classDiff.periodChanges.length, 1);
  assert.equal(classDiff.periodChanges[0].code, '501042');
  assert.equal(classDiff.periodChanges[0].fromPeriodStart, 1);
  assert.equal(classDiff.periodChanges[0].toPeriodStart, 7);
  assert.equal(classDiff.added.length, 1);
  assert.equal(classDiff.added[0].code, '302053');
  assert.equal(classDiff.removed.length, 1);
  assert.equal(classDiff.removed[0].code, '502044');
  assert.equal(classDiff.totalChanges, 3);

  const prevExams = [
    { key: '136|midterm|501042||1', name: 'PPLT Midterm', code: '501042', room: 'A101', start: '2026-11-12T08:00:00', end: '2026-11-12T09:30:00', examKind: 'midterm' },
    { key: '136|midterm|502044||1', name: 'Algo Midterm', code: '502044', room: 'B204', start: '2026-11-13T08:00:00', end: '2026-11-13T09:30:00', examKind: 'midterm' },
    { key: '136|midterm|302053||1', name: 'Dropped Midterm', code: '302053', room: 'C301', start: '2026-11-14T08:00:00', end: '2026-11-14T09:30:00', examKind: 'midterm' }
  ];
  const nextExams = [
    { key: '136|midterm|501042||1', name: 'PPLT Midterm', code: '501042', room: 'A205', start: '2026-11-12T08:00:00', end: '2026-11-12T09:30:00', examKind: 'midterm' },
    { key: '136|midterm|502044||1', name: 'Algo Midterm', code: '502044', room: 'B204', start: '2026-11-13T13:30:00', end: '2026-11-13T15:00:00', examKind: 'midterm' },
    { key: '136|midterm|404001||1', name: 'Added Midterm', code: '404001', room: 'E0201', start: '2026-11-15T09:00:00', end: '2026-11-15T10:30:00', examKind: 'midterm' },
    { key: '136|final|501042||1', name: 'PPLT Final', code: '501042', room: 'A707', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' }
  ];

  const examDiff = analytics.diffCachedExams(prevExams, nextExams);
  assert.equal(examDiff.roomChanges.length, 1);
  assert.equal(examDiff.roomChanges[0].fromRoom, 'A101');
  assert.equal(examDiff.roomChanges[0].toRoom, 'A205');
  assert.equal(examDiff.timeChanges.length, 1);
  assert.equal(examDiff.timeChanges[0].fromStart, '2026-11-13T08:00:00');
  assert.equal(examDiff.timeChanges[0].toStart, '2026-11-13T13:30:00');
  assert.equal(examDiff.added.length, 1);
  assert.equal(examDiff.added[0].code, '404001');
  assert.equal(examDiff.removed.length, 1);
  assert.equal(examDiff.removed[0].code, '302053');
  assert.equal(examDiff.totalChanges, 4);
});

test('Task 3: renderTimetablePngBlob uses dynamic P1-P12/P1-P16 grid, light/dark themes, room helper, and shared downloadBlob', async () => {
  const { png, exp, settings } = await modPromise;
  assert.equal(png.downloadBlob, exp.downloadBlob);

  const prevDoc = globalThis.document;
  function createMockCanvasEnv() {
    const state = { texts: [], gradientStops: [], fillStyles: [], rectFills: [] };
    const ctx = {
      textBaseline: 'top',
      textAlign: 'left',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      globalAlpha: 1,
      scale() {},
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arcTo() {},
      arc() {},
      closePath() {},
      stroke() {},
      clip() {},
      createLinearGradient() {
        const stops = [];
        state.gradientStops.push(stops);
        return {
          _stops: stops,
          addColorStop(offset, color) { stops.push({ offset, color }); }
        };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      fill() {
        state.fillStyles.push(this.fillStyle);
      },
      fillRect(x, y, w, h) {
        state.rectFills.push({ x, y, w, h, fillStyle: this.fillStyle });
      },
      measureText(str) {
        return { width: String(str).length * 6 };
      },
      fillText(str) {
        state.texts.push(String(str));
      }
    };
    globalThis.document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        return {
          width: 0,
          height: 0,
          getContext: kind => (kind === '2d' ? ctx : null),
          toBlob: (cb, mime) => cb({ type: mime, size: 100 })
        };
      }
    };
    return state;
  }

  try {
    // 1) Daytime-only classes (P1-P9) -> P1-P12 footer and dark theme by default
    const daytimeState = createMockCanvasEnv();
    const sDay = settings.sanitizeSettings({ language: 'en', showRoomHelper: true, pngTheme: 'dark' });
    await png.renderTimetablePngBlob({
      classes: [
        { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
        { name: 'Database', code: '302053', room: 'B204', dayOfWeek: 2, periodStart: 7, periodEnd: 9, exactDate: '2026-11-10' }
      ],
      range: { from: '2026-11-09', to: '2026-11-16' },
      settings: sDay
    });
    assert.equal(daytimeState.texts.includes('P1–P12 · 06:50–17:55'), true);
    assert.equal(daytimeState.texts.includes('P1–P16 · 06:50–21:25'), false);
    assert.equal(daytimeState.texts.includes('P13'), false);
    assert.equal(daytimeState.texts.some(t => t.includes('F307 · Bldg F · Fl 3')), true);
    assert.deepEqual(daytimeState.gradientStops[0], [
      { offset: 0, color: '#0b1e24' },
      { offset: 1, color: '#0f2930' }
    ]);

    // 2) Evening class (P13-P15) -> expands to P1-P16 footer and respects explicit theme: 'light'
    const eveningLightState = createMockCanvasEnv();
    await png.renderTimetablePngBlob({
      classes: [
        { name: 'Evening Lab', code: '404001', room: 'A707', dayOfWeek: 3, periodStart: 13, periodEnd: 15, exactDate: '2026-11-11' }
      ],
      range: { from: '2026-11-09', to: '2026-11-16' },
      settings: sDay,
      theme: 'light'
    });
    assert.equal(eveningLightState.texts.includes('P1–P16 · 06:50–21:25'), true);
    assert.equal(eveningLightState.texts.includes('P16'), true);
    assert.deepEqual(eveningLightState.gradientStops[0], [
      { offset: 0, color: '#f8fafc' },
      { offset: 1, color: '#ffffff' }
    ]);
    assert.equal(eveningLightState.fillStyles.includes('#ffffff'), true);

    // 3) Omitting theme uses settings.pngTheme === 'light' and showRoomHelper: false omits building/floor label
    const settingsLightState = createMockCanvasEnv();
    const sLight = settings.sanitizeSettings({ language: 'en', showRoomHelper: false, pngTheme: 'light' });
    await png.renderTimetablePngBlob({
      classes: [
        { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }
      ],
      range: { from: '2026-11-09', to: '2026-11-16' },
      settings: sLight
    });
    assert.deepEqual(settingsLightState.gradientStops[0], [
      { offset: 0, color: '#f8fafc' },
      { offset: 1, color: '#ffffff' }
    ]);
    assert.equal(settingsLightState.texts.some(t => t.includes('Bldg F')), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Task 4: lib/icons.mjs exports createMascotSvg, hydrateMascot, and 8 new 1.7px icons', async () => {
  const { icons } = await modPromise;
  assert.equal(typeof icons.createMascotSvg, 'function');
  assert.equal(typeof icons.hydrateMascot, 'function');

  function makeMockNode(tag, ns = '') {
    const node = {
      tagName: tag,
      namespaceURI: ns,
      attrs: Object.create(null),
      children: [],
      style: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { for (const c of items) this.children.push(c); },
      replaceChildren(...items) { this.children = [...items]; },
      hasClass(cls) { return String(this.attrs.class || '').split(/\s+/).includes(cls); },
      findByClass(cls) {
        if (this.hasClass(cls)) return this;
        for (const c of this.children) {
          const found = c.findByClass?.(cls);
          if (found) return found;
        }
        return null;
      }
    };
    return node;
  }

  const slot = makeMockNode('div');
  slot.attrs['data-mascot'] = '';
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(ns, tag) { return makeMockNode(tag, ns); },
    querySelectorAll(sel) { return sel === '[data-mascot]' ? [slot] : []; }
  };

  try {
    for (const name of ['settings', 'eye', 'eyeOff', 'search', 'sun', 'moon', 'lock', 'shield']) {
      const svg = icons.uiIcon(name);
      assert.equal(svg.tagName, 'svg');
      assert.equal(svg.attrs.class, 'ui-icon');
      assert.equal(svg.attrs.viewBox, '0 0 24 24');
      assert(svg.children.length >= 1, `Expected icon shapes for "${name}"`);
    }

    const mascot = icons.createMascotSvg();
    assert.equal(mascot.tagName, 'svg');
    assert.equal(mascot.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(mascot.attrs.class, 'mascot-avatar');
    assert.equal(mascot.attrs.viewBox, '0 0 64 64');
    assert.equal(mascot.attrs.role, 'img');
    assert.equal(mascot.attrs['aria-label'], 'Hatsune Miku');
    assert.ok(mascot.findByClass('mascot-eyes'), 'mascot-eyes group must exist');
    assert.ok(mascot.findByClass('sweat'), 'sweat path must exist');

    icons.hydrateMascot();
    assert.equal(slot.children.length, 1);
    assert.equal(slot.children[0].attrs.class, 'mascot-avatar');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Task 4: schedule-ui formatters, color dot, export binder, version badges, segmented keys, and dialog tab trap', async () => {
  const { scheduleUi, i18n, settings } = await modPromise;
  const now = Date.UTC(2026, 10, 10, 12, 0, 0);

  i18n.setCurrentLanguage('en');
  assert.equal(scheduleUi.formatAge(now - 10_000, now), 'just now');
  assert.equal(scheduleUi.formatAge(now - 3 * 60_000, now), '3m ago');
  assert.equal(scheduleUi.formatAge(now - 2 * 3600_000, now), '2h ago');
  assert.equal(scheduleUi.formatAge(now - 2 * 86400_000, now), '2d ago');

  assert.equal(scheduleUi.formatCountdown(0), 'Today');
  assert.equal(scheduleUi.formatCountdown(1), 'Tomorrow');
  assert.equal(scheduleUi.formatCountdown(5), 'D-5');

  i18n.setCurrentLanguage('vi');
  assert.equal(scheduleUi.formatAge(now - 10_000, now), 'vừa xong');
  assert.equal(scheduleUi.formatAge(now - 3 * 60_000, now), '3 phút trước');
  assert.equal(scheduleUi.formatAge(now - 2 * 3600_000, now), '2 giờ trước');
  assert.equal(scheduleUi.formatAge(now - 2 * 86400_000, now), '2 ngày trước');
  i18n.setCurrentLanguage('en');

  assert.deepEqual(scheduleUi.formatRoomText('Zoom Online', true), { text: 'Zoom Online', hint: '' });
  assert.deepEqual(scheduleUi.formatRoomText('F307', true), { text: 'F307', hint: 'Bldg F · Fl 3' });
  assert.deepEqual(scheduleUi.formatRoomText('F307', false), { text: 'F307', hint: '' });
  assert.deepEqual(scheduleUi.formatRoomText('', true), { text: '', hint: '' });

  // Mini DOM test bed for createColorDotButton, bindExportActions, hydrateVersionBadges, wireSegmentedKeys, wireExportDialog
  const prevDoc = globalThis.document;
  const prevUrl = globalThis.URL;
  const prevBlob = globalThis.Blob;
  const prevGetManifest = mockChrome.runtime.getManifest;

  function makeEl(tag) {
    const listeners = Object.create(null);
    return {
      tagName: tag,
      attrs: Object.create(null),
      children: [],
      style: {},
      disabled: false,
      hidden: false,
      textContent: '',
      href: '',
      download: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { this.children.push(...items); },
      remove() {},
      click() { this.dispatch('click', { target: this, stopPropagation() {} }); },
      focus() { doc.activeElement = this; this.focusCount = (this.focusCount || 0) + 1; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...evt };
        for (const fn of listeners[type] || []) fn(event);
        return event;
      }
    };
  }

  const versionBadge = makeEl('span');
  versionBadge.textContent = 'v0.0.0';
  const downloads = [];
  const doc = {
    activeElement: null,
    body: { appendChild() {} },
    createElement(tag) {
      if (tag === 'canvas') {
        const ctx = {
          scale() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arcTo() {},
          arc() {}, closePath() {}, stroke() {}, clip() {}, fill() {}, fillRect() {}, fillText() {},
          createLinearGradient() { return { addColorStop() {} }; },
          createRadialGradient() { return { addColorStop() {} }; },
          measureText: s => ({ width: String(s).length * 6 })
        };
        return { width: 0, height: 0, getContext: () => ctx, toBlob: (cb, type) => cb({ type, size: 12 }) };
      }
      const el = makeEl(tag);
      if (tag === 'a') {
        el.click = () => { downloads.push({ name: el.download, href: el.href }); };
      }
      return el;
    },
    querySelectorAll(sel) { return sel === '.version' ? [versionBadge] : []; }
  };
  globalThis.document = doc;
  globalThis.Blob = class MockBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } };
  let blobSeq = 0;
  globalThis.URL = {
    createObjectURL(blob) { const u = 'blob:mock/' + (++blobSeq); downloads.push({ blob, url: u }); return u; },
    revokeObjectURL() {}
  };

  try {
    // createColorDotButton
    let picked = null;
    const dotBtn = scheduleUi.createColorDotButton({ code: '501042', name: 'PPLT' }, {
      className: 'popup-color-btn',
      dotClassName: 'popup-subject-dot',
      onPick: (item, btn) => { picked = { item, btn }; }
    });
    assert.equal(dotBtn.disabled, false);
    assert.equal(dotBtn.attrs.class, 'popup-color-btn');
    assert.equal(dotBtn.children[0].attrs.class, 'popup-subject-dot');
    assert.match(dotBtn.attrs['aria-label'], /501042/);
    dotBtn.click();
    assert.equal(picked?.item.code, '501042');
    assert.equal(picked?.btn, dotBtn);

    const noCodeBtn = scheduleUi.createColorDotButton({ name: 'Misc' }, {
      className: 'agenda-color-btn',
      dotClassName: 'agenda-subject-dot',
      onPick: () => { throw new Error('must not fire'); }
    });
    assert.equal(noCodeBtn.disabled, true);

    // wireExportDialog Tab trap skips [hidden] buttons
    const triggerBtn = makeEl('button');
    const icsBtn = makeEl('button');
    const csvBtn = makeEl('button');
    const pngBtn = makeEl('button');
    pngBtn.hidden = true; // exam mode hides PNG even without disabled
    const queriedSelectors = [];
    const dialog = makeEl('dialog');
    dialog.showModal = () => {};
    dialog.close = () => { dialog.dispatch('close'); };
    dialog.querySelectorAll = sel => {
      queriedSelectors.push(sel);
      return sel === 'button:not(:disabled):not([hidden])' ? [icsBtn, csvBtn] : [icsBtn, csvBtn, pngBtn];
    };
    const modal = scheduleUi.wireExportDialog({ dialog, trigger: triggerBtn, primaryBtn: icsBtn });
    modal.open();
    doc.activeElement = csvBtn;
    const tabEvt = dialog.dispatch('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(doc.activeElement, icsBtn);
    assert.equal(queriedSelectors.includes('button:not(:disabled):not([hidden])'), true);

    // bindExportActions
    const statusCalls = [];
    let currentCtx = {
      isExam: false,
      items: [{ name: 'PPLT', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09', room: 'F307' }],
      range: { from: '2026-11-09', to: '2026-11-16' },
      title: 'Week 09/11',
      subtitle: '1 class',
      settings: settings.sanitizeSettings({ language: 'en' }),
      pngTheme: 'light'
    };
    scheduleUi.bindExportActions({
      dialog,
      icsBtn,
      csvBtn,
      pngBtn,
      getContext: () => currentCtx,
      onStatus: (type, msg) => statusCalls.push({ type, msg })
    });

    icsBtn.click();
    assert.equal(downloads.some(d => d.name === 'tdtu-lichhoc.ics'), true);
    assert.equal(statusCalls[0].type, 'success');

    await pngBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(downloads.some(d => d.name === 'tdtu-week-2026-11-09.png'), true);
    assert.equal(statusCalls.some(s => s.msg.includes('PNG')), true);

    currentCtx = {
      isExam: true,
      items: [{ name: 'Giải thuật', code: 'D02031', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final', room: 'A707' }],
      settings: settings.sanitizeSettings({ language: 'en' })
    };
    csvBtn.click();
    assert.equal(downloads.some(d => d.name === 'tdtu-lichthi.csv'), true);

    // hydrateVersionBadges
    mockChrome.runtime.getManifest = () => ({ version: '1.10.0' });
    scheduleUi.hydrateVersionBadges();
    assert.equal(versionBadge.textContent, 'v1.10.0');

    // wireSegmentedKeys wraps ArrowLeft/ArrowRight
    const segA = makeEl('button');
    const segB = makeEl('button');
    const segDisabled = makeEl('button');
    segDisabled.disabled = true;
    scheduleUi.wireSegmentedKeys([segA, segB, segDisabled]);
    doc.activeElement = segA;
    segA.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, segB);
    segB.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(doc.activeElement, segA);
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL = prevUrl;
    globalThis.Blob = prevBlob;
    mockChrome.runtime.getManifest = prevGetManifest;
  }
});

test('Task 4: color-popover preserves focus on DOM rebuild, auto-closes on scroll/resize, and navigates swatches with arrow keys', async () => {
  const { colorPopover, settings } = await modPromise;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  const docListeners = Object.create(null);
  const winListeners = Object.create(null);
  function makeMockNode(tag) {
    const listeners = Object.create(null);
    const node = {
      tagName: tag,
      attrs: Object.create(null),
      children: [],
      style: {},
      hidden: false,
      isConnected: true,
      offsetWidth: 260,
      offsetHeight: 110,
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      append(...items) {
        for (const c of items) {
          c.parentNode = this;
          this.children.push(c);
        }
      },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      replaceChildren(...items) {
        this.children = [...items];
        for (const c of this.children) c.parentNode = this;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains?.(target));
      },
      querySelector(sel) {
        if (sel === '[aria-pressed="true"]') return this.children.find(c => c.attrs['aria-pressed'] === 'true') || null;
        if (sel === 'button') return this.children.find(c => c.tagName === 'button') || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes('button')) return this.children.filter(c => c.tagName === 'button');
        return [];
      },
      getBoundingClientRect: () => ({ left: 40, top: 40, right: 60, bottom: 60 }),
      focus() { doc.activeElement = this; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...evt };
        let cur = this;
        while (cur) {
          const curListeners = cur === this ? listeners[type] : cur._getListeners?.(type);
          for (const fn of curListeners || []) fn(event);
          cur = cur.parentNode;
        }
        return event;
      },
      _getListeners: type => listeners[type]
    };
    return node;
  }

  const doc = {
    activeElement: null,
    createElement: tag => makeMockNode(tag),
    addEventListener(type, fn, capture) { (docListeners[type] ||= []).push({ fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn, capture) {
      docListeners[type] = (docListeners[type] || []).filter(entry => entry.fn !== fn || entry.capture !== Boolean(capture));
    },
    dispatch(type, evt = {}) {
      for (const entry of [...(docListeners[type] || [])]) entry.fn(evt);
    }
  };
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); },
    dispatch(type, evt = {}) {
      for (const fn of [...(winListeners[type] || [])]) fn(evt);
    }
  };

  globalThis.document = doc;
  globalThis.window = win;
  mockChrome.storage.local.set = async () => {};

  try {
    const popover = makeMockNode('div');
    popover.hidden = true;
    const grid = makeMockNode('div');
    const titleEl = makeMockNode('span');
    const closeBtn = makeMockNode('button');
    popover.append(titleEl, closeBtn, grid);

    let oldTrigger = makeMockNode('button');
    let rebuiltTrigger = null;
    const item = { code: '501042', name: 'PPLT' };
    settings.applyRawSettings({ subjects: {} });

    const cp = colorPopover.createColorPopover({
      popover,
      grid,
      titleEl,
      closeBtn,
      getRestoreFocus: () => rebuiltTrigger,
      onSaved: () => {
        oldTrigger.isConnected = false;
        rebuiltTrigger = makeMockNode('button');
      }
    });

    // 1) Arrow key navigation across 11 swatches
    cp.open(item, oldTrigger);
    const swatches = grid.children;
    assert.equal(swatches.length, 11);
    assert.equal(doc.activeElement, swatches[0]);

    swatches[0].dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(doc.activeElement, swatches[1]);
    swatches[1].dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, swatches[0]);
    swatches[0].dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, swatches[10]);
    swatches[0].dispatch('keydown', { key: 'ArrowDown' });
    assert.notEqual(doc.activeElement, swatches[0]);
    const downIdx = swatches.indexOf(doc.activeElement);
    assert(downIdx >= 4 && downIdx <= 10, `Expected ArrowDown to move to row 2, got ${downIdx}`);
    swatches[downIdx].dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(doc.activeElement, swatches[0]);

    // 2) Focus preserved onto rebuiltTrigger after async saveSettings + onSaved rebuild
    await swatches[2].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(popover.hidden, true);
    assert.equal(doc.activeElement, rebuiltTrigger);

    // 3) Auto-closes on outside capture-phase scroll (ignores inside scroll) and window resize
    cp.open(item, rebuiltTrigger);
    assert.equal(popover.hidden, false);
    assert.equal(docListeners.scroll?.some(e => e.capture === true), true);
    doc.dispatch('scroll', { target: grid });
    assert.equal(popover.hidden, false);
    doc.dispatch('scroll', { target: makeMockNode('div') });
    assert.equal(popover.hidden, true);

    cp.open(item, rebuiltTrigger);
    assert.equal(popover.hidden, false);
    win.dispatch('resize');
    assert.equal(popover.hidden, true);

    cp.destroy();
    assert.equal((winListeners.resize || []).length, 0);
    assert.equal((docListeners.scroll || []).length, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('v7 Task 1: Schema v6 sanitizes uiTheme, minimalMode, custom templates, and autoRecheck settings', async () => {
  const { config, settings } = await modPromise;
  assert.equal(config.SETTINGS_SCHEMA_VERSION, 6);
  assert.deepEqual(config.UI_THEMES, ['dark', 'light', 'system']);
  assert.deepEqual(config.AUTO_RECHECK_HOURS_OPTIONS, [0, 6, 12, 24]);
  assert(config.TITLE_FORMATS.includes('custom'));

  const v5Migrated = settings.sanitizeSettings({ schemaVersion: 5, language: 'vi', weeksToCollect: 4 });
  assert.equal(v5Migrated.schemaVersion, 6);
  assert.equal(v5Migrated.uiTheme, 'dark');
  assert.equal(v5Migrated.minimalMode, false);
  assert.equal(v5Migrated.titleTemplate, '');
  assert.equal(v5Migrated.descriptionTemplate, '');
  assert.equal(v5Migrated.autoRecheckHours, 0);
  assert.equal(v5Migrated.autoRecheckNotify, false);

  const sanitized = settings.sanitizeSettings({
    uiTheme: 'invalid-theme',
    minimalMode: true,
    titleFormat: 'custom',
    titleTemplate: '  ' + 'A'.repeat(150),
    descriptionTemplate: '  ' + 'B'.repeat(300),
    autoRecheckHours: 99,
    autoRecheckNotify: false
  });
  assert.equal(sanitized.uiTheme, 'dark');
  assert.equal(sanitized.minimalMode, true);
  assert.equal(sanitized.titleFormat, 'custom');
  assert.equal(sanitized.titleTemplate.length, 120);
  assert.equal(sanitized.descriptionTemplate.length, 240);
  assert.equal(sanitized.autoRecheckHours, 0);
  assert.equal(sanitized.autoRecheckNotify, false);

  const valid = settings.sanitizeSettings({ uiTheme: 'system', autoRecheckHours: 12 });
  assert.equal(valid.uiTheme, 'system');
  assert.equal(valid.autoRecheckHours, 12);
});

test('v7 Task 1: lib/templates.mjs single-pass rendering prevents nested injection and collapses empty tokens', async () => {
  const templates = await import('../lib/templates.mjs');
  const { shared } = await modPromise;
  assert(Array.isArray(templates.TITLE_TOKENS) && templates.TITLE_TOKENS.includes('{room}'));
  assert(Array.isArray(templates.DESCRIPTION_TOKENS) && templates.DESCRIPTION_TOKENS.includes('{periods}'));

  const cls = {
    code: '501042',
    name: 'Phương pháp lập trình',
    engName: 'Programming Methodology',
    room: 'F307',
    group: 'Nhóm 5',
    periodStart: 1,
    periodEnd: 3,
    note: 'GV dạy bù'
  };
  const vars = templates.buildTemplateVars(cls, {
    showRoomHelper: true,
    subjects: { '501042': { color: 'tomato', note: 'Bring laptop' } }
  });
  assert.equal(templates.renderTemplate('{code} - {name} ({room})', vars), '501042 - Phương pháp lập trình (F307)');

  // Single-pass safety: literal {room} inside subject name must NOT expand into F307
  const injectedVars = templates.buildTemplateVars({ ...cls, name: 'Intro {room}' }, {});
  assert.equal(templates.renderTemplate('{name} ({room})', injectedVars), 'Intro {room} (F307)');

  // Blank fallback when all tokens resolve empty
  const emptyItem = { code: '', name: 'Lập trình Web', engName: '', room: '', group: '' };
  assert.equal(
    shared.formatEventTitle(emptyItem, { titleFormat: 'custom', titleTemplate: '({room}) - {group}' }, false),
    'Lập trình Web'
  );
  // Exam prefix behavior
  assert.equal(
    shared.formatEventTitle(cls, { titleFormat: 'custom', titleTemplate: '{code} · {name}' }, true),
    'Thi: 501042 · Phương pháp lập trình'
  );
  assert.equal(
    shared.formatEventTitle(cls, { titleFormat: 'custom', titleTemplate: 'Exam: {code} ({room})' }, true),
    'Exam: 501042 (F307)'
  );

  // Description template + legacy preservation when blank
  assert.equal(
    shared.buildDescription(cls, {
      descriptionTemplate: '{roomHelper} | {personalNote} | {periods}',
      showRoomHelper: true,
      subjects: { '501042': { color: 'tomato', note: 'Bring laptop' } }
    }),
    'Bldg F · Fl 3 | Bring laptop | P1–P3'
  );
  assert.equal(
    shared.buildDescription(cls, {
      descriptionTemplate: '',
      showRoomHelper: true,
      subjects: { '501042': { color: 'tomato', note: 'Bring laptop' } }
    }),
    'Nhóm 5 | Mã: 501042 | Programming Methodology | GV dạy bù | Bring laptop | Bldg F · Fl 3'
  );
});

test('v7 Task 1: applyAppearancePrefs and bindSystemThemeListener resolve dark/light/system and minimalMode', async () => {
  const { scheduleUi } = await modPromise;
  const classes = new Set();
  const fakeRoot = {
    dataset: {},
    classList: {
      toggle(cls, force) { if (force) classes.add(cls); else classes.delete(cls); }
    }
  };

  const resLight = scheduleUi.applyAppearancePrefs({ uiTheme: 'light', minimalMode: true }, fakeRoot);
  assert.deepEqual(resLight, { resolvedTheme: 'light', minimal: true });
  assert.equal(fakeRoot.dataset.theme, 'light');
  assert.equal(classes.has('minimal-mode'), true);

  let mediaListener = null;
  let prefersLight = true;
  const prevMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({
    get matches() { return prefersLight; },
    addEventListener(type, fn) { if (type === 'change') mediaListener = fn; },
    removeEventListener(type, fn) { if (type === 'change' && mediaListener === fn) mediaListener = null; }
  });
  try {
    const resSys = scheduleUi.applyAppearancePrefs({ uiTheme: 'system', minimalMode: false }, fakeRoot);
    assert.deepEqual(resSys, { resolvedTheme: 'light', minimal: false });
    assert.equal(classes.has('minimal-mode'), false);

    const unbind = scheduleUi.bindSystemThemeListener(() => ({ uiTheme: 'system', minimalMode: false }), fakeRoot);
    prefersLight = false;
    mediaListener?.();
    assert.equal(fakeRoot.dataset.theme, 'dark');
    unbind();
    assert.equal(mediaListener, null);
  } finally {
    globalThis.matchMedia = prevMatchMedia;
  }
});

test('v7 Task 4: testCalendarConnection verifies writable calendar via events.list and calendar:test rejects non-options senders', async () => {
  const { bg, config } = await modPromise;
  const prevFetch = globalThis.fetch;
  const prevGet = mockChrome.storage.local.get;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevSessionSet = mockChrome.storage.session.set;
  const prevAuth = mockChrome.identity.launchWebAuthFlow;
  let fetchedUrl = '';
  let authCalled = false;
  let sessionObj = {};

  try {
    mockChrome.storage.session.get = async k => ({ [k]: sessionObj[k] });
    mockChrome.storage.session.set = async o => { Object.assign(sessionObj, o); };
    mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
      authCalled = true;
      const state = new URL(url).searchParams.get('state');
      return `https://demo.chromiumapp.org/#access_token=tok-test&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
    };

    // 1) Rejects invalid clientId before OAuth
    mockChrome.storage.local.get = async () => ({ settings: { clientId: 'bad-id', calendarId: 'primary' } });
    await assert.rejects(() => bg.testCalendarConnection('primary'), /Client ID/);
    assert.equal(authCalled, false);

    // 2) Rejects non-options sender for calendar:test
    let nonOptionsRes = undefined;
    const ret = messageListener(
      { type: 'calendar:test' },
      { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
      r => { nonOptionsRes = r; }
    );
    assert.equal(ret, false);
    assert.equal(nonOptionsRes, undefined);

    // 3) Happy path: returns { ok: true, id, summary, timeZone, accessRole }
    mockChrome.storage.local.get = async () => ({
      settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary' }
    });
    globalThis.fetch = async url => {
      fetchedUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ summary: 'Student Calendar', timeZone: 'Asia/Ho_Chi_Minh', accessRole: 'owner' })
      };
    };
    const res = await bg.testCalendarConnection('primary');
    assert.equal(authCalled, true);
    assert(fetchedUrl.includes('/calendar/v3/calendars/primary/events?maxResults=1'), `Unexpected URL: ${fetchedUrl}`);
    assert.deepEqual(res, {
      ok: true,
      id: 'primary',
      summary: 'Student Calendar',
      timeZone: 'Asia/Ho_Chi_Minh',
      accessRole: 'owner'
    });

    // 4) Rejects read-only calendar
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ summary: 'Holidays', timeZone: 'Asia/Ho_Chi_Minh', accessRole: 'reader' })
    });
    await assert.rejects(() => bg.testCalendarConnection('holidays@group.calendar.google.com'), /read-only|write/i);
  } finally {
    globalThis.fetch = prevFetch;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.storage.session.set = prevSessionSet;
    mockChrome.identity.launchWebAuthFlow = prevAuth;
  }
});

test('v7 Task 5: collectWeeks switches semester without walking back to today and honors startIso; collectAllExamTabs switches termId', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let activeTerm = '20261';
    let currentWeekFrom = '2026-11-09';
    const nextCalls = [];
    const seenPortalOpts = [];

    const weekDataByFrom = {
      '2026-11-09': { from: '2026-11-09', last: '2026-11-15', classes: [{ name: 'T1W1', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }] },
      '2026-11-16': { from: '2026-11-16', last: '2026-11-22', classes: [{ name: 'T1W2', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }] },
      '2027-01-11': { from: '2027-01-11', last: '2027-01-17', classes: [{ name: 'T2W1', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2027-01-11' }] },
      '2027-01-18': { from: '2027-01-18', last: '2027-01-24', classes: [{ name: 'T2W2', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2027-01-18' }] }
    };

    const scheduleTab = { id: 50, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => scheduleTab,
      get: async () => scheduleTab,
      update: async () => scheduleTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{ result: weekDataByFrom[currentWeekFrom] }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{
            result: {
              terms: [
                { value: '20261', label: 'HK1/2026-2027', selected: activeTerm === '20261' },
                { value: '20262', label: 'HK2/2026-2027', selected: activeTerm === '20262' }
              ],
              weeks: activeTerm === '20262'
                ? [{ value: '1', label: 'W1', fromIso: '2027-01-11', selected: currentWeekFrom === '2027-01-11' }]
                : [
                  { value: '1', label: 'W1', fromIso: '2026-11-09', selected: currentWeekFrom === '2026-11-09' },
                  { value: '2', label: 'W2', fromIso: '2026-11-16', selected: currentWeekFrom === '2026-11-16' }
                ]
            }
          }];
        }
        if (func === scrapers.useTimetableControl) {
          const [action, val] = args;
          if (action === 'selectTerm') {
            if (activeTerm === val) return [{ result: 'active' }];
            activeTerm = val;
            currentWeekFrom = val === '20262' ? '2027-01-11' : '2026-11-09';
            return [{ result: 'changed' }];
          }
          if (action === 'jump' && weekDataByFrom[val]) {
            currentWeekFrom = val;
            return [{ result: true }];
          }
          if (action === 'next') {
            nextCalls.push(currentWeekFrom);
            currentWeekFrom = currentWeekFrom === '2027-01-11' ? '2027-01-18' : '2026-11-16';
            return [{ result: true }];
          }
          if (action === 'previous') throw new Error('Should not walk backwards across semesters!');
        }
        return [{ result: null }];
      }
    };

    // 1) Switching to semester 20262 with startIso=null reads landed 2027-01-11 + 2027-01-18 without walking to today
    const sem2Weeks = await collector.collectWeeks({
      count: 2,
      termId: '20262',
      startIso: null,
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      onPortalOptions: o => seenPortalOpts.push(o),
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(sem2Weeks.length, 2);
    assert.equal(sem2Weeks[0].range.from, '2027-01-11');
    assert.equal(sem2Weeks[1].range.from, '2027-01-18');
    assert(seenPortalOpts.length >= 1 && seenPortalOpts[seenPortalOpts.length - 1].terms.length === 2);

    // 2) Explicit startIso jumps directly to 2026-11-16 in term 20261
    activeTerm = '20261';
    currentWeekFrom = '2026-11-09';
    const jumpedWeeks = await collector.collectWeeks({
      count: 1,
      termId: '20261',
      startIso: '2026-11-18', // Wednesday -> Monday 2026-11-16
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(jumpedWeeks.length, 1);
    assert.equal(jumpedWeeks[0].range.from, '2026-11-16');

    // 3) collectAllExamTabs switches to requested termId before reading exam tabs
    let examTerm = '136';
    const examTab = { id: 51, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
    mockChrome.tabs.create = async () => examTab;
    mockChrome.tabs.get = async () => examTab;
    mockChrome.scripting.executeScript = async ({ func, args = [] }) => {
      if (func === scrapers.scrapeExamSchedule) {
        return [{
          result: {
            termId: examTerm,
            termName: examTerm === '137' ? 'HK2/2026-2027' : 'HK1/2026-2027',
            kind: 'midterm',
            availableTabs: ['0'],
            exams: [{ name: 'Algorithms', engName: 'Algorithms', code: '502044', room: 'A707', group: 'Nhóm 1', start: '2027-03-10T08:00:00', duration: 60 }]
          }
        }];
      }
      if (func === scrapers.scrapePortalOptions) {
        return [{ result: { terms: [{ value: '136', label: 'HK1', selected: examTerm === '136' }, { value: '137', label: 'HK2', selected: examTerm === '137' }], weeks: [] } }];
      }
      if (func === scrapers.useExamTermControl) {
        if (examTerm === args[0]) return [{ result: 'active' }];
        examTerm = args[0];
        return [{ result: 'changed' }];
      }
      if (func === scrapers.useExamTabControl) return [{ result: 'active' }];
      return [{ result: null }];
    };
    const exams = await collector.collectAllExamTabs({
      termId: '137',
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(exams.length, 1);
    assert.equal(exams[0].termId, '137');
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('v7 Task 6: silent auto-recheck aborts quietly on locked vault/CAPTCHA without activating tabs or tripping fuse, and alerts on changes', async () => {
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const { collector, scrapers, vault, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevNotif = mockChrome.notifications;

  const localStore = {};
  const createdNotifs = [];
  const activatedTabs = [];
  const removedTabs = [];
  try {
    mockChrome.storage.local.get = async keys => {
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, localStore[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(localStore, obj); };
    mockChrome.storage.local.remove = async keys => { for (const k of [keys].flat()) delete localStore[k]; };
    mockChrome.storage.session.get = async () => ({});
    mockChrome.notifications = {
      create: async (id, opts) => { createdNotifs.push({ id, opts }); return id; }
    };

    // 1) Locked PIN vault in silent mode -> SILENT_VAULT_LOCKED, no tab activation, failed stays false
    localStore.settings = { autoPortalLogin: true, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 2 };
    localStore[vault.VAULT_STORAGE_KEY] = { v: 1, mode: 'pin', iv: 'AA==', ct: 'AA==', salt: 'AA==', iterations: 310000, studentIdMask: '522•••23', updatedAt: Date.now(), failed: false };
    shared.applyRawSettings(localStore.settings);
    const probeTab = { id: 81, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async opts => { assert.equal(opts.active, false); return probeTab; },
      get: async () => probeTab,
      update: async (id, opts) => { if (opts?.active) activatedTabs.push(id); return probeTab; },
      remove: async id => { removedTabs.push(id); }
    };
    mockChrome.scripting = { executeScript: async () => [{ result: null }] };

    const created1 = new Set();
    await assert.rejects(
      () => collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: scrapers.scrapeWeeklyCalendar,
        probeArgs: [true],
        onStatus: () => {},
        showSurvey: () => {},
        signal: new AbortController().signal,
        createdTabIds: created1,
        silent: true
      }),
      err => err && err.code === 'SILENT_VAULT_LOCKED'
    );
    assert.deepEqual(activatedTabs, []);
    assert.equal(localStore[vault.VAULT_STORAGE_KEY].failed, false);
    assert(removedTabs.includes(81));

    // 2) CAPTCHA encountered during silent auto-login -> SILENT_INTERACTION_REQUIRED, no activation, failed stays false
    const surveyTab = { id: 82, url: 'https://teaching-quality-survey.tdtu.edu.vn/choosesurvey.aspx', status: 'complete' };
    localStore.settings = { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 2 };
    shared.applyRawSettings(localStore.settings);
    mockChrome.tabs.create = async opts => { assert.equal(opts.active, false); return surveyTab; };
    mockChrome.tabs.get = async () => surveyTab;
    mockChrome.tabs.query = async () => [surveyTab];
    await assert.rejects(
      () => collector.openTargetTab({
        targetPath: '/tkb2.aspx',
        targetPageKind: 'schedule',
        probeFn: scrapers.scrapeWeeklyCalendar,
        probeArgs: [true],
        onStatus: () => {},
        showSurvey: () => {},
        signal: new AbortController().signal,
        createdTabIds: new Set(),
        silent: true
      }),
      err => err && err.code === 'SILENT_INTERACTION_REQUIRED'
    );
    assert.deepEqual(activatedTabs, []);
    assert.equal(localStore[vault.VAULT_STORAGE_KEY].failed, false);

    // 3) runSilentRecheck detects room change (F307 -> C201), updates cache + scheduleAlert + badge + notification + cleans up tabs
    const todayMon = shared.offsetCalendarDate(shared.vietnamDate(), 0);
    const mondayIso = (await import('../lib/dates.mjs')).mondayOfIso(todayMon);
    const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
    localStore.settings = { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: true, weeksToCollect: 1 };
    localStore.cachedSchedule = {
      updatedAt: Date.now() - 3600000,
      classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      exams: []
    };
    const schedTab = { id: 83, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async opts => { assert.equal(opts.active, false); return schedTab; },
      get: async () => schedTab,
      update: async (id, opts) => { if (opts?.active) activatedTabs.push(id); return schedTab; },
      remove: async id => { removedTabs.push(id); }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{
            result: {
              from: mondayIso,
              last: sundayIso,
              classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'C201', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }]
            }
          }];
        }
        return [{ result: null }];
      }
    };
    currentBadgeText = '';
    const recheckRes = await bgRecheck.runSilentRecheck({ force: true, isBusy: () => false });
    assert.equal(recheckRes.status, 'ok');
    assert.equal(recheckRes.changesCount, 1);
    assert.equal(localStore.scheduleAlert?.kind, 'changes');
    assert.equal(localStore.scheduleAlert?.total, 1);
    assert.equal(currentBadgeText, '!');
    assert.equal(createdNotifs.length, 1);
    assert.deepEqual(activatedTabs, []);
    assert(removedTabs.includes(83));

    // 4) Cooldown and busy guards skip cleanly when force=false
    const busyRes = await bgRecheck.runSilentRecheck({ force: false, isBusy: () => true });
    assert.equal(busyRes.status, 'skipped');
    assert.equal(busyRes.reason, 'busy');
    const coolRes = await bgRecheck.runSilentRecheck({ force: false, isBusy: () => false });
    assert.equal(coolRes.status, 'skipped');
    assert.equal(coolRes.reason, 'cooldown');

    // 5) recheck:now rejects non-options sender
    let rejectedRes;
    const msgRet = messageListener(
      { type: 'recheck:now' },
      { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
      r => { rejectedRes = r; }
    );
    assert.equal(msgRet, false);
    assert.equal(rejectedRes, undefined);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.notifications = prevNotif;
  }
});

test('v7 Task 7: node build.js all --zip emits valid v2.1.0 Chrome & Firefox ZIP archives with forward slashes and target manifests', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const path = require('node:path');
  const zlib = require('node:zlib');
  const root = path.resolve(__dirname, '..');

  execFileSync(process.execPath, [path.join(root, 'build.js'), 'all', '--zip'], { cwd: root, stdio: 'pipe' });

  for (const target of ['chrome', 'firefox']) {
    const zipPath = path.join(root, 'dist', `tdtu-schedule-exporter-${target}-v2.1.0.zip`);
    assert(fs.existsSync(zipPath), `Expected zip archive at ${zipPath}`);
    const buf = fs.readFileSync(zipPath);
    assert.equal(buf.readUInt32LE(0), 0x04034b50, 'ZIP must start with local file header');

    // Locate EOCD signature 0x06054b50
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 1024); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
    }
    assert(eocdOffset >= 0, 'ZIP must end with EOCD record');
    const entryCount = buf.readUInt16LE(eocdOffset + 10);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    assert(entryCount >= 30, `Expected >= 30 entries in ${target} zip, got ${entryCount}`);

    // Walk central directory and verify forward-slash paths + inflate manifest.json
    const names = [];
    let manifestJson = null;
    let ptr = cdOffset;
    for (let i = 0; i < entryCount; i++) {
      assert.equal(buf.readUInt32LE(ptr), 0x02014b50, 'Invalid central directory header');
      const method = buf.readUInt16LE(ptr + 10);
      const compSize = buf.readUInt32LE(ptr + 20);
      const nameLen = buf.readUInt16LE(ptr + 28);
      const extraLen = buf.readUInt16LE(ptr + 30);
      const commentLen = buf.readUInt16LE(ptr + 32);
      const localOffset = buf.readUInt32LE(ptr + 42);
      const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
      assert(!name.includes('\\'), `ZIP entry must use forward slashes only: ${name}`);
      names.push(name);

      if (name === 'manifest.json') {
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const compressed = buf.subarray(dataStart, dataStart + compSize);
        const raw = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
        manifestJson = JSON.parse(raw.toString('utf8'));
      }
      ptr += 46 + nameLen + extraLen + commentLen;
    }

    assert(names.includes('manifest.json'), `${target} zip missing manifest.json`);
    assert(names.includes('lib/templates.mjs'), `${target} zip missing lib/templates.mjs`);
    assert(names.includes('lib/bg-recheck.mjs'), `${target} zip missing lib/bg-recheck.mjs`);
    assert.equal(manifestJson.version, '2.1.0');
    if (target === 'chrome') {
      assert.equal(manifestJson.background.service_worker, 'background.js');
    } else {
      assert.equal(manifestJson.browser_specific_settings?.gecko?.id !== undefined, true);
    }
  }
});

test('v7 Final Fix C1: collectWeeks & collectAllExamTabs wait for ASP.NET postback commit instead of reading pre-postback DOM', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let postbackPolls = 0;
    let reloaded = false;
    const scheduleTab = { id: 90, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => scheduleTab,
      get: async () => scheduleTab,
      update: async () => scheduleTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          if (!reloaded) {
            return [{ result: { from: '2026-11-09', last: '2026-11-15', classes: [{ name: 'OLD_SEM', code: '100001', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2026-11-09' }] } }];
          }
          return [{ result: { from: '2027-01-11', last: '2027-01-17', classes: [{ name: 'NEW_SEM', code: '200002', dayOfWeek: 1, periodStart: 1, periodEnd: 2, exactDate: '2027-01-11' }] } }];
        }
        if (func === scrapers.scrapePortalOptions) {
          if (postbackPolls > 0 && !reloaded) {
            postbackPolls++;
            if (postbackPolls >= 3) reloaded = true;
          }
          return [{
            result: {
              pendingTerm: reloaded ? '' : (postbackPolls > 0 ? '20262' : ''),
              terms: [
                { value: '20261', label: 'HK1', selected: !postbackPolls },
                { value: '20262', label: 'HK2', selected: postbackPolls > 0 }
              ],
              weeks: reloaded
                ? [{ value: '1', label: 'W1', fromIso: '2027-01-11', selected: true }]
                : [{ value: '1', label: 'W1', fromIso: '2026-11-09', selected: true }]
            }
          }];
        }
        if (func === scrapers.useTimetableControl && args[0] === 'selectTerm') {
          postbackPolls = 1; // Simulates select.value mutated synchronously BEFORE postback reload completes
          return [{ result: 'changed' }];
        }
        return [{ result: null }];
      }
    };

    const weeks = await collector.collectWeeks({
      count: 1,
      termId: '20262',
      startIso: null,
      onProgress: () => {},
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set()
    });
    assert.equal(weeks[0].range.from, '2027-01-11');
    assert.equal(weeks[0].classes[0].name, 'NEW_SEM');
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('v7 Final Fix I3: renderTemplate collapses multi-separator empty wrappers and inner stray delimiters', async () => {
  const templates = await import('../lib/templates.mjs');
  const emptyVars = templates.buildTemplateVars({ name: 'Web Dev', code: '', room: '', group: '' }, {});
  assert.equal(templates.renderTemplate('({room} - {building} · {floor})', emptyVars), '');

  const onlineVars = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: 'Zoom Online', group: 'Nhóm 5' }, {});
  assert.equal(templates.renderTemplate('({building} · {floor} - {room})', onlineVars), '(Zoom Online)');

  const oneEmptyLeft = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: '', group: 'Nhóm 5' }, {});
  assert.equal(templates.renderTemplate('({room}, {group})', oneEmptyLeft), '(Nhóm 5)');

  const oneEmptyRight = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: 'F307', group: '' }, {});
  assert.equal(templates.renderTemplate('({room}, {group})', oneEmptyRight), '(F307)');
});

test('v7 Final Fix I4 & I5: silent mode isolates existing login tab, tracks spawned child tab, and runSilentRecheck mutex blocks concurrent calls', async () => {
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const { collector, scrapers, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;

  try {
    // I4a: Silent mode ignores existing user login tab and tracks newly spawned child candidate tab in createdTabIds
    const userLoginTab = { id: 101, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const childSchedTab = { id: 103, openerTabId: 102, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    const createdTabIds = new Set();
    let createdBgTab = false;
    shared.applyRawSettings({ autoPortalLogin: false });
    mockChrome.tabs = {
      query: async () => [userLoginTab, childSchedTab],
      create: async opts => {
        createdBgTab = true;
        assert.equal(opts.active, false);
        return childSchedTab;
      },
      get: async () => childSchedTab,
      update: async () => { throw new Error('Should never activate tab in silent mode'); },
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{ result: { from: '2026-11-09', last: '2026-11-15', classes: [] } }];
        }
        return [{ result: null }];
      }
    };
    const landed = await collector.openTargetTab({
      targetPath: '/tkb2.aspx',
      targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar,
      probeArgs: [true],
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds,
      silent: true
    });
    assert.equal(createdBgTab, true);
    assert.equal(landed.id, 103);
    assert(createdTabIds.has(103), 'Returned background tab must be tracked in createdTabIds');

    // I5: Two concurrent runSilentRecheck({ force: true }) calls — second must immediately skip as busy (no TOCTOU race)
    const store = { settings: { autoRecheckHours: 6, weeksToCollect: 1, autoPortalLogin: false } };
    mockChrome.storage.local.get = async keys => {
      await new Promise(r => setTimeout(r, 20));
      return Object.fromEntries([keys].flat().map(k => [k, store[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(store, obj); };
    const mondayIso = (await import('../lib/dates.mjs')).mondayOfIso(shared.vietnamDate());
    const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
    mockChrome.scripting.executeScript = async ({ func }) => {
      if (func === scrapers.scrapeWeeklyCalendar) {
        return [{ result: { from: mondayIso, last: sundayIso, classes: [] } }];
      }
      return [{ result: null }];
    };
    const [r1, r2] = await Promise.all([
      bgRecheck.runSilentRecheck({ force: true, isBusy: () => false }),
      bgRecheck.runSilentRecheck({ force: true, isBusy: () => false })
    ]);
    assert.equal(r1.status, 'ok');
    assert.deepEqual(r2, { status: 'skipped', reason: 'busy' });
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
  }
});

test('v8 Task 1: syncFreshnessAlarm & syncAutoRecheckAlarm skip recreate when period matches and recreate on period change', async () => {
  const { bg } = await modPromise;
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const prevGet = mockChrome.storage.local.get;
  const prevAlarms = mockChrome.alarms;

  const existingAlarms = new Map();
  const created = [];
  const cleared = [];
  let settingsObj = { freshnessDays: 7, autoRecheckHours: 6 };

  try {
    mockChrome.storage.local.get = async () => ({ settings: settingsObj });
    mockChrome.alarms = {
      get: async name => existingAlarms.get(name),
      create: async (name, info) => {
        created.push({ name, info });
        existingAlarms.set(name, { name, periodInMinutes: info.periodInMinutes });
      },
      clear: async name => {
        cleared.push(name);
        existingAlarms.delete(name);
        return true;
      },
      onAlarm: prevAlarms.onAlarm
    };

    // First call creates both alarms
    await bg.syncFreshnessAlarm();
    await bgRecheck.syncAutoRecheckAlarm();
    assert.equal(created.length, 2);

    // Repeating with identical periodInMinutes must NOT recreate either alarm
    created.length = 0;
    await bg.syncFreshnessAlarm();
    await bgRecheck.syncAutoRecheckAlarm();
    assert.equal(created.length, 0, 'Alarms with identical periodInMinutes must not be recreated');

    // Changing freshness alarm period triggers recreate
    existingAlarms.set('tdtu-freshness-check', { name: 'tdtu-freshness-check', periodInMinutes: 120 });
    await bg.syncFreshnessAlarm();
    assert.equal(created.length, 1);
    assert.equal(created[0].name, 'tdtu-freshness-check');
    assert.equal(created[0].info.periodInMinutes, 360);

    // Changing autoRecheckHours from 6 -> 12 triggers recreate with 720
    created.length = 0;
    settingsObj = { freshnessDays: 7, autoRecheckHours: 12 };
    await bgRecheck.syncAutoRecheckAlarm();
    assert.equal(created.length, 1);
    assert.equal(created[0].name, bgRecheck.AUTO_RECHECK_ALARM_NAME);
    assert.equal(created[0].info.periodInMinutes, 720);
  } finally {
    mockChrome.storage.local.get = prevGet;
    mockChrome.alarms = prevAlarms;
  }
});

test('v8 Task 1: sync:start, sync:preview, sync:purge, and sync:purgePreview reject when isRecheckInFlight() is true; options.html can cancel purge', async () => {
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const { shared } = await modPromise;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevFetch = globalThis.fetch;

  assert.equal(typeof bgRecheck.isRecheckInFlight, 'function');
  assert.equal(bgRecheck.isRecheckInFlight(), false);

  let releaseRecheck = null;
  const recheckGate = new Promise(resolve => { releaseRecheck = resolve; });
  const store = {
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'primary',
      autoPortalLogin: false,
      autoRecheckHours: 6,
      weeksToCollect: 1,
      language: 'en'
    }
  };
  shared.applyRawSettings(store.settings);

  try {
    mockChrome.storage.local.get = async keys => {
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, store[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(store, obj); };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => {
        await recheckGate;
        return null;
      },
      get: async () => null,
      update: async () => null,
      remove: async () => {}
    };
    mockChrome.scripting = { executeScript: async () => [{ result: null }] };

    const recheckPromise = bgRecheck.runSilentRecheck({ force: true, isBusy: () => false });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(bgRecheck.isRecheckInFlight(), true);

    const sendMsg = (msg, page) => new Promise(resolve => {
      messageListener(msg, { id: 'ext1', url: `chrome-extension://ext1/${page}` }, resolve);
    });

    const startRes = await sendMsg({ type: 'sync:start', kind: 'classes', weeks: [] }, 'collection.html');
    assert.deepEqual(startRes, { started: false, reason: 'busy' });

    const previewRes = await sendMsg({ type: 'sync:preview', kind: 'classes', weeks: [] }, 'collection.html');
    assert.match(previewRes.error, /already running|đang chạy/i);

    const purgeRes = await sendMsg({ type: 'sync:purge', scope: 'upcoming', kind: 'all' }, 'options.html');
    assert.match(purgeRes.error, /already running|đang chạy/i);

    const purgePreviewRes = await sendMsg({ type: 'sync:purgePreview', scope: 'upcoming', kind: 'all' }, 'options.html');
    assert.match(purgePreviewRes.error, /already running|đang chạy/i);

    releaseRecheck();
    await recheckPromise;
    assert.equal(bgRecheck.isRecheckInFlight(), false);

    // options.html can cancel an in-flight sync:purge via sync:cancel
    mockChrome.storage.session.get = async () => ({
      cachedAuth: {
        token: 'tok-purge',
        expiresAt: Date.now() + 600_000,
        clientId: '12345-test.apps.googleusercontent.com',
        scopes: ['https://www.googleapis.com/auth/calendar.events']
      }
    });
    globalThis.fetch = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    });

    const purgeJobPromise = sendMsg({ type: 'sync:purge', scope: 'all', kind: 'all' }, 'options.html');
    await new Promise(r => setTimeout(r, 15));
    const cancelRes = await sendMsg({ type: 'sync:cancel' }, 'options.html');
    assert.equal(cancelRes.cancelled, true);
    const purgedAfterCancel = await purgeJobPromise;
    assert(purgedAfterCancel.error, 'Cancelled purge should finish with error/abort');
  } finally {
    if (releaseRecheck) releaseRecheck();
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.session.get = prevSessionGet;
    globalThis.fetch = prevFetch;
  }
});

test('v8 Task 1: runSilentRecheck clears stale changes alert on 0 changes and bindNotificationClickHandler clears ! badge with onClearAlert=null', async () => {
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const { scrapers, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevWindows = mockChrome.windows;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevNotif = mockChrome.notifications;

  const mondayIso = (await import('../lib/dates.mjs')).mondayOfIso(shared.vietnamDate());
  const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
  const localStore = {
    settings: { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: false, weeksToCollect: 1 },
    cachedSchedule: {
      updatedAt: Date.now() - 3600_000,
      classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      exams: []
    },
    scheduleAlert: { kind: 'changes', total: 2, summary: '2 room changes', ts: Date.now() - 60_000 }
  };
  const focusedWindows = [];
  let notifClickListener = null;

  try {
    mockChrome.storage.local.get = async keys => {
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, localStore[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(localStore, obj); };
    mockChrome.storage.local.remove = async keys => { for (const k of [keys].flat()) delete localStore[k]; };
    const schedTab = { id: 95, windowId: 7, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async q => (q?.url?.includes('collection.html') ? [{ id: 96, windowId: 42 }] : []),
      create: async () => schedTab,
      get: async () => schedTab,
      update: async () => ({ id: 96, windowId: 42 }),
      remove: async () => {}
    };
    mockChrome.windows = {
      update: async (id, opts) => { focusedWindows.push({ id, opts }); }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          return [{
            result: {
              from: mondayIso,
              last: sundayIso,
              classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }]
            }
          }];
        }
        return [{ result: null }];
      }
    };

    // 1) Clean run (0 changes) clears prior scheduleAlert (kind: 'changes') and '!' badge
    currentBadgeText = '!';
    const res = await bgRecheck.runSilentRecheck({ force: true, isBusy: () => false });
    assert.equal(res.status, 'ok');
    assert.equal(res.changesCount, 0);
    assert.equal(localStore.scheduleAlert, undefined);
    assert.equal(currentBadgeText, '');

    // 2) bindNotificationClickHandler(null) clears '!' badge, removes alert, and focuses window
    localStore.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() };
    currentBadgeText = '!';
    mockChrome.notifications = {
      clear: async () => true,
      onClicked: { addListener(fn) { notifClickListener = fn; } }
    };
    const bound = bgRecheck.bindNotificationClickHandler(null);
    assert.equal(bound, true);
    assert.equal(typeof notifClickListener, 'function');
    await notifClickListener(bgRecheck.AUTO_RECHECK_NOTIF_ID);
    assert.equal(localStore.scheduleAlert, undefined);
    assert.equal(currentBadgeText, '');
    assert.deepEqual(focusedWindows, [{ id: 42, opts: { focused: true } }]);
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.windows = prevWindows;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.notifications = prevNotif;
  }
});

test('v8 Task 1: collectAllExamTabs resolves cleanly on AJAX/UpdatePanel update even if pendingTerm remains set', async () => {
  const { collector, scrapers } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;

  try {
    let examTerm = '136';
    let pollsAfterSwitch = 0;
    const examTab = { id: 97, url: 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx', status: 'complete' };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => examTab,
      get: async () => examTab,
      update: async () => examTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.scrapeExamSchedule) {
          if (examTerm === '137') pollsAfterSwitch++;
          const ajaxUpdated = pollsAfterSwitch >= 2;
          return [{
            result: {
              termId: examTerm,
              termName: ajaxUpdated ? 'HK2/2026-2027' : 'HK1/2026-2027',
              pendingTerm: examTerm === '137' ? '137' : '',
              kind: 'midterm',
              availableTabs: ['0'],
              exams: ajaxUpdated
                ? [{ name: 'Operating Systems', engName: 'OS', code: '503044', room: 'C202', group: 'Nhóm 2', start: '2027-03-15T08:00:00', duration: 60 }]
                : [{ name: 'Algorithms', engName: 'Algo', code: '502044', room: 'A707', group: 'Nhóm 1', start: '2026-11-10T08:00:00', duration: 60 }]
            }
          }];
        }
        if (func === scrapers.scrapePortalOptions) {
          return [{ result: { terms: [{ value: '136', label: 'HK1', selected: false }, { value: '137', label: 'HK2', selected: true }], weeks: [] } }];
        }
        if (func === scrapers.useExamTermControl) {
          examTerm = args[0];
          return [{ result: 'changed' }];
        }
        if (func === scrapers.useExamTabControl) return [{ result: 'active' }];
        return [{ result: null }];
      }
    };

    const ac = new AbortController();
    const guard = setTimeout(() => ac.abort(), 3000);
    try {
      const exams = await collector.collectAllExamTabs({
        termId: '137',
        onProgress: () => {},
        onStatus: () => {},
        showSurvey: () => {},
        signal: ac.signal,
        createdTabIds: new Set()
      });
      assert.equal(exams.length, 1);
      assert.equal(exams[0].termId, '137');
      assert.equal(exams[0].exams[0].code, '503044');
    } finally {
      clearTimeout(guard);
    }
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
  }
});

test('v8 Task 1: renderTemplate truncates Unicode code points cleanly and testCalendarConnection rejects missing/empty accessRole', async () => {
  const templates = await import('../lib/templates.mjs');
  const { bg, config } = await modPromise;

  // Safe Unicode code-point truncation (no broken UTF-16 surrogate half)
  assert.equal(templates.renderTemplate('{name}', { name: 'A😀B' }, { maxLen: 2 }), 'A😀');
  assert.equal(templates.renderTemplate('{name}\n{room}', { name: 'A😀', room: 'B' }, { maxLen: 2, multiline: true }), 'A😀');

  // testCalendarConnection rejects missing or empty accessRole
  const prevFetch = globalThis.fetch;
  const prevGet = mockChrome.storage.local.get;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevSessionSet = mockChrome.storage.session.set;
  try {
    mockChrome.storage.local.get = async () => ({
      settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary' }
    });
    mockChrome.storage.session.get = async () => ({
      cachedAuth: {
        token: 'tok-conn',
        expiresAt: Date.now() + 600_000,
        clientId: '12345-test.apps.googleusercontent.com',
        scopes: [config.SCOPE]
      }
    });
    mockChrome.storage.session.set = async () => {};

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ summary: 'Calendar Without Role', timeZone: 'Asia/Ho_Chi_Minh' })
    });
    await assert.rejects(() => bg.testCalendarConnection('primary'), /read-only|write/i);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ summary: 'Calendar Empty Role', timeZone: 'Asia/Ho_Chi_Minh', accessRole: '' })
    });
    await assert.rejects(() => bg.testCalendarConnection('primary'), /read-only|write/i);
  } finally {
    globalThis.fetch = prevFetch;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.storage.session.set = prevSessionSet;
  }
});

test('v8 Task 1: runSyncJob awaits terminal storage.local.set for syncStatus and syncJob before resolving', async () => {
  const { bg } = await modPromise;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevFetch = globalThis.fetch;

  const store = {
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'primary',
      upcomingOnly: false,
      language: 'en'
    }
  };
  let terminalStatusSettled = false;
  let terminalJobSettled = false;

  try {
    mockChrome.storage.local.get = async key => ({ [key]: store[key] });
    mockChrome.storage.local.set = async obj => {
      if (obj.syncStatus?.state === 'done' || obj.syncJob?.state === 'done') {
        await new Promise(r => setTimeout(r, 60));
        if (obj.syncStatus?.state === 'done') terminalStatusSettled = true;
        if (obj.syncJob?.state === 'done') terminalJobSettled = true;
      }
      Object.assign(store, obj);
    };
    mockChrome.storage.session.get = async () => ({
      cachedAuth: {
        token: 'tok-await',
        expiresAt: Date.now() + 600_000,
        clientId: '12345-test.apps.googleusercontent.com',
        scopes: ['https://www.googleapis.com/auth/calendar.events']
      }
    });
    globalThis.fetch = async (_url, opts) => {
      if (opts.method === 'GET') {
        return { ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) };
      }
      return { ok: true, status: 200, headers: new Map(), json: async () => ({ id: 'gcal_await_1' }) };
    };

    const res = await bg.runSyncJob('await-terminal-1', {
      kind: 'classWeek',
      range: { from: '2026-11-09', to: '2026-11-16' },
      events: [{
        key: '501042|PPLT|Nhóm 1|2026-11-09T06:50:00|2026-11-09T09:20:00',
        subjectKey: '501042|PPLT|Nhóm 1',
        body: {
          summary: 'PPLT', location: 'F307', colorId: '1',
          start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' }
        }
      }]
    });
    assert.equal(res.created, 1);
    assert.equal(terminalStatusSettled, true, 'runSyncJob must await terminal syncStatus storage.local.set');
    assert.equal(terminalJobSettled, true, 'runSyncJob must await terminal syncJob storage.local.set');
  } finally {
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.session.get = prevSessionGet;
    globalThis.fetch = prevFetch;
  }
});

test('v8 Task 1: collector retries null probe inspectTab during deadline and bounds isPortalRootUrl post-login stall', async () => {
  const { collector, scrapers, vault, shared } = await modPromise;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const prevGet = mockChrome.storage.local.get;
  const prevSet = mockChrome.storage.local.set;
  const prevRemove = mockChrome.storage.local.remove;
  const prevSessionGet = mockChrome.storage.session.get;
  const prevSessionSet = mockChrome.storage.session.set;
  const prevSessionRemove = mockChrome.storage.session.remove;

  const localData = {};
  const sessionData = {};
  const keyMap = new Map();

  try {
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

    // 1) Probe tab returns inspectTab === null on first poll, then valid schedule on second poll
    let probeInspects = 0;
    const probeTab = { id: 201, url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx', status: 'complete' };
    let removedProbe = false;
    mockChrome.tabs = {
      query: async () => [],
      create: async () => probeTab,
      get: async () => probeTab,
      update: async () => probeTab,
      remove: async () => { removedProbe = true; }
    };
    mockChrome.scripting = {
      executeScript: async ({ func }) => {
        if (func === scrapers.scrapeWeeklyCalendar) {
          probeInspects++;
          return [{ result: probeInspects >= 2 ? { from: '2026-11-09', last: '2026-11-15', classes: [] } : null }];
        }
        return [{ result: null }];
      }
    };
    shared.applyRawSettings({ autoPortalLogin: false });
    const landed = await collector.openTargetTab({
      targetPath: '/tkb2.aspx',
      targetPageKind: 'schedule',
      probeFn: scrapers.scrapeWeeklyCalendar,
      probeArgs: [true],
      onStatus: () => {},
      showSurvey: () => {},
      signal: new AbortController().signal,
      createdTabIds: new Set(),
      silent: true
    });
    assert.equal(landed.id, 201);
    assert.equal(probeInspects, 2);
    assert.equal(removedProbe, false);

    // 2) Post-login stall on isPortalRootUrl('/') is bounded by autoLoginSilentTimeoutMs
    await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
    shared.applyRawSettings({ autoPortalLogin: true, language: 'en' });
    const loginProbeTab = { id: 202, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    const portalTab = { id: 203, url: 'https://stdportal.tdtu.edu.vn/Login/Index', status: 'complete' };
    let createdPortal = false;
    mockChrome.tabs = {
      query: async () => (createdPortal ? [portalTab] : []),
      create: async ({ url }) => {
        if (url.includes('/tkb2.aspx')) return loginProbeTab;
        createdPortal = true;
        return portalTab;
      },
      get: async id => (id === loginProbeTab.id ? loginProbeTab : portalTab),
      update: async () => portalTab,
      remove: async () => {}
    };
    mockChrome.scripting = {
      executeScript: async ({ func, args = [] }) => {
        if (func === scrapers.useTimetableControl && args[0] === 'signIn') {
          return [{ result: true }]; // Stays stuck requiring sign-in even on '/'
        }
        if (func === scrapers.fillAndSubmitPortalLogin) {
          portalTab.url = 'https://stdportal.tdtu.edu.vn/';
          return [{ result: { status: 'submitted' } }];
        }
        return [{ result: null }];
      }
    };
    const ac = new AbortController();
    const guard = setTimeout(() => ac.abort(), 1500);
    try {
      await assert.rejects(
        () => collector.openTargetTab({
          targetPath: '/tkb2.aspx',
          targetPageKind: 'schedule',
          probeFn: scrapers.scrapeWeeklyCalendar,
          probeArgs: [true],
          onStatus: () => {},
          showSurvey: () => {},
          signal: ac.signal,
          createdTabIds: new Set(),
          autoLoginSilentTimeoutMs: 40,
          silent: true
        }),
        err => err && err.code === 'SILENT_AUTH_REQUIRED'
      );
    } finally {
      clearTimeout(guard);
    }
  } finally {
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    mockChrome.storage.local.get = prevGet;
    mockChrome.storage.local.set = prevSet;
    mockChrome.storage.local.remove = prevRemove;
    mockChrome.storage.session.get = prevSessionGet;
    mockChrome.storage.session.set = prevSessionSet;
    mockChrome.storage.session.remove = prevSessionRemove;
  }
});

test('v8 Task 1: withAuthRetry reads session cache once and dead executeExamSync is removed from sync-engine', async () => {
  const googleAuth = await import('../lib/google-auth.mjs');
  const { sync, config, shared } = await modPromise;
  assert.equal('executeExamSync' in sync, false, 'Dead executeExamSync must be removed from lib/sync-engine.mjs');

  const prevSessionGet = mockChrome.storage.session.get;
  let sessionGetCalls = 0;
  try {
    shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com' });
    mockChrome.storage.session.get = async () => {
      sessionGetCalls++;
      return {
        cachedAuth: {
          token: 'single-read-tok',
          expiresAt: Date.now() + 600_000,
          clientId: '12345-test.apps.googleusercontent.com',
          scopes: [config.SCOPE]
        }
      };
    };
    const usedTok = await googleAuth.withAuthRetry(async tok => tok, { silent: true });
    assert.equal(usedTok, 'single-read-tok');
    assert.equal(sessionGetCalls, 1, 'withAuthRetry should only read cached auth once per attempt');
  } finally {
    mockChrome.storage.session.get = prevSessionGet;
  }
});

test('v8 Task 1: getAlarmCompat falls back to callback form on Chrome 105-110 for syncFreshnessAlarm and syncAutoRecheckAlarm', async () => {
  const { bg } = await modPromise;
  const bgRecheck = await import('../lib/bg-recheck.mjs');
  const prevGet = mockChrome.storage.local.get;
  const prevAlarms = mockChrome.alarms;

  const existingAlarms = new Map();
  const created = [];
  let settingsObj = { freshnessDays: 7, autoRecheckHours: 6 };

  try {
    mockChrome.storage.local.get = async () => ({ settings: settingsObj });
    // Simulate Chrome 105-110 chrome.alarms.get(name, callback) that throws synchronously if callback is omitted
    mockChrome.alarms = {
      get(name, cb) {
        if (typeof cb !== 'function') {
          throw new TypeError("Invocation of form alarms.get(string) doesn't match definition alarms.get(string, function)");
        }
        queueMicrotask(() => cb(existingAlarms.get(name)));
      },
      create(name, info) {
        created.push({ name, info });
        existingAlarms.set(name, { name, periodInMinutes: info.periodInMinutes });
      },
      clear(name, cb) {
        existingAlarms.delete(name);
        if (typeof cb === 'function') queueMicrotask(() => cb(true));
      },
      onAlarm: prevAlarms.onAlarm
    };

    // 1) Initial calls succeed via callback fallback and create alarms
    const freshRes1 = await bg.syncFreshnessAlarm();
    const recheckRes1 = await bgRecheck.syncAutoRecheckAlarm();
    assert.deepEqual(freshRes1, { scheduled: true, periodInMinutes: 360 });
    assert.deepEqual(recheckRes1, { scheduled: true, periodInMinutes: 360 });
    assert.equal(created.length, 2);

    // 2) Subsequent calls see existing alarms via callback fallback and skip redundant alarms.create()
    created.length = 0;
    const freshRes2 = await bg.syncFreshnessAlarm();
    const recheckRes2 = await bgRecheck.syncAutoRecheckAlarm();
    assert.equal(freshRes2.scheduled, true);
    assert.equal(recheckRes2.scheduled, true);
    assert.equal(created.length, 0, 'Matching alarms fetched via callback fallback must not be recreated');

    // 3) Changed period triggers recreate
    settingsObj = { freshnessDays: 7, autoRecheckHours: 12 };
    const recheckRes3 = await bgRecheck.syncAutoRecheckAlarm();
    assert.deepEqual(recheckRes3, { scheduled: true, periodInMinutes: 720 });
    assert.equal(created.length, 1);
    assert.equal(created[0].info.periodInMinutes, 720);
  } finally {
    mockChrome.storage.local.get = prevGet;
    mockChrome.alarms = prevAlarms;
  }
});

test('v8 Task 2: formatScheduleDiffDetails in analytics.mjs formats room, period, absent, makeup, added, and removed', async () => {
  const { analytics, i18n } = await modPromise;
  assert.equal(typeof analytics.formatScheduleDiffDetails, 'function', 'analytics.mjs must export pure DOM-free formatScheduleDiffDetails');
  i18n.setCurrentLanguage('en');

  const diff = {
    roomChanges: [{ name: 'A' }, { name: 'B' }],
    periodChanges: [{ name: 'C' }],
    newlyAbsent: [{ name: 'D' }],
    newlyMakeup: [{ name: 'E' }],
    added: [{ name: 'F' }, { name: 'G' }],
    removed: [{ name: 'H' }],
    totalChanges: 8
  };
  const summary = analytics.formatScheduleDiffDetails(diff, i18n.tr);
  assert.match(summary, /2 room changes/);
  assert.match(summary, /1 time change/);
  assert.match(summary, /1 cancelled/);
  assert.match(summary, /1 makeup/);
  assert.match(summary, /2 added/);
  assert.match(summary, /1 removed/);

  // Only periodChanges + added + removed (previously dropped by collection-views)
  const partial = {
    roomChanges: [],
    periodChanges: [{ name: 'P' }],
    newlyAbsent: [],
    newlyMakeup: [],
    added: [{ name: 'N' }],
    removed: [{ name: 'R' }],
    totalChanges: 3
  };
  const partialSummary = analytics.formatScheduleDiffDetails(partial, i18n.tr);
  assert.match(partialSummary, /1 time change/);
  assert.match(partialSummary, /1 added/);
  assert.match(partialSummary, /1 removed/);
  assert.equal(analytics.formatScheduleDiffDetails({ totalChanges: 0 }, i18n.tr), '');
});

test('v8 Task 2: attachFloatingPopover clamps bottom viewport (top + height <= vh - 10) and cleans up listeners', async () => {
  const { scheduleUi } = await modPromise;
  assert.equal(typeof scheduleUi.attachFloatingPopover, 'function', 'schedule-ui.mjs must export attachFloatingPopover');
  assert.equal(typeof scheduleUi.recoverExpiredSyncJob, 'function', 'schedule-ui.mjs must export recoverExpiredSyncJob');
  assert.equal(typeof scheduleUi.newJobId, 'function', 'schedule-ui.mjs must export newJobId');

  const id1 = scheduleUi.newJobId('job');
  const id2 = scheduleUi.newJobId('job');
  assert.match(id1, /^job-/);
  assert.notEqual(id1, id2, 'newJobId must produce unique IDs even within the same millisecond');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const docListeners = {};
  const winListeners = {};
  globalThis.document = {
    addEventListener(type, fn, capture) { (docListeners[type] ||= []).push({ fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn, capture) {
      docListeners[type] = (docListeners[type] || []).filter(e => e.fn !== fn || e.capture !== Boolean(capture));
    }
  };
  globalThis.window = {
    innerWidth: 400,
    innerHeight: 500,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); }
  };

  try {
    let closedCount = 0;
    const popover = {
      hidden: false,
      offsetWidth: 260,
      offsetHeight: 160,
      style: { left: '', top: '' },
      contains: () => false
    };
    const fp = scheduleUi.attachFloatingPopover({
      popover,
      onClose: () => { closedCount++; popover.hidden = true; }
    });

    // Anchor near bottom where neither below nor flipped above would fit without clamping
    const anchorBelow = {
      getBoundingClientRect: () => ({ left: 300, top: 480, bottom: 520, right: 360 }),
      contains: () => false
    };
    fp.arm();
    fp.position(anchorBelow);
    const top1 = Number.parseFloat(popover.style.top);
    const left1 = Number.parseFloat(popover.style.left);
    assert(top1 >= 10, `Expected top >= 10, got ${top1}`);
    assert(top1 + popover.offsetHeight <= 500 - 10, `Expected top (${top1}) + height (${popover.offsetHeight}) <= 490`);
    assert(left1 + popover.offsetWidth <= 400 - 10, `Expected left (${left1}) + width (${popover.offsetWidth}) <= 390`);

    // Anchor far off bottom (rect.top = 700 > vh) — must still clamp top + height <= vh - 10
    const anchorOffscreen = {
      getBoundingClientRect: () => ({ left: 20, top: 700, bottom: 730, right: 80 }),
      contains: () => false
    };
    fp.position(anchorOffscreen);
    const top2 = Number.parseFloat(popover.style.top);
    assert(top2 >= 10 && top2 + popover.offsetHeight <= 500 - 10, `Expected clamped top (${top2}) + height <= 490`);

    // Escape closes popover
    for (const { fn } of (docListeners.keydown || [])) fn({ key: 'Escape', preventDefault() {} });
    assert.equal(closedCount, 1);

    fp.destroy();
    assert.equal((docListeners.click || []).length, 0);
    assert.equal((docListeners.keydown || []).length, 0);
    assert.equal((docListeners.scroll || []).length, 0);
    assert.equal((winListeners.resize || []).length, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('v8 Task 2: recoverExpiredSyncJob returns boolean, collection-scope resets startWeek on term change & syncs weeksToCollect', async () => {
  const { scheduleUi } = await modPromise;
  const { createCollectionScopeController } = await import('../lib/collection-scope.mjs');
  const prevSet = mockChrome.storage.local.set;
  const written = [];
  try {
    mockChrome.storage.local.set = async obj => { written.push(obj); };
    assert.equal(scheduleUi.recoverExpiredSyncJob(null), false);
    assert.equal(scheduleUi.recoverExpiredSyncJob({ state: 'running', leaseUntil: Date.now() + 60000 }), false);
    assert.equal(scheduleUi.recoverExpiredSyncJob({ jobId: 'j1', state: 'running', leaseUntil: Date.now() - 1000 }), true);
    assert.equal(written.length, 1);
    assert.equal(written[0].syncJob.state, 'error');
    assert.equal(written[0].syncJob.leaseUntil, 0);
  } finally {
    mockChrome.storage.local.set = prevSet;
  }

  const listeners = {};
  const makeSelect = value => ({
    value,
    dataset: {},
    disabled: false,
    hidden: false,
    addEventListener(type, fn) { (listeners[type] ||= []).push({ target: this, fn }); },
    replaceChildren() {}
  });
  const termSelect = makeSelect('20261');
  const startWeekSelect = makeSelect('2026-11-16');
  const scopeWeeksInput = { value: '2', disabled: false, hidden: false };
  const settingsObj = { weeksToCollect: 3 };
  const scopeCtrl = createCollectionScopeController({
    els: { termSelect, startWeekSelect, scopeWeeksInput },
    getMode: () => 'classes',
    getSettings: () => settingsObj,
    isBusy: () => false
  });
  assert.equal(scopeWeeksInput.value, '3');

  scopeCtrl.hydrateSnapshot({ selectedTermId: { classes: '20261', exams: '' }, selectedStartIso: '2026-11-16', scopeWeeksCount: 5 });
  assert.equal(scopeWeeksInput.value, '5');

  // Changing termSelect immediately clears startWeekSelect.value to ''
  termSelect.value = '20262';
  for (const l of (listeners.change || [])) {
    if (l.target === termSelect) l.fn();
  }
  assert.equal(startWeekSelect.value, '');
  assert.equal(scopeCtrl.getRequestScope('classes').startIso, null);
  assert.equal(scopeCtrl.getRequestScope('classes').termId, '20262');

  // syncWeeksFromSettings updates input from SETTINGS.weeksToCollect
  settingsObj.weeksToCollect = 8;
  scopeCtrl.syncWeeksFromSettings();
  assert.equal(scopeWeeksInput.value, '8');
});
