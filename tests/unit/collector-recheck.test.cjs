// tests/unit/collector-recheck.test.cjs — Mobile API collector (single/dual major, cross-semester, exams) and silent auto-recheck.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const { mockChrome, getListeners, getBadgeText, setBadgeText, reset } = installChromeMock();
const realFetch = globalThis.fetch;

const modPromise = (async () => {
  const collector = await import('../../lib/collector.mjs');
  const bgRecheck = await import('../../lib/bg-recheck.mjs');
  const vault = await import('../../lib/portal-vault.mjs');
  const shared = await import('../../lib/shared.mjs');
  const dates = await import('../../lib/dates.mjs');
  return { collector, bgRecheck, vault, shared, dates };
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
  const { vault, shared } = await modPromise;
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  reset();
  const { vault, shared } = await modPromise;
  shared.applyRawSettings(null);
  vault.setVaultKeyStoreForTests(null);
});

test('single-major collectWeeks calls GetListTerm + cn=1 only, uses multi-term lstTuanHoc & V2 override, emits canonical weeks + onPortalOptions', async t => {
  const { collector } = await modPromise;
  t.mock.method(Date, 'now', () => Date.parse('2026-08-26T09:00:00+07:00'));

  installMemoryStorage(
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
          { TermID: '20261', DisplayName: 'HK1/2026-2027', strYear: '2026-2027' },
          { TermID: '20262', DisplayName: 'HK2/2026-2027', strYear: '2026-2027' }
        ],
        lstTuanHoc: [
          { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-08-24T00:00:00', NgayKetThuc: '2026-08-30T00:00:00', TuanStr: 'Tuần 2', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 3, NgayBatDau: '2026-08-31T00:00:00', NgayKetThuc: '2026-09-06T00:00:00', TuanStr: 'Tuần 3', HocKy: '1', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 20, NgayBatDau: '2027-01-11T00:00:00', NgayKetThuc: '2027-01-17T00:00:00', TuanStr: 'Tuần 20', HocKy: '2', NamHoc: '2026-2027' },
          { ThuTuTheoNamHoc: 21, NgayBatDau: '2027-01-18T00:00:00', NgayKetThuc: '2027-01-24T00:00:00', TuanStr: 'Tuần 21', HocKy: '2', NamHoc: '2026-2027' }
        ]
      });
    }

    if (url.endsWith('ThoiKhoaBieu/GetThoiKhoaBieuV2')) {
      if (body.termID === '20261') {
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
            { ThuTuTheoNamHoc: 1, NgayBatDau: '2026-08-17T00:00:00', NgayKetThuc: '2026-08-23T00:00:00', TuanStr: 'Tuần 1 (V2)', HocKy: '1', NamHoc: '2026-2027' },
            { ThuTuTheoNamHoc: 2, NgayBatDau: '2026-08-24T00:00:00', NgayKetThuc: '2026-08-30T00:00:00', TuanStr: 'Tuần 2 (V2)', HocKy: '1', NamHoc: '2026-2027' }
          ];
        }
        return jsonResponse(resp);
      }
      if (body.termID === '20262') {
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
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };

  // 1) Default current term (today = 2026-08-26 -> week 2 starting 2026-08-24), count=2
  let portalOpts = null;
  const progress = [];
  const weeks = await collector.collectWeeks({
    count: 2,
    onPortalOptions: opts => { portalOpts = opts; },
    onProgress: i => progress.push(i),
    onStatus: () => {}
  });

  const ttCalls = calls.filter(c => c.url.endsWith('GetThoiKhoaBieuV2'));
  assert.equal(ttCalls.length, 1);
  assert.equal(ttCalls[0].body.cn, '1');
  assert.equal(ttCalls[0].body.termID, '20261');
  assert.equal(ttCalls[0].body.year, '2026-2027');
  assert.equal(calls.some(c => c.body.cn === '2'), false, 'Single-major must never fetch cn=2');

  assert.equal(weeks.length, 2);
  assert.deepEqual(weeks[0].range, { from: '2026-08-24', to: '2026-08-31' });
  assert.deepEqual(weeks[1].range, { from: '2026-08-31', to: '2026-09-07' });
  assert.equal(weeks.every(w => w.complete === true), true);
  assert.equal(weeks[0].classes.length, 1);
  assert.equal(weeks[0].classes[0].exactDate, '2026-08-24');
  assert.equal(weeks[0].classes[0].group, 'Nhóm 1 - Tổ 2');
  assert.equal(weeks[1].classes[0].exactDate, '2026-08-31');
  assert.deepEqual(progress, [1, 2]);

  assert.equal(portalOpts.currentTermId, '20261');
  assert.equal(portalOpts.terms.find(x => x.selected)?.value, '20261');
  assert.equal(portalOpts.weeks.length, 3);
  assert.equal(portalOpts.weeks.find(w => w.selected)?.fromIso, '2026-08-24');

  // 2) Switching to non-current term 20262 with startIso=null starts at term 20262 week 1 (2027-01-11)
  let sem2Opts = null;
  const sem2Weeks = await collector.collectWeeks({
    count: 2,
    termId: '20262',
    startIso: null,
    onPortalOptions: opts => { sem2Opts = opts; }
  });
  assert.deepEqual(sem2Weeks.map(w => w.range.from), ['2027-01-11', '2027-01-18']);
  assert.equal(sem2Weeks[0].classes[0].exactDate, '2027-01-13'); // Thu=4 -> Wednesday
  assert.equal(sem2Opts.currentTermId, '20261');
  assert.equal(sem2Opts.terms.find(x => x.selected)?.value, '20262');

  // 3) Explicit startIso snaps to Monday and prefers non-empty GetThoiKhoaBieuV2.lstTuanHoc override
  includeOverrideWeeks = true;
  let overrideOpts = null;
  const snapped = await collector.collectWeeks({
    count: 1,
    termId: '20261',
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

  const progress = [];
  const weeks = await collector.collectWeeks({
    count: 5,
    termId: '20261',
    startIso: '2026-11-09',
    onProgress: i => progress.push(i)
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
  assert.deepEqual(progress, [1, 2, 3, 4, 5]);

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
  const progressCalls = [];
  const autoTabs = await collector.collectAllExamTabs({
    onPortalOptions: opts => { autoOpts = opts; },
    onProgress: (done, total) => progressCalls.push([done, total])
  });

  assert.deepEqual(fetchedExamTerms, ['170', '168']);
  assert.deepEqual(autoTabs.map(tab => tab.kind), ['midterm', 'final', 'second-final']);
  assert.equal(autoTabs.every(tab => tab.termId === '168' && tab.complete === true), true);
  assert.equal(autoTabs[0].exams[0].start, '2026-08-25T07:30:00');
  assert.equal(autoTabs[0].exams[0].end, '2026-08-25T08:30:00');
  assert.equal(autoTabs[0].exams[0].group, 'Nhóm 1 - Tổ 1');
  assert.equal(autoTabs[1].exams[0].end, '2026-09-02T11:00:00');
  assert.equal(autoTabs[2].exams[0].key, '168|second-final|502045|Nhóm 1|1');
  assert.deepEqual(progressCalls, [[1, 3], [2, 3], [3, 3]]);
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
