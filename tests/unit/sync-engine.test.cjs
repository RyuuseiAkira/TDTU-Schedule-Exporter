// tests/unit/sync-engine.test.cjs — computeClassSyncPlan, Job Protocol, sync-runner, 401/429 retry, purge, history ring buffer, calendar list/create/test, freshness alarm + Chrome 123+ platform APIs.
const fs = require('node:fs');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, getAlarmCalls, getBadgeText, setBadgeText, reset } = installChromeMock();

const modPromise = (async () => {
  const config = await import('../../lib/config.mjs');
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const exp = await import('../../lib/export.mjs');
  const sync = await import('../../lib/sync-engine.mjs');
  const googleAuth = await import('../../lib/google-auth.mjs');
  const bg = await import('../../background.js');
  return { config, settings, shared, exp, sync, googleAuth, bg };
})();

beforeEach(async () => {
  const { shared, googleAuth } = await modPromise;
  reset();
  shared.applyRawSettings(null);
  await googleAuth.clearCachedToken();
});

afterEach(async () => {
  const { shared, googleAuth } = await modPromise;
  reset();
  shared.applyRawSettings(null);
  await googleAuth.clearCachedToken();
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
  await assert.rejects(sync.planExamSync({ ...options, complete: false, rawEvents: [{ key: '136|final|CS||1' }] }), /exam|thi/i);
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
  tabs.unshift({ ...tabs[0], complete: false });
  assert.deepEqual(ctrl.buildPendingRequest('').pending.map(p => p.index), [1]);
  tabs.shift();
  ctrl.hydrateSyncedPayloads({ syncedClassPayloads: [[0, JSON.stringify(classPayload)]], syncedExamPayloads: [[0, JSON.stringify(examPayload)]] });
  settings.calendarId = 'classes@example.com';
  assert.equal(ctrl.isWeekSynced(0, ''), false);
  assert.equal(ctrl.isExamTabSynced(0, ''), true);
  settings.examCalendarId = 'new-exams@example.com';
  assert.equal(ctrl.buildPendingRequest('').pending.length, 1);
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
        json: async () => ({ items: [{ id: staleId, status: 'confirmed', summary: 'Old', start: { dateTime: '2026-11-10T07:30:00+07:00' } }] })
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
    const pastPlan = await sync.planClassSync({ rawEvents: [], rawRange: { from: '2026-11-23', to: '2026-11-30' }, cutoff: '2026-12-03', apiCall });
    await sync.applySyncPlan(pastPlan, apiCall);
    assert.equal(requests.length, 0);
    const curPlan = await sync.planClassSync({ rawEvents: [], rawRange: { from: '2026-11-30', to: '2026-12-07' }, cutoff: '2026-12-03', apiCall });
    await sync.applySyncPlan(curPlan, apiCall);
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
  mockChrome.storage.local.get = async () => ({
    settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', language: 'en' }
  });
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
    const denied = getListeners().messageListener({ type: 'sync:purge', scope: 'all', kind: 'all' }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, () => {});
    assert.equal(denied, false);

    const preview = await bg.scanSyncedEvents({ scope: 'all', kind: 'all' });
    assert.equal(preview.total, 2);
    assert.equal(preview.classes, 1);
    assert.equal(preview.exams, 1);

    const stale = structuredClone(preview.perCalendar);
    stale[0].eventIds[0] = 'different-event';
    await assert.rejects(bg.executePurgeSyncedEvents({ scope: 'all', perCalendar: stale }), /scan again/i);
    assert.equal(deletedCalls.length, 0);
    const purged = await bg.executePurgeSyncedEvents({ scope: 'all', perCalendar: preview.perCalendar });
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

    const { perCalendar } = await bg.scanSyncedEvents({ scope: 'all' });
    await bg.executePurgeSyncedEvents({ scope: 'all', perCalendar });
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

  // syncFreshnessAlarm schedules when freshnessDays > 0 and clears when 0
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

  // Disabling freshnessDays clears alarm and stale alert
  localData.settings.freshnessDays = 0;
  const unscheduled = await bg.syncFreshnessAlarm();
  assert.equal(unscheduled.scheduled, false);
  assert.equal(alarmCalls.cleared.includes('tdtu-freshness-check'), true);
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
  const sharedWeek = existingMap.get(inRangeStaleId);
  sharedWeek.extendedProperties = { private: {
    tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuSubject: prep.items[0].subjectKey
  } };
  const partial = await sync.planClassSync({
    prepared: { ...prep, complete: false },
    apiCall: async () => ({ items: [sharedWeek] })
  });
  assert.deepEqual(partial.remove, []);
  assert.deepEqual(partial.patch, []);
  assert.equal(partial.counts.created, 1);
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
    const { perCalendar } = await bg.scanSyncedEvents({ scope: 'all' });
    await assert.rejects(() => bg.executePurgeSyncedEvents({ scope: 'all', perCalendar }), /HTTP 403/);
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
  const prevSessionSet = mockChrome.storage.session.set;
  const prevFetch = globalThis.fetch;

  assert.equal(typeof bgRecheck.isRecheckInFlight, 'function');
  assert.equal(bgRecheck.isRecheckInFlight(), false);

  let releaseRecheck = null;
  const recheckGate = new Promise(resolve => { releaseRecheck = resolve; });
  const store = {
    tdtuDeviceId: 'dev-recheck-mutex',
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      calendarId: 'primary',
      autoPortalLogin: false,
      autoRecheckHours: 6,
      weeksToCollect: 1,
      language: 'en'
    }
  };
  const recheckSession = {
    tdtuApiSession: {
      token: 'tok-recheck-mutex',
      mssv: '52200123',
      fullName: 'NGUYEN VAN A',
      email: '52200123@student.tdtu.edu.vn',
      hasSecondMajor: false,
      authenticatedAt: Date.now()
    }
  };
  shared.applyRawSettings(store.settings);

  try {
    mockChrome.storage.local.get = async keys => {
      if (typeof keys === 'string') return { [keys]: store[keys] };
      const list = [keys].flat();
      return Object.fromEntries(list.map(k => [k, store[k]]));
    };
    mockChrome.storage.local.set = async obj => { Object.assign(store, obj); };
    mockChrome.storage.session.get = async key => (typeof key === 'string' ? { [key]: recheckSession[key] } : { ...recheckSession });
    mockChrome.storage.session.set = async obj => { Object.assign(recheckSession, obj); };
    globalThis.fetch = async () => {
      await recheckGate;
      return new Response(JSON.stringify({ terms: [], lstTuanHoc: [] }), { status: 200 });
    };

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

    const purgeJobPromise = sendMsg({ type: 'sync:purge', perCalendar: [{ calendarId: 'primary', eventIds: [] }], scope: 'all', kind: 'all' }, 'options.html');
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
    mockChrome.storage.session.set = prevSessionSet;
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

test('v9 Task 1: syncFreshnessAlarm and syncAutoRecheckAlarm call Promise ext.alarms.get directly without getAlarmCompat', async () => {
  const { bg } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  assert.equal(typeof bgRecheck.getAlarmCompat, 'undefined');

  const prevGet = mockChrome.storage.local.get;
  const prevAlarms = mockChrome.alarms;

  const existingAlarms = new Map();
  const created = [];
  let getCalls = 0;
  let settingsObj = { freshnessDays: 7, autoRecheckHours: 6 };

  try {
    mockChrome.storage.local.get = async () => ({ settings: settingsObj });
    mockChrome.alarms = {
      async get(name) {
        getCalls++;
        assert.equal(arguments.length, 1, 'ext.alarms.get should be invoked with single Promise-form argument');
        return existingAlarms.get(name);
      },
      async create(name, info) {
        created.push({ name, info });
        existingAlarms.set(name, { name, periodInMinutes: info.periodInMinutes });
      },
      async clear(name) {
        existingAlarms.delete(name);
        return true;
      },
      onAlarm: prevAlarms.onAlarm
    };

    // 1) Initial calls fetch via Promise ext.alarms.get and create alarms
    const freshRes1 = await bg.syncFreshnessAlarm();
    const recheckRes1 = await bgRecheck.syncAutoRecheckAlarm();
    assert.deepEqual(freshRes1, { scheduled: true, periodInMinutes: 360 });
    assert.deepEqual(recheckRes1, { scheduled: true, periodInMinutes: 360 });
    assert.equal(created.length, 2);
    assert.equal(getCalls, 2);

    // 2) Subsequent calls see existing alarms via Promise ext.alarms.get and skip redundant alarms.create()
    created.length = 0;
    const freshRes2 = await bg.syncFreshnessAlarm();
    const recheckRes2 = await bgRecheck.syncAutoRecheckAlarm();
    assert.equal(freshRes2.scheduled, true);
    assert.equal(recheckRes2.scheduled, true);
    assert.equal(created.length, 0, 'Matching alarms must not be recreated');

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

test('a lost create response retries with one ID and verifies the saved event', async () => {
  const { sync } = await modPromise;
  const body = { summary: 'Lab', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' },
    extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: 'lab' } } };
  const ids = [];
  const request = async (url, opts) => {
    if (opts.method === 'POST') {
      ids.push(JSON.parse(opts.body).id);
      return new Response('{}', { status: ids.length === 1 ? 503 : 409 });
    }
    assert.ok(url.endsWith('/' + ids[0]));
    return Response.json({ ...body, id: ids[0], status: 'confirmed',
      start: { dateTime: body.start.dateTime + '+07:00' }, end: { dateTime: body.end.dateTime + '+07:00' } });
  };
  const plan = { create: [{ body }], unchanged: [], patch: [], resurrect: [], remove: [] };
  const counts = await sync.applySyncPlan(plan, (...args) => sync.calendarRequest(request, 'primary', 'mock', ...args));
  assert.equal(counts.created, 1);
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.deepEqual(ids, [ids[0], ids[0]]);
});

test('settings read failure closes the sync job', async () => {
  const { bg } = await modPromise;
  const local = mockChrome.storage.local;
  const { get, set } = local;
  let job;
  try {
    local.get = async () => { throw Error('storage failed'); };
    local.set = async data => { if (data.syncJob) job = data.syncJob; };
    await bg.runSyncJob('storage-error', { kind: 'classes', weeks: [] });
    assert.equal(job.jobId, 'storage-error');
    assert.equal(job.state, 'error');
  } finally {
    Object.assign(local, { get, set });
  }
});

test('upcoming sync never moves past exams or classes from outside the selected week', async () => {
  const { sync } = await modPromise;
  const key = '136|final|CS||1';
  const item = { key, body: { summary: 'Algorithms', start: { dateTime: '2026-12-14T08:00:00' },
    end: { dateTime: '2026-12-14T09:00:00' } } };
  const past = { id: 'old', status: 'confirmed', start: { dateTime: '2026-12-13T16:59:00Z' },
    extendedProperties: { private: { tdtuKey: key } } };
  const opts = { items: [item], legacyIds: ['old'], existingMap: new Map([['old', past]]) };
  const cutoff = '2026-12-14';
  for (const plan of [
    sync.finalizeSyncPlan({ ...opts, matchForItem: () => past, cutoff, allowDelete: true }),
    sync.computeExamSyncPlan({ ...opts, cutoff, allowDelete: true }),
    sync.computeExamSyncPlan({ ...opts, cutoff, legacyLookups: opts.existingMap, existingMap: new Map() }),
    sync.computeClassSyncPlan({ ...opts, range: { from: cutoff, to: '2026-12-21' } })
  ]) {
    assert.deepEqual(plan.counts, { created: 1, updated: 0, unchanged: 0, deleted: 0 });
  }
});

test('getToken validates redirect, error, CSRF state, token presence/type, scope, and ttlMs <= 0; listWritableCalendars handles 429/401', async () => {
  const { googleAuth, config, shared } = await modPromise;
  const sessionData = {};
  mockChrome.storage.local.get = async () => ({
    settings: { clientId: '12345-test.apps.googleusercontent.com', language: 'en' }
  });
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };
  shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com', language: 'en' });

  const redirect = mockChrome.identity.getRedirectURL();
  const makeAuthMock = buildHash => async ({ url }) => {
    const state = new URL(url).searchParams.get('state');
    return buildHash(state);
  };

  mockChrome.identity.launchWebAuthFlow = async () => 'https://wrong.example/#access_token=t';
  await assert.rejects(() => googleAuth.getToken(true), /Invalid sign-in response|xác thực/i);

  mockChrome.identity.launchWebAuthFlow = makeAuthMock(s => `${redirect}#error=access_denied&state=${s}`);
  await assert.rejects(() => googleAuth.getToken(true), /access_denied/);

  mockChrome.identity.launchWebAuthFlow = makeAuthMock(() => `${redirect}#access_token=t&token_type=Bearer&state=bad_state`);
  await assert.rejects(() => googleAuth.getToken(true), /state/i);

  mockChrome.identity.launchWebAuthFlow = makeAuthMock(s => `${redirect}#token_type=Bearer&state=${s}`);
  await assert.rejects(() => googleAuth.getToken(true), /access token/i);

  mockChrome.identity.launchWebAuthFlow = makeAuthMock(s => `${redirect}#access_token=t&token_type=mac&state=${s}`);
  await assert.rejects(() => googleAuth.getToken(true), /token type/i);

  mockChrome.identity.launchWebAuthFlow = makeAuthMock(
    s => `${redirect}#access_token=t&token_type=Bearer&expires_in=3600&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email&state=${s}`
  );
  await assert.rejects(() => googleAuth.getToken(true), /permission|scope|quyền/i);

  // expires_in=60 -> ttlMs <= 0 -> returns token without caching
  mockChrome.identity.launchWebAuthFlow = makeAuthMock(
    s => `${redirect}#access_token=short_tok&token_type=Bearer&expires_in=60&scope=${encodeURIComponent(config.SCOPE)}&state=${s}`
  );
  const shortTok = await googleAuth.getToken(true);
  assert.equal(shortTok, 'short_tok');
  assert.equal(await googleAuth.readCachedAuth('12345-test.apps.googleusercontent.com'), null);

  // listWritableCalendars: 401 refresh + 429 retry + primary normalization
  sessionData.cachedAuth = {
    token: 'stale_cal_tok',
    expiresAt: Date.now() + 600_000,
    clientId: '12345-test.apps.googleusercontent.com',
    scopes: [config.SCOPE, config.CALENDAR_LIST_SCOPE]
  };
  let authCalls = 0;
  mockChrome.identity.launchWebAuthFlow = makeAuthMock(s => {
    authCalls++;
    const scopes = encodeURIComponent(`${config.SCOPE} ${config.CALENDAR_LIST_SCOPE}`);
    return `${redirect}#access_token=fresh_cal_tok&token_type=Bearer&expires_in=3600&scope=${scopes}&state=${s}`;
  });
  let fetchStep = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    fetchStep++;
    assert.ok(String(url).startsWith('https://www.googleapis.com/calendar/v3/users/me/calendarList'));
    assert.equal(opts.headers['Content-Type'], undefined);
    if (fetchStep === 1) {
      return { ok: false, status: 401, headers: new Map(), json: async () => ({ error: { message: 'Expired' } }) };
    }
    if (fetchStep === 2) {
      return { ok: false, status: 429, headers: new Map([['Retry-After', '0']]), json: async () => ({ error: { message: 'Rate limit' } }) };
    }
    return {
      ok: true, status: 200, headers: new Map(),
      json: async () => ({
        items: [
          { id: 'user@gmail.com', summary: 'Personal', primary: true, backgroundColor: '#112233' },
          { id: 'tdtu@group.calendar.google.com', summary: '', primary: false }
        ]
      })
    };
  };
  try {
    const cals = await googleAuth.listWritableCalendars();
    assert.equal(authCalls, 1);
    assert.equal(fetchStep, 3);
    assert.deepEqual(cals, [
      { id: 'primary', summary: 'Personal', primary: true, backgroundColor: '#112233' },
      { id: 'tdtu@group.calendar.google.com', summary: 'tdtu@group.calendar.google.com', primary: false, backgroundColor: '' }
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('calendarRequest retries HTTP timeouts, exhausts after MAX_RETRIES, and applySyncPlan rethrows 409 mismatch', async () => {
  const { sync, config } = await modPromise;
  const realSetTimeout = globalThis.setTimeout;
  const realAbortTimeout = AbortSignal.timeout;
  globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 1, ...args);
  AbortSignal.timeout = () => realAbortTimeout(1);
  try {
    let calls = 0;
    const retryThenOk = (_url, opts) => new Promise((resolve, reject) => {
      calls++;
      if (calls === 1) {
        opts.signal.addEventListener('abort', () => {
          reject(opts.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
        return;
      }
      resolve({ ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) });
    });
    const okRes = await sync.calendarRequest(retryThenOk, 'primary', 'tok', 'GET', '');
    assert.deepEqual(okRes, { items: [] });
    assert.equal(calls, 2);

    let timeoutCalls = 0;
    const alwaysTimeout = (_url, opts) => new Promise((_resolve, reject) => {
      timeoutCalls++;
      opts.signal.addEventListener('abort', () => {
        reject(opts.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    });
    await assert.rejects(
      () => sync.calendarRequest(alwaysTimeout, 'primary', 'tok', 'GET', ''),
      err => /HTTP timeout/.test(err?.message || '') && err?.cause?.name === 'TimeoutError'
    );
    assert.equal(timeoutCalls, config.MAX_RETRIES + 1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    AbortSignal.timeout = realAbortTimeout;
  }

  // 409 conflict where GET /id returns a mismatched event must rethrow 409
  const body = {
    summary: 'Lab',
    colorId: '1',
    start: { dateTime: '2026-11-09T06:50:00' },
    end: { dateTime: '2026-11-09T09:20:00' }
  };
  const mismatchApi = async (method, path) => {
    if (method === 'POST') {
      const err = new Error('HTTP 409');
      err.status = 409;
      throw err;
    }
    if (method === 'GET') {
      const id = path.slice(1);
      return {
        id,
        status: 'confirmed',
        summary: 'Different Event',
        colorId: '1',
        start: { dateTime: '2026-11-09T06:50:00+07:00' },
        end: { dateTime: '2026-11-09T09:20:00+07:00' }
      };
    }
    return null;
  };
  await assert.rejects(
    () => sync.applySyncPlan({ create: [{ body }], unchanged: [], patch: [], resurrect: [], remove: [] }, mismatchApi),
    err => err && err.status === 409
  );
});

test('ev.key > 500 is rejected loudly without truncation and dead executeClassSync / prevStart are removed', async () => {
  const { sync } = await modPromise;
  assert.equal('executeClassSync' in sync, false);
  const diff = sync.describeEventDiff(null, {});
  assert.equal('prevStart' in diff, false);

  const exact500 = 'k'.repeat(500);
  const over500 = 'k'.repeat(501);
  const validBody = {
    summary: 'PPLT',
    colorId: '1',
    start: { dateTime: '2026-11-09T06:50:00' },
    end: { dateTime: '2026-11-09T09:20:00' }
  };

  const clsOk = sync.prepareClassSync({
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    rawEvents: [{ key: exact500, body: validBody }]
  });
  assert.equal(clsOk.items[0].body.extendedProperties.private.tdtuKey, exact500);
  assert.throws(
    () => sync.prepareClassSync({ rawRange: { from: '2026-11-09', to: '2026-11-16' }, cutoff: '', rawEvents: [{ key: over500, body: validBody }] }),
    /format|định dạng/i
  );

  const examOk = sync.prepareExamSync({
    termId: '136',
    examKind: 'final',
    complete: true,
    cutoff: '',
    rawEvents: [{ key: exact500, body: validBody }]
  });
  assert.equal(examOk.items[0].body.extendedProperties.private.tdtuKey, exact500);
  assert.throws(
    () => sync.prepareExamSync({ termId: '136', examKind: 'final', complete: true, cutoff: '', rawEvents: [{ key: over500, body: validBody }] }),
    /format|định dạng/i
  );
});

test('cancel before OAuth aborts without launchWebAuthFlow, write chains prevent stale running overwrites, and startup clears stale syncJob', async () => {
  const { bg, googleAuth, config, shared } = await modPromise;
  let authCalls = 0;
  mockChrome.identity.launchWebAuthFlow = async () => { authCalls++; return ''; };
  shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com', language: 'en' });

  // 1) withAuthRetry aborts before initial getToken and before 401 retry getToken
  const ac1 = new AbortController();
  ac1.abort();
  await assert.rejects(() => googleAuth.withAuthRetry(async () => 'ok', { signal: ac1.signal }), err => err?.name === 'AbortError');
  assert.equal(authCalls, 0);

  const ac2 = new AbortController();
  const sessionData = {
    cachedAuth: {
      token: 'stale_tok',
      expiresAt: Date.now() + 600_000,
      clientId: '12345-test.apps.googleusercontent.com',
      scopes: [config.SCOPE]
    }
  };
  mockChrome.storage.session = {
    get: async key => ({ [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async key => { delete sessionData[key]; }
  };
  await assert.rejects(
    () => googleAuth.withAuthRetry(async () => {
      ac2.abort();
      const err = new Error('HTTP 401');
      err.status = 401;
      throw err;
    }, { signal: ac2.signal }),
    err => err?.name === 'AbortError'
  );
  assert.equal(authCalls, 0);

  // 2) Cancelling runSyncJob while loadSettings is in flight aborts before OAuth and writes cancelled terminal state
  const localData = {};
  let releaseSettings;
  const settingsGate = new Promise(r => { releaseSettings = r; });
  mockChrome.storage.local = {
    get: async key => {
      if (key === 'settings') await settingsGate;
      return { [key]: localData[key] };
    },
    set: async obj => {
      // Make 'running' writes slower than terminal writes to verify serialization prevents stale overwrites!
      if (obj.syncJob?.state === 'running' || obj.syncStatus?.state === 'running') {
        await new Promise(r => setTimeout(r, 30));
      }
      Object.assign(localData, obj);
    },
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  localData.settings = { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', upcomingOnly: false, language: 'en' };
  const ac3 = new AbortController();
  const jobPromise = bg.runSyncJob('cancel-before-oauth', {
    kind: 'classWeek',
    range: { from: '2026-11-09', to: '2026-11-16' },
    events: [{
      key: '501042|PPLT|G1|2026-11-09T06:50:00|2026-11-09T09:20:00',
      subjectKey: '501042|PPLT|G1',
      body: { summary: 'PPLT', colorId: '1', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
    }]
  }, ac3.signal);
  ac3.abort();
  releaseSettings();
  const cancelledRes = await jobPromise;
  assert.equal(cancelledRes.cancelled, true);
  assert.equal(authCalls, 0);
  assert.equal(localData.syncJob.state, 'cancelled');
  assert.equal(localData.syncJob.leaseUntil, 0);
  assert.equal(localData.syncStatus.state, 'cancelled');

  // 3) Serialized write chain prevents slow 'running' write from overwriting terminal 'done'
  sessionData.cachedAuth = {
    token: 'fast_tok',
    expiresAt: Date.now() + 600_000,
    clientId: '12345-test.apps.googleusercontent.com',
    scopes: [config.SCOPE]
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    if (opts.method === 'GET') return { ok: true, status: 200, headers: new Map(), json: async () => ({ items: [] }) };
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ id: 'g_1' }) };
  };
  try {
    const res = await bg.runSyncJob('serialize-done', {
      kind: 'classWeek',
      range: { from: '2026-11-09', to: '2026-11-16' },
      events: [{
        key: '501042|PPLT|G1|2026-11-09T06:50:00|2026-11-09T09:20:00',
        subjectKey: '501042|PPLT|G1',
        body: { summary: 'PPLT', colorId: '1', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
      }]
    });
    assert.equal(res.created, 1);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(localData.syncJob.state, 'done');
    assert.equal(localData.syncJob.leaseUntil, 0);
    assert.equal(localData.syncStatus.state, 'done');
  } finally {
    globalThis.fetch = realFetch;
  }

  // 4) onStartup / onInstalled clears leftover running syncJob to error with leaseUntil: 0
  localData.syncJob = { jobId: 'orphaned', kind: 'classes', state: 'running', leaseUntil: Date.now() + 60_000 };
  localData.syncStatus = { state: 'running', msg: 'Checking...' };
  getListeners().startupListener();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(localData.syncJob.state, 'error');
  assert.equal(localData.syncJob.leaseUntil, 0);
  assert.equal(localData.syncStatus.state, 'error');
});

test('runSilentRecheck preserves changes alert & "!" badge against storage.onChanged, and preserves exam-tomorrow "!" on 0 changes & notif click', async () => {
  const { bg, shared } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const dates = await import('../../lib/dates.mjs');

  const todayIso = shared.vietnamDate();
  const tomorrowIso = shared.offsetCalendarDate(todayIso, 1);
  const mondayIso = dates.mondayOfIso(todayIso);
  const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
  const realFetch = globalThis.fetch;

  let apiRoom = 'C201';
  const localData = {
    tdtuDeviceId: 'dev-alert-1',
    settings: { autoPortalLogin: false, autoRecheckHours: 6, autoRecheckNotify: false, weeksToCollect: 1, freshnessDays: 7, language: 'en' },
    cachedSchedule: {
      updatedAt: Date.now() - 3600_000,
      classes: [{ name: 'PPLT', engName: 'Programming', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      exams: [{ key: '136|final|502044||1', name: 'Algo Final', code: '502044', start: `${tomorrowIso}T08:00:00`, end: `${tomorrowIso}T09:30:00`, examKind: 'final' }]
    }
  };
  const sessionData = {
    tdtuApiSession: {
      token: 'tok-alert-1',
      mssv: '52200123',
      fullName: 'NGUYEN VAN A',
      email: '52200123@student.tdtu.edu.vn',
      hasSecondMajor: false,
      authenticatedAt: Date.now()
    }
  };

  mockChrome.storage.local = {
    get: async keys => (typeof keys === 'string' ? { [keys]: localData[keys] } : Object.fromEntries([keys].flat().map(k => [k, localData[k]]))),
    set: async obj => {
      Object.assign(localData, obj);
      if (obj.cachedSchedule) {
        getListeners().storageChangeListener?.({ cachedSchedule: { newValue: obj.cachedSchedule } }, 'local');
      }
    },
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async key => (key === null ? { ...sessionData } : { [key]: sessionData[key] }),
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  globalThis.fetch = async url => {
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return new Response(JSON.stringify({
        terms: [{ TermID: '136', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }],
        lstTuanHoc: [{ ThuTuTheoNamHoc: 1, NgayBatDau: `${mondayIso}T00:00:00`, NgayKetThuc: `${sundayIso}T00:00:00`, TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }]
      }), { status: 200 });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      return new Response(JSON.stringify({
        lstThoiKhoaBieu: [{
          MaMH: '501042', TenMonHoc: 'PPLT', TenMonHocEn: 'Programming', Nhom: '01', ToTH: '',
          TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: apiRoom,
          ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
        }],
        lstThoiKhoaBieuColor: []
      }), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  try {
    // 1) Room change detected via background recheck:now -> storage.onChanged during saveCachedSchedule must NOT wipe changes alert or '!' badge
    setBadgeText('');
    const changeRes = await new Promise(resolve => {
      getListeners().messageListener({ type: 'recheck:now' }, { id: 'ext1', url: 'chrome-extension://ext1/options.html' }, resolve);
    });
    assert.equal(changeRes.status, 'ok');
    assert.equal(changeRes.changesCount, 1);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(localData.scheduleAlert?.kind, 'changes');
    assert.equal(getBadgeText(), '!');

    // 2) Notification click when exam-tomorrow is active removes 'changes' alert WITHOUT wiping '!' badge
    await bgRecheck.clearScheduleAlert({ allowedKinds: ['changes'], clearUnstoredChangesBadge: true });
    assert.equal(localData.scheduleAlert, undefined);
    assert.equal(getBadgeText(), '!');

    // 3) Zero-change direct runSilentRecheck with prior 'changes' alert + active exam-tomorrow preserves '!' badge
    localData.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() };
    setBadgeText('!');
    const zeroDirect = await bgRecheck.runSilentRecheck({ force: true });
    assert.equal(zeroDirect.changesCount, 0);
    assert.equal(localData.scheduleAlert, undefined);
    assert.equal(getBadgeText(), '!');

    // 4) Zero-change background recheck:now restores exam-tomorrow scheduleAlert and keeps '!' badge
    localData.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() };
    const zeroBg = await new Promise(resolve => {
      getListeners().messageListener({ type: 'recheck:now' }, { id: 'ext1', url: 'chrome-extension://ext1/options.html' }, resolve);
    });
    assert.equal(zeroBg.changesCount, 0);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(localData.scheduleAlert?.kind, 'exam-tomorrow');
    assert.equal(getBadgeText(), '!');

    // 5) Overlapping checkScheduleFreshness() calls serialize cleanly
    localData.cachedSchedule.exams = [];
    localData.cachedSchedule.classesUpdatedAt = Date.now();
    localData.scheduleAlert = { kind: 'stale', daysOld: 8, ts: Date.now() };
    setBadgeText('•');
    const [f1, f2] = await Promise.all([bg.checkScheduleFreshness(), bg.checkScheduleFreshness()]);
    assert.equal(f1.stale, false);
    assert.equal(f2.stale, false);
    assert.equal(getBadgeText(), '');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('tdtu:session, tdtu:login, tdtu:logout, tdtu:collect-weeks/exams/cancel protocol, alarm yield, and legacy collection:open-tab removal', async () => {
  const { shared } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const dates = await import('../../lib/dates.mjs');

  const realFetch = globalThis.fetch;
  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  const todayIso = shared.vietnamDate();
  const mondayIso = dates.mondayOfIso(todayIso);
  const sundayIso = shared.offsetCalendarDate(mondayIso, 6);

  const localData = {
    tdtuDeviceId: 'dev-proto-1',
    settings: { autoPortalLogin: false, autoRecheckHours: 6, weeksToCollect: 1, language: 'en' }
  };
  const sessionData = {};

  mockChrome.storage.local = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...localData };
      if (typeof keys === 'string') return { [keys]: localData[keys] };
      return Object.fromEntries([keys].flat().map(k => [k, localData[k]]));
    },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...sessionData };
      if (typeof keys === 'string') return { [keys]: sessionData[keys] };
      return Object.fromEntries([keys].flat().map(k => [k, sessionData[k]]));
    },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  const sendMsg = (msg, page = 'popup.html', id = 'ext1') => new Promise((resolve, reject) => {
    const sender = { id, url: page.startsWith('http') ? page : `chrome-extension://${id}/${page}` };
    const ret = getListeners().messageListener(msg, sender, resolve);
    if (ret === false) resolve('__REJECTED__');
  });

  try {
    // 1) Legacy collection:open-tab is removed and returns false
    assert.equal(
      getListeners().messageListener(
        { type: 'collection:open-tab', url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx' },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html', tab: { id: 90, windowId: 1 } },
        () => {}
      ),
      false
    );

    // 2) Sender gating on tdtu:session, tdtu:login, tdtu:logout, and tdtu:collect-*
    assert.equal(await sendMsg({ type: 'tdtu:session' }, 'https://evil.example/'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:session' }, 'popup.html', 'other-ext'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:login', username: '52200123', password: 'x' }, 'https://evil.example/'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:login', username: '52200123', password: 'x' }, 'popup.html', 'other-ext'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:logout' }, 'https://evil.example/'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:logout' }, 'popup.html', 'other-ext'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:collect-weeks', requestId: 'r0', count: 1 }, 'options.html'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:collect-exams', requestId: 'r0' }, 'options.html'), '__REJECTED__');
    assert.equal(await sendMsg({ type: 'tdtu:cancel', requestId: 'r0' }, 'options.html'), '__REJECTED__');

    // 3) tdtu:login authenticates, saves to vault, clears failure fuse, sets autoPortalLogin=true, and never leaks token
    globalThis.fetch = async url => {
      if (url.endsWith('login/checklogin')) {
        return new Response(JSON.stringify({
          login: true, id_token: 'secret-jwt-token', username: '52200123', email: '52200123@student.tdtu.edu.vn'
        }), { status: 200 });
      }
      if (url.endsWith('StudentInfo/GetInfo')) {
        return new Response(JSON.stringify({
          sinhVien: { MSSV: '52200123', HoTen: 'NGUYEN VAN A', LopCN2: '' }
        }), { status: 200 });
      }
      throw new Error('Unexpected URL: ' + url);
    };

    const loginRes = await sendMsg({
      type: 'tdtu:login',
      username: '52200123',
      password: 'SecretPassword!',
      saveToVault: true,
      pin: ''
    }, 'popup.html');
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.session.mssv, '52200123');
    assert.equal(loginRes.session.fullName, 'NGUYEN VAN A');
    assert.equal('token' in loginRes.session, false);
    assert.equal('id_token' in loginRes.session, false);
    assert.equal(loginRes.vault.configured, true);
    assert.equal(loginRes.vault.failed, false);
    assert.equal(localData.settings.autoPortalLogin, true);

    // 4) tdtu:session never leaks id_token and verify:true calls Login/RefeshValidateToken
    let verifyCalled = false;
    globalThis.fetch = async url => {
      if (url.endsWith('Login/RefeshValidateToken')) {
        verifyCalled = true;
        return new Response(JSON.stringify({ valid: true }), { status: 200 });
      }
      throw new Error('Unexpected URL: ' + url);
    };
    const sessRes = await sendMsg({ type: 'tdtu:session', verify: true }, 'options.html');
    assert.equal(verifyCalled, true);
    assert.equal(sessRes.authenticated, true);
    assert.equal(sessRes.session.mssv, '52200123');
    assert.equal(JSON.stringify(sessRes).includes('secret-jwt-token'), false, 'tdtu:session must never leak id_token');

    // 5) tdtu:collect-weeks & tdtu:collect-exams return canonical payloads, and alarm yields while collection is active
    let releaseCollect;
    const collectGate = new Promise(r => { releaseCollect = r; });
    let fetchCount = 0;
    globalThis.fetch = async (url, init) => {
      fetchCount++;
      if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
        await new Promise((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
          collectGate.then(resolve);
        });
        return new Response(JSON.stringify({
          terms: [{ TermID: '136', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }],
          lstTuanHoc: [{ ThuTuTheoNamHoc: 1, NgayBatDau: `${mondayIso}T00:00:00`, NgayKetThuc: `${sundayIso}T00:00:00`, TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }]
        }), { status: 200 });
      }
      if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
        return new Response(JSON.stringify({
          lstThoiKhoaBieu: [{
            MaMH: '501042', TenMonHoc: 'PPLT', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
          }]
        }), { status: 200 });
      }
      if (url.endsWith('LichThi/GetListTerm')) {
        return new Response(JSON.stringify({
          terms: [{ TermID: '136', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }]
        }), { status: 200 });
      }
      if (url.endsWith('LichThi/GetLichThi')) {
        return new Response(JSON.stringify({
          lstLichThi: [{
            MonHocID: '502044', TenMonHoc: 'Algo', NhomThi: '01', NgayThi: '2026-12-20T00:00:00',
            GioThi: '08:00', ThoiLuong: '90', Phong: 'A401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ'
          }]
        }), { status: 200 });
      }
      throw new Error('Unexpected URL: ' + url);
    };

    const collectPromise = sendMsg({ type: 'tdtu:collect-weeks', requestId: 'req-1', count: 1 }, 'collection.html');
    await new Promise(r => setTimeout(r, 15));

    // Scheduled alarm yields while req-1 is active (no extra fetch calls)
    const callsDuringActive = fetchCount;
    getListeners().alarmListener({ name: bgRecheck.AUTO_RECHECK_ALARM_NAME });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(fetchCount, callsDuringActive, 'Scheduled alarm must yield while interactive API collection is active');

    releaseCollect();
    const collectRes = await collectPromise;
    assert.equal(collectRes.ok, true);
    assert.equal(collectRes.weeks.length, 1);
    assert.equal(collectRes.weeks[0].classes[0].code, '501042');
    assert.equal(collectRes.portalOptions.currentTermId, '136');
    assert.equal('token' in collectRes.session, false);

    const examRes = await sendMsg({ type: 'tdtu:collect-exams', requestId: 'req-2', termId: '136' }, 'popup.html');
    assert.equal(examRes.ok, true);
    assert.equal(examRes.examTabs.length, 1);
    assert.equal(examRes.examTabs[0].kind, 'final');
    assert.equal('token' in examRes.session, false);

    // 6) tdtu:cancel aborts an in-flight collection
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    });
    const stalledPromise = sendMsg({ type: 'tdtu:collect-weeks', requestId: 'req-cancel', count: 1 }, 'collection.html');
    await new Promise(r => setTimeout(r, 10));
    const cancelRes = await new Promise(resolve => {
      getListeners().messageListener(
        { type: 'tdtu:cancel', requestId: 'req-cancel' },
        { id: 'ext1', url: 'chrome-extension://ext1/collection.html' },
        resolve
      );
    });
    assert.deepEqual(cancelRes, { cancelled: true });
    const stalledRes = await stalledPromise;
    assert.equal(stalledRes.ok, false);
    assert.equal(stalledRes.code, 'ABORTED');

    // 7) tdtu:logout aborts any in-flight collection AND clears tdtuApiSession, lastCollection & popupTermState even if Login/Logout fails
    sessionData.lastCollection = { mode: 'classes', weeks: [] };
    sessionData.popupTermState = {
      portalOptions: { classes: { terms: [{ value: '20262', label: 'HK2/2026-2027', selected: true }], currentTermId: '20262' }, exams: { terms: [], currentTermId: '' } },
      selectedTermId: { classes: '20262', exams: '' }
    };
    let logoutCalled = false;
    globalThis.fetch = (url, init) => {
      if (url.endsWith('Login/Logout')) {
        logoutCalled = true;
        return Promise.reject(new Error('Network down'));
      }
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      });
    };
    const raceCollect = sendMsg({ type: 'tdtu:collect-weeks', requestId: 'req-race', count: 1 }, 'collection.html');
    await new Promise(r => setTimeout(r, 10));
    const logoutRes = await sendMsg({ type: 'tdtu:logout' }, 'popup.html');
    assert.deepEqual(logoutRes, { ok: true });
    assert.equal(logoutCalled, true);
    assert.equal('tdtuApiSession' in sessionData, false);
    assert.equal('lastCollection' in sessionData, false);
    assert.equal('popupTermState' in sessionData, false);
    const raceRes = await raceCollect;
    assert.equal(raceRes.ok, false);
    assert.equal(raceRes.code, 'ABORTED');

    // 8) tdtu:session verify:true evicts expired token on 401
    sessionData.tdtuApiSession = {
      token: 'expired-tok',
      mssv: '52200123',
      fullName: 'NGUYEN VAN A',
      email: '',
      hasSecondMajor: false,
      authenticatedAt: Date.now()
    };
    globalThis.fetch = async url => {
      if (url.endsWith('Login/RefeshValidateToken')) {
        return new Response('', { status: 401 });
      }
      throw new Error('Unexpected URL: ' + url);
    };
    const expiredRes = await sendMsg({ type: 'tdtu:session', verify: true }, 'popup.html');
    assert.equal(expiredRes.authenticated, false);
    assert.equal(expiredRes.session, null);
    assert.equal('tdtuApiSession' in sessionData, false);

    // 8a) v2.1.10 Task 2: tdtu:session rejects empty-identity stored session via unified toPublicSession invariant
    sessionData.tdtuApiSession = { token: 'tok', mssv: '', fullName: '' };
    const emptyIdentityRes = await sendMsg({ type: 'tdtu:session' }, 'popup.html');
    assert.equal(emptyIdentityRes.authenticated, false);
    assert.equal(emptyIdentityRes.session, null);
    delete sessionData.tdtuApiSession;

    // 8b) tdtu:login rolls back session via apiLogout if savePortalCredentials or saveSettings throws
    let rollbackLogoutCalls = 0;
    globalThis.fetch = async url => {
      if (url.endsWith('login/checklogin')) {
        return new Response(JSON.stringify({ login: true, id_token: 'tok-rollback', username: '52200123' }), { status: 200 });
      }
      if (url.endsWith('StudentInfo/GetInfo')) {
        return new Response(JSON.stringify({ sinhVien: { MSSV: '52200123', HoTen: 'NGUYEN VAN A' } }), { status: 200 });
      }
      if (url.endsWith('Login/Logout')) {
        rollbackLogoutCalls++;
        return new Response('OK', { status: 200 });
      }
      throw new Error('Unexpected URL: ' + url);
    };
    vault.setVaultKeyStoreForTests({
      get: async () => null,
      set: async () => { throw new Error('IndexedDB unavailable'); },
      del: async () => {}
    });
    const vaultFailRes = await sendMsg({
      type: 'tdtu:login',
      username: '52200123',
      password: 'SecretPassword!',
      saveToVault: true,
      pin: ''
    }, 'popup.html');
    assert.equal(vaultFailRes.ok, false);
    assert.equal(rollbackLogoutCalls, 1, 'tdtu:login must call apiLogout when savePortalCredentials throws');
    assert.equal('tdtuApiSession' in sessionData, false, 'session must be rolled back on savePortalCredentials failure');

    // Restore working vault keystore and simulate saveSettings throwing
    vault.setVaultKeyStoreForTests({
      get: async id => keyMap.get(id) ?? null,
      set: async (id, val) => { keyMap.set(id, val); },
      del: async id => { keyMap.delete(id); }
    });
    localData.settings.autoPortalLogin = false;
    const prevLocalSet = mockChrome.storage.local.set;
    mockChrome.storage.local.set = async obj => {
      if ('settings' in obj) throw new Error('Quota exceeded');
      return prevLocalSet(obj);
    };
    try {
      const settingsFailRes = await sendMsg({
        type: 'tdtu:login',
        username: '52200123',
        password: 'SecretPassword!',
        saveToVault: true,
        pin: ''
      }, 'popup.html');
      assert.equal(settingsFailRes.ok, false);
      assert.equal(rollbackLogoutCalls, 2, 'tdtu:login must call apiLogout when saveSettings throws');
      assert.equal('tdtuApiSession' in sessionData, false, 'session must be rolled back on saveSettings failure');
    } finally {
      mockChrome.storage.local.set = prevLocalSet;
    }

    // 9) commands.onCommand('open-collection') opens collection.html directly without querying active tab
    const createdUrls = [];
    const queryCalls = [];
    mockChrome.tabs.query = async opts => {
      queryCalls.push(opts);
      return [];
    };
    mockChrome.tabs.create = async opts => {
      createdUrls.push(opts.url);
      return { id: 77 };
    };
    await getListeners().commandListener('open-collection');
    assert.deepEqual(createdUrls, ['chrome-extension://ext1/collection.html']);
    assert.equal(queryCalls.some(q => q?.active === true), false);
  } finally {
    globalThis.fetch = realFetch;
    vault.setVaultKeyStoreForTests(null);
  }
});

test('Round 2 #72-1, #72-3, #72-4, #72-5: Promise launchWebAuthFlow, TimeoutError retry + cause, createDedicatedCalendar maxRetries=0, savedCache, and SW/badge races', async () => {
  const { bg, config, googleAuth, shared, sync } = await modPromise;
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const dates = await import('../../lib/dates.mjs');

  const prevAuth = mockChrome.identity.launchWebAuthFlow;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const prevTabs = mockChrome.tabs;
  const prevScripting = mockChrome.scripting;
  const realFetch = globalThis.fetch;

  try {
    // 1) #72-1 (v9 Task 1): direct Promise launchWebAuthFlow + calendarRequest TimeoutError retry & { cause } preservation
    shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com', language: 'en' });
    const redirect = mockChrome.identity.getRedirectURL();
    let promiseCalls = 0;
    mockChrome.identity.launchWebAuthFlow = async details => {
      promiseCalls++;
      assert.equal(details.interactive, true);
      const state = new URL(details.url).searchParams.get('state');
      return `${redirect}#access_token=promise_tok&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
    };
    await googleAuth.clearCachedToken();
    const promiseTok = await googleAuth.getToken(true);
    assert.equal(promiseTok, 'promise_tok');
    assert.equal(promiseCalls, 1);

    mockChrome.identity.launchWebAuthFlow = async () => {
      promiseCalls++;
      throw new Error('User cancelled');
    };
    await assert.rejects(() => googleAuth.getToken(true), /User cancelled/);
    assert.equal(promiseCalls, 2);

    // calendarRequest distinguishes TimeoutError (retries + preserves cause) vs caller AbortError (no retry)
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    let timeoutAttempts = 0;
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 1, ...args);
    try {
      await assert.rejects(
        () => sync.calendarRequest(async () => {
          timeoutAttempts++;
          throw timeoutErr;
        }, 'primary', 'tok', 'GET', '', undefined, undefined, 1),
        err => err?.message === 'HTTP timeout' && err.cause === timeoutErr
      );
      assert.equal(timeoutAttempts, 2);

      const userAbort = new AbortController();
      let abortAttempts = 0;
      await assert.rejects(
        () => sync.calendarRequest(async (_url, opts) => {
          abortAttempts++;
          userAbort.abort();
          throw opts.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }, 'primary', 'tok', 'GET', '', undefined, userAbort.signal, 2),
        err => err?.name === 'AbortError'
      );
      assert.equal(abortAttempts, 1);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }

    // 2) #72-3: createDedicatedCalendar passes maxRetries=0 so 5xx fails on first attempt without duplicate POSTs
    const localData = {
      settings: { clientId: '12345-test.apps.googleusercontent.com', language: 'en' },
      cachedSchedule: { classes: [], exams: [] }
    };
    const sessionData = {
      cachedAuth: {
        token: 'cal_tok',
        expiresAt: Date.now() + 600_000,
        clientId: '12345-test.apps.googleusercontent.com',
        scopes: [config.SCOPE, config.CALENDAR_MANAGE_SCOPE]
      }
    };
    mockChrome.storage.local = {
      get: async keys => (typeof keys === 'string' ? { [keys]: localData[keys] } : Object.fromEntries([keys].flat().map(k => [k, localData[k]]))),
      set: async obj => Object.assign(localData, obj),
      remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
    };
    mockChrome.storage.session = {
      get: async key => (key === null ? { ...sessionData } : { [key]: sessionData[key] }),
      set: async obj => Object.assign(sessionData, obj),
      remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
    };
    let postAttempts = 0;
    globalThis.fetch = async () => {
      postAttempts++;
      return { ok: false, status: 502, headers: new Map(), json: async () => ({ error: { message: 'Bad Gateway' } }) };
    };
    await assert.rejects(() => googleAuth.createDedicatedCalendar('TDTU Schedule'), /HTTP 502/);
    assert.equal(postAttempts, 1);

    let zeroOptAttempts = 0;
    await assert.rejects(
      () => sync.calendarRequest(async () => {
        zeroOptAttempts++;
        return { ok: false, status: 503, headers: new Map(), json: async () => ({}) };
      }, 'primary', 'tok', 'POST', '', {}, undefined, 0),
      /HTTP 503/
    );
    assert.equal(zeroOptAttempts, 1);

    // 3) #72-5(a): checkScheduleFreshness passes isBusy so active sync error '!' badge is preserved when exam-tomorrow clears
    localData.scheduleAlert = { kind: 'exam-tomorrow', name: 'Old Exam', daysUntil: 1, dateIso: '2026-01-01', ts: 1 };
    localData.cachedSchedule = { updatedAt: Date.now(), classesUpdatedAt: Date.now(), classes: [], exams: [] };
    localData.settings.freshnessDays = 7;
    localData.settings.calendarId = 'primary';
    localData.settings.upcomingOnly = false;
    let releaseSyncFetch;
    let fetchBlocked = false;
    const syncGate = new Promise(r => { releaseSyncFetch = r; });
    globalThis.fetch = async (_url, opts) => {
      if (opts.method === 'GET') {
        fetchBlocked = true;
        await syncGate;
        return { ok: false, status: 403, headers: new Map(), json: async () => ({ error: { message: 'Forbidden' } }) };
      }
      return { ok: true, status: 200, headers: new Map(), json: async () => ({}) };
    };
    const jobPromise = new Promise(resolve => {
      getListeners().messageListener({
        type: 'sync:start',
        awaitResult: true,
        kind: 'classWeek',
        range: { from: '2026-11-09', to: '2026-11-16' },
        events: [{
          key: '501042|PPLT|G1|2026-11-09T06:50:00|2026-11-09T09:20:00',
          subjectKey: '501042|PPLT|G1',
          body: { summary: 'PPLT', colorId: '1', start: { dateTime: '2026-11-09T06:50:00' }, end: { dateTime: '2026-11-09T09:20:00' } }
        }]
      }, { id: 'ext1', url: 'chrome-extension://ext1/popup.html' }, resolve);
    });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(fetchBlocked, true);
    setBadgeText('!');
    await bg.checkScheduleFreshness();
    assert.equal(getBadgeText(), '!');
    releaseSyncFetch();
    const jobRes = await jobPromise;
    assert.match(jobRes.error || '', /403/);
    assert.equal(getBadgeText(), '!');

    // 4) #72-4 & #72-5(b): savedCache preserves concurrent urgent exam badge during Mobile API runSilentRecheck (zero tab tracking)
    const todayIso = shared.vietnamDate();
    const tomorrowIso = shared.offsetCalendarDate(todayIso, 1);
    const mondayIso = dates.mondayOfIso(todayIso);
    const sundayIso = shared.offsetCalendarDate(mondayIso, 6);
    localData.tdtuDeviceId = 'dev-saved-cache';
    localData.cachedSchedule = {
      updatedAt: Date.now() - 3600_000,
      classes: [{ name: 'PPLT', code: '501042', room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: mondayIso }],
      classRanges: [{ from: mondayIso, to: shared.offsetCalendarDate(mondayIso, 7) }],
      exams: []
    };
    localData.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: Date.now() };
    sessionData.tdtuApiSession = {
      token: 'tok-saved-cache',
      mssv: '52200123',
      fullName: 'NGUYEN VAN A',
      email: '52200123@student.tdtu.edu.vn',
      hasSecondMajor: false,
      authenticatedAt: Date.now()
    };
    setBadgeText('!');

    globalThis.fetch = async url => {
      if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
        return new Response(JSON.stringify({
          terms: [{ TermID: '136', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }],
          lstTuanHoc: [{ ThuTuTheoNamHoc: 1, NgayBatDau: `${mondayIso}T00:00:00`, NgayKetThuc: `${sundayIso}T00:00:00`, TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }]
        }), { status: 200 });
      }
      if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
        // Simulate concurrent exam save during collectWeeks (prevCache had exams: [])
        localData.cachedSchedule.exams = [
          { key: '136|final|502044||1', name: 'Algo Final', code: '502044', start: `${tomorrowIso}T08:00:00`, end: `${tomorrowIso}T09:30:00`, examKind: 'final' }
        ];
        return new Response(JSON.stringify({
          lstThoiKhoaBieu: [{
            MaMH: '501042', TenMonHoc: 'PPLT', Nhom: '01', ToTH: '',
            TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307',
            ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
          }],
          lstThoiKhoaBieuColor: []
        }), { status: 200 });
      }
      throw new Error('Unexpected URL: ' + url);
    };

    assert.equal(typeof bgRecheck.sweepStaleRecheckTabs, 'undefined');
    const recheckRes = await bgRecheck.runSilentRecheck({ force: true });
    assert.equal(recheckRes.status, 'ok');
    assert.equal(recheckRes.changesCount, 0);
    // savedCache had the concurrently added tomorrow exam, so clearScheduleAlert preserved '!'
    assert.equal(getBadgeText(), '!');
  } finally {
    mockChrome.identity.launchWebAuthFlow = prevAuth;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
    mockChrome.tabs = prevTabs;
    mockChrome.scripting = prevScripting;
    globalThis.fetch = realFetch;
  }
});

test('v9 Task 1: getToken rejects OAuth redirect prefix spoofing and manifest targets Chrome 123+', async () => {
  const { config, googleAuth, shared } = await modPromise;
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'manifest.json'), 'utf8'));
  assert.equal(manifest.minimum_chrome_version, '123');
  assert.equal(typeof googleAuth.launchWebAuthFlowCompat, 'undefined');

  const prevRedirect = mockChrome.identity.getRedirectURL;
  const prevAuth = mockChrome.identity.launchWebAuthFlow;
  try {
    shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com', language: 'en' });
    mockChrome.identity.getRedirectURL = () => 'https://ext-id.chromiumapp.org';

    // Prefix-spoofed domain that previously bypassed res.startsWith(redirect)
    mockChrome.identity.launchWebAuthFlow = async details => {
      const state = new URL(details.url).searchParams.get('state');
      return `https://ext-id.chromiumapp.org.evil.example/#access_token=abc&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
    };
    await assert.rejects(() => googleAuth.getToken(true), /invalid/i);

    // Mismatched pathname is also rejected
    mockChrome.identity.launchWebAuthFlow = async details => {
      const state = new URL(details.url).searchParams.get('state');
      return `https://ext-id.chromiumapp.org/evil#access_token=abc&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
    };
    await assert.rejects(() => googleAuth.getToken(true), /invalid/i);

    // Malformed non-URL response is rejected with cause preserved
    mockChrome.identity.launchWebAuthFlow = async () => 'not a valid url';
    await assert.rejects(
      () => googleAuth.getToken(true),
      err => /invalid/i.test(err?.message || '') && err?.cause instanceof TypeError
    );

    // Legitimate redirect URL with matching origin & pathname succeeds
    mockChrome.identity.launchWebAuthFlow = async details => {
      const state = new URL(details.url).searchParams.get('state');
      return `https://ext-id.chromiumapp.org/#access_token=legit_tok&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
    };
    const tok = await googleAuth.getToken(true);
    assert.equal(tok, 'legit_tok');
  } finally {
    mockChrome.identity.getRedirectURL = prevRedirect;
    mockChrome.identity.launchWebAuthFlow = prevAuth;
  }
});

test('tdtu:login clears popupTermState on fresh login after expiry and clears popupTermState + lastCollection on mssv switch', async () => {
  const { config } = await modPromise;
  const realFetch = globalThis.fetch;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;

  const localData = { tdtuDeviceId: 'dev-login-iso-1', settings: { language: 'en' } };
  const sessionData = {};

  mockChrome.storage.local = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...localData };
      if (typeof keys === 'string') return { [keys]: localData[keys] };
      return Object.fromEntries([keys].flat().map(k => [k, localData[k]]));
    },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...sessionData };
      if (typeof keys === 'string') return { [keys]: sessionData[keys] };
      return Object.fromEntries([keys].flat().map(k => [k, sessionData[k]]));
    },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  const sendMsg = msg => new Promise(resolve => {
    const ret = getListeners().messageListener(
      msg,
      { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
      resolve
    );
    if (ret === false) resolve('__REJECTED__');
  });

  let activeStudent = { mssv: '52200123', fullName: 'STUDENT A' };
  globalThis.fetch = async url => {
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({
        login: true,
        id_token: 'tok-' + activeStudent.mssv,
        username: activeStudent.mssv,
        email: `${activeStudent.mssv}@student.tdtu.edu.vn`
      }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({
        sinhVien: { MSSV: activeStudent.mssv, HoTen: activeStudent.fullName, LopCN2: '' }
      }), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  try {
    // 1) Fresh login when no prior session exists (!prevSession) clears stale popupTermState
    sessionData[config.POPUP_TERM_STATE_KEY] = { mssv: '52200123', selectedTermId: { classes: '20262', exams: '' } };
    sessionData.lastCollection = { kind: 'classes', scope: { termId: '20262' } };
    const firstRes = await sendMsg({ type: 'tdtu:login', username: '52200123', password: 'pw1' });
    assert.equal(firstRes.ok, true);
    assert.equal(sessionData[config.POPUP_TERM_STATE_KEY], undefined, 'fresh login must clear stale popupTermState');
    assert.ok(sessionData.lastCollection, 'fresh login without prior session keeps lastCollection');

    // 2) Same-account re-login preserves popupTermState and lastCollection
    sessionData[config.POPUP_TERM_STATE_KEY] = { mssv: '52200123', selectedTermId: { classes: '20262', exams: '' } };
    const sameRes = await sendMsg({ type: 'tdtu:login', username: '52200123', password: 'pw1' });
    assert.equal(sameRes.ok, true);
    assert.equal(sessionData[config.POPUP_TERM_STATE_KEY]?.selectedTermId?.classes, '20262');
    assert.ok(sessionData.lastCollection);

    // 3) Switching to a different mssv clears BOTH popupTermState AND lastCollection
    activeStudent = { mssv: '52200999', fullName: 'STUDENT B' };
    const switchRes = await sendMsg({ type: 'tdtu:login', username: '52200999', password: 'pw2' });
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.session.mssv, '52200999');
    assert.equal(sessionData[config.POPUP_TERM_STATE_KEY], undefined, 'account switch must clear popupTermState');
    assert.equal(sessionData.lastCollection, undefined, 'account switch must clear lastCollection');
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('getToken validates OAuth state before surfacing unverified error parameter', async () => {
  const { googleAuth, shared } = await modPromise;
  const prevLaunch = mockChrome.identity.launchWebAuthFlow;
  const prevRedirect = mockChrome.identity.getRedirectURL;
  const prevSession = mockChrome.storage.session;
  mockChrome.storage.session = undefined;
  shared.applyRawSettings({ clientId: '12345-test.apps.googleusercontent.com', language: 'en' });
  mockChrome.identity.getRedirectURL = () => 'https://ext1.chromiumapp.org/';
  mockChrome.identity.launchWebAuthFlow = async () =>
    'https://ext1.chromiumapp.org/#error=spoofed_reason&state=wrong_state';
  try {
    await assert.rejects(
      () => googleAuth.getToken(true),
      err => /state/i.test(err.message) && !/spoofed_reason/i.test(err.message)
    );
  } finally {
    mockChrome.identity.launchWebAuthFlow = prevLaunch;
    mockChrome.identity.getRedirectURL = prevRedirect;
    mockChrome.storage.session = prevSession;
  }
});

test('planClassSync hashes long Vietnamese tdtuDescription as v2: SHA-256 and keeps legacy v1: edit compatibility', async () => {
  const { sync } = await modPromise;
  const longDesc = 'Ghi chú tiếng Việt dài '.repeat(35).slice(0, 800);
  const longKey = '501042|' + 'ệ'.repeat(400);
  assert(longKey.length <= 500, 'test key must stay within 500 UTF-16 chars');
  assert(new TextEncoder().encode(longKey).byteLength > 900, 'test key must exceed 900 UTF-8 bytes');

  const rawEvents = [{
    key: longKey,
    subjectKey: '501042|LTHDT|Nhóm 1',
    body: {
      summary: 'LTHDT',
      location: 'F307',
      description: longDesc,
      colorId: '11',
      start: { dateTime: '2026-11-09T06:50:00' },
      end: { dateTime: '2026-11-09T09:20:00' }
    }
  }];
  const plan = await sync.planClassSync({
    rawEvents,
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    apiCall: async () => ({ items: [] })
  });
  const priv = plan.create[0].body.extendedProperties.private;
  assert.match(priv.tdtuDescription, /^v2:[0-9a-f]{64}$/);
  assert.equal(new TextEncoder().encode(priv.tdtuDescription).byteLength, 67);
  assert.match(priv.tdtuKey, /^v2k:[0-9a-f]{64}$/);
  assert.equal(new TextEncoder().encode(priv.tdtuKey).byteLength, 68);

  // Matching existing v2 event is unchanged; manually edited v2 event preserves user description.
  const existingEv = {
    id: 'gcal_v2',
    status: 'confirmed',
    summary: 'LTHDT',
    location: 'F307',
    description: longDesc,
    colorId: '11',
    start: { dateTime: '2026-11-09T06:50:00+07:00' },
    end: { dateTime: '2026-11-09T09:20:00+07:00' },
    extendedProperties: { private: { ...priv } }
  };
  const samePlan = await sync.planClassSync({
    rawEvents,
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    apiCall: async () => ({ items: [existingEv] })
  });
  assert.deepEqual(samePlan.counts, { created: 0, updated: 0, unchanged: 1, deleted: 0 });

  const editedPlan = await sync.planClassSync({
    rawEvents: [{ ...rawEvents[0], body: { ...rawEvents[0].body, location: 'F309', description: 'New note' } }],
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    apiCall: async () => ({ items: [{ ...existingEv, description: longDesc + '\nuser edit' }] })
  });
  assert.equal(editedPlan.patch[0].body.description, undefined);
  assert.equal(editedPlan.breakdown.note, 0);
  assert.equal(editedPlan.breakdown.room, 1);

  // Legacy v1: marker remains compatible: matching description updates to v2: on change, user edit is preserved.
  const legacyShort = 'Old short note';
  const legacyKey = '501042|Short|G1|2026-11-09T06:50:00|2026-11-09T09:20:00';
  const legacyEv = {
    ...existingEv,
    id: 'gcal_v1',
    description: legacyShort,
    extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class', tdtuKey: legacyKey, tdtuDescription: 'v1:' + legacyShort } }
  };
  const legacyEdited = await sync.planClassSync({
    rawEvents: [{ key: legacyKey, body: { ...rawEvents[0].body, location: 'F309', description: 'Updated note' } }],
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    apiCall: async () => ({ items: [{ ...legacyEv, description: legacyShort + '\nuser edit' }] })
  });
  assert.equal(legacyEdited.patch[0].body.description, undefined);
  assert.equal(legacyEdited.breakdown.note, 0);

  const legacyUpdated = await sync.planClassSync({
    rawEvents: [{ key: legacyKey, body: { ...rawEvents[0].body, description: 'Updated note' } }],
    rawRange: { from: '2026-11-09', to: '2026-11-16' },
    cutoff: '',
    apiCall: async () => ({ items: [legacyEv] })
  });
  assert.equal(legacyUpdated.patch[0].body.description, 'Updated note');
  assert.match(legacyUpdated.patch[0].body.extendedProperties.private.tdtuDescription, /^v2:[0-9a-f]{64}$/);
});

test('clearStaleRunningSyncJob does not overwrite a live job started while reading storage', async () => {
  const { bg, config, shared } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const realFetch = globalThis.fetch;
  const localData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', language: 'en' },
    syncJob: { jobId: 'old-stale', kind: 'classes', state: 'running', leaseUntil: Date.now() - 1000 }
  };
  let releaseStaleRead;
  let staleReadStarted = false;
  mockChrome.storage.local = {
    get: async keys => {
      if (keys === 'syncJob' && !staleReadStarted) {
        staleReadStarted = true;
        await new Promise(r => { releaseStaleRead = r; });
        return { syncJob: { jobId: 'old-stale', kind: 'classes', state: 'running' } };
      }
      if (typeof keys === 'string') return { [keys]: localData[keys] };
      const list = Array.isArray(keys) ? keys : Object.keys(keys || localData);
      return Object.fromEntries(list.map(k => [k, localData[k]]));
    },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async () => ({ cachedAuth: { token: 'tok', clientId: '12345-test.apps.googleusercontent.com', expiresAt: Date.now() + 60000, scopes: [config.SCOPE] } }),
    set: async () => {},
    remove: async () => {}
  };
  globalThis.fetch = async () => new Response(JSON.stringify({ items: [] }), { status: 200 });
  shared.applyRawSettings(localData.settings);

  try {
    getListeners().startupListener?.();
    await new Promise(r => setTimeout(r, 10));
    const started = await new Promise(resolve => {
      getListeners().messageListener(
        {
          type: 'sync:start',
          jobId: 'live-job',
          kind: 'classWeek',
          range: { from: '2026-11-09', to: '2026-11-16' },
          events: []
        },
        { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
        resolve
      );
    });
    assert.equal(started.started, true);
    releaseStaleRead?.();
    await new Promise(r => setTimeout(r, 25));
    assert.notEqual(localData.syncJob?.error, 'Worker restarted');
    assert.notEqual(localData.syncJob?.jobId, 'old-stale');
    void bg;
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('tdtu:login aborts in-flight activeApiCollections when switching accounts', async () => {
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const realFetch = globalThis.fetch;
  const localData = { tdtuDeviceId: 'dev-switch-abort' };
  const sessionData = {
    tdtuApiSession: { token: 'tok-a', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 }
  };
  mockChrome.storage.local = {
    get: async keys => typeof keys === 'string' ? { [keys]: localData[keys] } : { ...localData },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => typeof keys === 'string' ? { [keys]: sessionData[keys] } : { ...sessionData },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };

  let aborted = false;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('login/checklogin')) {
      return new Response(JSON.stringify({ login: true, id_token: 'tok-b', username: '52200999' }), { status: 200 });
    }
    if (url.endsWith('StudentInfo/GetInfo')) {
      return new Response(JSON.stringify({ sinhVien: { MSSV: '52200999', HoTen: 'B', LopCN2: '' } }), { status: 200 });
    }
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    });
  };

  try {
    const collectPromise = new Promise(resolve => {
      getListeners().messageListener(
        { type: 'tdtu:collect-weeks', requestId: 'req-a', count: 1 },
        { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
        resolve
      );
    });
    await new Promise(r => setTimeout(r, 15));
    const loginRes = await new Promise(resolve => {
      getListeners().messageListener(
        { type: 'tdtu:login', username: '52200999', password: 'pw2' },
        { id: 'ext1', url: 'chrome-extension://ext1/popup.html' },
        resolve
      );
    });
    assert.equal(loginRes.ok, true);
    const collectRes = await collectPromise;
    assert.equal(aborted, true, 'account switch must abort in-flight collection');
    assert.equal(collectRes.ok, false);
    assert.equal(collectRes.code, 'ABORTED');
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('executePurgeSyncedEvents survives mid-purge 401 retry after an earlier DELETE returned 404', async () => {
  const { bg, config, shared } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const realFetch = globalThis.fetch;
  const localData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', language: 'en', upcomingOnly: false }
  };
  const sessionData = {
    cachedAuth: { token: 'tok-1', clientId: '12345-test.apps.googleusercontent.com', expiresAt: Date.now() + 60000, scopes: [config.SCOPE] }
  };
  mockChrome.storage.local = {
    get: async keys => typeof keys === 'string' ? { [keys]: localData[keys] } : { ...localData },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => typeof keys === 'string' ? { [keys]: sessionData[keys] } : { ...sessionData },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  shared.applyRawSettings(localData.settings);

  const prevLaunch = mockChrome.identity.launchWebAuthFlow;
  const prevRedirect = mockChrome.identity.getRedirectURL;
  mockChrome.identity.getRedirectURL = () => 'https://ext1.chromiumapp.org/';
  mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
    const state = new URL(url).searchParams.get('state');
    return `https://ext1.chromiumapp.org/#access_token=tok-2&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
  };

  let hit401 = false;
  let goneEv1 = false;
  const ev1 = { id: 'tdtu' + 'a'.repeat(40), status: 'confirmed', start: { dateTime: '2026-12-21T07:00:00+07:00' }, extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class' } } };
  const ev2 = { id: 'tdtu' + 'b'.repeat(40), status: 'confirmed', start: { dateTime: '2026-12-22T07:00:00+07:00' }, extendedProperties: { private: { tdtuApp: 'schedule-exporter', tdtuKind: 'class' } } };
  const remaining = new Map([[ev1.id, ev1], [ev2.id, ev2]]);

  globalThis.fetch = async (url, init) => {
    if (init?.method === 'GET') {
      return new Response(JSON.stringify({ items: [...remaining.values()] }), { status: 200 });
    }
    if (init?.method === 'DELETE') {
      if (url.endsWith('/' + ev1.id) && !goneEv1) {
        goneEv1 = true;
        remaining.delete(ev1.id);
        return new Response('', { status: 404 });
      }
      if (url.endsWith('/' + ev2.id) && !hit401) {
        hit401 = true;
        return new Response('', { status: 401 });
      }
      const id = url.split('/').pop();
      remaining.delete(id);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 404 });
  };

  try {
    const res = await bg.executePurgeSyncedEvents({
      scope: 'all',
      kind: 'class',
      perCalendar: [{ calendarId: 'primary', eventIds: [ev1.id, ev2.id] }]
    });
    assert.equal(res.deleted, 1);
    assert.equal(remaining.size, 0);
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.identity.launchWebAuthFlow = prevLaunch;
    mockChrome.identity.getRedirectURL = prevRedirect;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('runSyncJob preserves created count accurately across a mid-chunk 401 retry', async () => {
  const { bg, config, shared } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const realFetch = globalThis.fetch;
  const localData = {
    settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', language: 'en', upcomingOnly: false }
  };
  const sessionData = {
    cachedAuth: { token: 'tok-1', clientId: '12345-test.apps.googleusercontent.com', expiresAt: Date.now() + 60000, scopes: [config.SCOPE] }
  };
  mockChrome.storage.local = {
    get: async keys => typeof keys === 'string' ? { [keys]: localData[keys] } : { ...localData },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => typeof keys === 'string' ? { [keys]: sessionData[keys] } : { ...sessionData },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  shared.applyRawSettings(localData.settings);

  const prevLaunch = mockChrome.identity.launchWebAuthFlow;
  const prevRedirect = mockChrome.identity.getRedirectURL;
  mockChrome.identity.getRedirectURL = () => 'https://ext1.chromiumapp.org/';
  mockChrome.identity.launchWebAuthFlow = async ({ url }) => {
    const state = new URL(url).searchParams.get('state');
    return `https://ext1.chromiumapp.org/#access_token=tok-2&token_type=Bearer&expires_in=3600&scope=${encodeURIComponent(config.SCOPE)}&state=${state}`;
  };

  const serverEvents = new Map();
  let postAttempts = 0;
  let triggered401 = false;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === 'GET') {
      return new Response(JSON.stringify({ items: [...serverEvents.values()] }), { status: 200 });
    }
    if (init?.method === 'POST') {
      postAttempts++;
      const body = JSON.parse(init.body);
      if (postAttempts === 2 && !triggered401) {
        triggered401 = true;
        return new Response('', { status: 401 });
      }
      serverEvents.set(body.id, { ...body, status: 'confirmed' });
      return new Response(JSON.stringify({ ...body, status: 'confirmed' }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };

  try {
    const events = [1, 2, 3].map(n => {
      const s = String(6 + n).padStart(2, '0');
      const e = String(7 + n).padStart(2, '0');
      return {
        key: `50104${n}|Mon ${n}|G1|2026-11-09T${s}:00:00|2026-11-09T${e}:00:00`,
        body: {
          summary: `Mon ${n}`,
          colorId: '1',
          start: { dateTime: `2026-11-09T${s}:00:00` },
          end: { dateTime: `2026-11-09T${e}:00:00` }
        }
      };
    });
    const res = await bg.runSyncJob('job-midchunk-401', {
      kind: 'classWeek',
      range: { from: '2026-11-09', to: '2026-11-16' },
      events
    });
    assert.equal(triggered401, true);
    assert.equal(res.created, 3);
    assert.equal(res.unchanged, 0);
    assert.equal(serverEvents.size, 3);
  } finally {
    globalThis.fetch = realFetch;
    mockChrome.identity.launchWebAuthFlow = prevLaunch;
    mockChrome.identity.getRedirectURL = prevRedirect;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
  }
});

test('runCheckScheduleFreshness skips during active recheck and preserves changes alert', async () => {
  const { bg, shared } = await modPromise;
  const prevLocal = mockChrome.storage.local;
  const prevSession = mockChrome.storage.session;
  const prevBadge = mockChrome.action.setBadgeText;
  const realFetch = globalThis.fetch;
  let badge = '!';
  const localData = {
    tdtuDeviceId: 'dev-freshness-skip',
    settings: {
      clientId: '12345-test.apps.googleusercontent.com',
      language: 'en',
      freshnessDays: 7,
      autoRecheckHours: 6
    },
    cachedSchedule: { updatedAt: Date.now(), classes: [], exams: [] },
    scheduleAlert: { kind: 'changes', total: 2, summary: '2 changes', ts: Date.now() }
  };
  const sessionData = {
    tdtuApiSession: { token: 'tok-recheck', mssv: '52200123', fullName: 'A', email: '', hasSecondMajor: false, authenticatedAt: 1 }
  };
  mockChrome.storage.local = {
    get: async keys => typeof keys === 'string' ? { [keys]: localData[keys] } : { ...localData },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => typeof keys === 'string' ? { [keys]: sessionData[keys] } : { ...sessionData },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  mockChrome.action.setBadgeText = ({ text }) => { badge = text; };
  shared.applyRawSettings(localData.settings);

  let releaseRecheck;
  const recheckGate = new Promise(r => { releaseRecheck = r; });
  globalThis.fetch = async () => {
    await recheckGate;
    return new Response(JSON.stringify({ lstTerm: [], lstTuanHoc: [] }), { status: 200 });
  };

  try {
    const res = await bg.checkScheduleFreshness(Date.now());
    assert.equal(res.kind, 'changes');
    assert.equal(localData.scheduleAlert?.kind, 'changes');
    assert.equal(badge, '!');

    const recheckPromise = bg.runSilentRecheck({ force: true });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(bg.isRecheckInFlight(), true);
    const skippedRes = await bg.checkScheduleFreshness(Date.now());
    assert.equal(skippedRes.skipped, 'recheck_in_flight');
    releaseRecheck();
    await recheckPromise;
  } finally {
    releaseRecheck?.();
    globalThis.fetch = realFetch;
    mockChrome.storage.local = prevLocal;
    mockChrome.storage.session = prevSession;
    mockChrome.action.setBadgeText = prevBadge;
  }
});

