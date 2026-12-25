// tests/unit/collector-recheck.test.cjs — Mobile API collector (single/dual major, cross-semester, exams) and silent auto-recheck.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, getBadgeText, setBadgeText, reset } = installChromeMock();
const realFetch = globalThis.fetch;

const modPromise = (async () => {
  const collector = await import('../../lib/collector.mjs');
  const api = await import('../../lib/tdtu-api.mjs');
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const shared = await import('../../lib/shared.mjs');
  const dates = await import('../../lib/dates.mjs');
  return { collector, api, bgRecheck, vault, shared, dates };
})();

function installMemoryStorage(localData = {}, sessionData = {}) {
  mockChrome.storage.local = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...localData };
      if (typeof keys === 'string') return { [keys]: localData[keys] };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, localData[k]]));
      return Object.fromEntries(Object.keys(keys).map(k => [k, k in localData ? localData[k] : keys[k]]));
    },
    set: async obj => Object.assign(localData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete localData[k]; }
  };
  mockChrome.storage.session = {
    get: async keys => {
      if (keys === undefined || keys === null) return { ...sessionData };
      if (typeof keys === 'string') return { [keys]: sessionData[keys] };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, sessionData[k]]));
      return Object.fromEntries(Object.keys(keys).map(k => [k, k in sessionData ? sessionData[k] : keys[k]]));
    },
    set: async obj => Object.assign(sessionData, obj),
    remove: async keys => { for (const k of [keys].flat()) delete sessionData[k]; }
  };
  return { localData, sessionData };
}

function makeSession(overrides = {}) {
  return {
    token: 'tok-test',
    mssv: '52200123',
    fullName: 'NGUYEN VAN A',
    email: '52200123@student.tdtu.edu.vn',
    hasSecondMajor: false,
    authenticatedAt: Date.now(),
    ...overrides
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

beforeEach(async () => {
  globalThis.fetch = realFetch;
  reset();
  const { api, vault, shared } = await modPromise;
  api.resetHostCircuitForTests();
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  reset();
  const { api, vault, shared } = await modPromise;
  api.resetHostCircuitForTests();
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

test('collectWeeks sends intTermID+strYear with unconditional cn=1 & cn=2, supports ID/TermID/intTermID lookup, uses multi-term lstTuanHoc & V2 override, and logs api-parse-summary', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-08-26T09:00:00+07:00'));

  const { localData } = installMemoryStorage(
    { tdtuDeviceId: 'dev-single-1' },
    { tdtuApiSession: makeSession({ hasSecondMajor: false }) }
  );

  const calls = [];
  let includeOverrideWeeks = false;

  globalThis.fetch = async (url, init) => {
    const params = new URLSearchParams(init.body);
    const body = Object.fromEntries(params.entries());
    calls.push({ url, body });

    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 },
          { ID: 502, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-08-24T00:00:00', NgayKetThuc: '2026-08-30T00:00:00', TuanStr: 'Tuần 2', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 3, NgayBatDau: '2026-08-31T00:00:00', NgayKetThuc: '2026-09-06T00:00:00', TuanStr: 'Tuần 3', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20', HocKy: 137, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 21, NgayBatDau: '2027-01-18T00:00:00', NgayKetThuc: '2027-01-24T00:00:00', TuanStr: 'Tuần 21', HocKy: 137, NamHoc: 2026 }
        ]
      });
    }

    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') {
        return jsonResponse({ lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
      }
      if (body.termID === '136' && body.year === '2026') {
        const resp = {
          lstThoiKhoaBieu: [
            {
              MaMH: '502045', TenMonHoc: 'Công nghệ phần mềm', Nhom: '01', ToTH: '02',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '123', Phong: 'C403',
              ScheduldeType: 'Regular', BeginDate: '2026-08-17T00:00:00'
            }
          ],
          lstThoiKhoaBieuColor: []
        };
        if (includeOverrideWeeks) {
          resp.lstTuanHoc = [
            { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1 (V2)', HocKy: 136, NamHoc: 2026 },
            { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-08-24T00:00:00', NgayKetThuc: '2026-08-30T00:00:00', TuanStr: 'Tuần 2 (V2)', HocKy: 136, NamHoc: 2026 }
          ];
        }
        return jsonResponse(resp);
      }
      if (body.termID === '137' && body.year === '2026') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            {
              MaMH: '503001', TenMonHoc: 'Mạng máy tính', Nhom: '03', ToTH: '',
              TietBatDau: 4, SoTiet: 3, Thu: 4, Tuan: '12', Phong: 'F301',
              ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
            }
          ],
          lstThoiKhoaBieuColor: []
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };

  // 1) Default current term (today = 2026-08-26 -> week 2 starting 2026-08-24), count=2
  let portalOpts = null;
  const weeks = await collector.collectWeeks({
    count: 2,
    onPortalOptions: opts => { portalOpts = opts; }
  });

  const ttCalls = calls.filter(c => c.url.endsWith('GetThoiKhoaBieuV2'));
  assert.equal(ttCalls.length, 2);
  assert.deepEqual(ttCalls.map(c => c.body.cn).sort(), ['1', '2']);
  assert.equal(ttCalls.every(c => c.body.termID === '136' && c.body.year === '2026'), true);

  assert.equal(weeks.length, 2);
  assert.deepEqual(weeks[0].range, { from: '2026-08-24', to: '2026-08-31' });
  assert.deepEqual(weeks[1].range, { from: '2026-08-31', to: '2026-09-07' });
  assert.equal(weeks.every(w => w.complete === true), true);
  assert.equal(weeks[0].classes.length, 1);
  assert.equal(weeks[0].classes[0].exactDate, '2026-08-24');
  assert.equal(weeks[0].classes[0].group, 'Nhóm 1 - Tổ 2');
  assert.equal(weeks[1].classes[0].exactDate, '2026-08-31');

  assert.equal(portalOpts.currentTermId, '501');
  assert.equal(portalOpts.terms.find(x => x.selected)?.value, '501');
  assert.equal(portalOpts.weeks.length, 3);
  assert.equal(portalOpts.weeks.find(w => w.selected)?.fromIso, '2026-08-24');

  const summaryDiag = (localData.diagnosticLog || []).find(e => e.event === 'collection.api-parse-summary');
  assert.ok(summaryDiag, 'Expected collection.api-parse-summary diagnostic entry');
  assert.ok(summaryDiag.rawCount >= 1);
  assert.ok(summaryDiag.parsedCount >= 1);
  assert.equal(summaryDiag.weekCount, 2);

  // 2) Switching to non-current term matches ID ('502'), TermID ('20262'), and intTermID ('137')
  for (const lookupId of ['502', '20262', '137']) {
    let sem2Opts = null;
    const sem2Weeks = await collector.collectWeeks({
      count: 2,
      termId: lookupId,
      startIso: null,
      onPortalOptions: opts => { sem2Opts = opts; }
    });
    assert.deepEqual(sem2Weeks.map(w => w.range.from), ['2027-01-11', '2027-01-18']);
    assert.equal(sem2Weeks[0].classes[0].exactDate, '2027-01-13'); // Thu=4 -> Wednesday
    assert.equal(sem2Opts.currentTermId, '501');
    assert.equal(sem2Opts.terms.find(x => x.selected)?.value, '502');
  }

  // 3) Explicit startIso snaps to Monday and prefers non-empty GetThoiKhoaBieuV2.lstTuanHoc override
  includeOverrideWeeks = true;
  let overrideOpts = null;
  const snapped = await collector.collectWeeks({
    count: 1,
    termId: '501',
    startIso: '2026-08-19', // Wednesday -> Monday 2026-08-17
    onPortalOptions: opts => { overrideOpts = opts; }
  });
  assert.equal(snapped.length, 1);
  assert.equal(snapped[0].range.from, '2026-08-17');
  assert.equal(overrideOpts.weeks[0].label, 'Tuần 1 (V2)');
});

test('dual-major collectWeeks fetches cn=1 and cn=2, merges & dedupes classes, and tolerates null lstThoiKhoaBieu on cn=2', async () => {
  const { collector } = await modPromise;
  installMemoryStorage(
    { tdtuDeviceId: 'dev-dual-1' },
    { tdtuApiSession: makeSession({ hasSecondMajor: true }) }
  );

  let cn2Null = false;
  const fetchedCns = [];

  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [{ TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      fetchedCns.push(body.cn);
      if (body.cn === '1') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            {
              MaMH: '501042', TenMonHoc: 'Lập trình C', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: '',
              ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
            }
          ],
          lstThoiKhoaBieuColor: []
        });
      }
      if (body.cn === '2') {
        if (cn2Null) {
          return jsonResponse({ lstThoiKhoaBieu: null, lstThoiKhoaBieuColor: null });
        }
        return jsonResponse({
          lstThoiKhoaBieu: [
            // Duplicate of cn=1 class with room filled in -> deduped keeping room
            {
              MaMH: '501042', TenMonHoc: 'Lập trình C', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307',
              ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
            },
            // Distinct second-major class
            {
              MaMH: '701001', TenMonHoc: 'Kinh tế vi mô', Nhom: '02', ToTH: '',
              TietBatDau: 7, SoTiet: 3, Thu: 3, Tuan: '1', Phong: 'B202',
              ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
            }
          ],
          lstThoiKhoaBieuColor: []
        });
      }
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // 1) Both cn=1 and cn=2 have classes -> merged & deduped
  const mergedWeeks = await collector.collectWeeks({ count: 1, startIso: '2026-08-17' });
  assert.deepEqual(fetchedCns.sort(), ['1', '2']);
  assert.equal(mergedWeeks.length, 1);
  assert.equal(mergedWeeks[0].classes.length, 2);
  const cClass = mergedWeeks[0].classes.find(c => c.code === '501042');
  assert.equal(cClass.room, 'F307');
  assert.ok(mergedWeeks[0].classes.some(c => c.code === '701001' && c.exactDate === '2026-08-18'));

  // 2) cn=2 returns lstThoiKhoaBieu: null -> no crash, returns cn=1 classes cleanly
  fetchedCns.length = 0;
  cn2Null = true;
  const partialWeeks = await collector.collectWeeks({ count: 1, startIso: '2026-08-17' });
  assert.deepEqual(fetchedCns.sort(), ['1', '2']);
  assert.equal(partialWeeks.length, 1);
  assert.equal(partialWeeks[0].classes.length, 1);
  assert.equal(partialWeeks[0].classes[0].code, '501042');
});

test('collectWeeks continues across semester boundaries into next regular term and honors AbortSignal', async () => {
  const { collector } = await modPromise;
  installMemoryStorage(
    { tdtuDeviceId: 'dev-cont-1' },
    { tdtuApiSession: makeSession() }
  );

  const requestedTerms = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '20269', DisplayName: 'HK dự thính 2/2026-2027', strYear: '2026-2027' },
          { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' },
          { TermID: '20263', DisplayName: 'Học kỳ hè/2026-2027', strYear: '2026-2027' },
          { TermID: '20271', DisplayName: 'HK1/2027-2028', strYear: '2027-2028' }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-11-09T00:00:00', NgayKetThuc: '2026-11-15T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-11-16T00:00:00', NgayKetThuc: '2026-11-22T00:00:00', TuanStr: 'Tuần 2', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20', HocKy: '2', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 21, NgayBatDau: '2027-01-18T00:00:00', NgayKetThuc: '2027-01-24T00:00:00', TuanStr: 'Tuần 21', HocKy: '2', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2027-08-16T00:00:00', NgayKetThuc: '2027-08-22T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2027-2028' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      requestedTerms.push(body.termID);
      if (body.termID === '20261') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '501042', TenMonHoc: 'T1 Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '12', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00' }
          ]
        });
      }
      if (body.termID === '20262') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502044', TenMonHoc: 'T2 Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 3, Tuan: '12', Phong: 'A401', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00' }
          ]
        });
      }
      if (body.termID === '20263') {
        // Summer term with no weeks & no classes -> skipped seamlessly
        return jsonResponse({ lstThoiKhoaBieu: null });
      }
      if (body.termID === '20271') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '503010', TenMonHoc: 'Next Year Class', Nhom: '01', TietBatDau: 4, SoTiet: 2, Thu: 2, Tuan: '1', Phong: 'C201', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00' }
          ]
        });
      }
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const weeks = await collector.collectWeeks({
    count: 5,
    termId: '20261',
    startIso: '2026-11-09'
  });

  assert.deepEqual(weeks.map(w => w.range.from), [
    '2026-11-09',
    '2026-11-16',
    '2027-01-11',
    '2027-01-18',
    '2027-08-16'
  ]);
  assert.equal(requestedTerms.includes('20269'), false, 'Audit (dự thính) term must not be auto-continued');
  assert.equal(weeks[0].classes[0].name, 'T1 Class');
  assert.equal(weeks[2].classes[0].name, 'T2 Class');
  assert.equal(weeks[4].classes[0].name, 'Next Year Class');

  // Pre-aborted signal throws AbortError immediately
  const ac = new AbortController();
  ac.abort();
  assert.throws(() => collector.checkAbort(ac.signal), err => err.name === 'AbortError');
  await assert.rejects(
    () => collector.collectWeeks({ count: 1, signal: ac.signal }),
    err => err.name === 'AbortError'
  );
});

test('collectAllExamTabs normalizes midterm/final/second-final tabs, honors explicit termId, and falls back to previous regular term when current has no upcoming exams', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-08-20T08:30:00+07:00'));

  installMemoryStorage(
    { tdtuDeviceId: 'dev-exam-1' },
    { tdtuApiSession: makeSession() }
  );

  const fetchedExamTerms = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { TermID: '170', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '169', DisplayName: 'HK dự thính 1/2026-2027', strYear: '2026-2027' },
          { TermID: '168', DisplayName: 'Học kỳ hè/2025-2026', strYear: '2025-2026' }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      fetchedExamTerms.push(body.termID);
      if (body.termID === '170') {
        return jsonResponse({ lstLichThi: [] });
      }
      if (body.termID === '168') {
        return jsonResponse({
          lstLichThi: [
            {
              MonHocID: '502045', TenMonHoc: 'Công nghệ phần mềm', NhomThi: '01', ToThi: '01',
              NgayThi: '2026-08-25T00:00:00', GioThi: '07:30', ThoiLuong: '60',
              Phong: 'A401', LoaiKyThi: 'GK', LoaiKyThiStr: 'Giữa kỳ', GhiChu: ''
            },
            {
              MonHocID: '502045', TenMonHoc: 'Công nghệ phần mềm', NhomThi: '01', ToThi: '',
              NgayThi: '2026-09-02T00:00:00', GioThi: '09:30', ThoiLuong: '90',
              Phong: 'A502', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ', GhiChu: 'Mang theo thẻ SV'
            },
            {
              MonHocID: '502045', TenMonHoc: 'Công nghệ phần mềm', NhomThi: '01', ToThi: '',
              NgayThi: '2026-09-12T00:00:00', GioThi: '13:30', ThoiLuong: '90',
              Phong: 'B303', LoaiKyThi: 'CK2', LoaiKyThiStr: 'Cuối kỳ lần 2', GhiChu: ''
            }
          ]
        });
      }
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // 1) Auto-select (no termId): 170 has no upcoming exams -> falls back to previous regular term 168 (skipping audit 169)
  let autoOpts = null;
  const autoTabs = await collector.collectAllExamTabs({
    onPortalOptions: opts => { autoOpts = opts; }
  });

  assert.deepEqual(fetchedExamTerms, ['170', '168']);
  assert.deepEqual(autoTabs.map(tab => tab.kind), ['midterm', 'final', 'second-final']);
  assert.equal(autoTabs.every(tab => tab.termId === '168' && tab.complete === true), true);
  assert.equal(autoTabs[0].exams[0].start, '2026-08-25T07:30:00');
  assert.equal(autoTabs[0].exams[0].end, '2026-08-25T08:30:00');
  assert.equal(autoTabs[0].exams[0].group, 'Nhóm 1 - Tổ 1');
  assert.equal(autoTabs[1].exams[0].end, '2026-09-02T11:00:00');
  assert.equal(autoTabs[2].exams[0].key, '168|second-final|502045|Nhóm 1|1');
  assert.equal(autoOpts.currentTermId, '168');
  assert.equal(autoOpts.terms.find(x => x.selected)?.value, '168');

  // 2) Explicit termId='170' does NOT fall back to 168 and returns []
  fetchedExamTerms.length = 0;
  let explicitOpts = null;
  const explicitTabs = await collector.collectAllExamTabs({
    termId: '170',
    onPortalOptions: opts => { explicitOpts = opts; }
  });
  assert.deepEqual(fetchedExamTerms, ['170']);
  assert.deepEqual(explicitTabs, []);
  assert.equal(explicitOpts.currentTermId, '170');
  assert.equal(explicitOpts.terms.find(x => x.selected)?.value, '170');
});

test('runSilentRecheck uses Mobile API with zero chrome.tabs/scripting calls, detects changes, maps vault/auth errors, honors cooldown/mutex/timeout', async () => {
  const { bgRecheck, vault, shared, dates } = await modPromise;
  assert.equal(typeof bgRecheck.sweepStaleRecheckTabs, 'undefined', 'sweepStaleRecheckTabs must be removed');

  const todayIso = shared.vietnamDate();
  const mondayIso = dates.mondayOfIso(todayIso);
  const sundayIso = shared.offsetCalendarDate(mondayIso, 6);

  const keyMap = new Map();
  vault.setVaultKeyStoreForTests({
    get: async id => keyMap.get(id) ?? null,
    set: async (id, val) => { keyMap.set(id, val); },
    del: async id => { keyMap.delete(id); }
  });

  const { localData, sessionData } = installMemoryStorage(
    {
      tdtuDeviceId: 'dev-recheck-1',
      settings: {
        autoPortalLogin: false,
        autoRecheckHours: 6,
        autoRecheckNotify: true,
        weeksToCollect: 1,
        language: 'en'
      },
      cachedSchedule: {
        updatedAt: Date.now() - 3600_000,
        classes: [
          {
            name: 'PPLT', engName: 'Programming', code: '501042',
            room: 'F307', group: 'Nhóm 1', dayOfWeek: 1, periodStart: 1, periodEnd: 3,
            exactDate: mondayIso
          }
        ],
        exams: []
      }
    },
    { tdtuApiSession: makeSession() }
  );

  // Guard: chrome.tabs.create and chrome.scripting.executeScript must NEVER be called by runSilentRecheck
  let tabCreateCalls = 0;
  let scriptingCalls = 0;
  const createdNotifs = [];
  const openedUrls = [];
  mockChrome.tabs = {
    query: async () => [],
    create: async opts => {
      tabCreateCalls++;
      openedUrls.push(opts?.url);
      return { id: 99, windowId: 1 };
    },
    get: async () => null,
    update: async () => null,
    remove: async () => {}
  };
  mockChrome.scripting = {
    executeScript: async () => {
      scriptingCalls++;
      return [{ result: null }];
    }
  };
  mockChrome.notifications.create = async (id, opts) => {
    createdNotifs.push({ id, opts });
    return id;
  };

  let apiRoom = 'C201';
  globalThis.fetch = async url => {
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [{ TermID: '136', DisplayName: 'HK1/2026-2027', strYear: '2026-2027', Selected: true }],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: `${mondayIso}T00:00:00`, NgayKetThuc: `${sundayIso}T00:00:00`, TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      return jsonResponse({
        lstThoiKhoaBieu: [
          {
            MaMH: '501042', TenMonHoc: 'PPLT', TenMonHocEn: 'Programming', Nhom: '01', ToTH: '',
            TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: apiRoom,
            ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00'
          }
        ],
        lstThoiKhoaBieuColor: []
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // 1) Detects room change F307 -> C201, persists alert + '!' badge + notification, zero tab/scripting calls
  const now1 = 1_700_000_000_000;
  setBadgeText('');
  const changeRes = await bgRecheck.runSilentRecheck({ force: true, now: now1 });
  assert.equal(changeRes.status, 'ok');
  assert.equal(changeRes.changesCount, 1);
  assert.equal(tabCreateCalls, 0);
  assert.equal(scriptingCalls, 0);
  assert.equal(localData.scheduleAlert?.kind, 'changes');
  assert.equal(getBadgeText(), '!');
  assert.equal(createdNotifs.length, 1);
  assert.equal(createdNotifs[0].id, bgRecheck.AUTO_RECHECK_NOTIF_ID);

  // Notification click clears alert & badge and opens collection.html
  await getListeners().notificationClickListener(bgRecheck.AUTO_RECHECK_NOTIF_ID);
  assert.equal(localData.scheduleAlert, undefined);
  assert.equal(getBadgeText(), '');
  assert.equal(openedUrls.length, 1);
  assert.match(openedUrls[0], /collection\.html$/);
  tabCreateCalls = 0;

  // 2) Cooldown honored when force=false and elapsed < MIN_RECHECK_GAP_MS
  const coolRes = await bgRecheck.runSilentRecheck({ force: false, now: now1 + bgRecheck.MIN_RECHECK_GAP_MS - 1000 });
  assert.deepEqual(coolRes, { status: 'skipped', reason: 'cooldown' });

  // 3) isBusy skips immediately
  const busyRes = await bgRecheck.runSilentRecheck({ force: false, isBusy: () => true });
  assert.deepEqual(busyRes, { status: 'skipped', reason: 'busy' });

  // 4) Zero-change recheck clears stale 'changes' alert & '!' badge
  localData.scheduleAlert = { kind: 'changes', total: 1, summary: '1 room change', ts: now1 };
  setBadgeText('!');
  const zeroRes = await bgRecheck.runSilentRecheck({ force: true, now: now1 + bgRecheck.MIN_RECHECK_GAP_MS + 1000 });
  assert.equal(zeroRes.status, 'ok');
  assert.equal(zeroRes.changesCount, 0);
  assert.equal(localData.scheduleAlert, undefined);
  assert.equal(getBadgeText(), '');

  // 5) SILENT_AUTH_REQUIRED (no session, autoPortalLogin=false) -> status:'skipped', reason:'auth_required'
  delete sessionData.tdtuApiSession;
  const authReqRes = await bgRecheck.runSilentRecheck({ force: true, now: now1 + 10_000 });
  assert.equal(authReqRes.status, 'skipped');
  assert.equal(authReqRes.reason, 'auth_required');

  // 6) SILENT_VAULT_LOCKED (PIN vault locked, autoPortalLogin=true) -> status:'skipped', reason:'vault_locked'
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '1234' });
  await vault.lockPortalVault();
  localData.settings.autoPortalLogin = true;
  const lockedRes = await bgRecheck.runSilentRecheck({ force: true, now: now1 + 20_000 });
  assert.equal(lockedRes.status, 'skipped');
  assert.equal(lockedRes.reason, 'vault_locked');

  // 7) VAULT_FAILED (failed fuse) -> status:'skipped', reason:'auth_required'
  await vault.savePortalCredentials({ studentId: '52200123', password: 'SecretPassword!', pin: '' });
  await vault.markPortalLoginFailed(true);
  const failedRes = await bgRecheck.runSilentRecheck({ force: true, now: now1 + 30_000 });
  assert.equal(failedRes.status, 'skipped');
  assert.equal(failedRes.reason, 'auth_required');

  // 8) Concurrent mutex + AbortSignal.timeout handling
  sessionData.tdtuApiSession = makeSession();
  localData.settings.autoPortalLogin = false;
  let releaseFetch;
  const fetchGate = new Promise(r => { releaseFetch = r; });
  globalThis.fetch = (_url, init) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
    fetchGate.then(() => resolve(jsonResponse({ terms: [], lstTuanHoc: [] })));
  });

  const p1 = bgRecheck.runSilentRecheck({ force: true, timeoutMs: 40, now: now1 + 40_000 });
  const p2 = bgRecheck.runSilentRecheck({ force: true, timeoutMs: 40, now: now1 + 40_000 });
  const r2 = await p2;
  assert.deepEqual(r2, { status: 'skipped', reason: 'busy' });
  const r1 = await p1;
  assert.equal(r1.status, 'error');
  assert.equal(r1.reason, 'timeout');
  assert.equal(bgRecheck.isRecheckInFlight(), false);
  releaseFetch();
  assert.equal(tabCreateCalls, 0);
  assert.equal(scriptingCalls, 0);
});

test('auxiliary-term HTTP 500 errors preserve primary-term data in collectWeeks and collectAllExamTabs while still propagating auth errors', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-11-18T09:00:00+07:00'));

  const { sessionData } = installMemoryStorage(
    { tdtuDeviceId: 'dev-aux-1' },
    { tdtuApiSession: makeSession() }
  );

  let nextTermStatus = 500;
  let prevExamStatus = 500;

  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' },
          { TermID: '20271', DisplayName: 'HK1/2027-2028', strYear: '2027-2028' }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-11-16T00:00:00', NgayKetThuc: '2026-11-22T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20', HocKy: '2', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2027-08-16T00:00:00', NgayKetThuc: '2027-08-22T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2027-2028' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.termID === '20261') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '501042', TenMonHoc: 'Primary Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00' }
          ]
        });
      }
      if (body.termID === '20262') {
        return new Response('Server error', { status: nextTermStatus });
      }
      if (body.termID === '20271') {
        return new Response('Server error', { status: 500 });
      }
    }
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { TermID: '170', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '168', DisplayName: 'Học kỳ hè/2025-2026', strYear: '2025-2026' }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      if (body.termID === '170') {
        // Past exam in current term -> triggers optional prevTerm lookup
        return jsonResponse({
          lstLichThi: [
            {
              MonHocID: '501042', TenMonHoc: 'Past Exam', NhomThi: '01',
              NgayThi: '2026-10-10T00:00:00', GioThi: '08:00', ThoiLuong: '60',
              Phong: 'A401', LoaiKyThi: 'GK', LoaiKyThiStr: 'Giữa kỳ'
            }
          ]
        });
      }
      if (body.termID === '168') {
        return new Response('Server error', { status: prevExamStatus });
      }
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // 1) collectWeeks: HTTP 500 on future terms skips them and preserves primary activeTerm weeks
  const weeks = await collector.collectWeeks({ count: 3, termId: '20261', startIso: '2026-11-16' });
  assert.equal(weeks.length, 1);
  assert.equal(weeks[0].range.from, '2026-11-16');
  assert.equal(weeks[0].classes[0].name, 'Primary Class');

  // 2) collectWeeks: 401/AUTH_REQUIRED on future term is NOT swallowed
  // Reset host cooldown opened by the two consecutive HTTP 500s in sub-case 1 at frozen Date.now().
  (await modPromise).api.resetHostCircuitForTests();
  nextTermStatus = 401;
  await assert.rejects(
    () => collector.collectWeeks({ count: 2, termId: '20261', startIso: '2026-11-16' }),
    err => err.code === 'AUTH_REQUIRED'
  );

  // Restore session after 401 eviction
  sessionData.tdtuApiSession = makeSession();
  nextTermStatus = 500;

  // 3) collectAllExamTabs: HTTP 500 on optional prevTerm returns currentTerm tabs cleanly
  let examOpts = null;
  const examTabs = await collector.collectAllExamTabs({
    onPortalOptions: opts => { examOpts = opts; }
  });
  assert.equal(examTabs.length, 1);
  assert.equal(examTabs[0].termId, '170');
  assert.equal(examTabs[0].exams[0].name, 'Past Exam');
  assert.equal(examOpts.currentTermId, '170');
  assert.equal(examOpts.terms.find(x => x.selected)?.value, '170');

  // 4) collectAllExamTabs: 401/AUTH_REQUIRED on optional prevTerm is NOT swallowed
  prevExamStatus = 401;
  await assert.rejects(
    () => collector.collectAllExamTabs(),
    err => err.code === 'AUTH_REQUIRED'
  );
});

test('v2.1.9 collector wire routing: cn=2 HTTP 500 tolerated while 401 propagates, terms[0] beats unpublished future term, LichThi sends Term.ID with preferredTerm & 2-step fallback, envelope unwrapping', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-08-26T09:00:00+07:00'));

  const { localData } = installMemoryStorage(
    { tdtuDeviceId: 'dev-wire-1' },
    { tdtuApiSession: makeSession({ hasSecondMajor: false }) }
  );

  let cn2Status = 500;
  const ttCalls = [];
  const examCalls = [];

  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          // terms[0] is current HK1/2026-2027; terms[1] is an unpublished future HK2/2026-2027
          { ID: 501, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 },
          { ID: 502, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 }
        ],
        // Empty lstTuanHoc forces fallback to terms[0] (must NOT pick future HK2)
        lstTuanHoc: []
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      ttCalls.push(body);
      if (body.cn === '2') return new Response('err', { status: cn2Status });
      if (body.termID !== '136' || body.year !== '2026') return jsonResponse({ LstThoiKhoaBieu: [] });
      // Top-level PascalCase wrapper + leading-dash Tuan + BeginDate
      return jsonResponse({
        LstThoiKhoaBieu: [
          {
            MaMH: '502045', TenMonHoc: 'CNPM', Nhom: '01', ToTH: '0',
            TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '----------12',
            Phong: 'C403', ScheduldeType: 'P', BeginDate: '2026-08-24T00:00:00'
          }
        ]
      });
    }
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 903, Semester: 1, Year: 2027, DisplayName: 'HK1/2027-2028', strYear: '2027', TermID: 20271, intTermID: 141, Selected: true },
          { ID: 902, Semester: 3, Year: 2026, DisplayName: 'Học kỳ hè/2026-2027', strYear: '2026', TermID: 20263, intTermID: 138 },
          { ID: 901, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examCalls.push(body.termID);
      if (body.termID === '901') {
        return jsonResponse([
          {
            MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01',
            NgayThi: '2026-09-05T00:00:00', GioThi: '07:30', ThoiLuong: 90,
            Phong: 'A401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ'
          }
        ]);
      }
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // 1) Picks terms[0] (intTermID 136, NOT future 137), tolerates cn=2 HTTP 500, logs numeric api-parse-summary
  const weeks = await collector.collectWeeks({ count: 1, startIso: '2026-08-24' });
  assert.equal(ttCalls.filter(c => c.termID === '136' && c.year === '2026').length, 2);
  assert.deepEqual(ttCalls.map(c => c.cn).sort(), ['1', '2']);
  assert.equal(weeks[0].classes.length, 1);
  assert.equal(weeks[0].classes[0].note, 'GV dạy bù');
  const diag = (localData.diagnosticLog || []).find(e => e.event === 'collection.api-parse-summary');
  assert.equal(diag?.rawCount, 1);
  assert.equal(diag?.parsedCount, 2);
  assert.equal(diag?.weekCount, 1);

  // 2) 401 on cn=2 is NOT swallowed (must propagate AUTH_REQUIRED)
  cn2Status = 401;
  await assert.rejects(() => collector.collectWeeks({ count: 1 }), err => err.code === 'AUTH_REQUIRED');

  // 3) Exam fallback traverses 2 adjacent empty terms (903 -> 902 -> 901) sending Term.ID and unwrapping top-level array
  installMemoryStorage({ tdtuDeviceId: 'dev-wire-1' }, { tdtuApiSession: makeSession() });
  const fallbackTabs = await collector.collectAllExamTabs();
  assert.deepEqual(examCalls, ['903', '902', '901']);
  assert.equal(fallbackTabs.length, 1);
  assert.equal(fallbackTabs[0].termId, '901');

  // 4) preferredTerm aligns directly to matching exam Term.ID ('901') in 1 call
  examCalls.length = 0;
  const alignedTabs = await collector.collectAllExamTabs({
    preferredTerm: { id: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027' }
  });
  assert.deepEqual(examCalls, ['901']);
  assert.equal(alignedTabs[0].termId, '901');
});

test('Final Review Fix Wave: empty termWeeks anchors on classMondays, unpublished HK2 does not steal HK1 weeks, and matchPreferredExamTerm rejects Tier-3 ID collisions', async t => {
  const { collector } = await modPromise;

  // --- (1A) Prior academic year term with empty termWeeks anchors to classMondays[0] ---
  t.mock.method(Date, 'now', () => Date.parse('2025-10-08T09:00:00+07:00'));
  installMemoryStorage(
    { tdtuDeviceId: 'dev-fix-1a' },
    { tdtuApiSession: makeSession() }
  );

  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 },
          { ID: 401, Semester: 1, Year: 2024, DisplayName: 'HK1/2024-2025', strYear: '2024', TermID: 20241, intTermID: 161 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: 171, NamHoc: 2025 },
          { ThuTuTheoNamHoc: 8, NgayBatDau: '2025-10-06T00:00:00', NgayKetThuc: '2025-10-12T00:00:00', TuanStr: 'Tuần 8', HocKy: 171, NamHoc: 2025 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '161' && body.year === '2024') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            {
              MaMH: '501010', TenMonHoc: 'Giải tích 1', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '12', Phong: 'A201',
              ScheduldeType: 'Regular', BeginDate: '2024-08-19T00:00:00'
            }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const priorYearWeeks = await collector.collectWeeks({ count: 2, termId: '401' });
  assert.deepEqual(priorYearWeeks.map(w => w.range.from), ['2024-08-19', '2024-08-26']);
  assert.equal(priorYearWeeks[0].classes.length, 1);
  assert.equal(priorYearWeeks[0].classes[0].code, '501010');
  assert.equal(priorYearWeeks[0].classes[0].exactDate, '2024-08-19');
  assert.equal(priorYearWeeks[1].classes[0].exactDate, '2024-08-26');

  // --- (1B) Pre-semester currentTerm with empty termWeeks anchors to upcoming classMonday ---
  t.mock.method(Date, 'now', () => Date.parse('2026-08-19T09:00:00+07:00')); // todayMonday = 2026-08-17
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 601, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 181 }
        ],
        lstTuanHoc: []
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      return jsonResponse({
        lstThoiKhoaBieu: [
          {
            MaMH: '502099', TenMonHoc: 'Hệ cơ sở dữ liệu', Nhom: '02', ToTH: '',
            TietBatDau: 4, SoTiet: 3, Thu: 3, Tuan: '12', Phong: 'C302',
            ScheduldeType: 'Regular', BeginDate: '2026-08-24T00:00:00'
          }
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const preSemWeeks = await collector.collectWeeks({ count: 1 });
  assert.equal(preSemWeeks.length, 1);
  assert.deepEqual(preSemWeeks[0].range, { from: '2026-08-24', to: '2026-08-31' });
  assert.equal(preSemWeeks[0].classes.length, 1);
  assert.equal(preSemWeeks[0].classes[0].code, '502099');
  assert.equal(preSemWeeks[0].classes[0].exactDate, '2026-08-25');

  // --- (2) Unpublished HK2 (same strYear as HK1) must NOT steal HK1 weeks or clip BeginDate classes ---
  t.mock.method(Date, 'now', () => Date.parse('2025-11-12T09:00:00+07:00'));
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 502, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 172 },
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: 171, NamHoc: 2025 },
          { ThuTuTheoNamHoc: 18, NgayBatDau: '2025-12-15T00:00:00', NgayKetThuc: '2025-12-21T00:00:00', TuanStr: 'Tuần 18', HocKy: 171, NamHoc: 2025 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '172' && body.year === '2025') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            {
              MaMH: '503077', TenMonHoc: 'Lập trình Web', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '--------------------12',
              Phong: 'C501', ScheduldeType: 'Regular', BeginDate: '2026-01-05T00:00:00'
            }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const hk2Default = await collector.collectWeeks({ count: 1, termId: '502' });
  assert.equal(hk2Default.length, 1);
  assert.deepEqual(hk2Default[0].range, { from: '2026-01-05', to: '2026-01-12' });
  assert.equal(hk2Default[0].classes.length, 1);
  assert.equal(hk2Default[0].classes[0].code, '503077');
  assert.equal(hk2Default[0].classes[0].exactDate, '2026-01-05');

  const hk2Explicit = await collector.collectWeeks({ count: 1, termId: '502', startIso: '2026-01-05' });
  assert.equal(hk2Explicit.length, 1);
  assert.deepEqual(hk2Explicit[0].range, { from: '2026-01-05', to: '2026-01-12' });
  assert.equal(hk2Explicit[0].classes.length, 1);
  assert.equal(hk2Explicit[0].classes[0].code, '503077');
  assert.equal(hk2Explicit[0].classes[0].exactDate, '2026-01-05');

  // --- (4) matchPreferredExamTerm rejects Tier-3 ID collision when label or intTermId+strYear disagrees ---
  t.mock.method(Date, 'now', () => Date.parse('2026-08-20T09:00:00+07:00'));
  const examTermCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 902, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 },
          { ID: 501, Semester: 1, Year: 2022, DisplayName: 'HK1/2022-2023', strYear: '2022', TermID: 20221, intTermID: 100 }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examTermCalls.push(body.termID);
      if (body.termID === '902') {
        return jsonResponse({
          lstLichThi: [
            {
              MonHocID: '502045', TenMonHoc: 'CNPM', NhomThi: '01',
              NgayThi: '2026-09-05T00:00:00', GioThi: '07:30', ThoiLuong: 90,
              Phong: 'A401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ'
            }
          ]
        });
      }
      if (body.termID === '501') {
        return jsonResponse({
          lstLichThi: [
            {
              MonHocID: '500001', TenMonHoc: 'Old 2022 Exam', NhomThi: '01',
              NgayThi: '2022-12-10T00:00:00', GioThi: '07:30', ThoiLuong: 90,
              Phong: 'B101', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ'
            }
          ]
        });
      }
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  // Timetable preferredTerm (ID:501, HK1/2026-2027) must NOT collide with exam term ID:501 (HK1/2022-2023)
  const noCollisionTabs = await collector.collectAllExamTabs({
    preferredTerm: { id: '501', value: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027' }
  });
  assert.deepEqual(examTermCalls, ['902']);
  assert.equal(noCollisionTabs[0].termId, '902');

  // ID-only preferredTerm (no label, no intTermId+strYear) still allows Tier-3 ID match
  examTermCalls.length = 0;
  const idOnlyTabs = await collector.collectAllExamTabs({
    preferredTerm: { id: '501' }
  });
  assert.equal(examTermCalls[0], '501');
  assert.equal(idOnlyTabs[0].termId, '501');
});

test('v2.1.10 Task 2: Critical #1 unpublished empty terms emit complete:false without stealing HK1 weeks, Mutation #3 merges overlapping boundary classes, and Required #5 caps cross-semester N+1 fetches', async t => {
  const { collector } = await modPromise;
  const analytics = await import('../../lib/analytics.mjs');

  // --- Critical #1 Path A: same-year unpublished HK2 (intTermID 172, empty lstThoiKhoaBieu) while lstTuanHoc only has HK1 (HocKy 171) ---
  t.mock.method(Date, 'now', () => Date.parse('2025-11-12T09:00:00+07:00')); // todayMonday = 2025-11-10
  installMemoryStorage(
    { tdtuDeviceId: 'dev-t2-crit-a' },
    { tdtuApiSession: makeSession() }
  );

  globalThis.fetch = async url => {
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 },
          { ID: 502, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 172 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: 171, NamHoc: 2025 },
          { ThuTuTheoNamHoc: 18, NgayBatDau: '2025-12-15T00:00:00', NgayKetThuc: '2025-12-21T00:00:00', TuanStr: 'Tuần 18', HocKy: 171, NamHoc: 2025 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      return jsonResponse({ lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  let pathAOpts = null;
  const pathAWeeks = await collector.collectWeeks({
    termId: '502',
    count: 2,
    onPortalOptions: opts => { pathAOpts = opts; }
  });
  assert.equal(pathAWeeks.length, 2);
  assert.equal(pathAWeeks.some(w => w.range.from.startsWith('2025-08')), false, 'Unpublished HK2 must NOT steal HK1 August weeks');
  assert.deepEqual(pathAWeeks.map(w => w.range.from), ['2025-11-10', '2025-11-17']);
  assert.equal(pathAWeeks.every(w => w.complete === false), true, 'Empty unpublished same-year HK2 weeks must emit complete:false');
  assert.deepEqual(pathAOpts.weeks, []);
  const pathADiff = analytics.summarizeCollectedWeeksDiff({ classes: [] }, pathAWeeks);
  assert.deepEqual(pathADiff.replaceRanges, []);

  // --- Critical #1 Path B: next-year unpublished term (intTermID 181, strYear '2026', empty classes & termWeeks) ---
  globalThis.fetch = async url => {
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 },
          { ID: 601, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 181 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2025-08-18T00:00:00', NgayKetThuc: '2025-08-24T00:00:00', TuanStr: 'Tuần 1', HocKy: 171, NamHoc: 2025 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      return jsonResponse({ lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const pathBWeeks = await collector.collectWeeks({ termId: '601', count: 2 });
  assert.equal(pathBWeeks.length, 2);
  assert.deepEqual(pathBWeeks.map(w => w.range.from), ['2025-11-10', '2025-11-17']);
  assert.equal(pathBWeeks.every(w => w.complete === false), true, 'Next-year empty unpublished term synthetic weeks must emit complete:false');
  const pathBDiff = analytics.summarizeCollectedWeeksDiff({ classes: [] }, pathBWeeks);
  assert.deepEqual(pathBDiff.replaceRanges, []);

  // --- Mutation #3: cross-semester collectWeeks merges & dedupes nextTerm classes overlapping activeTerm boundary week ---
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 18, NgayBatDau: '2026-12-28T00:00:00', NgayKetThuc: '2027-01-03T00:00:00', TuanStr: 'Tuần 18', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 19, NgayBatDau: '2027-01-04T00:00:00', NgayKetThuc: '2027-01-10T00:00:00', TuanStr: 'Tuần 19', HocKy: '2', NamHoc: '2026-2027' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '20261') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            {
              MaMH: '501042', TenMonHoc: 'Boundary A', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: '',
              ScheduldeType: 'Regular', BeginDate: '2026-12-28T00:00:00'
            }
          ]
        });
      }
      if (body.termID === '20262') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            // Duplicate of activeTerm class on 2026-12-28 with room filled -> deduped cleanly
            {
              MaMH: '501042', TenMonHoc: 'Boundary A', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307',
              ScheduldeType: 'Regular', BeginDate: '2026-12-28T00:00:00'
            },
            // Distinct nextTerm class overlapping activeTerm boundary week [2026-12-28, 2027-01-04)
            {
              MaMH: '502099', TenMonHoc: 'Early HK2 Class', Nhom: '02', ToTH: '',
              TietBatDau: 4, SoTiet: 3, Thu: 4, Tuan: '1', Phong: 'C302',
              ScheduldeType: 'Regular', BeginDate: '2026-12-30T00:00:00'
            },
            // Regular HK2 week class
            {
              MaMH: '503001', TenMonHoc: 'Regular HK2 Class', Nhom: '01', ToTH: '',
              TietBatDau: 1, SoTiet: 3, Thu: 3, Tuan: '1', Phong: 'A401',
              ScheduldeType: 'Regular', BeginDate: '2027-01-05T00:00:00'
            }
          ]
        });
      }
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const boundaryWeeks = await collector.collectWeeks({
    termId: '20261',
    startIso: '2026-12-28',
    count: 2
  });
  assert.equal(boundaryWeeks.length, 2);
  assert.deepEqual(boundaryWeeks[0].range, { from: '2026-12-28', to: '2027-01-04' });
  assert.equal(boundaryWeeks[0].classes.length, 2, 'Overlapping nextTerm class must be merged and duplicate deduped');
  const mergedA = boundaryWeeks[0].classes.find(c => c.code === '501042');
  const mergedB = boundaryWeeks[0].classes.find(c => c.code === '502099');
  assert.equal(mergedA?.room, 'F307');
  assert.equal(mergedB?.exactDate, '2026-12-30');
  assert.equal(boundaryWeeks[1].classes.length, 1);
  assert.equal(boundaryWeeks[1].classes[0].code, '503001');

  // --- Required #5 N+1 Cap: 10 future regular semesters after activeTerm with count: 20 fetches at most 1 + 3 = 4 terms (<= 8 requests) ---
  const futureTerms = [
    { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
    { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' },
    { TermID: '20263', DisplayName: 'Học kỳ hè/2026-2027', strYear: '2026-2027' },
    { TermID: '20271', DisplayName: 'HK1/2027-2028', strYear: '2027-2028' },
    { TermID: '20272', DisplayName: 'HK2/2027-2028', strYear: '2027-2028' },
    { TermID: '20273', DisplayName: 'Học kỳ hè/2027-2028', strYear: '2027-2028' },
    { TermID: '20281', DisplayName: 'HK1/2028-2029', strYear: '2028-2029' },
    { TermID: '20282', DisplayName: 'HK2/2028-2029', strYear: '2028-2029' },
    { TermID: '20283', DisplayName: 'Học kỳ hè/2028-2029', strYear: '2028-2029' },
    { TermID: '20291', DisplayName: 'HK1/2029-2030', strYear: '2029-2030' },
    { TermID: '20292', DisplayName: 'HK2/2029-2030', strYear: '2029-2030' }
  ];
  const capCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: futureTerms,
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      capCalls.push(body);
      return jsonResponse({ lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const cappedWeeks = await collector.collectWeeks({
    termId: '20261',
    startIso: '2026-08-17',
    count: 20
  });
  assert.equal(cappedWeeks.length, 1);
  const fetchedTermIds = [...new Set(capCalls.map(c => c.termID))];
  assert.equal(fetchedTermIds.length <= 4, true, `Expected at most 4 terms fetched (1 active + 3 future), got ${fetchedTermIds.length}: ${fetchedTermIds.join(',')}`);
  assert.deepEqual(fetchedTermIds, ['20261', '20262', '20263', '20271']);
  assert.equal(capCalls.length <= 8, true, `Expected at most 8 GetThoiKhoaBieuV2 requests, got ${capCalls.length}`);
});

test('Auto mode collectWeeks & runSilentRecheck roll over across finished/break/trailing-empty semesters in HK1 -> HK2 -> HK hè -> next year HK1 order with HTTP 500 resilience and <=4 term cap', async t => {
  const { collector, bgRecheck } = await modPromise;

  // (A) Trailing empty break week in HK1 (today=2026-12-09, last HK1 class ended 2026-11-23) while HK2 returns HTTP 500 and HK hè has upcoming classes -> promotes HK hè and emits promoted portalOptions
  t.mock.method(Date, 'now', () => Date.parse('2026-12-09T09:00:00+07:00'));
  installMemoryStorage(
    { tdtuDeviceId: 'dev-auto-1' },
    { tdtuApiSession: makeSession() }
  );

  let hk2Status = 500;
  const fetchedTerms = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 },
          { ID: 509, Semester: 2, Year: 2026, DisplayName: 'HK dự thính 2/2026-2027', strYear: '2026', TermID: 20269, intTermID: 139 },
          { ID: 502, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 },
          { ID: 503, Semester: 3, Year: 2026, DisplayName: 'HK hè/2026-2027', strYear: '2026', TermID: 20263, intTermID: 138 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 15, NgayBatDau: '2026-11-23T00:00:00', NgayKetThuc: '2026-11-29T00:00:00', TuanStr: 'Tuần 15', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 17, NgayBatDau: '2026-12-07T00:00:00', NgayKetThuc: '2026-12-13T00:00:00', TuanStr: 'Tuần 17', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 30, NgayBatDau: '2027-06-07T00:00:00', NgayKetThuc: '2027-06-13T00:00:00', TuanStr: 'Tuần 30 (Orientation)', HocKy: 138, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 31, NgayBatDau: '2027-06-14T00:00:00', NgayKetThuc: '2027-06-20T00:00:00', TuanStr: 'Tuần 31', HocKy: 138, NamHoc: 2026 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      fetchedTerms.push(body.termID);
      if (body.termID === '136') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '501042', TenMonHoc: 'Ended HK1 Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '2026-11-23T00:00:00' }
          ]
        });
      }
      if (body.termID === '137') {
        return new Response('Server error', { status: hk2Status });
      }
      if (body.termID === '138') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '504010', TenMonHoc: 'Summer Intensive', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 3, Tuan: '1', Phong: 'C201', ScheduldeType: 'Regular', BeginDate: '2027-06-14T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  let promotedOpts = null;
  const promotedWeeks = await collector.collectWeeks({
    count: 1,
    onPortalOptions: opts => { promotedOpts = opts; }
  });
  assert.deepEqual(fetchedTerms, ['136', '137', '138'], 'must skip audit 139, tolerate HK2 500, and promote HK hè 138');
  assert.equal(promotedWeeks.length, 1);
  assert.deepEqual(promotedWeeks[0].range, { from: '2027-06-14', to: '2027-06-21' }, 'must anchor to first upcoming class week of promoted semester');
  assert.equal(promotedWeeks[0].classes[0].name, 'Summer Intensive');
  assert.equal(promotedOpts.currentTermId, '503');
  assert.equal(promotedOpts.terms.find(x => x.selected)?.value, '503');
  assert.equal(promotedOpts.weeks.some(w => w.fromIso === '2027-06-14' && w.selected), true);

  // Fatal 401 on intermediate HK2 MUST propagate instead of skipping to HK hè
  hk2Status = 401;
  await assert.rejects(() => collector.collectWeeks({ count: 1 }), err => err.code === 'AUTH_REQUIRED');

  // Manual pinning invariant: explicit termId or explicit startIso stays strictly pinned to HK1 (no auto-promotion)
  installMemoryStorage({ tdtuDeviceId: 'dev-auto-pin' }, { tdtuApiSession: makeSession() });
  hk2Status = 500;
  fetchedTerms.length = 0;
  const pinnedByTerm = await collector.collectWeeks({ count: 1, termId: '501' });
  assert.deepEqual(fetchedTerms, ['136'], 'explicit termId must stay pinned to requested term without auto-promotion');
  assert.equal(pinnedByTerm[0].range.from, '2026-12-07');

  fetchedTerms.length = 0;
  const pinnedByStart = await collector.collectWeeks({ count: 1, startIso: '2026-12-07' });
  assert.deepEqual(fetchedTerms, ['136'], 'explicit startIso must stay pinned without auto-promotion');
  assert.equal(pinnedByStart[0].range.from, '2026-12-07');

  // (A2) Fri/Sat/Sun current-week guard: on Friday 2026-11-27 (todayMonday=2026-11-23), Mon class on 2026-11-23 keeps HK1 active instead of prematurely promoting HK hè
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T18:00:00+07:00'));
  installMemoryStorage({ tdtuDeviceId: 'dev-auto-fri' }, { tdtuApiSession: makeSession() });
  hk2Status = 500;
  fetchedTerms.length = 0;
  const fridayWeeks = await collector.collectWeeks({ count: 1 });
  assert.deepEqual(fetchedTerms, ['136'], 'Friday view of current week with Monday class must stay on HK1');
  assert.equal(fridayWeeks[0].classes[0].name, 'Ended HK1 Class');

  // (B) Between semesters (break between HK hè and next year HK1): resolveCurrentTermId picks earliest upcoming regular term directly
  t.mock.method(Date, 'now', () => Date.parse('2027-07-20T09:00:00+07:00'));
  const { localData: breakLocal } = installMemoryStorage(
    {
      tdtuDeviceId: 'dev-auto-2',
      settings: { autoPortalLogin: false, autoRecheckHours: 6, weeksToCollect: 1, language: 'en' },
      cachedSchedule: {
        updatedAt: Date.now() - 3600_000,
        classes: [],
        classRanges: [{ from: '2027-08-16', to: '2027-08-23' }],
        exams: []
      }
    },
    { tdtuApiSession: makeSession() }
  );
  const breakFetched = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 503, Semester: 3, Year: 2026, DisplayName: 'HK hè/2026-2027', strYear: '2026', TermID: 20263, intTermID: 138 },
          { ID: 601, Semester: 1, Year: 2027, DisplayName: 'HK1/2027-2028', strYear: '2027', TermID: 20271, intTermID: 141 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 31, NgayBatDau: '2027-06-14T00:00:00', NgayKetThuc: '2027-06-20T00:00:00', TuanStr: 'Tuần 31', HocKy: 138, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2027-08-16T00:00:00', NgayKetThuc: '2027-08-22T00:00:00', TuanStr: 'Tuần 1', HocKy: 141, NamHoc: 2027 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      breakFetched.push(body.termID);
      if (body.termID === '141') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '505001', TenMonHoc: 'Next Year HK1', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'A101', ScheduldeType: 'Regular', BeginDate: '2027-08-16T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  let nextYearOpts = null;
  const nextYearWeeks = await collector.collectWeeks({ count: 1, onPortalOptions: opts => { nextYearOpts = opts; } });
  assert.deepEqual(breakFetched, ['141'], 'break between semesters must pick earliest upcoming HK1 directly without fetching ended HK hè');
  assert.equal(nextYearWeeks[0].classes[0].name, 'Next Year HK1');
  assert.equal(nextYearOpts.currentTermId, '601');

  // Silent recheck automatically inherits next-semester rollover
  const recheckRes = await bgRecheck.runSilentRecheck({ force: true, now: Date.parse('2027-07-20T09:05:00+07:00') });
  assert.equal(recheckRes.status, 'ok');
  assert.equal(recheckRes.changesCount, 1);
  assert.equal(breakLocal.cachedSchedule.classes[0]?.name, 'Next Year HK1');

  // (C) N+1 cap in Auto mode: 8 empty future terms after ended activeTerm still fetches <= 4 terms (<= 8 V2 requests)
  const manyTerms = [
    { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
    { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' },
    { TermID: '20263', DisplayName: 'HK hè/2026-2027', strYear: '2026-2027' },
    { TermID: '20271', DisplayName: 'HK1/2027-2028', strYear: '2027-2028' },
    { TermID: '20272', DisplayName: 'HK2/2027-2028', strYear: '2027-2028' },
    { TermID: '20273', DisplayName: 'HK hè/2027-2028', strYear: '2027-2028' }
  ];
  const autoCapCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({ terms: manyTerms, lstTuanHoc: [] });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      autoCapCalls.push(body);
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  await collector.collectWeeks({ count: 4 });
  const uniqueAutoTerms = [...new Set(autoCapCalls.map(c => c.termID))];
  // On 2027-07-20, smart Auto resolution starts at expected (2026, 3) = '20263' and caps at 4 terms total.
  assert.deepEqual(uniqueAutoTerms, ['20263', '20271', '20272', '20273']);
  assert.equal(autoCapCalls.length <= 8, true);

  // (D) Combined Auto promotion + cross-semester continuation shares the <=3 extra-term budget (<=4 terms / <=8 V2 calls total)
  const combinedCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: manyTerms,
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2027-07-19T00:00:00', NgayKetThuc: '2027-07-25T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-08-16T00:00:00', NgayKetThuc: '2027-08-22T00:00:00', TuanStr: 'Tuần 20', HocKy: '2', NamHoc: '2026-2027' }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      combinedCalls.push(body);
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '20262') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502001', TenMonHoc: 'Promoted HK2', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'A101', ScheduldeType: 'Regular', BeginDate: '2027-08-16T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const combinedWeeks = await collector.collectWeeks({ count: 4 });
  assert.equal(combinedWeeks[0].classes[0].name, 'Promoted HK2');
  const uniqueCombinedTerms = [...new Set(combinedCalls.map(c => c.termID))];
  assert.deepEqual(uniqueCombinedTerms, ['20261', '20262', '20263', '20271']);
  assert.equal(combinedCalls.length <= 8, true);

  // (E) Truncated lstTuanHoc where firstUpcomingClassMonday > maxTermMonday still collects upcoming classes instead of throwing
  t.mock.method(Date, 'now', () => Date.parse('2026-12-09T09:00:00+07:00'));
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 },
          { ID: 502, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 17, NgayBatDau: '2026-12-07T00:00:00', NgayKetThuc: '2026-12-13T00:00:00', TuanStr: 'Tuần 17', HocKy: 136, NamHoc: 2026 },
          // Truncated HK2 weeks table stops at 2027-01-11, while actual class starts on 2027-01-25
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20 (Orientation)', HocKy: 137, NamHoc: 2026 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '137') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502088', TenMonHoc: 'Post-Truncated Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'B101', ScheduldeType: 'Regular', BeginDate: '2027-01-25T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const truncatedWeeks = await collector.collectWeeks({ count: 1 });
  assert.equal(truncatedWeeks.length, 1);
  assert.deepEqual(truncatedWeeks[0].range, { from: '2027-01-25', to: '2027-02-01' });
  assert.equal(truncatedWeeks[0].classes[0].name, 'Post-Truncated Class');

  // (F) Programmatic explicit startIso > maxTermMonday with ZERO classes at/after targetMonday still triggers cross-semester continuation
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136, Selected: true },
          { ID: 502, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 17, NgayBatDau: '2026-12-07T00:00:00', NgayKetThuc: '2026-12-13T00:00:00', TuanStr: 'Tuần 17', HocKy: 136, NamHoc: 2026 },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20', HocKy: 137, NamHoc: 2026 }
        ]
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      if (body.termID === '137') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502099', TenMonHoc: 'Cross-Term Explicit Start', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '20', Phong: 'C202', ScheduldeType: 'Regular', BeginDate: '0001-01-01T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const continuedWeeks = await collector.collectWeeks({ termId: '501', startIso: '2027-01-11', count: 1 });
  assert.equal(continuedWeeks.length, 1);
  assert.deepEqual(continuedWeeks[0].range, { from: '2027-01-11', to: '2027-01-18' });
  assert.equal(continuedWeeks[0].classes[0].name, 'Cross-Term Explicit Start');
});

test('collectAllExamTabs in Auto mode scans forward (HK1 -> HK2 -> HK hè -> next year HK1) before backward fallback and updates portalOptions', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-12-20T09:00:00+07:00'));

  installMemoryStorage(
    { tdtuDeviceId: 'dev-exam-fwd-1' },
    { tdtuApiSession: makeSession() }
  );

  let hk2Status = 500;
  const examCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 801, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136, Selected: true },
          { ID: 809, Semester: 2, Year: 2026, DisplayName: 'HK dự thính 2/2026-2027', strYear: '2026', TermID: 20269, intTermID: 139 },
          { ID: 802, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 137 },
          { ID: 803, Semester: 3, Year: 2026, DisplayName: 'HK hè/2026-2027', strYear: '2026', TermID: 20263, intTermID: 138 },
          { ID: 800, Semester: 3, Year: 2025, DisplayName: 'HK hè/2025-2026', strYear: '2025', TermID: 20253, intTermID: 135 }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examCalls.push(body.termID);
      if (body.termID === '801') {
        return jsonResponse({
          lstLichThi: [
            { MonHocID: '501042', TenMonHoc: 'Ended HK1 Exam', NhomThi: '01', NgayThi: '2026-12-10T00:00:00', GioThi: '08:00', ThoiLuong: '60', Phong: 'A401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ' }
          ]
        });
      }
      if (body.termID === '802') return new Response('Server error', { status: hk2Status });
      if (body.termID === '803') {
        return jsonResponse({
          lstLichThi: [
            { MonHocID: '504010', TenMonHoc: 'Upcoming Summer Exam', NhomThi: '01', NgayThi: '2027-07-10T00:00:00', GioThi: '08:00', ThoiLuong: '90', Phong: 'B202', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ' }
          ]
        });
      }
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  let examOpts = null;
  const tabs = await collector.collectAllExamTabs({ onPortalOptions: opts => { examOpts = opts; } });
  assert.deepEqual(examCalls, ['801', '802', '803'], 'must scan forward (skipping audit 809 & HTTP 500 on 802) before ever checking past 800');
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].termId, '803');
  assert.equal(tabs[0].exams[0].name, 'Upcoming Summer Exam');
  assert.equal(examOpts.currentTermId, '803');
  assert.equal(examOpts.terms.find(x => x.selected)?.value, '803');

  // Fatal 401 on forward candidate MUST propagate
  hk2Status = 401;
  await assert.rejects(() => collector.collectAllExamTabs(), err => err.code === 'AUTH_REQUIRED');
});

test('Task 4: unsorted LichThi/GetListTerm resolution, audit exclusion, cross-endpoint format matching, and year-stripped defaultSemester preference', async t => {
  const { collector } = await modPromise;
  installMemoryStorage(
    { tdtuDeviceId: 'dev-t4-1' },
    { tdtuApiSession: makeSession() }
  );

  // (1) Unsorted LichThi/GetListTerm (oldest first, no selected flag, empty lstTuanHoc) on 2026-12-20 -> picks HK1/2026-2027, excludes audit
  t.mock.method(Date, 'now', () => Date.parse('2026-12-20T09:00:00+07:00'));
  const examCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 701, Semester: 1, Year: 2024, DisplayName: 'HK1/2024-2025', strYear: '2024', TermID: 20241, intTermID: 120 },
          { ID: 702, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 125 },
          { ID: 709, Semester: 1, Year: 2026, DisplayName: 'HK dự thính 1/2026-2027', strYear: '2026', TermID: 20269, intTermID: 139 },
          { ID: 703, Semester: 1, Year: 2026, DisplayName: 'HK1/2026-2027', strYear: '2026', TermID: 20261, intTermID: 136 }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examCalls.push(body.termID);
      if (body.termID === '703') {
        return jsonResponse({
          lstLichThi: [
            { MonHocID: '501042', TenMonHoc: 'Current Term Exam', NhomThi: '01', NgayThi: '2026-12-25T00:00:00', GioThi: '08:00', ThoiLuong: '60', Phong: 'A401', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ' }
          ]
        });
      }
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  let opts1 = null;
  const tabs1 = await collector.collectAllExamTabs({ onPortalOptions: o => { opts1 = o; } });
  assert.deepEqual(examCalls, ['703']);
  assert.equal(tabs1[0].termId, '703');
  assert.equal(opts1.currentTermId, '703');

  // (2) Unsorted terms with NO match for expected (2026, 1) -> picks highest regular termSemesterOrder(), skipping audit term
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 601, Semester: 1, Year: 2023, DisplayName: 'HK1/2023-2024', strYear: '2023', TermID: 20231, intTermID: 110 },
          { ID: 609, Semester: 1, Year: 2026, DisplayName: 'HK dự thính 1/2026-2027', strYear: '2026', TermID: 20269, intTermID: 139 },
          { ID: 603, Semester: 2, Year: 2024, DisplayName: 'HK2/2024-2025', strYear: '2024', TermID: 20242, intTermID: 121 },
          { ID: 602, Semester: 1, Year: 2024, DisplayName: 'HK1/2024-2025', strYear: '2024', TermID: 20241, intTermID: 120 }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examCalls.push(body.termID);
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  examCalls.length = 0;
  let opts2 = null;
  await collector.collectAllExamTabs({ onPortalOptions: o => { opts2 = o; } });
  assert.equal(examCalls[0], '603');
  assert.equal(opts2.currentTermId, '603');
  assert.equal(examCalls.includes('609'), false);

  // (3) Tier 2.5 cross-endpoint match: 'HK1/2025-2026' matches 'Học kỳ 1 năm học 2025-2026' even when intTermId+strYear differ
  examCalls.length = 0;
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('LichThi/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 901, Semester: 1, Year: 2025, DisplayName: 'Học kỳ dự thính 1 năm học 2025-2026', strYear: '2025-2026', TermID: '20259', intTermID: '999' },
          { ID: 902, Semester: 1, Year: 2025, DisplayName: 'Học kỳ 1 năm học 2025-2026', strYear: '2025-2026', TermID: '20251', intTermID: '888' },
          { ID: 903, Semester: 1, Year: 2026, DisplayName: 'Học kỳ 1 năm học 2026-2027', strYear: '2026-2027', TermID: '20261', intTermID: '900' }
        ]
      });
    }
    if (url.endsWith('LichThi/GetLichThi')) {
      examCalls.push(body.termID);
      if (body.termID === '902') {
        return jsonResponse({
          lstLichThi: [
            { MonHocID: '501042', TenMonHoc: 'Matched Term Exam', NhomThi: '01', NgayThi: '2026-12-25T00:00:00', GioThi: '08:00', ThoiLuong: '60', Phong: 'B101', LoaiKyThi: 'CK', LoaiKyThiStr: 'Cuối kỳ' }
          ]
        });
      }
      return jsonResponse({ lstLichThi: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const tabs3 = await collector.collectAllExamTabs({
    preferredTerm: { id: '501', intTermId: '171', strYear: '2025', label: 'HK1/2025-2026' }
  });
  assert.deepEqual(examCalls, ['902']);
  assert.equal(tabs3[0].termId, '902');

  // (4) Year-stripped defaultSemester: 'hk2' on 2026-03-15 picks HK2/2025-2026 (NOT 2026-2027), and missing 'hk3' falls back cleanly to Auto
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T09:00:00+07:00'));
  const ttCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 },
          { ID: 502, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 172 },
          { ID: 602, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 182 }
        ],
        lstTuanHoc: []
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      ttCalls.push(body.termID);
      if (body.termID === '172') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502044', TenMonHoc: 'HK2 2025 Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '2026-03-16T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  let optsHk2 = null;
  const hk2Weeks = await collector.collectWeeks({
    count: 1,
    defaultSemester: 'hk2',
    onPortalOptions: o => { optsHk2 = o; }
  });
  assert.equal(ttCalls[0], '172');
  assert.equal(optsHk2.currentTermId, '502');
  assert.equal(hk2Weeks[0].classes[0].name, 'HK2 2025 Class');

  ttCalls.length = 0;
  let optsHk3Fallback = null;
  const hk3FallbackWeeks = await collector.collectWeeks({
    count: 1,
    defaultSemester: 'hk3',
    onPortalOptions: o => { optsHk3Fallback = o; }
  });
  assert.equal(ttCalls[0], '172');
  assert.equal(optsHk3Fallback.currentTermId, '502');
  assert.equal(hk3FallbackWeeks[0].classes[0].name, 'HK2 2025 Class');

  // (5) Tie-breaker on closest startYear prefers >= anchorYear (2025 -> 2026 over 2024)
  ttCalls.length = 0;
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 402, Semester: 2, Year: 2024, DisplayName: 'HK2/2024-2025', strYear: '2024', TermID: 20242, intTermID: 162 },
          { ID: 602, Semester: 2, Year: 2026, DisplayName: 'HK2/2026-2027', strYear: '2026', TermID: 20262, intTermID: 182 }
        ],
        lstTuanHoc: []
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      ttCalls.push(body.termID);
      return jsonResponse({
        lstThoiKhoaBieu: [
          { MaMH: '502044', TenMonHoc: 'Future Tie Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '2027-01-11T00:00:00' }
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };
  let optsTie = null;
  await collector.collectWeeks({
    count: 1,
    defaultSemester: 'hk2',
    onPortalOptions: o => { optsTie = o; }
  });
  assert.equal(ttCalls[0], '182');
  assert.equal(optsTie.currentTermId, '602');
});

test('defaultSemester falls back to Auto among regular terms instead of selecting an audit term', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-03-15T09:00:00+07:00'));

  installMemoryStorage(
    { tdtuDeviceId: 'dev-audit-fallback-1' },
    { tdtuApiSession: makeSession() }
  );

  const ttCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body).entries());
    if (url.endsWith('ThoiKhoaBieu/GetListTerm')) {
      return jsonResponse({
        terms: [
          { ID: 501, Semester: 1, Year: 2025, DisplayName: 'HK1/2025-2026', strYear: '2025', TermID: 20251, intTermID: 171 },
          { ID: 502, Semester: 2, Year: 2025, DisplayName: 'HK2/2025-2026', strYear: '2025', TermID: 20252, intTermID: 172 },
          { ID: 509, Semester: 3, Year: 2025, DisplayName: 'HK dự thính 3/2025-2026', strYear: '2025', TermID: 20259, intTermID: 179 }
        ],
        lstTuanHoc: []
      });
    }
    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.cn === '2') return jsonResponse({ lstThoiKhoaBieu: [] });
      ttCalls.push(body.termID);
      if (body.termID === '172') {
        return jsonResponse({
          lstThoiKhoaBieu: [
            { MaMH: '502044', TenMonHoc: 'Regular HK2 Class', Nhom: '01', TietBatDau: 1, SoTiet: 3, Thu: 2, Tuan: '1', Phong: 'F307', ScheduldeType: 'Regular', BeginDate: '2026-03-16T00:00:00' }
          ]
        });
      }
      return jsonResponse({ lstThoiKhoaBieu: [] });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  let opts = null;
  const weeks = await collector.collectWeeks({
    count: 1,
    defaultSemester: 'hk3',
    onPortalOptions: o => { opts = o; }
  });

  assert.equal(ttCalls.includes('179'), false, 'Audit term must not be selected when regular terms exist');
  assert.equal(ttCalls[0], '172');
  assert.equal(opts.currentTermId, '502');
  assert.equal(weeks[0].classes[0].name, 'Regular HK2 Class');
});
