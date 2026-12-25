// tests/unit/settings-dates.test.cjs — Schema migration/sanitization, JSON backup, lib/dates.mjs, filters, skip keys, lib/templates.mjs, appearance helpers.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const mockApi = installChromeMock();

const modPromise = (async () => {
  const config = await import('../../lib/config.mjs');
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const exp = await import('../../lib/export.mjs');
  const scheduleUi = await import('../../lib/schedule-ui.mjs');
  return { config, settings, shared, exp, scheduleUi };
})();

beforeEach(async () => {
  mockApi.reset();
  const { shared } = await modPromise;
  shared.applyRawSettings(null);
});

afterEach(async () => {
  mockApi.reset();
  const { shared } = await modPromise;
  shared.applyRawSettings(null);
});

test('diagnostics bounds concurrent writes and records only approved fields', async t => {
  const { readDiagnostics, recordDiagnostic } = await import('../../lib/diagnostics.mjs');
  const storage = globalThis.chrome.storage.local;
  const session = globalThis.chrome.storage.session;
  const data = {};
  const volatile = {};
  let full = false;
  t.mock.method(storage, 'get', async key => ({ [key]: data[key] }));
  t.mock.method(storage, 'set', async values => {
    if (full) throw new Error('QUOTA_BYTES');
    Object.assign(data, values);
  });
  t.mock.method(session, 'get', async key => ({ [key]: volatile[key] }));
  const releaseSessionWrite = Promise.withResolvers();
  t.mock.method(session, 'set', async values => {
    await releaseSessionWrite.promise;
    Object.assign(volatile, values);
  });
  await Promise.all(Array.from({ length: 105 }, (_, i) => recordDiagnostic('collection.classes-read', i)));
  assert.equal(await recordDiagnostic('https://portal.invalid/?Token=private'), false);
  await recordDiagnostic('settings.load-failed', 'private value');
  const entries = await readDiagnostics();
  assert.equal(entries.length, 100);
  assert.equal(entries[0].count, 6);
  assert.equal(entries.at(-2).count, 104);
  assert.deepEqual(Object.keys(entries.at(-1)), ['ts', 'event']);

  full = true;
  const saved = recordDiagnostic('collection.cache-unavailable');
  let exported = false;
  const download = readDiagnostics().then(logs => { exported = true; return logs; });
  await new Promise(setImmediate);
  assert.equal(exported, false, 'The download must wait for a previously queued write');
  releaseSessionWrite.resolve();
  assert.equal(await saved, true);
  assert.equal(volatile.diagnosticLog[0].event, 'collection.cache-unavailable');
  const fallbackEntries = await download;
  assert.equal(fallbackEntries.length, 100);
  assert.equal(fallbackEntries.at(-1).event, 'collection.cache-unavailable');
});

test('diagnostics records numeric-only collection.api-parse-summary metadata and strips PII/non-integers', async t => {
  const { readDiagnostics, recordDiagnostic, reportDiagnostic } = await import('../../lib/diagnostics.mjs');
  const data = {};
  t.mock.method(globalThis.chrome.storage.local, 'get', async key => ({ [key]: data[key] }));
  t.mock.method(globalThis.chrome.storage.local, 'set', async values => { Object.assign(data, values); });
  t.mock.method(globalThis.chrome.storage.session, 'get', async () => ({}));

  assert.equal(await recordDiagnostic('collection.api-parse-summary', 2, {
    rawCount: 5, parsedCount: 12, weekCount: 2,
    mssv: '52200123', token: 'secret', rawCountNeg: -1, badStr: 'oops'
  }), true);
  assert.equal(await recordDiagnostic('collection.api-parse-summary', 1, {
    rawCount: -3, parsedCount: '99', weekCount: 1.5
  }), true);
  const entries = await readDiagnostics();
  assert.equal(entries.length, 2);
  assert.deepEqual(Object.keys(entries[0]).sort(), ['count', 'event', 'parsedCount', 'rawCount', 'ts', 'weekCount']);
  assert.equal(entries[0].rawCount, 5);
  assert.equal(entries[0].parsedCount, 12);
  assert.equal(entries[0].weekCount, 2);
  assert.deepEqual(Object.keys(entries[1]).sort(), ['count', 'event', 'ts']);

  const sent = [];
  const prevSendMessage = globalThis.chrome.runtime.sendMessage;
  globalThis.chrome.runtime.sendMessage = async msg => { sent.push(msg); };
  t.mock.method(console, 'info', () => {});
  try {
    await reportDiagnostic('collection.api-parse-summary', 3, {
      rawCount: 7, parsedCount: 14, weekCount: 0, mssv: '52200123', token: 'secret'
    });
  } finally {
    globalThis.chrome.runtime.sendMessage = prevSendMessage;
  }
  assert.deepEqual(sent, [{
    type: 'diagnostics:record',
    event: 'collection.api-parse-summary',
    count: 3,
    rawCount: 7,
    parsedCount: 14,
    weekCount: 0
  }]);
});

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

test('typed filters distinguish exact codes from name keywords and preserve legacy rules', async () => {
  const { shared } = await modPromise;
  const cls = { code: 'TTSH01', name: 'Sinh hoạt TTSH01 - Nhóm 5' };
  assert.equal(shared.matchesFilter(cls, { type: 'code', match: 'ttsh01' }), true);
  assert.equal(shared.matchesFilter(cls, { type: 'code', match: 'sinh hoạt' }), false);
  assert.equal(shared.matchesFilter(cls, { type: 'name', match: 'NHÓM 5' }), true);
  assert.equal(shared.matchesFilter(cls, { match: 'sinh hoạt' }), true);
  assert.equal(shared.matchesFilter(cls, { match: '01' }), false);
  assert.equal(shared.matchesFilter({ name: 'Phương pháp lập trình' }, { match: 'lap trinh', type: 'name' }), true);
  assert.equal(shared.matchesFilter({ name: 'Đồ họa máy tính' }, { match: 'do hoa', type: 'name' }), true);
});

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

test('Task 1: lib/dates.mjs pure ISO/Vietnam helpers and config v6 defaults', async () => {
  const { config } = await modPromise;
  const dates = await import('../../lib/dates.mjs');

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
  const templates = await import('../../lib/templates.mjs');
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

    // Deprecated addListener-only MediaQueryList is ignored (no legacy shim)
    let legacyCalls = 0;
    globalThis.matchMedia = () => ({ matches: false, addListener() { legacyCalls++; }, removeListener() {} });
    const noopUnbind = scheduleUi.bindSystemThemeListener(() => ({ uiTheme: 'system', minimalMode: false }), fakeRoot);
    noopUnbind();
    assert.equal(legacyCalls, 0);
  } finally {
    globalThis.matchMedia = prevMatchMedia;
  }
});

test('v7 Final Fix I3: renderTemplate collapses multi-separator empty wrappers and inner stray delimiters', async () => {
  const templates = await import('../../lib/templates.mjs');
  const emptyVars = templates.buildTemplateVars({ name: 'Web Dev', code: '', room: '', group: '' }, {});
  assert.equal(templates.renderTemplate('({room} - {building} · {floor})', emptyVars), '');

  const onlineVars = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: 'Zoom Online', group: 'Nhóm 5' }, {});
  assert.equal(templates.renderTemplate('({building} · {floor} - {room})', onlineVars), '(Zoom Online)');

  const oneEmptyLeft = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: '', group: 'Nhóm 5' }, {});
  assert.equal(templates.renderTemplate('({room}, {group})', oneEmptyLeft), '(Nhóm 5)');

  const oneEmptyRight = templates.buildTemplateVars({ name: 'Web Dev', code: '501042', room: 'F307', group: '' }, {});
  assert.equal(templates.renderTemplate('({room}, {group})', oneEmptyRight), '(F307)');
});

test('createSettingsStore.load awaits schema migration write before resolving', async () => {
  const { settings, config } = await modPromise;
  const writes = [];
  let releaseMigrationWrite;
  const storageArea = {
    async get() {
      return { settings: { schemaVersion: 4, language: 'vi', upcomingOnly: true } };
    },
    set(obj) {
      writes.push(obj.settings.schemaVersion);
      return new Promise(resolve => {
        releaseMigrationWrite = () => resolve();
      });
    }
  };
  const store = settings.createSettingsStore(storageArea);
  let loadResolved = false;
  const loading = store.load().then(res => { loadResolved = true; return res; });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(writes.length, 1);
  assert.equal(writes[0], config.SETTINGS_SCHEMA_VERSION);
  assert.equal(loadResolved, false, 'load() must await the schema migration set()');
  releaseMigrationWrite();
  const loaded = await loading;
  assert.equal(loaded.schemaVersion, config.SETTINGS_SCHEMA_VERSION);
  assert.equal(loaded.language, 'vi');
});

test('Task 3: foldDiacritics, {shift} template token, language-independent Google events, and bilingual UI room/shift helpers', async () => {
  const dates = await import('../../lib/dates.mjs');
  const templates = await import('../../lib/templates.mjs');
  const { shared, exp, scheduleUi, settings } = await modPromise;

  assert.equal(dates.foldDiacritics('Đồ họa máy tính'), 'Do hoa may tinh');
  assert.equal(dates.foldDiacritics('đường dẫn'), 'duong dan');
  assert(templates.TITLE_TOKENS.includes('{shift}'));
  assert(templates.DESCRIPTION_TOKENS.includes('{shift}'));

  const singleShiftCls = {
    code: '501042', name: 'Phương pháp lập trình', engName: 'Programming Methodology',
    group: 'Nhóm 5', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09'
  };
  const multiShiftCls = { ...singleShiftCls, periodStart: 1, periodEnd: 6 };
  const examItem = { code: '501042', name: 'Thi PPLT', room: 'A001', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00' };

  const singleVars = templates.buildTemplateVars(singleShiftCls, { showRoomHelper: true });
  const multiVars = templates.buildTemplateVars(multiShiftCls, { showRoomHelper: true });
  const examVars = templates.buildTemplateVars(examItem, { showRoomHelper: true });

  assert.equal(templates.renderTemplate('{shift} · {name}', singleVars), 'Ca 1 · Phương pháp lập trình');
  assert.equal(templates.renderTemplate('{shift} | {roomHelper}', multiVars), 'Ca 1–2 | Bldg F · Fl 3');
  assert.equal(templates.renderTemplate('{shift} · {name}', examVars), 'Thi PPLT');

  // Review Focus #2: changing UI language must keep buildGoogleEvents byte-identical even with {shift} + {roomHelper}
  const tplBase = {
    titleFormat: 'custom',
    titleTemplate: '{shift} · {name}',
    descriptionTemplate: '{shift} | {roomHelper} | {periods}',
    showRoomHelper: true
  };
  const enSettings = settings.sanitizeSettings({ ...tplBase, language: 'en' });
  const viSettings = settings.sanitizeSettings({ ...tplBase, language: 'vi' });
  assert.equal(
    JSON.stringify(exp.buildGoogleEvents([singleShiftCls], viSettings)),
    JSON.stringify(exp.buildGoogleEvents([singleShiftCls], enSettings))
  );
  assert.equal(shared.buildDescription(singleShiftCls, viSettings), 'Ca 1 | Bldg F · Fl 3 | P1–P3');

  // Bilingual UI room hints and shift badges
  assert.deepEqual(scheduleUi.formatRoomText('F307', true, 'en'), { text: 'F307', hint: 'Bldg F · Fl 3' });
  assert.deepEqual(scheduleUi.formatRoomText('F307', true, 'vi'), { text: 'F307', hint: 'Tòa F · Tầng 3' });
  assert.deepEqual(scheduleUi.formatRoomText('A001', true, 'en'), { text: 'A001', hint: 'Bldg A · Fl G' });
  assert.deepEqual(scheduleUi.formatRoomText('A001', true, 'vi'), { text: 'A001', hint: 'Tòa A · Trệt' });
  assert.deepEqual(scheduleUi.formatRoomText('Zoom Online', true, 'vi'), { text: 'Zoom Online', hint: '' });

  assert.equal(scheduleUi.formatShiftBadge({ periodStart: 1, periodEnd: 3 }, 'en'), 'Shift 1');
  assert.equal(scheduleUi.formatShiftBadge({ periodStart: 1, periodEnd: 3 }, 'vi'), 'Ca 1');
  assert.equal(scheduleUi.formatShiftBadge({ periodStart: 1, periodEnd: 6 }, 'en'), 'Shift 1–2');
  assert.equal(scheduleUi.formatShiftBadge({ periodStart: 1, periodEnd: 6 }, 'vi'), 'Ca 1–2');
  assert.equal(scheduleUi.formatShiftBadge({ periodStart: 0, periodEnd: 2 }, 'en'), '');
});

test('Task 4: academic year/part rollover helpers and defaultSemester settings sanitization/round-trip', async () => {
  const dates = await import('../../lib/dates.mjs');
  const { config, settings } = await modPromise;

  assert.equal(dates.inferAcademicStartYear('2026-12-20'), 2026);
  assert.equal(dates.inferExpectedAcademicPart('2026-12-20'), 1);
  assert.equal(dates.inferAcademicStartYear('2026-03-15'), 2025);
  assert.equal(dates.inferExpectedAcademicPart('2026-03-15'), 2);
  assert.equal(dates.inferAcademicStartYear('2026-07-10'), 2025);
  assert.equal(dates.inferExpectedAcademicPart('2026-07-10'), 3);
  assert.equal(dates.inferAcademicStartYear('2026-08-01'), 2026);
  assert.equal(dates.inferExpectedAcademicPart('2026-08-01'), 1);
  assert.equal(dates.inferAcademicStartYear('2026-05-31'), 2025);
  assert.equal(dates.inferExpectedAcademicPart('2026-05-31'), 2);
  assert.equal(dates.inferAcademicStartYear('2026-06-01'), 2025);
  assert.equal(dates.inferExpectedAcademicPart('2026-06-01'), 3);
  assert.equal(dates.inferAcademicStartYear('not-a-date'), null);
  assert.equal(dates.inferExpectedAcademicPart('2026-02-29'), 0);

  assert.deepEqual(config.DEFAULT_SEMESTER_OPTIONS, ['auto', 'hk1', 'hk2', 'hk3']);
  assert.equal(config.DEFAULTS.defaultSemester, 'auto');

  for (const valid of ['auto', 'hk1', 'hk2', 'hk3']) {
    assert.equal(settings.sanitizeSettings({ defaultSemester: valid }).defaultSemester, valid);
    const exported = settings.buildExportableSettings({ defaultSemester: valid });
    assert.equal(exported.settings.defaultSemester, valid);
    const imported = settings.parseImportedSettings(JSON.stringify(exported));
    assert.equal(imported.defaultSemester, valid);
  }
  assert.equal(settings.sanitizeSettings({ defaultSemester: 'hk9' }).defaultSemester, 'auto');
  assert.equal(settings.sanitizeSettings({ defaultSemester: 123 }).defaultSemester, 'auto');
  assert.equal(settings.sanitizeSettings({}).defaultSemester, 'auto');
});
