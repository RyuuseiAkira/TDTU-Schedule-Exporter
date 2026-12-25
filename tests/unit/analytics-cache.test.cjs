// tests/unit/analytics-cache.test.cjs — Up Next, workload/free slots, exam countdown, grid blocks, formatScheduleDiffDetails, schedule cache serialization & diffs.
const { afterEach, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, reset } = installChromeMock();

const modPromise = (async () => {
  const config = await import('../../lib/config.mjs');
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const i18n = await import('../../lib/i18n.mjs');
  const analytics = await import('../../lib/analytics.mjs');
  const googleAuth = await import('../../lib/google-auth.mjs');
  const png = await import('../../lib/timetable-png.mjs');
  const bg = await import('../../background.js');
  return { config, settings, shared, i18n, analytics, googleAuth, png, bg };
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
      { key: '136|final|502044||1', name: 'Keep Final', code: '502044', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' },
      { key: '137|midterm|503044||1', name: 'Other Semester', code: '503044', start: '2027-01-12T08:00:00', end: '2027-01-12T09:00:00', examKind: 'midterm' }
    ],
    now
  });

  // Re-collecting Week 1 (2026-11-09..16) with empty classes drops 'Dropped Class' while preserving Week 2!
  // Re-collecting midterm exams drops 'Old Midterm' while preserving 'Keep Final'!
  await analytics.saveCachedSchedule({
    classes: [],
    replaceRanges: [{ from: '2026-11-09', to: '2026-11-16' }],
    exams: [],
    replaceExamScopes: [{ termId: '136', kind: 'midterm' }],
    now
  });
  const after = await analytics.loadCachedSchedule();
  assert.deepEqual(after.classes.map(c => c.name), ['Next Week Class']);
  assert.deepEqual(after.exams.map(e => e.name), ['Keep Final', 'Other Semester']);
  await analytics.saveCachedSchedule({ classes: [], replaceRanges: [{ from: '2026-11-16', to: '2026-11-23' }], now: new Date(now.getTime() + 86400000) });
  await analytics.saveCachedSchedule({ exams: [], now: new Date(now.getTime() + 2 * 86400000) });
  assert.equal((await analytics.loadCachedSchedule()).classesUpdatedAt, now.getTime());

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
    const { perCalendar } = await bg.scanSyncedEvents({ scope: 'all' });
    await bg.executePurgeSyncedEvents({ scope: 'all', perCalendar });
    assert.equal('lastCollection' in sessionData, false);
    assert.equal(typeof localData.purgeEpoch, 'number');
  } finally {
    globalThis.fetch = realFetch;
  }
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

test('popup and collection cache writes serialize through the background worker', async () => {
  const { analytics } = await modPromise;
  const cacheMod = await import('../../lib/schedule-cache.mjs');
  assert.equal(analytics.loadCachedSchedule, cacheMod.loadCachedSchedule);
  assert.equal(analytics.saveCachedSchedule, cacheMod.saveCachedSchedule);

  const prevLocal = mockChrome.storage.local;
  const prevSendMessage = mockChrome.runtime.sendMessage;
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
    const { vietnamDate } = await import('../../lib/dates.mjs');
    const today = vietnamDate();
    mockChrome.runtime.sendMessage = message => new Promise(resolve => {
      const page = message.options.classes ? 'popup.html' : 'collection.html';
      const sender = { id: mockChrome.runtime.id, url: mockChrome.runtime.getURL(page) };
      assert.equal(getListeners().messageListener(message, sender, resolve), true);
    });
    const classWrite = cacheMod.requestCachedScheduleSave({
      classes: [{ name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: today }]
    });
    const examWrite = cacheMod.requestCachedScheduleSave({
      exams: [{ key: '136|final|502044||1', name: 'Algorithms Final', code: '502044', room: 'A707', start: today + 'T08:00:00', end: today + 'T09:30:00', examKind: 'final' }]
    });
    await Promise.all([classWrite, examWrite]);

    const cached = await cacheMod.loadCachedSchedule();
    assert.equal(cached.classes.length, 1);
    assert.equal(cached.classes[0].code, '502044');
    assert.equal(cached.exams.length, 1);
    assert.equal(cached.exams[0].code, '502044');
  } finally {
    mockChrome.storage.local = prevLocal;
    mockChrome.runtime.sendMessage = prevSendMessage;
  }
});

test('a failed cache read leaves the stored snapshot intact and the queue can recover', async t => {
  const { analytics } = await modPromise;
  let unavailable = true;
  let cachedSchedule = { updatedAt: 100, classes: [], exams: [] };
  const original = cachedSchedule;
  t.mock.method(mockChrome.storage.local, 'get', async () => {
    if (unavailable) throw new Error('Storage unavailable');
    return { cachedSchedule };
  });
  const set = t.mock.method(mockChrome.storage.local, 'set', async values => { cachedSchedule = values.cachedSchedule; });
  await assert.rejects(analytics.saveCachedSchedule({ classes: [] }), /cache update failed/i);
  assert.equal(set.mock.callCount(), 0);
  assert.equal(cachedSchedule, original);
  unavailable = false;
  await analytics.saveCachedSchedule({ classes: [] });
  assert.equal(set.mock.callCount(), 1);
  assert.ok(cachedSchedule.updatedAt > original.updatedAt);
});

test('cache coverage distinguishes empty days from weeks that were never collected', async () => {
  const { analytics } = await modPromise;
  const localData = {};
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  const now = new Date('2026-11-09T07:00:00+07:00');
  const replaceRanges = [{ from: '2026-11-09', to: '2026-11-16' }];
  const lesson = { name: 'Algorithms', code: '502044', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' };
  await analytics.saveCachedSchedule({ classes: [], replaceRanges, now });
  const empty = await analytics.loadCachedSchedule();
  assert.ok(empty.classRanges.some(r => r.from <= replaceRanges[0].from && r.to >= replaceRanges[0].to));
  assert.equal(analytics.diffCachedSchedules([], [lesson], empty.classRanges, replaceRanges).added.length, 1);
  assert.equal(analytics.diffCachedSchedules([lesson], [], [], replaceRanges).removed.length, 1);
  assert.equal(analytics.diffCachedSchedules([], [lesson], [], replaceRanges).totalChanges, 0);
  const classes = [{ ...lesson, group: 'Group 1' }, { ...lesson, group: 'Group 2' }];
  const cache = await analytics.saveCachedSchedule({ classes, replaceRanges, now });
  assert.deepEqual(cache.classes.filter(cls => cls.exactDate === lesson.exactDate).map(cls => cls.group), ['Group 1', 'Group 2']);
});

test('Task 3: diffCachedSchedules detects period/added/removed on overlapping dates', async () => {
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

test('Round 2 #72-4 & #71-3: summarizeCollectedWeeksDiff and collection-runner switchMode status refresh', async () => {
  const { analytics, i18n } = await modPromise;
  const { createCollectionRunner } = await import('../../lib/collection-runner.mjs');
  i18n.setCurrentLanguage('en');

  // 1) summarizeCollectedWeeksDiff handles verified vs incomplete weeks cleanly
  const prevCache = {
    classes: [
      { name: 'PPLT', code: '501042', room: 'F301', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
      { name: 'Algo', code: '502044', room: 'B204', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }
    ],
    classRanges: [
      { from: '2026-11-09', to: '2026-11-16' },
      { from: '2026-11-16', to: '2026-11-23' }
    ]
  };
  const weeks = [
    {
      complete: true,
      range: { from: '2026-11-09', to: '2026-11-16' },
      classes: [{ name: 'PPLT', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }]
    },
    {
      complete: false,
      range: { from: '2026-11-16', to: '2026-11-23' },
      classes: [{ name: 'Partial', code: '502044', room: 'B999', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' }]
    }
  ];
  const summarized = analytics.summarizeCollectedWeeksDiff(prevCache, weeks, i18n.tr);
  assert.equal(summarized.nextClasses.length, 2);
  assert.equal(summarized.verifiedWeeks.length, 1);
  assert.deepEqual(summarized.replaceRanges, [{ from: '2026-11-09', to: '2026-11-16' }]);
  assert.equal(summarized.total, 1);
  assert.match(summarized.summary, /1 room change/);

  // 2) switchMode always updates status for target mode so a lingering exam error never persists in classes mode
  let mode = 'exams';
  let statuses = [];
  let weeksList = [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: [] }];
  let examTabsList = [{ complete: false, exams: [] }];
  let syncedWeek = false;
  let syncedExam = false;
  const dummyEl = () => ({ hidden: false, replaceChildren() {} });
  const runner = createCollectionRunner({
    els: { agendaEl: dummyEl(), retryBtn: dummyEl(), returnToSurveyBtn: null },
    getMode: () => mode,
    setMode: m => { mode = m; },
    getSettings: () => ({ upcomingOnly: false }),
    setCachedSchedule: () => {},
    getWeeks: () => weeksList,
    setWeeks: w => { weeksList = w; },
    getPreviews: () => [{ body: 'w0' }],
    setPreviews: () => {},
    getExamTabs: () => examTabsList,
    setExamTabs: t => { examTabsList = t; },
    getExamPreviews: () => [{ body: 'e0' }],
    setExamPreviews: () => {},
    setActiveIndex: () => {},
    clearPreviewDiffMap: () => {},
    scopeCtrl: {},
    syncCtrl: {
      isBusy: () => false,
      isWeekSynced: () => syncedWeek,
      isExamTabSynced: () => syncedExam
    },
    vaultDialog: {},
    viewCtx: {},
    setStatus: (type, msg) => statuses.push({ type, msg }),
    setCollectProgress: () => {},
    closeFloatingPopovers: () => {},
    resetFilter: () => {},
    recomputeCrossOverlaps: () => {},
    refreshCurrentPreviews: () => {},
    render: () => {}
  });

  runner.markRestored();
  await runner.switchMode('classes');
  assert.equal(mode, 'classes');
  assert.deepEqual(statuses.at(-1), { type: 'success', msg: i18n.tr('collection.readyStatus') });

  syncedWeek = true;
  mode = 'exams';
  await runner.switchMode('classes');
  assert.deepEqual(statuses.at(-1), { type: 'success', msg: i18n.tr('collection.allSynced') });

  // Switching back to incomplete exams restores exam.partialRead error status
  await runner.switchMode('exams');
  assert.deepEqual(statuses.at(-1), { type: 'error', msg: i18n.tr('exam.partialRead') });

  // Complete + synced exams show exam.synced; complete + unsynced show exam.statusReady
  examTabsList = [{ complete: true, exams: [] }];
  syncedExam = true;
  mode = 'classes';
  await runner.switchMode('exams');
  assert.deepEqual(statuses.at(-1), { type: 'success', msg: i18n.tr('exam.synced') });

  syncedExam = false;
  mode = 'classes';
  await runner.switchMode('exams');
  assert.deepEqual(statuses.at(-1), { type: 'success', msg: i18n.tr('exam.statusReady') });
});

test('Task 2: findExamOverlaps detects overlapping exams, ignores adjacent/blacklisted/past-cutoff, and cache round-trips exam note/seat', async () => {
  const { analytics } = await modPromise;

  assert.equal(typeof analytics.findExamOverlaps, 'function');
  assert.equal(typeof analytics.indexExamOverlaps, 'function');

  const exMorning = { key: 't|final|A||1', name: 'Exam A', code: 'A', start: '2026-12-20T07:30:00', end: '2026-12-20T09:00:00' };
  const exOverlap = { key: 't|final|B||1', name: 'Exam B', code: 'B', start: '2026-12-20T08:30:00', end: '2026-12-20T10:00:00' };
  const exAdjacent = { key: 't|final|C||1', name: 'Exam C', code: 'C', start: '2026-12-20T09:00:00', end: '2026-12-20T10:30:00' };
  const exEarlierDay = { key: 't|final|D||1', name: 'Exam D', code: 'D', start: '2026-12-19T13:30:00', end: '2026-12-19T15:00:00' };
  const exEarlierDayOv = { key: 't|final|E||1', name: 'Exam E', code: 'E', start: '2026-12-19T14:00:00', end: '2026-12-19T15:30:00' };

  // Strict adjacent check: 07:30-09:00 vs 09:00-10:30 must NOT overlap
  assert.deepEqual(analytics.findExamOverlaps([exMorning, exAdjacent]), []);

  // Detects overlaps and sorts by dateIso, fromHM, toHM
  // Note: exOverlap (08:30-10:00) overlaps both exMorning (08:30-09:00) and exAdjacent (09:00-10:00),
  // while exMorning (07:30-09:00) and exAdjacent (09:00-10:30) do NOT overlap each other.
  const overlaps = analytics.findExamOverlaps([exMorning, exOverlap, exAdjacent, exEarlierDay, exEarlierDayOv]);
  assert.equal(overlaps.length, 3);
  assert.equal(overlaps[0].dateIso, '2026-12-19');
  assert.equal(overlaps[0].fromHM, '14:00');
  assert.equal(overlaps[0].toHM, '15:00');
  assert.equal(overlaps[1].dateIso, '2026-12-20');
  assert.equal(overlaps[1].fromHM, '08:30');
  assert.equal(overlaps[1].toHM, '09:00');
  assert.equal(overlaps[1].a, exMorning);
  assert.equal(overlaps[1].b, exOverlap);
  assert.equal(overlaps[2].dateIso, '2026-12-20');
  assert.equal(overlaps[2].fromHM, '09:00');
  assert.equal(overlaps[2].toHM, '10:00');
  assert.equal(overlaps[2].a, exOverlap);
  assert.equal(overlaps[2].b, exAdjacent);

  const overlapSet = analytics.indexExamOverlaps(overlaps);
  assert.equal(overlapSet.has(exMorning), true);
  assert.equal(overlapSet.has(exOverlap), true);
  assert.equal(overlapSet.has(exAdjacent), true);
  const isolatedSet = analytics.indexExamOverlaps(analytics.findExamOverlaps([exMorning, exAdjacent]));
  assert.equal(isolatedSet.size, 0);

  // Respects blacklist and cutoff when settings provided
  const filteredBySettings = analytics.findExamOverlaps(
    [exMorning, exOverlap, exEarlierDay, exEarlierDayOv],
    { blacklist: [{ type: 'code', match: 'B' }] },
    '2026-12-20'
  );
  assert.deepEqual(filteredBySettings, []);

  // saveCachedSchedule + loadCachedSchedule round-trip exam.note and exam.seat with length limits
  const localData = {};
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  const now = new Date('2026-12-18T07:00:00+07:00');
  await analytics.saveCachedSchedule({
    exams: [{
      key: '20261|final|502045|Nhóm 2|1',
      termId: '20261',
      name: 'Software Engineering',
      code: '502045',
      group: 'Nhóm 2',
      room: 'B204',
      note: 'Open book ' + 'x'.repeat(250),
      seat: '14-' + '9'.repeat(30),
      start: '2026-12-20T07:30:00',
      end: '2026-12-20T09:00:00',
      examKind: 'final'
    }],
    now
  });
  const cached = await analytics.loadCachedSchedule();
  assert.equal(cached.exams.length, 1);
  assert.equal(cached.exams[0].key, '20261|final|502045|Nhóm 2|1');
  assert.equal(cached.exams[0].note.length, 200);
  assert.ok(cached.exams[0].note.startsWith('Open book '));
  assert.equal(cached.exams[0].seat.length, 24);
  assert.ok(cached.exams[0].seat.startsWith('14-'));
});

test('Task 3: shiftForPeriod, shiftRangeForClass, and formatShiftCanonical follow TDTU 5-shift model and re-export from analytics.mjs', async () => {
  const { analytics } = await modPromise;
  const dates = await import('../../lib/dates.mjs');

  assert.equal(analytics.shiftForPeriod, dates.shiftForPeriod);
  assert.equal(analytics.shiftRangeForClass, dates.shiftRangeForClass);
  assert.equal(analytics.formatShiftCanonical, dates.formatShiftCanonical);

  const expected = {
    1: 1, 2: 1, 3: 1,
    4: 2, 5: 2, 6: 2,
    7: 3, 8: 3, 9: 3,
    10: 4, 11: 4, 12: 4,
    13: 5, 14: 5, 15: 5, 16: 5
  };
  for (let p = 1; p <= 16; p++) {
    assert.equal(dates.shiftForPeriod(p), expected[p], `period ${p}`);
  }
  assert.equal(dates.shiftForPeriod(0), -1);
  assert.equal(dates.shiftForPeriod(17), -1);
  assert.equal(dates.shiftForPeriod(1.5), -1);
  assert.equal(dates.shiftForPeriod(NaN), -1);
  assert.equal(dates.shiftForPeriod(null), -1);

  assert.deepEqual(dates.shiftRangeForClass({ periodStart: 1, periodEnd: 3 }), { startShift: 1, endShift: 1 });
  assert.deepEqual(dates.shiftRangeForClass({ periodStart: 1, periodEnd: 6 }), { startShift: 1, endShift: 2 });
  assert.deepEqual(dates.shiftRangeForClass({ periodStart: 3, periodEnd: 4 }), { startShift: 1, endShift: 2 });
  assert.deepEqual(dates.shiftRangeForClass({ periodStart: 13, periodEnd: 16 }), { startShift: 5, endShift: 5 });
  assert.equal(dates.shiftRangeForClass({ periodStart: 0, periodEnd: 2 }), null);
  assert.equal(dates.shiftRangeForClass({ periodStart: 1, periodEnd: 17 }), null);
  assert.equal(dates.shiftRangeForClass({ periodStart: 4, periodEnd: 2 }), null);
  assert.equal(dates.shiftRangeForClass(null), null);

  assert.equal(dates.formatShiftCanonical(1, 1), 'Ca 1');
  assert.equal(dates.formatShiftCanonical(1, 2), 'Ca 1–2');
  assert.equal(dates.formatShiftCanonical(5, 5), 'Ca 5');
  assert.equal(dates.formatShiftCanonical(0, 1), '');

  const next = analytics.findNextUpcomingSession({
    classes: [{ name: 'Morning', code: '501042', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }],
    exams: []
  }, {}, new Date('2026-11-09T06:20:00+07:00'));
  assert.equal(next.periodStart, 1);
  assert.equal(next.periodEnd, 3);
});

test('Task 5: computeExamGridLayout solves minute-accurate lanes, adjacent exams, dynamic hour clamps, and groupExamsByWeek sorts chronologically', async () => {
  const { analytics } = await modPromise;
  assert.equal(typeof analytics.computeExamGridLayout, 'function');
  assert.equal(typeof analytics.groupExamsByWeek, 'function');

  // Empty week defaults to 07..18 with 7 Mon-Sun days
  const empty = analytics.computeExamGridLayout([], '2026-12-14');
  assert.equal(empty.days.length, 7);
  assert.equal(empty.days[0], '2026-12-14');
  assert.equal(empty.days[6], '2026-12-20');
  assert.equal(empty.startHour, 7);
  assert.equal(empty.endHour, 18);
  assert.deepEqual(empty.blocks, []);

  // Adjacent exams (07:30-09:00 and 09:00-10:30) MUST stay subCols === 1
  const adjA = { key: 'a', name: 'Adj A', code: 'A', start: '2026-12-15T07:30:00', end: '2026-12-15T09:00:00' };
  const adjB = { key: 'b', name: 'Adj B', code: 'B', start: '2026-12-15T09:00:00', end: '2026-12-15T10:30:00' };
  const adjLayout = analytics.computeExamGridLayout([adjB, adjA], '2026-12-14');
  assert.equal(adjLayout.blocks.length, 2);
  assert.equal(adjLayout.startHour, 7);
  assert.equal(adjLayout.endHour, 11); // minimum 4-hour span
  assert.equal(adjLayout.blocks[0].dayIndex, 1);
  assert.equal(adjLayout.blocks[0].subCols, 1);
  assert.equal(adjLayout.blocks[0].subCol, 0);
  assert.equal(adjLayout.blocks[1].subCols, 1);
  assert.equal(adjLayout.blocks[1].subCol, 0);

  // Clamp bounds to [6, 22] with >= 4-hour span
  const early = analytics.computeExamGridLayout(
    [{ key: 'e', name: 'Early', start: '2026-12-14T05:30:00', end: '2026-12-14T06:30:00' }],
    '2026-12-14'
  );
  assert.equal(early.startHour, 6);
  assert.equal(early.endHour, 10);

  const late = analytics.computeExamGridLayout(
    [{ key: 'l', name: 'Late', start: '2026-12-14T20:30:00', end: '2026-12-14T22:45:00' }],
    '2026-12-14'
  );
  assert.equal(late.startHour, 18);
  assert.equal(late.endHour, 22);

  // 2-way overlap gets distinct subCol in 0..1 with subCols === 2
  const o2a = { key: 'o2a', name: 'O2A', start: '2026-12-16T07:30:00', end: '2026-12-16T09:00:00' };
  const o2b = { key: 'o2b', name: 'O2B', start: '2026-12-16T08:30:00', end: '2026-12-16T10:00:00' };
  const layout2 = analytics.computeExamGridLayout([o2a, o2b], '2026-12-14');
  assert.equal(layout2.blocks.length, 2);
  assert.equal(layout2.blocks[0].subCols, 2);
  assert.equal(layout2.blocks[1].subCols, 2);
  assert.notEqual(layout2.blocks[0].subCol, layout2.blocks[1].subCol);

  // 3-way overlap gets distinct subCol in 0..2 with subCols === 3
  const o3a = { key: 'o3a', name: 'O3A', start: '2026-12-17T07:30:00', end: '2026-12-17T09:30:00' };
  const o3b = { key: 'o3b', name: 'O3B', start: '2026-12-17T08:00:00', end: '2026-12-17T10:00:00' };
  const o3c = { key: 'o3c', name: 'O3C', start: '2026-12-17T08:30:00', end: '2026-12-17T10:30:00' };
  const layout3 = analytics.computeExamGridLayout([o3c, o3a, o3b], '2026-12-14');
  assert.equal(layout3.blocks.length, 3);
  assert.ok(layout3.blocks.every(b => b.subCols === 3));
  assert.deepEqual(layout3.blocks.map(b => b.subCol).sort((a, b) => a - b), [0, 1, 2]);

  // Lane reuse inside overlapping cluster: o3a (07:30-09:00), o3b (08:00-10:00), o3c (09:00-10:30) -> subCols === 2
  const rA = { key: 'rA', name: 'rA', start: '2026-12-18T07:30:00', end: '2026-12-18T09:00:00' };
  const rB = { key: 'rB', name: 'rB', start: '2026-12-18T08:00:00', end: '2026-12-18T10:00:00' };
  const rC = { key: 'rC', name: 'rC', start: '2026-12-18T09:00:00', end: '2026-12-18T10:30:00' };
  const layoutReuse = analytics.computeExamGridLayout([rA, rB, rC], '2026-12-14');
  assert.ok(layoutReuse.blocks.every(b => b.subCols === 2));
  assert.equal(layoutReuse.blocks[0].subCol, layoutReuse.blocks[2].subCol);
  assert.notEqual(layoutReuse.blocks[0].subCol, layoutReuse.blocks[1].subCol);

  // Out-of-week exams excluded; groupExamsByWeek groups across multiple weeks chronologically
  const w1a = { key: 'w1a', name: 'W1A', start: '2026-12-15T08:00:00', end: '2026-12-15T09:30:00' };
  const w1b = { key: 'w1b', name: 'W1B', start: '2026-12-20T13:30:00', end: '2026-12-20T15:00:00' }; // Sunday belongs to Mon 2026-12-14
  const w2 = { key: 'w2', name: 'W2', start: '2026-12-22T08:00:00', end: '2026-12-22T09:30:00' };
  const bad = { key: 'bad', name: 'Bad', start: '', end: '' };
  assert.equal(analytics.computeExamGridLayout([w1a, w1b, w2], '2026-12-14').blocks.length, 2);
  const grouped = analytics.groupExamsByWeek([w2, w1b, bad, w1a]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].mondayIso, '2026-12-14');
  assert.deepEqual(grouped[0].exams.map(e => e.key), ['w1a', 'w1b']);
  assert.equal(grouped[1].mondayIso, '2026-12-21');
  assert.deepEqual(grouped[1].exams.map(e => e.key), ['w2']);
});
