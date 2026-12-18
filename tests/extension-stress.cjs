// Build with node build.js chrome (or npm run build:zip). Uses Playwright Chromium and OpenSSL (or OPENSSL_PATH).
// Stress-tests unpacked dist/chrome against a local self-signed HTTPS mock of https://mobile-api.tdtu.edu.vn/TDT/*.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

function resolveOpensslPath() {
  if (process.env.OPENSSL_PATH && fs.existsSync(process.env.OPENSSL_PATH)) {
    return process.env.OPENSSL_PATH;
  }
  const candidates = [
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe'
  ];
  return candidates.find(candidate => fs.existsSync(candidate)) || 'openssl';
}

function fixtureServer(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-stress-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    execFileSync(resolveOpensslPath(), [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=mobile-api.tdtu.edu.vn', '-keyout', key, '-out', cert
    ], { stdio: 'ignore' });
    return https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handler);
  } finally {
    if (fs.existsSync(key)) fs.unlinkSync(key);
    if (fs.existsSync(cert)) fs.unlinkSync(cert);
    fs.rmdirSync(dir);
  }
}

function readFormBody(request) {
  return new Promise((resolve, reject) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => resolve(new URLSearchParams(raw)));
    request.on('error', reject);
  });
}

async function run() {
  const { mondayOfIso, offsetCalendarDate, vietnamDate } = await import('../lib/dates.mjs');
  const todayIso = vietnamDate();
  const monday = mondayOfIso(todayIso);
  const startYear = Number(monday.slice(0, 4));
  const yearSpan = `${startYear}-${startYear + 1}`;
  const dmy = iso => iso.split('-').reverse().join('/');
  const extension = path.resolve(__dirname, '../dist/chrome');
  assert(fs.existsSync(path.join(extension, 'manifest.json')), 'Build dist/chrome first (npm run build)');

  let tokenSeq = 0;
  let activeToken = '';
  let expiredTokenTo401 = '';
  let dualMajor = false;
  let failNextLogin = false;
  let unpublishedNextTerm = false;
  let incompleteSecondFinal = false;
  let loginCalls = 0;
  let logoutCalls = 0;
  let timetable401Count = 0;
  const cnCalls = [];
  const examCalls = [];

  const server = fixtureServer(async (request, response) => {
    const reqUrl = new URL(`https://${request.headers.host}${request.url}`);
    const pathname = reqUrl.pathname;
    const sendJson = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(body));
    };

    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }

    const params = await readFormBody(request);
    const authHeader = String(request.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (pathname === '/TDT/login/checklogin') {
      loginCalls++;
      const requiredFields = ['username', 'password', 'deviceid', 'model', 'systemversion', 'devicetype', 'deviceName'];
      for (const field of requiredFields) {
        if (!params.get(field)) {
          return sendJson(400, { login: false, message: `Missing field ${field}` });
        }
      }
      if (failNextLogin || params.get('password') === 'WrongPass!') {
        failNextLogin = false;
        return sendJson(200, { login: false, message: 'Sai tài khoản hoặc mật khẩu' });
      }
      activeToken = `mock-jwt-${++tokenSeq}`;
      return sendJson(200, {
        login: true,
        id_token: activeToken,
        username: params.get('username'),
        fullName: 'Nguyen Van A',
        email: `${params.get('username')}@student.tdtu.edu.vn`
      });
    }

    if (pathname === '/TDT/Login/Logout') {
      logoutCalls++;
      activeToken = '';
      response.writeHead(200, { 'content-type': 'text/plain' }).end('');
      return;
    }

    if (pathname === '/TDT/ThoiKhoaBieu/GetThoiKhoaBieuV2' && expiredTokenTo401 && bearer === expiredTokenTo401) {
      timetable401Count++;
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Unauthorized' }));
      return;
    }

    if (!bearer || bearer !== activeToken) {
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'Unauthorized' }));
      return;
    }

    if (pathname === '/TDT/Login/RefeshValidateToken') {
      return sendJson(200, { valid: true });
    }

    if (pathname === '/TDT/StudentInfo/GetInfo') {
      return sendJson(200, {
        sinhVien: {
          MSSV: '52200123',
          HoTen: 'Nguyen Van A',
          Email: '52200123@student.tdtu.edu.vn',
          Lop: '22050301',
          Khoa: 'CNTT',
          Nganh: 'Khoa học máy tính',
          LopCN2: dualMajor ? '22050901' : ''
        }
      });
    }

    if (pathname === '/TDT/ThoiKhoaBieu/GetListTerm') {
      const terms = [
        { ID: 501, Semester: 1, Year: startYear, DisplayName: `HK1/${yearSpan}`, strYear: String(startYear), TermID: 20261, intTermID: 136 }
      ];
      const lstTuanHoc = [
        {
          ThuTuTheoNamHoc: 1,
          HocKy: 136,
          NamHoc: startYear,
          NgayBatDau: `${monday}T00:00:00`,
          NgayKetThuc: `${offsetCalendarDate(monday, 6)}T00:00:00`,
          TuanStr: `Tuần 1 (${dmy(monday)} - ${dmy(offsetCalendarDate(monday, 6))})`
        }
      ];
      if (!unpublishedNextTerm) {
        terms.push({ ID: 502, Semester: 2, Year: startYear, DisplayName: `HK2/${yearSpan}`, strYear: String(startYear), TermID: 20262, intTermID: 137 });
        lstTuanHoc.push(
          {
            ThuTuTheoNamHoc: 2,
            HocKy: 137,
            NamHoc: startYear,
            NgayBatDau: `${offsetCalendarDate(monday, 14)}T00:00:00`,
            NgayKetThuc: `${offsetCalendarDate(monday, 20)}T00:00:00`,
            TuanStr: `Tuần 2 (${dmy(offsetCalendarDate(monday, 14))} - ${dmy(offsetCalendarDate(monday, 20))})`
          },
          {
            ThuTuTheoNamHoc: 3,
            HocKy: 137,
            NamHoc: startYear,
            NgayBatDau: `${offsetCalendarDate(monday, 21)}T00:00:00`,
            NgayKetThuc: `${offsetCalendarDate(monday, 27)}T00:00:00`,
            TuanStr: `Tuần 3 (${dmy(offsetCalendarDate(monday, 21))} - ${dmy(offsetCalendarDate(monday, 27))})`
          }
        );
      }
      return sendJson(200, { terms, lstTuanHoc });
    }

    if (pathname === '/TDT/ThoiKhoaBieu/GetThoiKhoaBieuV2') {
      const termID = params.get('termID');
      const year = params.get('year');
      const cn = params.get('cn') || '1';
      cnCalls.push({ termID, year, cn });
      if ((termID !== '136' && termID !== '137') || year !== String(startYear)) {
        return sendJson(200, { lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
      }
      if (termID === '137') {
        if (cn === '2') {
          return sendJson(200, { lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
        }
        return sendJson(200, {
          lstThoiKhoaBieu: [
            {
              MaMH: '503088',
              TenMonHoc: 'Next Term Capstone',
              TenMonHocEn: 'Next Term Capstone',
              Nhom: '01',
              ToTH: '',
              Phong: 'C201',
              Thu: 3,
              TietBatDau: 1,
              SoTiet: 3,
              Tuan: '--------------------12',
              ScheduldeType: 'KhongBaoVang',
              BeginDate: `${offsetCalendarDate(monday, 14)}T00:00:00`
            }
          ],
          lstThoiKhoaBieuColor: []
        });
      }
      if (cn === '2') {
        if (!dualMajor) {
          return sendJson(200, { lstThoiKhoaBieu: [], lstThoiKhoaBieuColor: [] });
        }
        return sendJson(200, {
          lstThoiKhoaBieu: [
            // Intentional duplicate of cn=1 class to verify dedupeClasses()
            {
              MaMH: '502044',
              TenMonHoc: 'Algorithms',
              TenMonHocEn: 'Algorithms',
              Nhom: '01',
              ToTH: '00',
              Phong: 'F307',
              Thu: 2,
              TietBatDau: 1,
              SoTiet: 3,
              Tuan: '----------1',
              ScheduldeType: 'KhongBaoVang',
              BeginDate: `${monday}T00:00:00`
            },
            {
              MaMH: '701099',
              TenMonHoc: 'Dual Major Economics',
              TenMonHocEn: 'Dual Major Economics',
              Nhom: '02',
              ToTH: '01',
              Phong: 'B204',
              Thu: 4,
              TietBatDau: 4,
              SoTiet: 3,
              Tuan: '----------1',
              ScheduldeType: 'P',
              BeginDate: `${monday}T00:00:00`
            }
          ],
          lstThoiKhoaBieuColor: []
        });
      }
      return sendJson(200, {
        lstThoiKhoaBieu: [
          {
            MaMH: '502044',
            TenMonHoc: 'Algorithms',
            TenMonHocEn: 'Algorithms',
            Nhom: '01',
            ToTH: '00',
            Phong: 'F307',
            Thu: 2,
            TietBatDau: 1,
            SoTiet: 3,
            Tuan: '----------1',
            ScheduldeType: 'KhongBaoVang',
            BeginDate: `${monday}T00:00:00`
          },
          {
            MaMH: '502055',
            TenMonHoc: 'Computer Networks',
            TenMonHocEn: 'Computer Networks',
            Nhom: '01',
            ToTH: '',
            Phong: 'E102',
            Thu: 5,
            TietBatDau: 7,
            SoTiet: 3,
            Tuan: '----------1',
            ScheduldeType: 'BaoVang',
            BeginDate: `${monday}T00:00:00`
          }
        ],
        lstThoiKhoaBieuColor: []
      });
    }

    if (pathname === '/TDT/LichThi/GetListTerm') {
      return sendJson(200, {
        terms: [
          { ID: 803, Semester: 3, Year: startYear, DisplayName: `HK hè/${yearSpan}`, strYear: String(startYear), TermID: 20263, intTermID: 138 },
          { ID: 802, Semester: 2, Year: startYear, DisplayName: `HK2/${yearSpan}`, strYear: String(startYear), TermID: 20262, intTermID: 137 },
          { ID: 801, Semester: 1, Year: startYear, DisplayName: `HK1/${yearSpan}`, strYear: String(startYear), TermID: 20261, intTermID: 136 }
        ]
      });
    }

    if (pathname === '/TDT/LichThi/GetLichThi') {
      const termID = params.get('termID');
      examCalls.push(termID);
      if (!['801', '802', '803'].includes(termID)) {
        return sendJson(200, { lstLichThi: [] });
      }
      const midIso = offsetCalendarDate(todayIso, 3);
      const finIso = offsetCalendarDate(todayIso, 7);
      const secIso = offsetCalendarDate(todayIso, 14);
      const items = [
        {
          MonHocID: '502044',
          TenMonHoc: 'Algorithms',
          NhomThi: '01',
          Phong: 'A707',
          NgayThi: `${midIso}T00:00:00`,
          GioThi: '08:00',
          ThoiLuong: 60,
          LoaiKyThi: 'GK',
          LoaiKyThiStr: 'Giữa kỳ'
        },
        {
          MonHocID: '502044',
          TenMonHoc: 'Algorithms',
          NhomThi: '01',
          Phong: 'A707',
          NgayThi: `${finIso}T00:00:00`,
          GioThi: '08:30',
          ThoiLuong: 90,
          LoaiKyThi: 'CK',
          LoaiKyThiStr: 'Cuối kỳ'
        },
        incompleteSecondFinal
          ? {
              MonHocID: '502044',
              TenMonHoc: 'Algorithms',
              NgayThi: '0001-01-01T00:00:00',
              GioThi: 'invalid',
              ThoiLuong: 0,
              LoaiKyThi: 'CK2',
              LoaiKyThiStr: 'Cuối kỳ lần 2'
            }
          : {
              MonHocID: '502044',
              TenMonHoc: 'Algorithms',
              NhomThi: '01',
              Phong: 'A707',
              NgayThi: `${secIso}T00:00:00`,
              GioThi: '13:30',
              ThoiLuong: 90,
              LoaiKyThi: 'CK2',
              LoaiKyThiStr: 'Cuối kỳ lần 2'
            }
      ];
      return sendJson(200, { lstLichThi: items });
    }

    response.writeHead(404).end();
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let context;

  try {
    const endpoint = `127.0.0.1:${server.address().port}`;
    context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        `--host-resolver-rules=MAP mobile-api.tdtu.edu.vn ${endpoint}, MAP * ~NOTFOUND`,
        '--no-proxy-server',
        '--ignore-certificate-errors'
      ]
    });

    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionUrl = `chrome-extension://${new URL(worker.url()).hostname}`;
    await worker.evaluate(() => chrome.storage.local.set({
      settings: { language: 'en', weeksToCollect: 1, upcomingOnly: false, autoPortalLogin: false }
    }));

    const pageErrors = [];
    const consoleErrors = [];
    const page = context.pages()[0];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const runs = Number(process.argv[2] || 3);
    assert(Number.isInteger(runs) && runs >= 1, 'iterations must be a positive integer');

    for (let i = 0; i < runs; i++) {
      dualMajor = i % 2 === 1;
      cnCalls.length = 0;
      const started = Date.now();

      if (i === 0) {
        await page.goto(extensionUrl + '/collection.html');
        await page.locator('#tdtuAuthDialog').waitFor({ state: 'visible', timeout: 15000 });

        // Exercise invalid credentials (login: false) first
        await page.locator('#authStudentId').fill('52200123');
        await page.locator('#authPassword').fill('WrongPass!');
        await page.locator('#authSubmitBtn').click();
        await page.locator('#authError').waitFor({ state: 'visible', timeout: 10000 });
        assert.match(await page.locator('#authError').innerText(), /Sai tài khoản/);

        // Now sign in cleanly and save to device auto-unlock vault
        await page.locator('#authPassword').fill('ValidPass#99');
        await page.locator('#authSaveVault').check();
        await page.locator('#authSubmitBtn').click();
        await page.locator('#tdtuAuthDialog').waitFor({ state: 'hidden', timeout: 15000 });
      } else {
        // Re-login to pick up updated single/dual-major StudentInfo profile
        await page.locator('#signOutBtn').click();
        await page.locator('#signInBtn').waitFor({ state: 'visible', timeout: 10000 });
        await page.locator('#signInBtn').click();
        await page.locator('#tdtuAuthDialog').waitFor({ state: 'visible', timeout: 10000 });
        await page.locator('#authStudentId').fill('52200123');
        await page.locator('#authPassword').fill('ValidPass#99');
        await page.locator('#authSubmitBtn').click();
        await page.locator('#tdtuAuthDialog').waitFor({ state: 'hidden', timeout: 15000 });
      }

      await page.locator('#workspace[data-phase="ready"], #workspace[data-phase="error"]').waitFor({ timeout: 20000 });
      assert.equal(await page.locator('#workspace').getAttribute('data-phase'), 'ready');
      assert.match(await page.locator('#statusText').innerText(), /schedule ready|schedule changes/i);
      assert(await page.locator('#downloadAllBtn').isEnabled());

      const cache = await page.evaluate(async () => (await chrome.storage.local.get('cachedSchedule')).cachedSchedule);
      assert(cache.updatedAt >= started);
      assert(cache.classes.some(c => c.code === '502044' && c.group === 'Nhóm 1' && c.absent === false));
      assert(cache.classes.some(c => c.code === '502055' && c.absent === true && c.note === 'GV báo vắng'));
      assert(cnCalls.some(c => c.cn === '1') && cnCalls.some(c => c.cn === '2'), 'both cn=1 and cn=2 must be fetched');

      if (dualMajor) {
        assert.equal(await page.locator('#dualMajorBadge').isVisible(), true);
        assert.equal(cache.classes.filter(c => c.code === '502044').length, 1, 'dual-major duplicate class must be deduped');
        assert(cache.classes.some(c => c.code === '701099' && c.group === 'Nhóm 2 - Tổ 1' && c.note === 'GV dạy bù'), 'dual-major cn=2 makeup class must be merged');
      } else {
        assert.equal(await page.locator('#dualMajorBadge').isVisible(), false);
        assert.equal(cache.classes.some(c => c.code === '701099'), false, 'single-major student must not have dual-major class');
      }

      // Exercise concurrent 401 on GetThoiKhoaBieuV2 (cn=1 & cn=2) -> single-flight vault auto-relogin
      const loginsBefore401 = loginCalls;
      const expected401s = 2;
      timetable401Count = 0;
      cnCalls.length = 0;
      expiredTokenTo401 = activeToken;
      await page.locator('#recollectBtn').click();
      const deadline = Date.now() + 20000;
      while ((cnCalls.length < expected401s || loginCalls <= loginsBefore401) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      await page.locator('#workspace[data-phase="ready"]').waitFor({ timeout: 20000 });
      assert.equal(timetable401Count, expected401s, `expected ${expected401s} GetThoiKhoaBieuV2 401 hit(s), got ${timetable401Count}`);
      assert.equal(loginCalls - loginsBefore401, 1, 'concurrent 401 recovery must coalesce into exactly 1 login/checklogin call');
      expiredTokenTo401 = '';

      console.log(`PASS ${i + 1}/${runs} (${dualMajor ? 'dual-major + 401 single-flight vault re-login' : 'single-major + 401 single-flight vault re-login'})`);
    }

    // Verify diagnostic log recorded classes-read and api-parse-summary
    await page.waitForFunction(async () => {
      const { diagnosticLog } = await chrome.storage.local.get('diagnosticLog');
      return diagnosticLog?.some(entry => entry.event === 'collection.classes-read' && entry.count === 1) &&
        diagnosticLog?.some(entry =>
          entry.event === 'collection.api-parse-summary' &&
          entry.rawCount >= 1 &&
          entry.parsedCount >= 1 &&
          entry.weekCount === 1
        );
    });

    // Real storage quota failure leaves collection usable and next save recovers
    await page.evaluate(async () => {
      const storage = chrome.storage.local;
      const key = 'stressPadding';
      await storage.remove('cachedSchedule');
      const free = storage.QUOTA_BYTES - await storage.getBytesInUse(null);
      await storage.set({ [key]: 'x'.repeat(free - key.length - 2) });
    });
    const quotaReply = await page.evaluate(() => chrome.runtime.sendMessage({
      type: 'schedule:cache-save', options: { classes: [] }
    }));
    assert.equal(quotaReply?.error, 'Schedule cache update failed');
    await page.locator('#recollectBtn').click();
    await page.locator('#statusText').filter({ hasText: 'The cache save could not be confirmed.' }).waitFor({ timeout: 10000 });
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    assert(await page.locator('#downloadAllBtn').isEnabled());
    assert(await page.locator('#syncAllBtn').isEnabled());
    await page.evaluate(() => chrome.storage.local.remove('stressPadding'));
    await page.locator('#recollectBtn').click();
    await page.locator('#workspace[data-phase="ready"]').waitFor({ timeout: 15000 });
    console.log('PASS real storage quota failure leaves collection usable, and next save recovers');

    // Cross-semester week collection (3 weeks spanning HK1 -> HK2) + partial weeks when HK2 unpublished
    dualMajor = false;
    unpublishedNextTerm = false;
    await page.locator('#scopeWeeksInput').fill('3');
    await page.locator('#applyScopeBtn').click();
    await page.locator('#workspace[data-phase="ready"]').waitFor({ timeout: 15000 });
    assert.equal(await page.locator('#statusText').innerText(), 'Schedule ready to sync.');
    const collectedFroms = await page.evaluate(async () =>
      (await chrome.storage.session.get('lastCollection')).lastCollection.weeks.map(w => w.range.from)
    );
    assert.deepEqual(collectedFroms, [0, 14, 21].map(days => offsetCalendarDate(monday, days)));

    unpublishedNextTerm = true;
    await page.locator('#recollectBtn').click();
    await page.locator('#workspace[data-phase="ready"]').waitFor({ timeout: 15000 });
    assert.match(await page.locator('#statusText').innerText(), /Collected 1 of 3 requested weeks/);
    unpublishedNextTerm = false;
    console.log('PASS cross-semester week collection & partial week continuation');

    // Exam collection (midterm, final, second-final) + incomplete scope preservation
    examCalls.length = 0;
    const examPage = await context.newPage();
    examPage.on('pageerror', err => pageErrors.push(err.message));
    await examPage.goto(extensionUrl + '/collection.html?mode=exams');
    const examWorkspace = examPage.locator('#workspace[data-phase="ready"], #workspace[data-phase="error"]');
    await examWorkspace.waitFor({ timeout: 15000 });
    assert.equal(await examPage.locator('#statusText').innerText(), 'Exam schedule ready to sync.');
    const readCachedExams = () => examPage.evaluate(async () =>
      (await chrome.storage.local.get('cachedSchedule')).cachedSchedule.exams
    );
    const completeExams = await readCachedExams();
    assert.deepEqual(completeExams.map(e => e.examKind).sort(), ['final', 'midterm', 'second-final']);
    assert.equal(examCalls.includes('801'), true, 'exam collection must align to HK1 preferredTerm and route Term.ID 801');
    assert.equal(examCalls.every(id => ['801', '802', '803'].includes(id)), true, 'exam collection must only route Term.ID values');

    incompleteSecondFinal = true;
    await examPage.locator('#recollectBtn').click();
    await examWorkspace.waitFor({ timeout: 15000 });
    assert.match(await examPage.locator('#statusText').innerText(), /Some exam data could not be read/);
    const afterIncompleteExams = await readCachedExams();
    assert.equal(afterIncompleteExams.some(e => e.examKind === 'second-final'), true, 'existing cached second-final must be preserved when partial read fails');
    incompleteSecondFinal = false;
    await examPage.close();
    console.log('PASS exam collection (midterm/final/second-final) & incomplete scope preservation');

    // Clean logout clears session, lastCollection, and calls POST /TDT/Login/Logout
    const logoutsBefore = logoutCalls;
    await page.locator('#signOutBtn').click();
    await page.locator('#signInBtn').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(logoutCalls, logoutsBefore + 1, 'POST /TDT/Login/Logout must be called');
    const afterLogout = await page.evaluate(async () => chrome.storage.session.get(['tdtuApiSession', 'lastCollection']));
    assert.equal(afterLogout.tdtuApiSession, undefined);
    assert.equal(afterLogout.lastCollection, undefined);
    console.log('PASS clean logout clears token & lastCollection');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
