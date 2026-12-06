// tests/core-regression.test.cjs — v3 regression & unit suite using native ES module imports.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');

let messageListener = null;
const mockChrome = {
  runtime: {
    id: 'ext1',
    getURL: p => 'chrome-extension://ext1/' + p,
    onInstalled: { addListener() {} },
    onMessage: { addListener(fn) { messageListener = fn; } }
  },
  action: { setBadgeText() {} },
  identity: {
    getRedirectURL: () => 'https://demo.chromiumapp.org/',
    launchWebAuthFlow: async () => ''
  },
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: { get: async () => ({}), set: async () => {}, remove: async () => {} }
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
  const bg = await import('../background.js');
  return { config, settings, shared, i18n, scrapers, exp, sync, analytics, bg };
})();

test('Schema v4 migrates legacy subjectColors/subjectNames cleanly and rejects prototype pollution', async () => {
  const { settings } = await modPromise;
  for (const key of ['constructor', '__proto__', 'toString']) {
    assert.equal(settings.lookupColor(key), null);
  }
  assert.equal(settings.lookupColor('11').id, '11');

  const legacy = JSON.parse('{"subjectColors":{"ttsh01":"peacock","D02031":"tomato","__proto__":"grape"},"subjectNames":{"ttsh01":"Sinh hoạt","ORPHAN":"Should drop"}}');
  const clean = settings.sanitizeSettings(legacy);
  assert.equal(clean.schemaVersion, 4);
  assert.deepEqual(clean.subjects.TTSH01, { color: 'peacock', name: 'Sinh hoạt' });
  assert.deepEqual(clean.subjects.D02031, { color: 'tomato', name: '' });
  assert.equal('ORPHAN' in clean.subjects, false);
  assert.equal(settings.colorForClass({ code: 'ttsh01' }, clean).id, '7');
  assert.equal(settings.colorForClass({ code: 'd02031' }, clean).id, '11');
  assert.equal(settings.colorForClass({ code: 'toString' }, clean).assigned, false);
});

test('Settings JSON export strips clientId and imports both v2 and v4 backups', async () => {
  const { settings } = await modPromise;
  const exported = settings.buildExportableSettings({
    clientId: 'secret-123.apps.googleusercontent.com',
    calendarId: 'tdtu@group.calendar.google.com',
    examCalendarId: 'tdtu-exams@group.calendar.google.com',
    titleFormat: 'code-vi',
    classReminder: '15',
    examReminder: '60',
    weeksToCollect: 16,
    subjects: { '501042': { color: 'banana', name: 'PPLT', reminder: '30' } }
  });
  assert.equal(exported.version, 4);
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

  // Legacy v2 backup JSON auto-migrates cleanly on import
  const legacyBackup = JSON.stringify({
    version: 2,
    settings: { subjectColors: { '502044': 'sage' }, subjectNames: { '502044': 'Computer Org' }, weeksToCollect: 5 }
  });
  const importedV2 = settings.parseImportedSettings(legacyBackup, 'keep-id.apps.googleusercontent.com');
  assert.equal(importedV2.schemaVersion, 4);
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
});
