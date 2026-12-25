// tests/unit/export-scrapers.test.cjs — ICS/CSV/Google payloads, room helper, Mobile API -> export sync-key continuity, renderTimetablePngBlob.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, reset } = installChromeMock();

const modPromise = (async () => {
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const exp = await import('../../lib/export.mjs');
  const parser = await import('../../lib/tdtu-parser.mjs');
  const analytics = await import('../../lib/analytics.mjs');
  const png = await import('../../lib/timetable-png.mjs');
  const scheduleCache = await import('../../lib/schedule-cache.mjs');
  const syncEngine = await import('../../lib/sync-engine.mjs');
  return { settings, shared, exp, parser, analytics, png, scheduleCache, syncEngine };
})();

beforeEach(async () => {
  reset();
  const { shared } = await modPromise;
  shared.applyRawSettings(null);
});

afterEach(async () => {
  reset();
  const { shared } = await modPromise;
  shared.applyRawSettings(null);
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

test('v5: parseRoomInfo + buildDescription append personal subject note and room helper', async () => {
  const { analytics, shared, settings, exp } = await modPromise;
  assert.deepEqual(analytics.parseRoomInfo('F307'), {
    building: 'F', floor: '3', online: false,
    label: 'Bldg F · Fl 3', labelEn: 'Bldg F · Fl 3', labelVi: 'Tòa F · Tầng 3'
  });
  assert.deepEqual(analytics.parseRoomInfo('A001'), {
    building: 'A', floor: 'G', online: false,
    label: 'Bldg A · Fl G', labelEn: 'Bldg A · Fl G', labelVi: 'Tòa A · Trệt'
  });
  assert.deepEqual(analytics.parseRoomInfo('A0702'), {
    building: 'A', floor: '7', online: false,
    label: 'Bldg A · Fl 7', labelEn: 'Bldg A · Fl 7', labelVi: 'Tòa A · Tầng 7'
  });
  assert.deepEqual(analytics.parseRoomInfo('E0201'), {
    building: 'E', floor: '2', online: false,
    label: 'Bldg E · Fl 2', labelEn: 'Bldg E · Fl 2', labelVi: 'Tòa E · Tầng 2'
  });
  assert.deepEqual(analytics.parseRoomInfo('Zoom Online'), {
    building: '', floor: '', online: true,
    label: 'Online', labelEn: 'Online', labelVi: 'Online'
  });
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

test('Review Focus #4: Mobile API parser preserves v2.1.7 Google Calendar sync keys and skip-key continuity', async () => {
  const { settings, exp, parser, scheduleCache, syncEngine } = await modPromise;
  const s = settings.sanitizeSettings({ language: 'en' });

  const weeksTable = parser.normalizeWeeksTable([
    { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-11-09T00:00:00', NgayKetThuc: '2026-11-15T00:00:00', HocKy: '1', NamHoc: '2026-2027' }
  ]);
  const apiClasses = parser.expandTimetableClasses({
    items: [
      {
        MaMH: '501042',
        TenMonHoc: 'Phương pháp lập trình',
        TenMonHocEn: 'Programming Methodology',
        Nhom: '01',
        ToTH: '00',
        Phong: 'F307',
        Thu: 2,
        TietBatDau: 1,
        SoTiet: 3,
        Tuan: '1'
      },
      {
        MaMH: '502044',
        TenMonHoc: 'Tổ chức máy tính',
        TenMonHocEn: 'Computer Organization',
        Nhom: '01',
        ToTH: '02',
        Phong: 'B204',
        Thu: 4,
        TietBatDau: 7,
        SoTiet: 3,
        Tuan: '1'
      }
    ],
    weeksTable
  });

  const legacyClasses = [
    {
      name: 'Phương pháp lập trình',
      engName: 'Programming Methodology',
      code: '501042',
      group: 'Nhóm 1',
      room: 'F307',
      dayOfWeek: 1,
      periodStart: 1,
      periodEnd: 3,
      exactDate: '2026-11-09'
    },
    {
      name: 'Tổ chức máy tính',
      engName: 'Computer Organization',
      code: '502044',
      group: 'Nhóm 1 - Tổ 2',
      room: 'B204',
      dayOfWeek: 3,
      periodStart: 7,
      periodEnd: 9,
      exactDate: '2026-11-11'
    }
  ];

  const apiGoogleEvents = exp.buildGoogleEvents(apiClasses, s);
  const legacyGoogleEvents = exp.buildGoogleEvents(legacyClasses, s);
  assert.equal(apiGoogleEvents.length, legacyGoogleEvents.length);
  for (let i = 0; i < legacyGoogleEvents.length; i++) {
    assert.equal(apiGoogleEvents[i].key, legacyGoogleEvents[i].key);
    assert.equal(apiGoogleEvents[i].subjectKey, legacyGoogleEvents[i].subjectKey);
    assert.equal(apiGoogleEvents[i].body.start.dateTime, legacyGoogleEvents[i].body.start.dateTime);
    assert.equal(apiGoogleEvents[i].body.end.dateTime, legacyGoogleEvents[i].body.end.dateTime);
    assert.equal(settings.sessionSkipKey(apiClasses[i]), settings.sessionSkipKey(legacyClasses[i]));
  }

  const apiExamTabs = parser.normalizeExams({
    termId: '136',
    termName: 'HK1/2026-2027',
    items: [
      {
        MonHocID: 'D02031',
        TenMonHoc: 'Giải thuật',
        TenMonHocEn: 'Algorithms',
        NhomThi: '05',
        ToThi: '00',
        Phong: 'A707',
        NgayThi: '2026-12-20T00:00:00',
        GioThi: '08:00',
        ThoiLuong: '90',
        LoaiKyThi: 'CK'
      }
    ]
  });
  const legacyExams = [{
    key: '136|final|D02031|Nhóm 5|1',
    termId: '136',
    name: 'Giải thuật',
    engName: 'Algorithms',
    code: 'D02031',
    group: 'Nhóm 5',
    room: 'A707',
    start: '2026-12-20T08:00:00',
    end: '2026-12-20T09:30:00',
    examKind: 'final'
  }];

  assert.equal(apiExamTabs.length, 1);
  const apiGoogleExams = exp.buildGoogleExamEvents(apiExamTabs[0].exams, s);
  const legacyGoogleExams = exp.buildGoogleExamEvents(legacyExams, s);
  assert.equal(apiGoogleExams.length, 1);
  assert.equal(apiGoogleExams[0].key, legacyGoogleExams[0].key);
  assert.equal(apiGoogleExams[0].body.start.dateTime, legacyGoogleExams[0].body.start.dateTime);
  assert.equal(apiGoogleExams[0].body.end.dateTime, legacyGoogleExams[0].body.end.dateTime);

  // Leading-dash Tuan + BeginDate with empty weeksTable preserves exact Google Calendar sync key and sessionSkipKey
  const leadingDashClasses = parser.expandTimetableClasses({
    weeksTable: [],
    items: [
      {
        MaMH: '501042',
        TenMonHoc: 'Phương pháp lập trình',
        TenMonHocEn: 'Programming Methodology',
        Nhom: '01',
        ToTH: '00',
        Phong: 'F307',
        Thu: 2,
        TietBatDau: 1,
        SoTiet: 3,
        Tuan: '--------------------1',
        BeginDate: '2026-11-09T00:00:00'
      }
    ]
  });
  assert.equal(leadingDashClasses.length, 1);
  const leadingDashEvents = exp.buildGoogleEvents(leadingDashClasses, s);
  assert.equal(leadingDashEvents[0].key, legacyGoogleEvents[0].key);
  assert.equal(leadingDashEvents[0].subjectKey, legacyGoogleEvents[0].subjectKey);
  assert.equal(leadingDashEvents[0].body.start.dateTime, legacyGoogleEvents[0].body.start.dateTime);
  assert.equal(settings.sessionSkipKey(leadingDashClasses[0]), settings.sessionSkipKey(legacyClasses[0]));

  // Non-numeric termId + hyphenated exam code round-trip through schedule-cache and prepareExamSync
  const flexExamTabs = parser.normalizeExams({
    termId: '2026-2027-1',
    termName: 'HK1/2026-2027',
    items: [
      {
        MonHocID: '502-045',
        TenMonHoc: 'Công nghệ phần mềm',
        NhomThi: '01',
        Phong: 'A707',
        NgayThi: '2026-12-20T00:00:00',
        GioThi: '08:00',
        ThoiLuong: '90',
        LoaiKyThi: 'CK'
      }
    ]
  });
  assert.equal(flexExamTabs.length, 1);
  assert.equal(flexExamTabs[0].exams[0].code, '502-045');
  assert.equal(flexExamTabs[0].exams[0].termId, '2026-2027-1');

  const localData = {};
  mockChrome.storage.local = {
    get: async key => ({ [key]: localData[key] }),
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  await scheduleCache.saveCachedSchedule({
    exams: flexExamTabs[0].exams,
    replaceExamScopes: [{ termId: '2026-2027-1', kind: 'final' }],
    now: new Date('2026-12-01T00:00:00Z')
  });
  const cached = await scheduleCache.loadCachedSchedule();
  assert.equal(cached.exams.length, 1);
  assert.equal(cached.exams[0].termId, '2026-2027-1');
  assert.equal(cached.exams[0].code, '502-045');

  const flexGoogleExams = exp.buildGoogleExamEvents(cached.exams, s);
  const prepared = syncEngine.prepareExamSync({
    rawEvents: flexGoogleExams,
    cutoff: '',
    termId: '',
    examKind: '',
    complete: true
  });
  assert.equal(prepared.resolvedTerm, '2026-2027-1');
  assert.equal(prepared.resolvedKind, 'final');
  assert.equal(prepared.items.length, 1);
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

    // 4) Prefers OffscreenCanvas + native ctx.roundRect + convertToBlob when OffscreenCanvas is available
    const prevOffscreen = globalThis.OffscreenCanvas;
    let roundRectCalls = 0;
    let convertCalls = 0;
    try {
      globalThis.OffscreenCanvas = class MockOffscreenCanvas {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext(kind) {
          if (kind !== '2d') return null;
          return {
            textBaseline: 'top', textAlign: 'left', fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', globalAlpha: 1,
            scale() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
            roundRect() { roundRectCalls++; },
            stroke() {}, clip() {}, fill() {}, fillRect() {}, fillText() {},
            measureText(str) { return { width: String(str).length * 6 }; },
            createLinearGradient() { return { addColorStop() {} }; },
            createRadialGradient() { return { addColorStop() {} }; }
          };
        }
        async convertToBlob(opts) {
          convertCalls++;
          return { type: opts.type, size: 256, offscreen: true };
        }
      };
      const offBlob = await png.renderTimetablePngBlob({
        classes: [
          { name: 'Algorithms', code: '502044', room: 'F307', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' }
        ],
        range: { from: '2026-11-09', to: '2026-11-16' },
        settings: sDay
      });
      assert.equal(offBlob.offscreen, true);
      assert.equal(offBlob.type, 'image/png');
      assert.equal(convertCalls, 1);
      assert.ok(roundRectCalls >= 5, 'native ctx.roundRect should be used for accent bar, pill, panel, cards, and border');
    } finally {
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  } finally {
    globalThis.document = prevDoc;
  }
});

test('csvCell and generateCSV neutralize formula-injection prefixes and escape quotes', async () => {
  const { exp, settings } = await modPromise;
  assert.equal(exp.csvCell('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
  assert.equal(exp.csvCell('+1+1'), '"\'+1+1"');
  assert.equal(exp.csvCell('-1+1'), '"\'-1+1"');
  assert.equal(exp.csvCell('@SUM(1,2)'), '"\'@SUM(1,2)"');
  assert.equal(exp.csvCell('\tcmd'), '"\'\tcmd"');
  assert.equal(exp.csvCell('\rcmd'), '"\'\rcmd"');
  assert.equal(exp.csvCell('Room "A707"'), '"Room ""A707"""');
  assert.equal(exp.csvCell('=HYPERLINK("https://x")'), '"\'=HYPERLINK(""https://x"")"');
  assert.equal(exp.csvCell('501042'), '"501042"');

  const s = settings.sanitizeSettings({ language: 'en' });
  const csv = exp.generateCSV([{
    name: '=CMD()',
    engName: '@evil',
    code: '501042',
    room: 'Room "B"',
    group: 'Nhóm 1',
    dayOfWeek: 1,
    periodStart: 1,
    periodEnd: 2,
    exactDate: '2026-11-09'
  }], s);
  const rows = csv.split('\n');
  assert.equal(rows.length, 2);
  assert(rows[1].includes('"\'=CMD()"'));
  assert(rows[1].includes('"\'@evil"'));
  assert(rows[1].includes('"Room ""B"""'));
});

