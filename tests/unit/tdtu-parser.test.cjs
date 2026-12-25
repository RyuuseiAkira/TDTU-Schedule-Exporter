// tests/unit/tdtu-parser.test.cjs — Mobile API config constants, dates summer term, and pure parser/normalizer.
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('sentinel dates, ISO/dd-MM-yyyy parsing, Thu mapping, and formatGroupLabel continuity', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');
  const dates = await import('../../lib/dates.mjs');

  assert.equal(parser.isSentinelDate('0001-01-01T00:00:00'), true);
  assert.equal(parser.isSentinelDate('0001-01-01'), true);
  assert.equal(parser.isSentinelDate('01/01/0001'), true);
  assert.equal(parser.isSentinelDate('1899-12-30T00:00:00'), true);
  assert.equal(parser.isSentinelDate('2025-08-18T00:00:00'), false);
  assert.equal(parser.isSentinelDate(''), false);
  assert.equal(parser.isSentinelDate(null), false);

  assert.equal(parser.parseApiDate('0001-01-01T00:00:00'), null);
  assert.equal(parser.parseApiDate('01/01/0001'), null);
  assert.equal(parser.parseApiDate('2025-08-18T00:00:00'), '2025-08-18');
  assert.equal(parser.parseApiDate('20/12/2025'), '2025-12-20');
  assert.equal(parser.parseApiDate('31/02/2025'), null);
  assert.equal(parser.parseApiDate('29/02/2024'), '2024-02-29');
  assert.equal(parser.parseApiDate('29/02/2025'), null);
  assert.equal(parser.parseApiDate(null), null);

  assert.equal(parser.mapThuToDayOfWeek(2), 1);
  assert.equal(parser.mapThuToDayOfWeek('7'), 6);
  assert.equal(parser.mapThuToDayOfWeek(8), 0);
  assert.equal(parser.mapThuToDayOfWeek('CN'), 0);
  assert.equal(parser.mapThuToDayOfWeek('Chủ nhật'), 0);
  assert.equal(parser.mapThuToDayOfWeek('Thứ 4'), 3);
  assert.equal(parser.mapThuToDayOfWeek(1), null);
  assert.equal(parser.mapThuToDayOfWeek(9), null);
  assert.equal(parser.mapThuToDayOfWeek(2.5), null);
  assert.equal(parser.mapThuToDayOfWeek(''), null);

  // Review Focus #4: strip leading zeros so group strings match legacy Google Calendar keys
  assert.equal(parser.formatGroupLabel('01', ''), 'Nhóm 1');
  assert.equal(parser.formatGroupLabel('05', '02'), 'Nhóm 5 - Tổ 2');
  assert.equal(parser.formatGroupLabel('05', '00'), 'Nhóm 5');
  assert.equal(parser.formatGroupLabel('05', '0'), 'Nhóm 5');
  assert.equal(parser.formatGroupLabel('', '03'), 'Tổ 3');
  assert.equal(parser.formatGroupLabel('', ''), '');
  assert.equal(parser.formatGroupLabel('00', '00'), '');
  assert.equal(parser.formatGroupLabel(2, 1), 'Nhóm 2 - Tổ 1');

  // Summer term compatibility with lib/dates.mjs
  assert.deepEqual(dates.semesterPeriod('HK1/2025-2026'), { year: 25, part: 1 });
  assert.deepEqual(dates.semesterPeriod('HK Hè/2025-2026'), { year: 25, part: 3 });
  assert.deepEqual(dates.semesterPeriod('Học kỳ hè/2025-2026'), { year: 25, part: 3 });
  assert.deepEqual(dates.semesterPeriod('Học kỳ hè năm học 2025-2026'), { year: 25, part: 3 });
});

test('termSemesterOrder & hardened semesterPeriod enforce HK1 -> HK2 -> HK hè -> next year HK1 and exclude audit terms', async () => {
  const dates = await import('../../lib/dates.mjs');

  assert.equal(typeof dates.termSemesterOrder, 'function');
  assert.equal(typeof dates.isAuditTermLabel, 'function');

  // Hardened label parsing (NH prefix, diacritic-free he, hyphen/paren/4-digit-slash separators, single year, no 01/2025 false-positive)
  assert.deepEqual(dates.semesterPeriod('HK1/NH2025-2026'), { year: 25, part: 1 });
  assert.deepEqual(dates.semesterPeriod('HK1/2025/2026'), { year: 25, part: 1 });
  assert.deepEqual(dates.semesterPeriod('HK 01/2025'), { year: 25, part: 1 });
  assert.deepEqual(dates.semesterPeriod('HK he/2025-2026'), { year: 25, part: 3 });
  assert.deepEqual(dates.semesterPeriod('HK hè-2025-2026'), { year: 25, part: 3 });
  assert.deepEqual(dates.semesterPeriod('Học kỳ hè (2025-2026)'), { year: 25, part: 3 });
  assert.deepEqual(dates.semesterPeriod('HK2 2025'), { year: 25, part: 2 });

  // Consecutive +1 progression: HK1 -> HK2 -> HK hè -> next year HK1
  const o1 = dates.termSemesterOrder('HK1/2025-2026');
  const o2 = dates.termSemesterOrder('HK2/2025-2026');
  const o3 = dates.termSemesterOrder('HK hè/2025-2026');
  const o4 = dates.termSemesterOrder('HK1/2026-2027');
  assert.deepEqual([o2 - o1, o3 - o2, o4 - o3], [1, 1, 1]);

  // Structured fallback when DisplayName omits year or uses non-standard wording
  assert.equal(dates.termSemesterOrder({ label: 'Summer Term', semester: '3', strYear: '2025-2026' }), o3);
  assert.equal(dates.termSemesterOrder({ label: 'Học kỳ 2', semester: '2', year: '2025' }), o2);
  assert.equal(dates.termSemesterOrder({ label: 'HK1', semester: '1', strYear: '2026' }), o4);

  // Audit terms (with or without Vietnamese diacritics) are excluded even when structured fields exist
  assert.equal(dates.isAuditTermLabel('HK dự thính 1/2025-2026'), true);
  assert.equal(dates.isAuditTermLabel('HK du thinh 2/2025-2026'), true);
  assert.equal(dates.regularSemesterOrder('HK du thinh 2/2025-2026'), null);
  assert.equal(dates.termSemesterOrder({ label: 'HK dự thính 2/2025-2026', semester: '2', strYear: '2025-2026' }), null);
  assert.equal(dates.termSemesterOrder({ label: 'HK du thinh 1/2026-2027', semester: '1', strYear: '2026' }), null);
  assert.equal(dates.termSemesterOrder(null), null);
  assert.equal(dates.termSemesterOrder({ label: 'Unknown' }), null);
});

test('Mobile API config constants exist and PERIOD_TIMES 1..16 remain unchanged', async () => {
  const cfg = await import('../../lib/config.mjs');

  assert.equal(cfg.MOBILE_API_BASE, 'https://mobile-api.tdtu.edu.vn/TDT/');
  assert.equal(cfg.MOBILE_API_DEVICE_ID_KEY, 'tdtuDeviceId');
  assert.equal(cfg.MOBILE_API_SESSION_KEY, 'tdtuApiSession');
  assert.equal(cfg.MOBILE_API_TIMEOUT_MS, 15000);
  assert.deepEqual(cfg.MOBILE_API_CLIENT, {
    model: 'TDTU-Schedule-Exporter',
    systemversion: '14',
    devicetype: 'Android',
    deviceName: 'TDTU Schedule Exporter'
  });
  assert.equal(Object.isFrozen(cfg.MOBILE_API_CLIENT), true);

  // Review Focus #4: PERIOD_TIMES 1..16 preserved verbatim
  assert.deepEqual(cfg.PERIOD_TIMES[1], { s: '06:50', e: '07:40' });
  assert.deepEqual(cfg.PERIOD_TIMES[13], { s: '18:05', e: '18:55' });
  assert.deepEqual(cfg.PERIOD_TIMES[16], { s: '20:35', e: '21:25' });
  assert.equal(Object.keys(cfg.PERIOD_TIMES).length, 16);
});

test('Review Focus #1 & #2: Tuan mask takes precedence over non-sentinel BeginDate; multi-term lstTuanHoc filters to active term; TenMonHoc primary; ScheduldeType typo', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');
  const terms = parser.normalizeTerms({
    terms: [
      { Year: '2025-2026', DisplayName: 'HK1/2025-2026', strYear: '2025-2026', TermID: '20251', intTermID: 20251 },
      { Year: '2025-2026', DisplayName: 'HK2/2025-2026', strYear: '2025-2026', TermID: '20252', intTermID: 20252 }
    ]
  });
  assert.equal(terms.length, 2);
  assert.equal(terms[0].value, '20251');
  assert.equal(terms[0].label, 'HK1/2025-2026');
  assert.equal(terms[0].year, '2025-2026');
  assert.equal(terms[0].selected, false);

  const allWeeks = parser.normalizeWeeksTable({
    lstTuanHoc: [
      { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2025-2026' },
      { ThuTuTheoNamHoc: 2, NgayBatDau: '2025-08-25T00:00:00', NgayKetThuc: '2025-08-31T00:00:00', TuanStr: 'Tuần 2', HocKy: '1', NamHoc: '2025-2026' },
      { ThuTuTheoNamHoc: 20, NgayBatDau: '2026-01-05T00:00:00', NgayKetThuc: '2026-01-11T00:00:00', TuanStr: 'Tuần 20', HocKy: '2', NamHoc: '2025-2026' }
    ]
  });
  const hk1Weeks = parser.filterWeeksForTerm(allWeeks, terms[0]);
  assert.equal(hk1Weeks.length, 2);
  assert.equal(hk1Weeks[0].fromIso, '2025-08-18');

  const classes = parser.expandTimetableClasses({
    term: terms[0],
    weeksTable: hk1Weeks,
    items: [
      {
        MaMH: '502045', TenMonHoc: 'Công nghệ phần mềm', Nhom: '01', ToTH: '01',
        TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '12---', Phong: 'C403',
        ScheduldeType: 'Regular', BeginDate: '2025-08-18T00:00:00'
      },
      {
        MaMH: '502045', TenMonHoc: 'Công nghệ phần mềm', Nhom: '01', ToTH: '',
        TietBatDau: 4, SoTiet: 2, Thu: 4, Tuan: '-----', Phong: 'F307',
        ScheduldeType: 'BaoVang (GV báo vắng)', BeginDate: '2025-08-20T00:00:00'
      },
      {
        MaMH: '502045', TenMonHoc: 'Công nghệ phần mềm', Nhom: '01', ToTH: '',
        TietBatDau: 7, SoTiet: 3, Thu: 6, Tuan: '', Phong: 'A401',
        ScheduldeType: '(GV dạy bù)', BeginDateStr: '22/08/2025'
      }
    ]
  });

  // First item expands BOTH weeks 0 & 1 despite real BeginDate
  const regular = classes.filter(c => c.periodStart === 1);
  assert.deepEqual(regular.map(c => c.exactDate), ['2025-08-18', '2025-08-25']);
  assert.equal(regular[0].name, 'Công nghệ phần mềm');
  assert.equal(regular[0].group, 'Nhóm 1 - Tổ 1');
  assert.equal(regular[0].dayOfWeek, 1);
  assert.equal(regular[0].periodEnd, 3);

  // Absent & makeup classification matches analytics.mjs regexes
  const absentCls = classes.find(c => c.exactDate === '2025-08-20');
  assert.equal(absentCls.absent, true);
  assert.match(absentCls.note, /GV báo vắng/i);
  const makeupCls = classes.find(c => c.exactDate === '2025-08-22');
  assert.equal(makeupCls.absent, false);
  assert.match(makeupCls.note, /GV dạy bù/i);

  // Dual-major dedup prefers non-empty room/note; groupClassesIntoWeeks emits contiguous Mon->next-Mon ranges
  const merged = parser.dedupeClasses([
    { ...regular[0], room: '', note: '' },
    { ...regular[0], room: 'C403', note: 'GV dạy bù' },
    regular[1]
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].room, 'C403');
  assert.equal(merged[0].note, 'GV dạy bù');

  const weeks = parser.groupClassesIntoWeeks({ classes: merged, weeksTable: hk1Weeks, startIso: '2025-08-18', count: 2 });
  assert.equal(weeks.length, 2);
  assert.deepEqual(weeks[0].range, { from: '2025-08-18', to: '2025-08-25' });
  assert.equal(weeks[0].complete, true);
  assert.equal(weeks[0].classes.length, 1);
});

test('timetable edge cases: embedded status suffix strip, colorLegend fallback, out-of-bounds Tuan, period clamping, and empty weeksTable fallback', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');

  // filterWeeksForTerm falls back to sorted full weeksTable when HocKy/NamHoc metadata is absent
  const noMetaWeeks = parser.normalizeWeeksTable([
    { NgayBatDau: '2025-08-25T00:00:00', NgayKetThuc: '2025-08-31T00:00:00', TuanStr: 'Tuần 2' },
    { NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1' }
  ]);
  const fallbackFiltered = parser.filterWeeksForTerm(noMetaWeeks, { value: '20251', label: 'HK1/2025-2026', year: '2025-2026' });
  assert.deepEqual(fallbackFiltered.map(w => w.fromIso), ['2025-08-18', '2025-08-25']);

  // classifyScheduleEntry inspects colorLegend and BaoVang flag
  const legend = [
    { ScheduldeType: 'BaoVang', ColorCode: '#DC2626' },
    { ScheduldeType: 'DayBu', ColorCode: '#16A34A' }
  ];
  assert.deepEqual(parser.classifyScheduleEntry({ ColorCode: '#dc2626' }, legend), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ ColorCode: '#16A34A' }, legend), { absent: false, makeup: true, note: 'GV dạy bù' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: true }), { absent: true, makeup: false, note: 'GV báo vắng' });

  // expandTimetableClasses handles embedded status suffixes, fallback names, out-of-bounds Tuan, period clamping, and one-off dayOfWeek derivation
  const expanded = parser.expandTimetableClasses({
    weeksTable: fallbackFiltered,
    colorLegend: legend,
    items: [
      {
        MaMH: '501042', TenMonHoc: 'Lập trình (GV dạy bù)', Nhom: '02',
        TietBatDau: 15, SoTiet: 4, Thu: 8, Tuan: '1-345', Phong: 'B101',
        ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
      },
      {
        MaMH: '501043', TenMH: 'Toán rời rạc', Nhom: '01',
        TietBatDau: 2, SoTiet: 2, Thu: 2, Tuan: '---', Phong: 'C202',
        ColorCode: '#DC2626', BeginDate: '2025-08-21T00:00:00' // Thursday (dayOfWeek = 4), despite Thu=2
      }
    ]
  });

  // Only week index 0 is in bounds (index 2,3,4 skipped because weeksTable has length 2)
  assert.equal(expanded.length, 2);
  const sundayCls = expanded.find(c => c.code === '501042');
  assert.equal(sundayCls.name, 'Lập trình');
  assert.equal(sundayCls.exactDate, '2025-08-24'); // Sunday of week starting 2025-08-18
  assert.equal(sundayCls.dayOfWeek, 0);
  assert.equal(sundayCls.periodStart, 15);
  assert.equal(sundayCls.periodEnd, 16); // Clamped to 16
  assert.equal(sundayCls.note, 'GV dạy bù');

  const oneOffCls = expanded.find(c => c.code === '501043');
  assert.equal(oneOffCls.name, 'Toán rời rạc');
  assert.equal(oneOffCls.exactDate, '2025-08-21');
  assert.equal(oneOffCls.dayOfWeek, 4); // Derived from 2025-08-21 (Thursday), not Thu=2
  assert.equal(oneOffCls.absent, true);

  // groupClassesIntoWeeks clamps when weeksTable is non-empty and shorter than count
  const clampedWeeks = parser.groupClassesIntoWeeks({ classes: expanded, weeksTable: fallbackFiltered, startIso: '2025-08-18', count: 5 });
  assert.equal(clampedWeeks.length, 2);
  assert.deepEqual(clampedWeeks.map(w => w.range), [
    { from: '2025-08-18', to: '2025-08-25' },
    { from: '2025-08-25', to: '2025-09-01' }
  ]);

  // groupClassesIntoWeeks clamps past non-empty weeksTable end (returns []) and defaults null/blank count to 1
  assert.deepEqual(
    parser.groupClassesIntoWeeks({ classes: expanded, weeksTable: fallbackFiltered, startIso: '2025-09-01', count: 5 }),
    []
  );
  const nullCountWeeks = parser.groupClassesIntoWeeks({ classes: expanded, weeksTable: fallbackFiltered, startIso: '2025-08-18', count: null });
  assert.equal(nullCountWeeks.length, 1);
  assert.deepEqual(nullCountWeeks[0].range, { from: '2025-08-18', to: '2025-08-25' });
  const blankCountWeeks = parser.groupClassesIntoWeeks({ classes: [], weeksTable: [], startIso: '2025-08-18', count: '' });
  assert.equal(blankCountWeeks.length, 1);
  assert.deepEqual(blankCountWeeks[0].range, { from: '2025-08-18', to: '2025-08-25' });

  // groupClassesIntoWeeks still emits contiguous windows when weeksTable is empty (never [])
  const emptyTableWeeks = parser.groupClassesIntoWeeks({ classes: [], weeksTable: [], startIso: '2025-08-20', count: 3 });
  assert.equal(emptyTableWeeks.length, 3);
  assert.deepEqual(emptyTableWeeks.map(w => w.range), [
    { from: '2025-08-18', to: '2025-08-25' },
    { from: '2025-08-25', to: '2025-09-01' },
    { from: '2025-09-01', to: '2025-09-08' }
  ]);
  assert.equal(emptyTableWeeks.every(w => w.complete === true), true);

  // Null-safe inputs never throw; empty/null TietBatDau is skipped rather than coerced to period 1
  assert.deepEqual(parser.normalizeTerms(null), []);
  assert.deepEqual(parser.normalizeWeeksTable(null), []);
  assert.deepEqual(parser.expandTimetableClasses({ items: null, weeksTable: null }), []);
  assert.deepEqual(parser.expandTimetableClasses({
    weeksTable: fallbackFiltered,
    items: [
      { MaMH: '501042', TenMonHoc: 'Missing Period', TietBatDau: null, SoTiet: 2, Thu: 2, Tuan: '1-' },
      { MaMH: '501042', TenMonHoc: 'Blank Period', TietBatDau: '', SoTiet: 2, Thu: 2, Tuan: '1-' }
    ]
  }), []);
  assert.deepEqual(parser.dedupeClasses(null), []);
  assert.equal(parser.parseExamStartEnd('2025-12-20', '07:309', '90'), null);
});

test('exam normalization, GioThi formats, LoaiKyThi mapping, dual-major dedup, and StudentInfo unwrapping', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');
  const tabs = parser.normalizeExams({
    termId: '20251',
    termName: 'HK1/2025-2026',
    items: [
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', ToThi: '02', NgayThi: '2025-12-20T00:00:00', GioThi: '07g30', ThoiLuong: '90', Phong: 'A0401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ', GhiChu: 'Mang theo thẻ SV' },
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', ToThi: '02', NgayThi: '2025-12-20T00:00:00', GioThi: '07:30', ThoiLuong: '90', Phong: '', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ' },
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', ToThi: '', NgayThiStr: '15/10/2025', GioThi: '13:30', ThoiLuong: '', Phong: 'B202', LoaiKyThi: 'GK', LoaiKyThiStr: 'Giữa kỳ' },
      { MonHocID: '501042', TenMonHoc: 'PPLT', NhomThi: '03', ToThi: '', NgayThi: '2026-01-10T00:00:00', GioThi: '23h30', ThoiLuong: '90', Phong: 'C101', LoaiKyThi: 'CK2', LoaiKyThiStr: 'Cuối kỳ lần 2' }
    ]
  });
  assert.deepEqual(tabs.map(t => t.kind), ['midterm', 'final', 'second-final']);
  assert.equal(tabs[0].complete, true);
  assert.equal(tabs[0].exams[0].end, '2025-10-15T14:30:00'); // default 60 min fallback
  assert.equal(tabs[0].exams[0].termId, '20251');
  assert.equal(tabs[0].exams[0].examKind, 'midterm');

  assert.equal(tabs[1].exams.length, 1); // deduplicated dual-major duplicate
  assert.equal(tabs[1].exams[0].key, '20251|final|502045|Nhóm 1 - Tổ 2|1');
  assert.equal(tabs[1].exams[0].start, '2025-12-20T07:30:00');
  assert.equal(tabs[1].exams[0].end, '2025-12-20T09:00:00');
  assert.equal(tabs[1].exams[0].room, 'A0401');
  assert.equal(tabs[1].exams[0].note, 'Mang theo thẻ SV');
  assert.equal(tabs[1].exams[0].termId, '20251');
  assert.equal(tabs[1].exams[0].examKind, 'final');

  assert.equal(tabs[2].exams[0].end, '2026-01-10T23:59:00'); // clamped to 23:59

  // Multiple occurrences of the same exam subject in one tab get deterministic |1 and |2 keys
  const multiOccTabs = parser.normalizeExams({
    termId: '20251',
    termName: 'HK1/2025-2026',
    items: [
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', NgayThi: '2025-12-20T00:00:00', GioThi: '07:30', ThoiLuong: '60', LoaiKyThi: 'CK' },
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', NgayThi: '2025-12-21T00:00:00', GioThi: '09:30', ThoiLuong: '60', LoaiKyThi: 'CK' }
    ]
  });
  assert.deepEqual(multiOccTabs[0].exams.map(e => e.key), [
    '20251|final|502045|Nhóm 1|1',
    '20251|final|502045|Nhóm 1|2'
  ]);

  // Malformed row marks only its tab complete = false (even if it was the only row in that exam period)
  const partialTabs = parser.normalizeExams({
    termId: '20251',
    termName: 'HK1/2025-2026',
    items: [
      { MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01', NgayThi: '2025-12-20T00:00:00', GioThi: '07:30', ThoiLuong: '90', LoaiKyThi: 'CK' },
      { MonHocID: '502046', TenMonHoc: 'Broken Exam', NhomThi: '01', NgayThi: '0001-01-01T00:00:00', GioThi: 'invalid', LoaiKyThi: 'CK' },
      { MonHocID: '501042', TenMonHoc: 'PPLT', NhomThi: '01', NgayThi: '2025-10-15T00:00:00', GioThi: '09:00', ThoiLuong: '60', LoaiKyThi: 'GK' },
      { MonHocID: '501099', TenMonHoc: 'Broken Second Final', NhomThi: '01', NgayThi: '0001-01-01T00:00:00', GioThi: 'invalid', LoaiKyThi: 'CK2' }
    ]
  });
  assert.equal(partialTabs.find(t => t.kind === 'midterm').complete, true);
  assert.equal(partialTabs.find(t => t.kind === 'final').complete, false);
  const brokenSecond = partialTabs.find(t => t.kind === 'second-final');
  assert.equal(brokenSecond?.complete, false);
  assert.deepEqual(brokenSecond?.exams, []);

  // Invalid termId or null items returns []
  assert.deepEqual(parser.normalizeExams({ termId: 'bad|id', termName: 'X', items: [] }), []);
  assert.deepEqual(parser.normalizeExams({ termId: '', termName: 'X', items: [] }), []);
  assert.deepEqual(parser.normalizeExams({ termId: '20251', termName: 'HK1', items: null }), []);

  const sessionMod = await import('../../lib/tdtu-session.mjs');
  const profileDual = sessionMod.normalizeStudentProfile({
    sinhVien: {
      MSSV: '52200123', HoTen: 'NGUYEN VAN A', Email: '52200123@student.tdtu.edu.vn',
      Lop: '22050201', Khoa: 'CNTT', Nganh: 'KTPM', LopCN2: '22060101'
    }
  });
  assert.deepEqual(profileDual, {
    mssv: '52200123',
    fullName: 'NGUYEN VAN A',
    email: '52200123@student.tdtu.edu.vn',
    classCode: '22050201',
    faculty: 'CNTT',
    major: 'KTPM',
    hasSecondMajor: true,
    secondMajorClass: '22060101'
  });

  const profileSingle = sessionMod.normalizeStudentProfile({ MSSV: '52200123', HoLot: 'NGUYEN VAN', Ten: 'A', LopCN2: '  ' });
  assert.equal(profileSingle.fullName, 'NGUYEN VAN A');
  assert.equal(profileSingle.hasSecondMajor, false);
  assert.equal(profileSingle.secondMajorClass, '');
});

test('empty and whitespace primary DTO keys fall through cleanly across normalizers; 300-exam cap allows duplicates', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');

  const terms = parser.normalizeTerms({
    terms: [
      { TermID: '', intTermID: 20251, DisplayName: '  ', TenDayDu: 'HK1/2025-2026', strYear: '', Year: '2025-2026' }
    ]
  });
  assert.deepEqual(terms, [{
    value: '20251', id: '20251', termId: '20251', intTermId: '20251',
    semester: '', strYear: '2025-2026', year: '2025-2026',
    label: 'HK1/2025-2026', selected: false
  }]);

  const weeks = parser.normalizeWeeksTable({
    lstTuanHoc: [
      { ThuTuTheoNamHoc: '', order: 4, NgayBatDau: '2025-08-18T00:00:00', TuanStr: '  ', label: 'Tuần 4', HocKy: '', hocKy: '1', NamHoc: ' ', namHoc: '2025-2026' }
    ]
  });
  assert.equal(weeks[0].order, 4);
  assert.equal(weeks[0].label, 'Tuần 4');
  assert.equal(weeks[0].hocKy, '1');
  assert.equal(weeks[0].namHoc, '2025-2026');

  const classes = parser.expandTimetableClasses({
    weeksTable: weeks,
    items: [
      {
        MaMH: '', MonHocID: '502045', TenMonHoc: '   ', TenMH: 'Công nghệ phần mềm',
        TenMonHocEn: ' ', TenMonEn: 'Software Engineering', Phong: '', room: 'C403',
        Nhom: '01', TietBatDau: 1, SoTiet: 2, Thu: 2, Tuan: '1'
      }
    ]
  });
  assert.equal(classes.length, 1);
  assert.equal(classes[0].code, '502045');
  assert.equal(classes[0].name, 'Công nghệ phần mềm');
  assert.equal(classes[0].engName, 'Software Engineering');
  assert.equal(classes[0].room, 'C403');

  const exams = parser.normalizeExams({
    termId: '20251',
    termName: 'HK1/2025-2026',
    items: [
      {
        MonHocID: '', MaMH: '502045', TenMonHoc: ' ', TenMH: 'CNPM',
        NhomThi: '', Nhom: '02', ToThi: ' ', ToTH: '01',
        Phong: '', room: 'A401', GhiChu: ' ', note: 'Ghi chú',
        NgayThi: '2025-12-20T00:00:00', GioThi: '07:30', ThoiLuong: '90', LoaiKyThi: 'CK'
      }
    ]
  });
  assert.equal(exams.length, 1);
  assert.equal(exams[0].complete, true);
  assert.equal(exams[0].exams[0].code, '502045');
  assert.equal(exams[0].exams[0].name, 'CNPM');
  assert.equal(exams[0].exams[0].group, 'Nhóm 2 - Tổ 1');
  assert.equal(exams[0].exams[0].room, 'A401');
  assert.equal(exams[0].exams[0].note, 'Ghi chú');

  const sessionMod = await import('../../lib/tdtu-session.mjs');
  const profile = sessionMod.normalizeStudentProfile({
    MSSV: ' ', username: '52200123', HoTen: '', FullName: 'NGUYEN VAN B',
    Email: '', EmailCaNhan: 'b@example.com', Nganh: '  ', ChuyenNganh: 'KTPM',
    LopCN2: '', secondMajorClass: '22060101'
  });
  assert.equal(profile.mssv, '52200123');
  assert.equal(profile.fullName, 'NGUYEN VAN B');
  assert.equal(profile.email, 'b@example.com');
  assert.equal(profile.major, 'KTPM');
  assert.equal(profile.hasSecondMajor, true);
  assert.equal(profile.secondMajorClass, '22060101');

  // 300 distinct exams + 1 duplicate from dual-major merge stays complete = true
  const capItems = [];
  for (let i = 0; i < 300; i++) {
    const day = 1 + (i % 28);
    const month = 1 + Math.floor(i / 28);
    capItems.push({
      MonHocID: 'SUB' + String(i).padStart(3, '0'),
      TenMonHoc: 'Subject ' + i,
      NhomThi: '01',
      NgayThi: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00`,
      GioThi: '08:00',
      ThoiLuong: '60',
      LoaiKyThi: 'CK'
    });
  }
  capItems.push({ ...capItems[0], Phong: 'B101' });
  const capTabs = parser.normalizeExams({ termId: '20261', termName: 'HK1/2026-2027', items: capItems });
  assert.equal(capTabs.length, 1);
  assert.equal(capTabs[0].exams.length, 300);
  assert.equal(capTabs[0].complete, true);
  assert.equal(capTabs[0].exams.find(e => e.code === 'SUB000').room, 'B101');
});

test('v2.1.9 libapp.so parity: 7-field Term, integer HocKy/NamHoc filter, BeginDate + left-trimmed Tuan, ScheduldeType P/BaoVang, defensive dates', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');

  // 1) 7-field Term.fromJson preserves distinct ID, TermID, intTermID, Semester, strYear
  const terms = parser.normalizeTerms({
    terms: [
      { ID: 502, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 172 },
      { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 }
    ]
  });
  assert.deepEqual(terms[0], {
    value: '502', id: '502', termId: '20252', intTermId: '172',
    semester: '2', strYear: '2025', year: '2025', label: 'HK2/2025-2026', selected: false
  });
  assert.equal(parser.normalizeTerms({ Terms: [{ ID: 9, DisplayName: 'HK1' }] })[0].value, '9');

  // 2) TuanHoc sorts by ThuTuTheoNamHoc ascending when present and filters via exact HocKy === intTermId && NamHoc === strYear
  const liveWeeks = parser.normalizeWeeksTable({
    LstTuanHoc: [
      { ThuTuTheoNamHoc: 22, NgayBatDau: '2026-01-12T00:00:00', NgayKetThuc: '2026-01-18T00:00:00', TuanStr: 'Tuần 22', HocKy: 172, NamHoc: 2025 },
      { ThuTuTheoNamHoc: 21, NgayBatDau: '2026-01-05T00:00:00', NgayKetThuc: '2026-01-11T00:00:00', TuanStr: 'Tuần 21', HocKy: 172, NamHoc: 2025 },
      { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: 171, NamHoc: 2025 }
    ]
  });
  assert.deepEqual(liveWeeks.map(w => w.order), [1, 21, 22]);
  const hk2Weeks = parser.filterWeeksForTerm(liveWeeks, terms[0]);
  assert.deepEqual(hk2Weeks.map(w => w.fromIso), ['2026-01-05', '2026-01-12']);

  // sortWeeks strict weak ordering: ordered (order > 0) always partition before unordered (order === 0),
  // and order-first precedence beats fromIso even for an out-of-date-order pair across all permutations
  const mixedA = { ThuTuTheoNamHoc: 2, NgayBatDau: '2025-08-18T00:00:00', TuanStr: 'O2-early' };
  const mixedB = { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-25T00:00:00', TuanStr: 'O1-late' };
  const mixedC = { ThuTuTheoNamHoc: 0, NgayBatDau: '2025-08-11T00:00:00', TuanStr: 'U0-later' };
  const mixedD = { NgayBatDau: '2025-08-04T00:00:00', TuanStr: 'U0-earlier' };
  for (const perm of [
    [mixedA, mixedB, mixedC, mixedD],
    [mixedD, mixedC, mixedB, mixedA],
    [mixedC, mixedA, mixedD, mixedB],
    [mixedB, mixedD, mixedA, mixedC]
  ]) {
    const sortedMixed = parser.normalizeWeeksTable(perm);
    assert.deepEqual(
      sortedMixed.map(w => [w.order, w.fromIso]),
      [[1, '2025-08-25'], [2, '2025-08-18'], [0, '2025-08-04'], [0, '2025-08-11']]
    );
  }

  // Zero-padded secondary fallback + allowYearFallback:false isolates unpublished summer term
  const paddedWeeks = parser.normalizeWeeksTable([
    { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', HocKy: '01', NamHoc: 'NH2025-2026' },
    { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-01-05T00:00:00', HocKy: 'HK02', NamHoc: '2025' }
  ]);
  assert.equal(parser.filterWeeksForTerm(paddedWeeks, terms[1]).length, 1);
  assert.equal(parser.filterWeeksForTerm(paddedWeeks, terms[0]).length, 1);
  const summerTerm = { value: '503', id: '503', intTermId: '173', termId: '20253', semester: '3', strYear: '2025', year: '2025', label: 'Học kỳ hè/2025-2026' };
  assert.equal(parser.filterWeeksForTerm(liveWeeks, summerTerm, { allowYearFallback: false }).length, 0);
  assert.equal(parser.filterWeeksForTerm(liveWeeks, summerTerm, { allowYearFallback: true }).length, 3);

  // 3) Exact libapp.so BeginDate + left-trimmed Tuan works with 20 leading dashes, mid-week BeginDate, numeric Tuan, and empty weeksTable
  const expanded = parser.expandTimetableClasses({
    weeksTable: [],
    items: [
      {
        MaMH: '503001', TenMonHoc: 'Mạng máy tính', Nhom: '01', ToTH: '0',
        TietBatDau: 1, SoTiet: 3, Thu: 4, Tuan: '--------------------12-4---------',
        Phong: 'F301', ScheduldeType: 'P', BeginDate: '2026-01-05T00:00:00'
      },
      {
        // Mid-week BeginDate (Wednesday 2026-01-07) with Thu=2 (Mon -> -2d) and Sunday Thu=8 (+4d)
        MaMH: '503002', TenMonHoc: 'Hệ điều hành', Nhom: '02', ToTH: '',
        TietBatDau: 4, SoTiet: 2, Thu: 2, Tuan: '---1',
        Phong: 'B102', ScheduldeType: 'KhongBaoVang', BeginDate: '2026-01-07T00:00:00'
      },
      {
        MaMH: '503003', TenMonHoc: 'P', Nhom: '01',
        TietBatDau: 7, SoTiet: 2, Thu: 8, Tuan: 12,
        Phong: 'C201', ScheduldeType: '', BeginDate: '2026-01-07T00:00:00'
      }
    ]
  });
  assert.deepEqual(expanded.filter(c => c.code === '503001').map(c => c.exactDate), ['2026-01-07', '2026-01-14', '2026-01-28']);
  assert.equal(expanded.find(c => c.code === '503001').note, 'GV dạy bù');
  assert.equal(expanded.find(c => c.code === '503001').absent, false);
  assert.equal(expanded.find(c => c.code === '503002').exactDate, '2026-01-05');
  assert.equal(expanded.find(c => c.code === '503002').absent, false);
  assert.deepEqual(expanded.filter(c => c.code === '503003').map(c => c.exactDate), ['2026-01-11', '2026-01-18']);
  assert.equal(expanded.find(c => c.code === '503003').note, '');

  // 4) ScheduldeType word-boundary & P safety
  assert.deepEqual(parser.classifyScheduleEntry({ ScheduldeType: 'P', TenMonHoc: 'Algorithms' }), { absent: false, makeup: true, note: 'GV dạy bù' });
  assert.deepEqual(parser.classifyScheduleEntry({ ScheduldeType: 'BaoVang', TenMonHoc: 'Algorithms' }), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ ScheduldeType: 'KhongBaoVang', TenMonHoc: 'Algorithms' }), { absent: false, makeup: false, note: '' });
  assert.deepEqual(parser.classifyScheduleEntry({ ScheduldeType: 'CoBaoVang', TenMonHoc: 'Algorithms' }), { absent: false, makeup: false, note: '' });
  assert.deepEqual(parser.classifyScheduleEntry({ ScheduldeType: '', TenMonHoc: 'P' }), { absent: false, makeup: false, note: '' });

  // 5) Defensive parseApiDate formats, out-of-range timestamps, & PascalCase SinhVien wrapper
  assert.equal(parser.parseApiDate('/Date(1755475200000)/'), '2025-08-18');
  assert.equal(parser.parseApiDate('/Date(1755450000000+0700)/'), '2025-08-18');
  assert.equal(parser.parseApiDate('/Date(-62135596800000)/'), null);
  assert.equal(parser.isSentinelDate('/Date(-62135596800000)/'), true);
  assert.equal(parser.parseApiDate('/Date(99999999999999999)/'), null);
  assert.equal(parser.parseApiDate('18-08-2025'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025/08/18'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025-08-18Z'), '2025-08-18');
  assert.equal(parser.isSentinelDate('01-01-0001'), true);
  assert.equal(parser.isSentinelDate('0001/01/01'), true);
  assert.equal(parser.parseApiDate('01-01-0001'), null);
  const sessionMod = await import('../../lib/tdtu-session.mjs');
  assert.equal(sessionMod.normalizeStudentProfile({ SinhVien: { MSSV: '52200123', HoTen: 'TRAN B', LopCN2: '22CN2' } }).hasSecondMajor, true);

  // 6) Relaxed exam termId, hyphenated/dotted exam code, and flexible GioThi formats
  assert.deepEqual(parser.normalizeExams({ termId: 'bad|id', termName: 'X', items: [] }), []);
  assert.equal(parser.parseExamStartEnd('2025-12-20', '7h309', '60'), null);
  const flexExams = parser.normalizeExams({
    termId: '2025-2026-1',
    termName: 'HK1/2025-2026',
    items: [
      { MonHocID: '502-045', TenMonHoc: 'CNPM', NhomThi: '01', NgayThi: '2025-12-20T00:00:00', GioThi: '7h', ThoiLuong: '60', LoaiKyThi: 'GK' },
      { MonHocID: '502_046.A', TenMonHoc: 'CSDL', NhomThi: '01', NgayThi: '2025-12-21T00:00:00', GioThi: '07.30', ThoiLuong: '90', LoaiKyThi: 'CK' },
      { MonHocID: '502047', TenMonHoc: 'MMT', NhomThi: '01', NgayThi: '2025-12-22T00:00:00', GioThi: 'Ca 1 (07:30)', ThoiLuong: '90', LoaiKyThi: 'CK' }
    ]
  });
  assert.equal(flexExams.find(t => t.kind === 'midterm')?.exams[0]?.start, '2025-12-20T07:00:00');
  assert.equal(flexExams.find(t => t.kind === 'final')?.complete, true);
  assert.deepEqual(
    flexExams.find(t => t.kind === 'final')?.exams.map(e => [e.code, e.start]),
    [['502_046.A', '2025-12-21T07:30:00'], ['502047', '2025-12-22T07:30:00']]
  );
});

test('v2.1.10 Task 1: Sunday BeginDate, ISO TZ offsets, C# 0 IDs, parser bounds/overflow, exam time prefixes, year-only weeks, and tdtu-session helpers', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');
  const sessionMod = await import('../../lib/tdtu-session.mjs');
  const cfg = await import('../../lib/config.mjs');

  // Module boundary exports
  assert.equal(typeof parser.stripDiacritics, 'function');
  assert.equal(parser.stripDiacritics('Học kỳ hè ĐH'), 'hoc ky he dh');
  assert.equal(parser.normalizeStudentProfile, undefined);
  assert.equal(parser.mapExamKind, undefined);

  // Mutation #1: Sunday BeginDate ('2026-01-11T00:00:00') with Thu: 2 ('2026-01-05') and Thu: 8 ('2026-01-11')
  const sundayExpanded = parser.expandTimetableClasses({
    weeksTable: [],
    items: [
      { MaMH: '503010', TenMonHoc: 'Monday Class', TietBatDau: 1, SoTiet: 2, Thu: 2, Tuan: '1', BeginDate: '2026-01-11T00:00:00' },
      { MaMH: '503011', TenMonHoc: 'Sunday Class', TietBatDau: 4, SoTiet: 2, Thu: 8, Tuan: '1', BeginDate: '2026-01-11T00:00:00' }
    ]
  });
  assert.equal(sundayExpanded.find(c => c.code === '503010')?.exactDate, '2026-01-05');
  assert.equal(sundayExpanded.find(c => c.code === '503011')?.exactDate, '2026-01-11');

  // ISO timezone offsets convert to Vietnam date; naive datetimes and date-only keep prefix
  assert.equal(parser.parseApiDate('2025-08-17T17:00:00Z'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025-08-18T00:30:00+07:00'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025-08-18T00:00:00'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025-08-18Z'), '2025-08-18');
  assert.equal(parser.parseApiDate('2025-02-31T17:00:00Z'), null);

  // C# 0 default IDs do not collide on '0' or block fallback to TermID / intTermID
  const zeroIdTerms = parser.normalizeTerms([
    { ID: 0, TermID: 20251, intTermID: 0, Semester: 0, Year: 0, DisplayName: 'HK1' },
    { ID: 0, TermID: 20252, intTermID: 172, Semester: 2, Year: 2025, DisplayName: 'HK2' },
    { ID: -1, TermID: 20253, intTermID: -5, DisplayName: 'HK He' }
  ]);
  assert.equal(zeroIdTerms.length, 3);
  assert.equal(zeroIdTerms[0].id, '20251');
  assert.equal(zeroIdTerms[0].value, '20251');
  assert.equal(zeroIdTerms[0].termId, '20251');
  assert.equal(zeroIdTerms[0].intTermId, '20251');
  assert.equal(zeroIdTerms[0].semester, '');
  assert.equal(zeroIdTerms[0].strYear, '');
  assert.equal(zeroIdTerms[1].id, '20252');
  assert.equal(zeroIdTerms[1].termId, '20252');
  assert.equal(zeroIdTerms[1].intTermId, '172');
  assert.equal(zeroIdTerms[2].id, '20253');
  assert.equal(zeroIdTerms[2].intTermId, '20253');

  // MAX_TERMS (200) & MAX_WEEKS_TABLE (500) caps
  const manyTerms = Array.from({ length: 250 }, (_, i) => ({ ID: i + 1, DisplayName: `HK ${i + 1}` }));
  assert.equal(parser.normalizeTerms(manyTerms).length, 200);
  const manyWeeks = Array.from({ length: 550 }, (_, i) => ({
    ThuTuTheoNamHoc: i + 1,
    NgayBatDau: '2025-08-18T00:00:00'
  }));
  assert.equal(parser.normalizeWeeksTable(manyWeeks).length, 500);

  // Bounds & overflow: 100,000-char Tuan caps at <= 120 expanded classes; year > 9999 does not throw RangeError
  const hugeTuanClasses = parser.expandTimetableClasses({
    weeksTable: [],
    items: [{
      MaMH: '503099', TenMonHoc: 'Huge Tuan', TietBatDau: 1, SoTiet: 2, Thu: 2,
      Tuan: '1'.repeat(100000), BeginDate: '2025-08-18T00:00:00'
    }]
  });
  assert.ok(hugeTuanClasses.length > 0 && hugeTuanClasses.length <= 120, `Expected 1..120 classes, got ${hugeTuanClasses.length}`);

  const overflowClasses = parser.expandTimetableClasses({
    weeksTable: [],
    items: [{
      MaMH: '503098', TenMonHoc: 'Year 9999 Overflow', TietBatDau: 1, SoTiet: 2, Thu: 2,
      Tuan: '12345', BeginDate: '9999-12-30T00:00:00'
    }]
  });
  assert.ok(overflowClasses.every(c => /^\d{4}-\d{2}-\d{2}$/.test(c.exactDate)));
  assert.equal(overflowClasses.length, 1);

  // groupClassesIntoWeeks propagates complete: false and caps count at MAX_WEEKS_TO_COLLECT
  const incompleteWeeks = parser.groupClassesIntoWeeks({
    classes: [],
    weeksTable: [],
    startIso: '2025-08-18',
    count: 2,
    complete: false
  });
  assert.equal(incompleteWeeks.length, 2);
  assert.equal(incompleteWeeks.every(w => w.complete === false), true);

  const cappedCountWeeks = parser.groupClassesIntoWeeks({
    classes: [],
    weeksTable: [],
    startIso: '2025-08-18',
    count: 999
  });
  assert.equal(cappedCountWeeks.length, cfg.MAX_WEEKS_TO_COLLECT);

  // EXAM_TIME_RE prefix & date disambiguation
  assert.equal(parser.parseExamStartEnd('2025-12-20', 'Ca 1: 07:30', '90')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '15.10.2025 07:30', '90')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '15.10.25 07:30', '90')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '7h', '60')?.start, '2025-12-20T07:00:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '07g30', '60')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '07.30', '60')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', 'Ca 1 (07:30)', '60')?.start, '2025-12-20T07:30:00');
  assert.equal(parser.parseExamStartEnd('2025-12-20', '07:309', '60'), null);
  assert.equal(parser.parseExamStartEnd('2025-12-20', '7h309', '60'), null);

  // filterWeeksForTerm matches year-only weeks (no hocKy metadata) even with allowYearFallback: false
  const yearOnlyWeeks = parser.normalizeWeeksTable([
    { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NamHoc: '2025-2026' },
    { ThuTuTheoNamHoc: 2, NgayBatDau: '2025-08-25T00:00:00', NamHoc: '2025-2026' },
    { ThuTuTheoNamHoc: 3, NgayBatDau: '2024-08-19T00:00:00', NamHoc: '2024-2025' }
  ]);
  const matchedYearOnly = parser.filterWeeksForTerm(
    yearOnlyWeeks,
    { value: '20251', termId: '20251', semester: '1', strYear: '2025-2026', label: 'HK1/2025-2026' },
    { allowYearFallback: false }
  );
  assert.deepEqual(matchedYearOnly.map(w => w.fromIso), ['2025-08-18', '2025-08-25']);

  // lib/tdtu-session.mjs helpers
  assert.equal(Object.isFrozen(sessionMod.AUTH_ERROR_CODES), true);
  assert.deepEqual(sessionMod.AUTH_ERROR_CODES, [
    'AUTH_REQUIRED', 'SILENT_AUTH_REQUIRED', 'VAULT_LOCKED',
    'SILENT_VAULT_LOCKED', 'VAULT_FAILED', 'VAULT_KEY_MISSING'
  ]);
  assert.equal(sessionMod.isAuthFailureCode('AUTH_REQUIRED'), true);
  assert.equal(sessionMod.isAuthFailureCode('SILENT_VAULT_LOCKED'), true);
  assert.equal(sessionMod.isAuthFailureCode('NETWORK_ERROR'), false);
  assert.equal(sessionMod.isAuthFailureCode(null), false);

  assert.equal(sessionMod.stripControlChars('  ab\x00\x1fc\x7f  ', 10), 'abc');
  assert.equal(sessionMod.stripControlChars('abcdef', 3), 'abc');
  assert.equal(sessionMod.stripControlChars(123, 10), '');

  assert.equal(sessionMod.toPublicSession(null), null);
  assert.equal(sessionMod.toPublicSession({}), null);
  assert.equal(sessionMod.toPublicSession({ token: 'secret', mssv: ' \x00 ', fullName: '\r\n' }), null);
  const pub = sessionMod.toPublicSession({
    token: 'secret',
    mssv: '5'.repeat(40) + '\x00',
    fullName: 'A\x07' + 'B'.repeat(150),
    email: 'e\r\n' + 'x'.repeat(150),
    hasSecondMajor: 1,
    authenticatedAt: 1234
  });
  assert.equal('token' in pub, false);
  assert.equal(pub.mssv.length, 32);
  assert.equal(pub.fullName.length, 120);
  assert.equal(pub.fullName.includes('\x07'), false);
  assert.equal(pub.email.length, 120);
  assert.equal(pub.email.includes('\r'), false);
  assert.equal(pub.hasSecondMajor, true);
  assert.equal(pub.authenticatedAt, 1234);

  assert.equal(sessionMod.formatAccountLabel({ fullName: 'NGUYEN VAN A', mssv: '52200123' }), 'NGUYEN VAN A (52200123)');
  assert.equal(sessionMod.formatAccountLabel({ fullName: 'NGUYEN VAN A', mssv: '' }), 'NGUYEN VAN A');
  assert.equal(sessionMod.formatAccountLabel({ fullName: '', mssv: '52200123' }), '52200123');
  assert.equal(sessionMod.formatAccountLabel(null), '');
});

test('Task 2: hardened classifyScheduleEntry (BaoVang string flags + status/note fields) and normalizeExams fallbacks + seat preservation', async () => {
  const parser = await import('../../lib/tdtu-parser.mjs');

  // BaoVang truthy strings
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: '1' }), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'co' }), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'Có' }), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'yes' }), { absent: true, makeup: false, note: 'GV báo vắng' });

  // BaoVang falsy strings
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: '0' }), { absent: false, makeup: false, note: '' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'false' }), { absent: false, makeup: false, note: '' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'no' }), { absent: false, makeup: false, note: '' });
  assert.deepEqual(parser.classifyScheduleEntry({ BaoVang: 'khong' }), { absent: false, makeup: false, note: '' });

  // TrangThai, GhiChu, GhiChuMon checked against word-bounded absent/makeup regexes
  assert.deepEqual(parser.classifyScheduleEntry({ TrangThai: 'GV báo vắng' }), { absent: true, makeup: false, note: 'GV báo vắng' });
  assert.deepEqual(parser.classifyScheduleEntry({ GhiChu: 'GV dạy bù' }), { absent: false, makeup: true, note: 'GV dạy bù' });
  assert.deepEqual(parser.classifyScheduleEntry({ GhiChuMon: 'học bù tuần 10' }), { absent: false, makeup: true, note: 'GV dạy bù' });

  // normalizeExams fallbacks + seat continuity + byte-identical exam.key
  const tabs = parser.normalizeExams({
    termId: '20261',
    termName: 'HK1/2026-2027',
    items: [
      {
        MaMH: '502045',
        TenMon: 'Software Engineering',
        NhomThi: '02',
        PhongThi: 'B204',
        NgayThi: '2026-12-20T00:00:00',
        GioBatDau: '07:30',
        Duration: '90 phút',
        STT: '14',
        GhiChu: 'Open book',
        LoaiKyThi: 'CK'
      },
      {
        MaMH: '502046',
        TenMon: 'Databases',
        NhomThi: '01',
        Room: 'C305',
        NgayThi: '2026-12-21T00:00:00',
        GioBatDau: '09:00',
        Duration: '60',
        Stt: 7,
        LoaiKyThi: 'CK'
      },
      {
        MaMH: '502047',
        TenMon: 'Networks',
        NhomThi: '01',
        PhongThi: 'A401',
        NgayThi: '2026-12-22T00:00:00',
        GioBatDau: '13:30',
        Duration: '60',
        SoBaoDanh: 'SBD-' + '9'.repeat(30),
        LoaiKyThi: 'CK'
      }
    ]
  });

  assert.equal(tabs.length, 1);
  const [ex1, ex2, ex3] = tabs[0].exams;
  assert.equal(ex1.key, '20261|final|502045|Nhóm 2|1');
  assert.equal(ex1.name, 'Software Engineering');
  assert.equal(ex1.room, 'B204');
  assert.equal(ex1.start, '2026-12-20T07:30:00');
  assert.equal(ex1.end, '2026-12-20T09:00:00');
  assert.equal(ex1.seat, '14');
  assert.equal(ex1.note, 'Open book');

  assert.equal(ex2.room, 'C305');
  assert.equal(ex2.seat, '7');
  assert.equal(ex2.key, '20261|final|502046|Nhóm 1|1');

  assert.equal(ex3.seat.length, 24);
  assert.equal(ex3.key, '20261|final|502047|Nhóm 1|1');
});
