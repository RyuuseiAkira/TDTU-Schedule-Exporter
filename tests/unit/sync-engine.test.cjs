// tests/unit/sync-engine.test.cjs — computeClassSyncPlan, Job Protocol, sync-runner, 401/429 retry, purge, history ring buffer, calendar list/create/test, freshness alarm + Chrome 105-110 alarms.get compat.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, getAlarmCalls, getBadgeText, setBadgeText } = installChromeMock();

const modPromise = (async () => {
  const config = await import('../../lib/config.mjs');
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const exp = await import('../../lib/export.mjs');
  const sync = await import('../../lib/sync-engine.mjs');
  const bg = await import('../../background.js');
  return { config, settings, shared, exp, sync, bg };
})();

test('sync validation rejects rollover dates and accepts leap days', async () => {
  const { sync } = await modPromise;
  for (const date of ['2026-02-29T06:50:00', '2026-04-31T06:50:00', '2026-11-12T24:00:00']) {
    assert.equal(sync.validDateTime(date), false);
  }
  assert.equal(sync.validDateTime('2028-02-29T06:50:00'), true);
  assert.equal(sync.validRange({ from: '2026-02-30', to: '2026-03-05' }), null);
  assert.deepEqual(sync.validRange({ from: '2026-11-09', to: '2026-11-16' }), { from: '2026-11-09', to: '2026-11-16' });
});

test('exam sync removes events only from the requested semester and exam tab', async () => {
  const { sync } = await modPromise;
  const exam = (id, tdtuTerm, tdtuExamKind) => ({
    id, status: 'confirmed',
    extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'exam', tdtuTerm, tdtuExamKind } }
  });
  const options = {
    rawEvents: [], termId: '136', examKind: 'final',
    apiCall: async () => ({ items: [exam('matching', '136', 'final'), exam('other-term', '137', 'final'), exam('midterm', '136', 'midterm')] })
  };
  const plan = await sync.planExamSync({ ...options, complete: true });
  assert.deepEqual(plan.remove, ['matching']);
  assert.deepEqual((await sync.planExamSync(options)).remove, []);
});

test('exam sync preserves the existing event when an earlier exam changes its sequence number', async () => {
  const { sync } = await modPromise;
  const { sanitizeExamSchedule } = await import('../../lib/scrapers.mjs');
  const exams = (...dates) => sanitizeExamSchedule({
    termId: '136', kind: 'final', complete: true,
    exams: dates.map(date => ({
      name: 'Databases', code: '501042', group: '1', start: `2026-12-${date}T08:00:00`, duration: 60
    }))
  }).exams;
  const [saved] = exams(16);
  const old = {
    id: 'original', status: 'confirmed', summary: saved.name, colorId: '1', description: 'Exam notes',
    start: { dateTime: saved.start + '+07:00' }, end: { dateTime: saved.end + '+07:00' },
    extendedProperties: { private: {
      tdtuApp: 'schedule-exporter', tdtuKind: 'exam', tdtuKey: saved.key, tdtuTerm: '136', tdtuExamKind: 'final'
    } }
  };
  const plan = (dates, complete = true) => sync.planExamSync({
    termId: '136', examKind: 'final', complete,
    rawEvents: exams(...dates).map(exam => ({
      key: exam.key, body: {
        summary: exam.name, colorId: '1', start: { dateTime: exam.start }, end: { dateTime: exam.end }
      }
    })),
    apiCall: async (_method, path) => {
      if (path.startsWith('?')) return { items: [old] };
      throw Object.assign(new Error('Not found'), { status: 404 });
    }
  });
  const inserted = await plan([14, 16]);
  assert.equal(inserted.create[0].body.start.dateTime, '2026-12-14T08:00:00');
  assert.equal(inserted.patch[0].body.start.dateTime, saved.start);
  assert.equal(inserted.patch[0].id, old.id);
  assert.equal(Object.hasOwn(inserted.patch[0].body, 'description'), false);
  assert.deepEqual(inserted.remove, []);
  const moved = await plan([17]);
  assert.equal(moved.patch[0].id, old.id);
  assert.equal(moved.patch[0].body.start.dateTime, '2026-12-17T08:00:00');
  await assert.rejects(plan([14, 17]), /Several exam changes/);
  const partial = await plan([14], false);
  assert.deepEqual(partial.patch, []);
  assert.deepEqual(partial.remove, []);
  assert.equal(partial.create.length, 1);
});

test('changing either destination makes the corresponding collection pending again', async () => {
  const { createCollectionSync } = await import('../../lib/collection-sync.mjs');
  const settings = { calendarId: 'primary', examCalendarId: 'exams@example.com' };
  const tabs = [{ termId: '136', kind: 'final', complete: true, exams: [] }];
  const weeks = [{ range: { from: '2026-12-14', to: '2026-12-21' }, classes: [] }];
  let mode = 'classes';
  const ctrl = createCollectionSync({ getMode: () => mode, getWeeks: () => weeks, getExamTabs: () => tabs, getSettings: () => settings });
  const classPayload = ctrl.buildPendingRequest('').pending[0].payload;
  mode = 'exams';
  const examPayload = ctrl.buildPendingRequest('').pending[0].payload;
  ctrl.hydrateSyncedPayloads({ syncedClassPayloads: [[0, JSON.stringify(classPayload)]], syncedExamPayloads: [[0, JSON.stringify(examPayload)]] });
  settings.calendarId = 'classes@example.com';
  assert.equal(ctrl.isWeekSynced(0, ''), false);
  assert.equal(ctrl.isExamTabSynced(0, ''), true);
  settings.examCalendarId = 'new-exams@example.com';
  assert.equal(ctrl.buildPendingRequest('').pending.length, 1);
});

test('Calendar create retries keep the same ID and reconcile a committed insert', async () => {
  const { sync } = await modPromise;
  const plan = await sync.planClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: [{
      key: 'class-key',
      body: { summary: 'Class', colorId: '1', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
    }],
    apiCall: async () => ({ items: [] })
  });
  const inserted = new Map();
  const attempts = [];
  const fetch = async (url, { method, body }) => {
    if (method === 'GET') return Response.json(inserted.get(new URL(url).pathname.split('/').at(-1)));
    assert.equal(method, 'POST');
    const event = JSON.parse(body);
    assert.match(event.id, /^[a-f0-9]{32}$/);
    attempts.push(event.id);
    if (inserted.has(event.id)) return Response.json({}, { status: 409 });
    inserted.set(event.id, { ...event, status: 'confirmed' });
    return Response.json({}, { status: 503, headers: { 'Retry-After': '0' } });
  };

  const result = await sync.applySyncPlan(plan, (...args) => sync.calendarRequest(fetch, 'primary', 'mock-token', ...args));
  assert.equal(result.created, 1);
  assert.equal(inserted.size, 1);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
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
      getListeners().messageListener(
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
      getListeners().messageListener(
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
      getListeners().messageListener(
        { type: 'sync:start', awaitResult: true, jobId: 'cancel-me', kind: 'classes', weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, events }] },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    await new Promise(r => setTimeout(r, 30));
    const busy = await new Promise(resolve => {
      getListeners().messageListener(
        { type: 'sync:start' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, resolve
      );
    });
    assert.deepEqual(busy, { started: false, reason: 'busy', jobId: 'cancel-me' });
    const cancelAck = await new Promise(resolve => {
      getListeners().messageListener(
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
    const past = await sync.planClassSync({ rawEvents: [], rawRange: { from: '2026-11-23', to: '2026-11-30' }, cutoff: '2026-12-03', apiCall });
    await sync.applySyncPlan(past, apiCall);
    assert.equal(requests.length, 0);
    const mixed = await sync.planClassSync({ rawEvents: [], rawRange: { from: '2026-11-30', to: '2026-12-07' }, cutoff: '2026-12-03', apiCall });
    await sync.applySyncPlan(mixed, apiCall);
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
  const otherMove = { ...incoming[0], key: 'another-class' };
  const otherEvent = { ...existing[0], id: 'another-event' };
  assert.throws(() => sync.computeClassSyncPlan({
    items: [...incoming, otherMove],
    legacyIds: [],
    existingMap: new Map([...existing, otherEvent].map(event => [event.id, event]))
  }), /Several class changes/);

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

test('a failed sync records Calendar writes that finished first', async t => {
  const { bg, config } = await modPromise;
  const storage = { settings: {
    schemaVersion: config.SETTINGS_SCHEMA_VERSION,
    clientId: '12345-test.apps.googleusercontent.com', upcomingOnly: false, language: 'en'
  } };
  t.mock.method(mockChrome.storage.local, 'get', async key => ({ [key]: storage[key] }));
  t.mock.method(mockChrome.storage.local, 'set', async values => Object.assign(storage, values));
  t.mock.method(mockChrome.storage.session, 'get', async () => ({ cachedAuth: {
    token: 'test', scopes: [config.SCOPE], clientId: storage.settings.clientId, expiresAt: Date.now() + 60000
  } }));
  let firstWritten;
  const first = new Promise(resolve => { firstWritten = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, { method, body }) => {
    if (method === 'GET') return Response.json({ items: [] });
    const event = JSON.parse(body);
    if (event.summary === 'First') return { ok: true, json: async () => {
      firstWritten();
      return event;
    } };
    await first;
    return Response.json({}, { status: 400 });
  });
  const event = name => ({
    key: name, body: { summary: name, colorId: '1', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
  });
  const result = await bg.runSyncJob('partially-written', {
    kind: 'classWeek', range: { from: '2026-11-09', to: '2026-11-16' }, events: [event('First'), event('Fails')]
  });
  assert.match(result.error, /HTTP 400/);
  assert.equal(result.created, 1);
  assert.deepEqual(result.completedIndices, []);
  assert.equal(storage.syncHistory[0].counts.created, 1);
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
      extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: keyA, tdtuDescription: 'v1:Note 1' } }
    }]
  ]);
  const plan = sync.computeClassSyncPlan({ items: prep.items, legacyIds, existingMap, allowDelete: true, cutoff: '' });
  assert.equal(plan.breakdown.room, 1);
  assert.equal(plan.breakdown.note, 1);
  assert.equal(plan.itemDiffs[keyA].status, 'updated');
  assert.deepEqual(plan.itemDiffs[keyA].changes, ['room', 'note']);
  assert.equal(plan.itemDiffs[keyA].prevLocation, 'F301');
  assert.equal(plan.itemDiffs[keyB].status, 'new');
  existingMap.get('gcal_a').description += '\nBring printed homework';
  const edited = sync.computeClassSyncPlan({ items: prep.items, legacyIds, existingMap });
  assert.equal(edited.patch[0].body.description, undefined);
  assert.equal(edited.breakdown.note, 0);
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
  let newExam = [];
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
            { id: 'gcal_exam_1', status: 'confirmed', summary: 'Thi: Algo', start: { dateTime: '2026-12-20T08:00:00+07:00' }, extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'exam' } } },
            ...newExam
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
    const denied = getListeners().messageListener({ type: 'sync:purge', scope: 'all', kind: 'all' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {});
    assert.equal(denied, false);

    const preview = await bg.scanSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal(preview.total, 2);
    assert.equal(preview.classes, 1);
    assert.equal(preview.exams, 1);

    const execute = () => bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all', perCalendar: preview.perCalendar });
    newExam = [{ id: 'gcal_exam_2', status: 'confirmed', extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'exam' } } }];
    await assert.rejects(execute, /reviewed events changed/);
    assert.deepEqual(deletedCalls, []);
    newExam = [];
    const purged = await execute();
    assert.equal(purged.deleted, 2);
    assert.equal(deletedCalls.some(u => u.includes('personal_event_1')), false);
    assert.equal(deletedCalls.some(u => u.includes('personal_exam_note')), false);
    assert.equal(deletedCalls.some(u => u.includes('tdtu' + '1'.repeat(40))), true);
    assert.equal(deletedCalls.some(u => u.includes('gcal_exam_1')), true);
  } finally {
    globalThis.fetch = realFetch;
  }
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

    await bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all', perCalendar: [{ calendarId: 'primary', eventIds: [] }] });
    assert.equal(localData.syncHistory[0].action, 'purge');
    assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);
  } finally {
    globalThis.fetch = realFetch;
  }

  // history:clear rejects non-options sender, accepts options.html
  const deniedClear = getListeners().messageListener({ type: 'history:clear' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {});
  assert.equal(deniedClear, false);
  assert.equal(localData.syncHistory.length, config.MAX_SYNC_HISTORY);

  const clearedRes = await new Promise(resolve => {
    getListeners().messageListener({ type: 'history:clear' }, { id: 'ext1', url: 'chrome-extension://ext1/options.html' }, resolve);
  });
  assert.equal(clearedRes.cleared, true);
  assert.equal('syncHistory' in localData, false);

  // The shared alarm handles stale schedules and exam reminders.
  const alarmCalls = getAlarmCalls();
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
  assert.equal(getBadgeText(), '•');

  // Fresh cache clears scheduleAlert + '•' badge
  localData.cachedSchedule = { updatedAt: nowMs - 2 * 86400000, classes: [], exams: [] };
  const freshRes = await bg.checkScheduleFreshness(nowMs);
  assert.equal(freshRes.stale, false);
  assert.equal('scheduleAlert' in localData, false);
  assert.equal(getBadgeText(), '');

  localData.settings.freshnessDays = 0;
  assert.equal((await bg.syncFreshnessAlarm()).scheduled, true);
  assert.equal(alarmCalls.cleared.includes('tdtu-freshness-check'), false);
  localData.cachedSchedule.updatedAt = nowMs - 9 * 86400000;
  assert.equal((await bg.checkScheduleFreshness(nowMs)).stale, false);
  localData.cachedSchedule.exams = [{ name: 'Exam', start: '2026-12-16T08:00:00', end: '2026-12-16T09:00:00' }];
  assert.equal((await bg.checkScheduleFreshness(nowMs)).kind, 'exam-tomorrow');
});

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
        extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: item.key, tdtuSubject: item.subjectKey,
          tdtuDescription: 'v1:' + (item.body.description || '') } }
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
  const googleAuth = await import('../../lib/google-auth.mjs');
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
    const { perCalendar } = await bg.scanSyncedEvents({ scope: 'all', kind: 'all' });
    await assert.rejects(() => bg.executePurgeSyncedEvents({ scope: 'all', kind: 'all', perCalendar }), /HTTP 403/);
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
  const googleAuth = await import('../../lib/google-auth.mjs');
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
    assert.equal(getListeners().messageListener({ type: 'calendar:create', summary: 'TDTU Schedule' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {}), false);
    assert.equal(getListeners().messageListener({ type: 'calendar:create', summary: 'TDTU Schedule' }, { id: 'ext1', url: 'chrome-extension://ext1/collection.html' }, () => {}), false);
    assert.equal(fetchCalls.length, 0);

    // options.html sender triggers calendar creation
    const res = await new Promise(resolve => {
      const asyncFlag = getListeners().messageListener(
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
    setBadgeText('');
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
    assert.equal(getBadgeText(), '!');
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
    assert.equal(getBadgeText(), '');

    // Sync error '!' badge without an exam-tomorrow scheduleAlert must NOT be cleared
    setBadgeText('!');
    await bg.checkScheduleFreshness(afterExam);
    assert.equal(getBadgeText(), '!');
    setBadgeText('');
  } finally {
    mockChrome.storage.local = prevLocal;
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
    const ret = getListeners().messageListener(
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

test('v8 Task 1: syncFreshnessAlarm & syncAutoRecheckAlarm skip recreate when period matches and recreate on period change', async () => {
  const { bg } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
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
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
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
      getListeners().messageListener(msg, { id: 'ext1', url: `chrome-extension://ext1/${page}` }, resolve);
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

    const purgeJobPromise = sendMsg({
      type: 'sync:purge', scope: 'all', kind: 'all', perCalendar: [{ calendarId: 'primary', eventIds: [] }]
    }, 'options.html');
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

test('v8 Task 1: renderTemplate truncates Unicode code points cleanly and testCalendarConnection rejects missing/empty accessRole', async () => {
  const templates = await import('../../lib/templates.mjs');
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

test('v8 Task 1: withAuthRetry reads session cache once and dead executeExamSync is removed from sync-engine', async () => {
  const googleAuth = await import('../../lib/google-auth.mjs');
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
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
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
