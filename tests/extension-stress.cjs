// Build with node build.js chrome. Uses bundled Chromium and OpenSSL (or OPENSSL_PATH).
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const portal = 'https://stdportal.tdtu.edu.vn';
const timetable = 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx';
const examSchedule = 'https://lichhoc-lichthi.tdtu.edu.vn/xemlichthi.aspx';

function fixtureServer(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-stress-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    execFileSync(process.env.OPENSSL_PATH || 'openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=tdtu-fixture', '-keyout', key, '-out', cert
    ], { stdio: 'ignore' });
    return https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handler);
  } finally {
    if (fs.existsSync(key)) fs.unlinkSync(key);
    if (fs.existsSync(cert)) fs.unlinkSync(cert);
    fs.rmdirSync(dir);
  }
}

async function run() {
  const { mondayOfIso, offsetCalendarDate, vietnamDate } = await import('../lib/dates.mjs');
  const monday = mondayOfIso(vietnamDate());
  const day = offset => offsetCalendarDate(monday, offset).split('-').reverse().join('/');
  const headings = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const weekHtml = (offset = 0) => `
    <input type="radio" id="ThoiKhoaBieu1_radXemTKBTheoTuan" checked>
    <input id="ThoiKhoaBieu1_btnTuanHienTai" value="${day(offset)} - ${day(offset + 6)}">
    <table>
      <tr><th>Period</th>${headings.map((name, i) => `<th>${name} (${day(offset + i).slice(0, 5)})</th>`).join('')}</tr>
      <tr><td>1</td><td>Algorithms (502044 - Nhóm|Groups: 1)<br>Room: F307</td>${'<td></td>'.repeat(6)}</tr>
        ${[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(7) + '</tr>').join('')}
    </table>`;
  const weeklyHtml = weekHtml();
  const extension = path.resolve(__dirname, '../dist/chrome');
  let badMenu = '';
  let lateTable = false;
  let directRequests = 0;
  let menuRequests = 0;
  let portalRequests = 0;
  let articleRequests = 0;
  let loginRequests = 0;
  let incompleteSecondFinal = false;
  let semesterBoundary = '';
  const examRequests = [];
  const examDate = offsetCalendarDate(vietnamDate(), 7).split('-').reverse().join('/');
  const nextExamDate = offsetCalendarDate(vietnamDate(), 2).split('-').reverse().join('/');
  const pastExamDate = offsetCalendarDate(vietnamDate(), -1).split('-').reverse().join('/');
  let hk1Finished = false;
  const landing = `${portal}/?Token=fixture&RequestId=landing`;
  const article = `${portal}/main/post/tansinhvien?Token=fixture&RequestId=article`;
  const manualUrl = portal + '/manual';
  const server = fixtureServer((request, response) => {
    const url = `https://${request.headers.host}${request.url}`;
    const html = body => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    const requestUrl = new URL(url);
    if (semesterBoundary && requestUrl.origin + requestUrl.pathname === timetable) {
      const nextTerm = requestUrl.searchParams.get('term') === 'next';
      const offset = nextTerm ? Number(requestUrl.searchParams.get('week') ?? 14) :
        semesterBoundary === 'gap' ? -7 : 0;
      const weeks = nextTerm ? [14, 21] : [offset];
      return html(`
        <select id="ThoiKhoaBieu1_cboHocKy" onchange="location.search = '?term=' + this.value">
          <option value="current" ${nextTerm ? '' : 'selected'}>HK1/2026-2027</option>
          ${semesterBoundary !== 'unpublished' ? `<option value="next" ${nextTerm ? 'selected' : ''}>HK2/2026-2027</option>` : ''}
        </select>
        <select id="ThoiKhoaBieu1_cboTuan" onchange="location.search = '?term=${nextTerm ? 'next' : 'current'}&week=' + this.value">
          <option value="placeholder">Select week</option>
          ${weeks.map(start => `<option value="${start}" ${start === offset ? 'selected' : ''}>Week (${day(start)})</option>`).join('')}
        </select>
        <button type="button">Next week</button>
        ${semesterBoundary === 'gap' && !nextTerm ? '' : weekHtml(offset)}`);
    }
    if (requestUrl.origin + requestUrl.pathname === examSchedule) {
      const term = requestUrl.searchParams.get('term') ?? '137';
      const idx = Number(requestUrl.searchParams.get('tab') ?? 1);
      examRequests.push([term, idx]);
      const menu = ['Midterm', 'Final', 'Second final'].map((label, i) =>
        `<a class="${i === idx ? 'selectedtab' : ''}" href="javascript:__doPostBack('LichThi1$Menu1','${i}')">${label}</a>`
      ).join('');
      const tableId = ['LichThi1_GiuaKyTable', 'LichThi1_CuoiKyTable', 'LichThi1_SecondFinalTable'][idx];
      const date = term === '136' ? (hk1Finished || idx === 0 ? pastExamDate : examDate) : nextExamDate;
      const row = idx === 2 && incompleteSecondFinal ? 'Unreadable exam information' :
        `<b>Algorithms</b> (502044) Date: ${date} Time: 08:0${idx} Room: A707 Thời lượng | Duration: 60`;
      const delayMenu = !requestUrl.searchParams.has('tab');
      return html(`
        <select id="LichThi1_cboHocKy" onchange="location.search = '?term=' + this.value">
          <option value="138" ${term === '138' ? 'selected' : ''}>HK hè/2026-2027</option>
          <option value="137" ${term === '137' ? 'selected' : ''}>HK2/2026-2027</option>
          <option value="136" ${term === '136' ? 'selected' : ''}>HK1/2026-2027</option>
          <option value="120">HK2/2023-2024</option>
        </select>
        <div id="LichThi1_Menu1">${delayMenu ? '' : menu}</div>
        <table id="${tableId}"><tr id="LichThi1_row2"><td class="cell"><p>${row}</p></td></tr></table>
        <script>
          function __doPostBack(_target, index) {
            if (${incompleteSecondFinal} && index === '2') return;
            location.search = '?term=${term}&tab=' + index;
          }
          if (${delayMenu}) setTimeout(() => {
            document.getElementById('LichThi1_Menu1').innerHTML = ${JSON.stringify(menu)};
          }, 1200);
        </script>`);
    }
    if (url === portal + '/') {
      portalRequests++;
      if (badMenu === 'news link') return response.writeHead(302, { location: landing }).end();
      if (badMenu === 'login link') return html('<a href="/Login/Index?ReturnUrl=fixture" target="_blank">Sign in</a>');
      if (badMenu === 'same tab') return html('<a href="/main/redirect/timetable">Timetable</a>');
      const target = badMenu === 'new tab' ? ' target="_blank" rel="opener"' : '';
      return html(`<a href="${timetable}?from=menu"${target}>Timetable</a>`);
    }
    if (url === portal + '/main/redirect/timetable') {
      return response.writeHead(302, { location: timetable + '?from=menu' }).end();
    }
    if (url === portal + '/Login/Index?ReturnUrl=fixture') {
      loginRequests++;
      return response.writeHead(302, { location: landing }).end();
    }
    if (url === landing) {
      return html(`<a href="${article}" target="_blank">Timetable for new students</a>
        <a href="${timetable}?from=menu">Timetable</a>`);
    }
    if (url === article) {
      articleRequests++;
      return html('<p>New student announcement</p>');
    }
    if (url === manualUrl) return html('<p>Manually opened portal tab</p>');
    if (url === timetable + '?from=menu') {
      menuRequests++;
      return html(['news link', 'login link'].includes(badMenu) ? weeklyHtml : '<p>Timetable unavailable</p>');
    }
    if (url !== timetable) return response.writeHead(404).end();
    directRequests++;
    if (badMenu && (directRequests === 1 || badMenu === 'news link')) {
      return response.writeHead(302, { location: portal + '/' }).end();
    }
    if (lateTable && directRequests === 1) {
      const markup = JSON.stringify(weeklyHtml);
      return html(`<body><script>setTimeout(() => { document.body.innerHTML = ${markup}; }, 1200)</script></body>`);
    }
    return html(weeklyHtml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let context;

  try {
    const endpoint = `127.0.0.1:${server.address().port}`;
    context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        `--host-resolver-rules=MAP *.tdtu.edu.vn ${endpoint}, MAP * ~NOTFOUND`,
        '--no-proxy-server', '--ignore-certificate-errors'
      ]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extensionUrl = `chrome-extension://${new URL(worker.url()).hostname}`;
    await worker.evaluate(() => chrome.storage.local.set({
      settings: { language: 'en', weeksToCollect: 1, upcomingOnly: false }
    }));

    async function check(page, started) {
      await page.locator('#workspace[data-phase="ready"], #workspace[data-phase="error"]').waitFor({ timeout: 38000 });
      assert.equal(await page.locator('#workspace').getAttribute('data-phase'), 'ready');
      assert.match(await page.locator('#statusText').innerText(), /schedule ready|schedule changes/i);
      assert(await page.locator('#downloadAllBtn').isEnabled());
      const cache = await page.evaluate(async () => (await chrome.storage.local.get('cachedSchedule')).cachedSchedule);
      assert(cache.updatedAt >= started);
      assert.equal(cache.classes[0]?.code, '502044');
    }

    const page = context.pages()[0];
    page.on('pageerror', error => console.error(error));
    const runs = Number(process.argv[2] || 24);
    for (let i = 0; i < runs; i++) {
      badMenu = ['', 'news link', 'login link', 'new tab', 'same tab', ''][i % 6];
      lateTable = i % 6 === 0;
      directRequests = menuRequests = portalRequests = articleRequests = loginRequests = 0;
      const started = Date.now();
      if (i === 0) await page.goto(extensionUrl + '/collection.html');
      else await page.locator('#recollectBtn').click();
      let otherPage;
      let otherTabId;
      if (badMenu === 'new tab') {
        const menuUrl = timetable + '?from=menu';
        await page.waitForFunction(async url =>
          (await chrome.tabs.query({ url: 'https://*.tdtu.edu.vn/*' })).some(tab => tab.url === url), menuUrl);
        assert.equal(await worker.evaluate(async url =>
          (await chrome.tabs.query({ active: true })).some(tab => tab.url === url), menuUrl), false);
        otherPage = await context.newPage();
        await otherPage.goto(manualUrl);
        otherTabId = await worker.evaluate(async url => {
          const [tab] = await chrome.tabs.query({ url });
          await chrome.tabs.update(tab.id, { active: true });
          return tab.id;
        }, manualUrl);
      }
      await check(page, started).catch(async error => {
        console.error(await page.locator('#statusText').textContent(), { directRequests, menuRequests, portalRequests, tabs: context.pages().map(tab => tab.url()) });
        throw error;
      });
      if (otherPage) {
        assert(await worker.evaluate(async id => (await chrome.tabs.get(id)).active, otherTabId));
        await otherPage.close();
      }
      if (badMenu === 'news link' || badMenu === 'login link') {
        assert.equal(articleRequests, 0);
        assert.equal(directRequests, 1);
        assert.equal(menuRequests, 1);
        assert.equal(loginRequests, badMenu === 'login link' ? 1 : 0);
      } else if (badMenu) {
        assert.equal(directRequests, 2);
        assert.equal(menuRequests, 1);
      }
      if (lateTable) {
        assert.equal(directRequests, 1);
        assert.equal(portalRequests, 0);
      }
      assert.equal((await page.evaluate(() => chrome.tabs.query({ url: 'https://*.tdtu.edu.vn/*' }))).length, 0);
      const route = badMenu ? `portal menu recovery, ${badMenu}` : lateTable ? 'late timetable' : 'direct timetable';
      console.log(`PASS ${i + 1}/${runs} (${route})`);
    }

    await page.waitForFunction(async () => {
      const { diagnosticLog } = await chrome.storage.local.get('diagnosticLog');
      return diagnosticLog?.some(entry => entry.event === 'collection.classes-read' && entry.count === 1);
    });

    badMenu = '';
    lateTable = false;
    await page.evaluate(async () => {
      const storage = chrome.storage.local;
      const key = 'stressPadding';
      await storage.remove('cachedSchedule');
      const free = storage.QUOTA_BYTES - await storage.getBytesInUse(null);
      await storage.set({ [key]: 'x'.repeat(free - key.length - 2) });
    });
    const reply = await page.evaluate(() => chrome.runtime.sendMessage({
      type: 'schedule:cache-save', options: { classes: [] }
    }));
    assert.equal(reply?.error, 'Schedule cache update failed');
    await page.locator('#recollectBtn').click();
    await page.locator('#statusText').filter({ hasText: 'The cache save could not be confirmed.' }).waitFor({ timeout: 8000 });
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    await page.waitForFunction(async () => {
      const { diagnosticLog } = await chrome.storage.session.get('diagnosticLog');
      return diagnosticLog?.some(entry => entry.event === 'collection.cache-unavailable');
    });
    assert(await page.locator('#downloadAllBtn').isEnabled());
    assert(await page.locator('#syncAllBtn').isEnabled());
    await page.evaluate(() => chrome.storage.local.remove('stressPadding'));
    const started = Date.now();
    await page.locator('#recollectBtn').click();
    await check(page, started);
    console.log('PASS real storage failure leaves collection usable, and the next save recovers');

    await worker.evaluate(async () => {
      const { lastCollection } = await chrome.storage.session.get('lastCollection');
      const { requestedExamTermId, ...scope } = lastCollection.scope;
      scope.selectedTermId.exams = '137';
      await chrome.storage.session.set({ lastCollection: {
        ...lastCollection, scope, ts: Date.now(),
        examTabs: [{ termId: '137', termName: 'HK2/2026-2027', kind: 'final', exams: [], complete: true }]
      } });
    });
    const examPage = await context.newPage();
    await examPage.goto(extensionUrl + '/collection.html?mode=exams');
    await worker.evaluate(() => new Promise(resolve => {
      navigator.locks.request('tdtu-portal-login', () => new Promise(release => {
        globalThis.releaseFixtureLogin = release;
        resolve();
      }));
    }));
    try {
      assert.equal(await examPage.evaluate(async () => {
        const { reservePortalLogin } = await import(chrome.runtime.getURL('lib/portal-vault.mjs'));
        const release = await reservePortalLogin();
        release?.();
        return release === null;
      }), true);
    } finally {
      await worker.evaluate(() => globalThis.releaseFixtureLogin());
    }
    const examWorkspace = examPage.locator('#workspace[data-phase="ready"], #workspace[data-phase="error"]');
    await examWorkspace.waitFor({ timeout: 20000 });
    assert.equal(await examPage.locator('#statusText').innerText(), 'Exam schedule ready to sync.');
    assert.deepEqual(examRequests, [['137', 1], ['136', 1], ['136', 0], ['136', 1], ['136', 2]]);
    assert.deepEqual(await examPage.locator('#termSelect option').evaluateAll(opts => opts.map(opt => opt.value)), ['138', '137', '136']);
    assert.equal(await examPage.locator('#termSelect').inputValue(), '136');
    const readCachedExams = () => examPage.evaluate(async () =>
      (await chrome.storage.local.get('cachedSchedule')).cachedSchedule.exams);
    const completeExams = await readCachedExams();
    assert.deepEqual(completeExams.map(exam => exam.examKind).sort(), ['final', 'midterm', 'second-final']);
    assert(completeExams.every(exam => exam.termId === '136'));

    incompleteSecondFinal = true;
    await examPage.locator('#recollectBtn').click();
    await examWorkspace.waitFor({ timeout: 20000 });
    assert.match(await examPage.locator('#statusText').innerText(), /Some exam data could not be read/);
    assert.deepEqual(await readCachedExams(), completeExams);
    incompleteSecondFinal = false;
    hk1Finished = true;
    await examPage.locator('#recollectBtn').click();
    await examWorkspace.waitFor({ timeout: 20000 });
    assert.equal(await examPage.locator('#termSelect').inputValue(), '137');
    assert.deepEqual((await readCachedExams()).filter(exam => exam.termId === '136'), completeExams);
    for (const term of ['136', '137']) {
      await examPage.locator('#termSelect').selectOption(term);
      await examPage.locator('#applyScopeBtn').click();
      await examWorkspace.waitFor({ timeout: 20000 });
      assert.equal(await examPage.locator('#termSelect').inputValue(), term);
      const collected = await examPage.evaluate(async () =>
        (await chrome.storage.session.get('lastCollection')).lastCollection.examTabs);
      assert(collected.length && collected.every(examTab => examTab.termId === term));
    }
    await examPage.close();
    console.log('PASS exam collection waits for late controls, switches tabs, and preserves unreadable exam scopes');

    semesterBoundary = 'published';
    await page.locator('#recollectBtn').click();
    await page.locator('#workspace[data-phase="ready"]').waitFor();
    const readCollectedWeeks = () => page.evaluate(async () =>
      (await chrome.storage.session.get('lastCollection')).lastCollection.weeks.map(week => week.range.from));
    assert.deepEqual(await readCollectedWeeks(), [monday]);
    await page.locator('#termSelect').selectOption({ label: 'HK2/2026-2027' });
    await page.locator('#applyScopeBtn').click();
    await page.locator('#workspace[data-phase="ready"]').waitFor({ timeout: 10000 });
    assert.deepEqual(await readCollectedWeeks(), [offsetCalendarDate(monday, 14)]);
    assert.match(await page.locator('#review-agenda').innerText(), /Algorithms/);
    await page.locator('#termSelect').selectOption('current');
    await page.locator('#scopeWeeksInput').fill('3');
    await page.locator('#recollectBtn').click();
    const workspaceResult = page.locator('#workspace[data-phase="ready"], #workspace[data-phase="error"]');
    await workspaceResult.waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#statusText').innerText(), 'Schedule ready to sync.');
    assert.deepEqual(await readCollectedWeeks(), [0, 14, 21].map(days => offsetCalendarDate(monday, days)));
    assert.equal(await page.locator('#termSelect').inputValue(), 'current');

    semesterBoundary = 'unpublished';
    await page.locator('#recollectBtn').click();
    await workspaceResult.waitFor({ timeout: 10000 });
    assert.match(await page.locator('#statusText').innerText(), /Collected 1 of 3 requested weeks/);
    assert.deepEqual(await readCollectedWeeks(), [monday]);
    const cached = await page.evaluate(async () => (await chrome.storage.local.get('cachedSchedule')).cachedSchedule);
    assert(cached.classes.some(cls => cls.exactDate === offsetCalendarDate(monday, 14)));
    semesterBoundary = 'gap';
    await page.locator('#scopeWeeksInput').fill('2');
    await page.locator('#recollectBtn').click();
    await workspaceResult.waitFor({ timeout: 10000 });
    assert.deepEqual(await readCollectedWeeks(), [14, 21].map(days => offsetCalendarDate(monday, days)));
    assert.equal(await page.locator('#termSelect').inputValue(), 'next');
    semesterBoundary = '';
    console.log('PASS class collection fills the requested count across semesters and keeps partial results');

    const manualTab = await context.newPage();
    await manualTab.goto(manualUrl);
    badMenu = 'new tab';
    directRequests = 0;
    await page.locator('#recollectBtn').click();
    await page.waitForFunction(async url => {
      const tabs = await chrome.tabs.query({ url: 'https://*.tdtu.edu.vn/*' });
      return tabs.some(tab => tab.url === url);
    }, timetable + '?from=menu');
    await page.close();
    await worker.evaluate(async manualUrl => {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const tabs = await chrome.tabs.query({ url: 'https://*.tdtu.edu.vn/*' });
        if (tabs.length === 1 && tabs[0].url === manualUrl) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Collection tabs stayed open after the workspace closed');
    }, manualUrl);
    console.log('PASS workspace close cleans up owned tabs');
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
