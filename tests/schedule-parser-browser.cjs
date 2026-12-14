// Optional private fixtures: node tests/schedule-parser-browser.cjs general.html weekly.html
// Set TDTU_MIDTERM_FIXTURE and TDTU_FINAL_FIXTURE to check saved exam pages.
// Uploaded timetable files are read locally and must not be committed.
const { launchBrowser } = require('./helpers/browser-harness.cjs');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const general = process.argv[2]
  ? fs.readFileSync(process.argv[2], 'utf8')
  : '<input id="ThoiKhoaBieu1_radXemTKBTongHop" type="radio" checked><input id="ThoiKhoaBieu1_radXemTKBTheoTuan" type="radio">';

(async () => {
  const {
    sanitizeWeeklyCalendar,
    scrapeWeeklyCalendar,
    scrapeExamSchedule,
    scrapePortalOptions,
    useTimetableControl,
    useExamTabControl,
    useExamTermControl
  } = await import('../lib/scrapers.mjs');

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const fixtures = [general, ...(process.argv[3] ? [fs.readFileSync(process.argv[3], 'utf8')] : [])];
    const examFixtures = new Map([
      ['midterm', process.env.TDTU_MIDTERM_FIXTURE],
      ['final', process.env.TDTU_FINAL_FIXTURE]
    ].filter(([, file]) => file).map(([kind, file]) => [kind, fs.readFileSync(file)]));

    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const index = route.request().url() === 'http://fixture.test/0' ? 0 : route.request().url() === 'http://fixture.test/1' ? 1 : -1;
      const body = url.origin === 'http://fixture.test' ? fixtures[index] || examFixtures.get(url.pathname.slice(1)) : null;
      if (!body) return route.abort();
      return route.fulfill({
        body,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }
      });
    });

    await page.goto('http://fixture.test/0');
    assert.deepEqual(
      await page.evaluate(code => (0, eval)('(' + code + ')()'), scrapeWeeklyCalendar.toString()),
      { view: 'general' }
    );
    console.log('PASS: general view produces a weekly-view instruction signal, not timetable data');

    if (fixtures[1]) {
      await page.goto('http://fixture.test/1');
      const classes = await page.evaluate(code => (0, eval)('(' + code + ')()'), scrapeWeeklyCalendar.toString());
      assert(Array.isArray(classes) && classes.length > 0);
      assert(classes.every(c => /^\d{4}-\d{2}-\d{2}$/.test(c.exactDate)));
      console.log(`PASS: private weekly fixture returned ${classes.length} ISO-dated sessions`);
    }

    for (const kind of examFixtures.keys()) {
      await page.goto('http://fixture.test/' + kind);
      const exam = await page.evaluate(code => (0, eval)('(' + code + ')()'), scrapeExamSchedule.toString());
      assert.equal(exam.kind, kind);
      assert.match(exam.termId, /^\d+$/);
      assert(exam.exams.length > 0);
      assert(exam.exams.every(entry => entry.name && entry.code && entry.start && entry.duration > 0));
      console.log(`PASS: private ${kind} fixture returned ${exam.exams.length} exams`);
    }

    // Synthetic New Year weekly fixture with week <select> dropdown for direct jump test
    const dates = [
      'Monday (28/12)', 'Tuesday (29/12)', 'Wednesday (30/12)',
      'Thursday (31/12)', 'Friday (1/1)', 'Saturday (2/1)', 'Sunday (3/1)'
    ];
    await page.setContent(`
      <input type="radio" id="ThoiKhoaBieu1_radXemTKBTheoTuan">
      <input id="ThoiKhoaBieu1_btnTuanHienTai" value="28/12/2026 - 3/1/2027">
      <select id="ThoiKhoaBieu1_cboHocKy"><option value="1">HK1</option><option value="2">HK2</option></select>
      <select id="ThoiKhoaBieu1_cboTuan">
        <option value="20">Tuần 20 (28/12/2026 - 03/01/2027)</option>
        <option value="21">Tuần 21 (4/1/2027 - 10/1/2027)</option>
      </select>
      <button title="Next week">›</button>
      <table>
        <tr><th>Period</th>${dates.map(date => '<th>' + date + '</th>').join('')}</tr>
        ${[1, 2, 3, 4, 5, 6].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(7) + '</tr>').join('')}
        <tr><td>7</td>
          <td rowspan="3"><span>Pháp luật đại cương | <b>General Law</b> (LAW1002345 - Nhóm|Groups: 3 - Tổ|Sub-group: 2)</span><br>Room: C305<br><b>GV báo vắng</b></td>
          <td rowspan="3">Tổ chức máy tính | <b>Computer Organisation</b> (COS101 - TH - Nhóm|Groups: 1)<br>Room: B201</td>
          <td rowspan="3">Thực hành Cơ sở dữ liệu | <b>Database Management Systems</b> (DB101 - Nhóm|Groups: 2)<br>Room: B202</td>
          ${'<td></td>'.repeat(4)}
        </tr>
        ${[8, 9].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(4) + '</tr>').join('')}
        ${[10, 11, 12, 13, 14, 15, 16].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(7) + '</tr>').join('')}
      </table>`);

    const review = await page.evaluate(({ ctrlSrc, scrapeSrc, optsSrc }) => {
      const ctrl = (0, eval)('(' + ctrlSrc + ')');
      const scrape = (0, eval)('(' + scrapeSrc + ')');
      const weekly = ctrl('weekly');
      const next = ctrl('next');
      const jumped = ctrl('jump', '2027-01-04');
      const selectedVal = document.getElementById('ThoiKhoaBieu1_cboTuan').value;
      const opts = (0, eval)('(' + optsSrc + ')');
      const week = scrape(true);
      const table = document.querySelector('table');
      const tuesday = table.rows[0].cells[2];
      const heading = tuesday.textContent;
      tuesday.textContent = heading.replace('Tuesday', 'Wednesday');
      if (scrape(true) !== null) throw Error('Wrong weekday accepted');
      tuesday.textContent = heading;
      table.deleteRow(-1);
      if (scrape(true) !== null) throw Error('Missing final period accepted');
      table.insertRow().innerHTML = '<td>16</td>' + '<td></td>'.repeat(7);
      ctrl('selectTerm', '2');
      if (scrape(true) !== null || opts().pendingTerm !== '2') throw Error('Stale grid accepted after term switch');
      table.rows[7].cells[1].textContent = 'New semester class (LAW1002345 - Nhóm|Groups: 3)';
      if (scrape(true)?.classes[0]?.name !== 'New semester class' || opts().pendingTerm) {
        throw Error('Updated grid did not complete term switch');
      }
      if (opts().weeks[1].fromIso !== '2027-01-04') throw Error('Unpadded week option was ignored');
      return { weekly, next, jumped, selectedVal, week };
    }, { ctrlSrc: useTimetableControl.toString(), scrapeSrc: scrapeWeeklyCalendar.toString(), optsSrc: scrapePortalOptions.toString() });

    assert.equal(review.weekly, true);
    assert.equal(review.next, true);
    assert.equal(review.jumped, true);
    assert.equal(review.selectedVal, '21');
    assert.equal(review.week.from, '2026-12-28');
    assert.equal(review.week.last, '2027-01-03');
    assert.deepEqual(sanitizeWeeklyCalendar(review.week), {
      range: { from: '2026-12-28', to: '2027-01-04' },
      classes: [{
        name: 'Pháp luật đại cương', engName: 'General Law', code: 'LAW1002345', group: 'Nhóm 3 - Tổ 2',
        room: 'C305', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-12-28',
        absent: true, note: 'GV báo vắng'
      }, {
        name: 'Tổ chức máy tính', engName: 'Computer Organisation', code: 'COS101', group: 'Nhóm 1',
        room: 'B201', dayOfWeek: 2, periodStart: 7, periodEnd: 9, exactDate: '2026-12-29',
        lab: true, absent: false, note: ''
      }, {
        name: 'Thực hành Cơ sở dữ liệu', engName: 'Database Management Systems', code: 'DB101', group: 'Nhóm 2',
        room: 'B202', dayOfWeek: 3, periodStart: 7, periodEnd: 9, exactDate: '2026-12-30',
        lab: true, absent: false, note: ''
      }]
    });
    console.log('PASS: weekly navigation, ISO dates across New Year, and both lab markers');

    await page.evaluate(() => document.querySelector('table tr:last-child').deleteCell(-1));
    assert.equal(await page.evaluate(scrapeWeeklyCalendar, true), null);
    console.log('PASS: verified weekly scrape rejects partial rows');

    // Synthetic exam tab control check matching real TDTU LichThi DOM
    await page.setContent(`
      <select id="LichThi1_cboHocKy"><option value="136" selected>HK1/2026-2027</option></select>
      <div id="LichThi1_Menu1">
        <a class="selectedtab" href="javascript:__doPostBack('LichThi1$Menu1','0')">Giữa kỳ</a>
        <a id="finalTab" href="javascript:__doPostBack('LichThi1$Menu1','1')">Cuối kỳ</a>
        <a id="secondFinalTab" href="javascript:__doPostBack('LichThi1$Menu1','2')">Cuối kỳ lần 2</a>
      </div>
      <table id="LichThi1_GiuaKyTable">
        <tr><td class="cell"><p><b>Giải thuật | Algorithms</b> (D02031) Nhóm | Group: 5 Ngày | Date: 15/12/2026 Giờ | Time: 08:00 Phòng | Room: A707 Thời lượng | Duration: 60</p></td></tr>
      </table>`);
    const examCheck = await page.evaluate(({ tabSrc, scrapeExamSrc }) => {
      const tabCtrl = (0, eval)('(' + tabSrc + ')');
      const scrapeExam = (0, eval)('(' + scrapeExamSrc + ')');
      let clickedFinal = false;
      document.getElementById('finalTab').addEventListener('click', () => { clickedFinal = true; });
      const data = scrapeExam();
      document.getElementById('LichThi1_GiuaKyTable').insertAdjacentHTML('beforeend', '<tr><td class="cell"><p>Incomplete exam row</p></td></tr>');
      const partial = scrapeExam();
      const alreadyActive = tabCtrl('0');
      const switched = tabCtrl('1');
      document.querySelector('.selectedtab').classList.remove('selectedtab');
      document.getElementById('secondFinalTab').classList.add('selectedtab');
      document.getElementById('LichThi1_GiuaKyTable').id = 'LichThi1_CuoiKyTable';
      document.querySelector('tr').id = 'LichThi1_row2';
      const pending = scrapeExam();
      const secondFinalTable = document.getElementById('LichThi1_CuoiKyTable');
      secondFinalTable.id = 'LichThi1_CuoiKyLan2Table';
      secondFinalTable.deleteRow(-1);
      return { data, partial, alreadyActive, switched, clickedFinal, pending, secondFinal: scrapeExam() };
    }, { tabSrc: useExamTabControl.toString(), scrapeExamSrc: scrapeExamSchedule.toString() });

    assert.equal(examCheck.data.termId, '136');
    assert.equal(examCheck.data.kind, 'midterm');
    assert.equal(examCheck.data.exams.length, 1);
    assert.equal(examCheck.data.complete, true);
    assert.equal(examCheck.partial.complete, false);
    assert.equal(examCheck.partial.exams.length, 1);
    assert.equal(examCheck.alreadyActive, 'active');
    assert.equal(examCheck.switched, 'clicked');
    assert.equal(examCheck.clickedFinal, true);
    assert.equal(examCheck.pending.complete, false);
    assert.equal(examCheck.pending.tablePending, true);
    assert.deepEqual(examCheck.pending.exams, []);
    assert.equal(examCheck.secondFinal.complete, true);
    assert.equal(examCheck.secondFinal.exams.length, 1);
    console.log('PASS: exam scraper + useExamTabControl tab switching');

    // v7 Task 5: scrapePortalOptions + selectTerm + selectWeekValue + useExamTermControl
    await page.setContent(`
      <select id="ThoiKhoaBieu1_cboHocKy">
        <option value="20261" selected>HK1/2026-2027</option>
        <option value="20262">HK2/2026-2027</option>
      </select>
      <select id="ThoiKhoaBieu1_cboTuan">
        <option value="1" selected>Tuần 1 (09/11/2026 - 15/11/2026)</option>
        <option value="2">Tuần 2 (16/11/2026 - 22/11/2026)</option>
      </select>
    `);
    const optCheck = await page.evaluate(({ optsSrc, ctrlSrc }) => {
      const scrapeOpts = (0, eval)('(' + optsSrc + ')');
      const ctrl = (0, eval)('(' + ctrlSrc + ')');
      const opts = scrapeOpts('schedule');
      let termChanged = false;
      let weekChanged = false;
      document.getElementById('ThoiKhoaBieu1_cboHocKy').addEventListener('change', () => { termChanged = true; });
      document.getElementById('ThoiKhoaBieu1_cboTuan').addEventListener('change', () => { weekChanged = true; });
      const activeTerm = ctrl('selectTerm', '20261');
      const switchedTerm = ctrl('selectTerm', '20262');
      const switchedWeek = ctrl('selectWeekValue', '2');
      return { opts, activeTerm, switchedTerm, switchedWeek, termChanged, weekChanged };
    }, { optsSrc: scrapePortalOptions.toString(), ctrlSrc: useTimetableControl.toString() });

    assert.equal(optCheck.opts.terms.length, 2);
    assert.equal(optCheck.opts.terms[0].selected, true);
    assert.equal(optCheck.opts.weeks.length, 2);
    assert.equal(optCheck.opts.weeks[1].fromIso, '2026-11-16');
    assert.equal(optCheck.activeTerm, 'active');
    assert.equal(optCheck.switchedTerm, 'changed');
    assert.equal(optCheck.switchedWeek, 'changed');
    assert.equal(optCheck.termChanged, true);
    assert.equal(optCheck.weekChanged, true);

    await page.setContent(`
      <select id="LichThi1_cboHocKy">
        <option value="136" selected>HK1/2026-2027</option>
        <option value="137">HK2/2026-2027</option>
      </select>
    `);
    const examTermCheck = await page.evaluate(({ optsSrc, examTermSrc }) => {
      const scrapeOpts = (0, eval)('(' + optsSrc + ')');
      const ctrl = (0, eval)('(' + examTermSrc + ')');
      let changed = false;
      document.getElementById('LichThi1_cboHocKy').addEventListener('change', () => { changed = true; });
      return {
        opts: scrapeOpts('exam'),
        active: ctrl('136'),
        switched: ctrl('137'),
        changed
      };
    }, { optsSrc: scrapePortalOptions.toString(), examTermSrc: useExamTermControl.toString() });
    assert.equal(examTermCheck.opts.terms.length, 2);
    assert.equal(examTermCheck.active, 'active');
    assert.equal(examTermCheck.switched, 'changed');
    assert.equal(examTermCheck.changed, true);
    console.log('PASS: scrapePortalOptions, selectTerm, selectWeekValue, and useExamTermControl');

    const { collectWeeks } = await import('../lib/collector.mjs');
    const { offsetCalendarDate } = await import('../lib/dates.mjs');
    const { runPortalSync } = await import('../eink/scraper.mjs');
    const { sanitizeConfig } = await import('../eink/config.mjs');
    const url = 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx';
    const rolloverDates = ['2026-12-14', '2026-12-21', '2026-12-28'];
    const dateLabel = iso => iso.split('-').reverse().join('/');
    const headers = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const grids = rolloverDates.map(from => ({
      range: dateLabel(from) + ' - ' + dateLabel(offsetCalendarDate(from, 6)),
      heading: '<th>Period</th>' + headers.map((day, index) =>
        `<th>${day} (${dateLabel(offsetCalendarDate(from, index)).slice(0, 5)})</th>`).join('')
    }));
    for (const hk1 of [[0, 1, 2], [0, 2]]) {
      const body = `<input id="ThoiKhoaBieu1_btnTuanHienTai">
        <select id="ThoiKhoaBieu1_cboHocKy"><option value="1">HK1/2026-2027</option><option value="2">HK2/2026-2027</option></select>
        <select id="ThoiKhoaBieu1_cboTuan"></select>
        <table><tr></tr>${Array.from({ length: 16 }, (_, index) =>
          `<tr><td>${index + 1}</td>${'<td></td>'.repeat(7)}</tr>`).join('')}</table>
        <script>
          const term = document.querySelector('#ThoiKhoaBieu1_cboHocKy');
          const weeks = document.querySelector('#ThoiKhoaBieu1_cboTuan');
          const table = document.querySelector('table');
          const grids = ${JSON.stringify(grids)};
          const labels = ${JSON.stringify(rolloverDates.map(dateLabel))};
          function render() {
            const week = Number(weeks.value);
            document.querySelector('#ThoiKhoaBieu1_btnTuanHienTai').value = grids[week].range;
            table.rows[0].innerHTML = grids[week].heading;
            table.rows[1].cells[1].textContent = term.value === '2' ? 'HK2 Class (502044 - Nhóm|Groups: 1)' :
              week === 1 ? '' : 'HK1 Class (501042 - Nhóm|Groups: 1)';
          }
          function options() {
            const ids = term.value === '1' ? ${JSON.stringify(hk1)} : [1, 2];
            weeks.replaceChildren(...ids.map(id => new Option(labels[id], id)));
          }
          term.onchange = () => { options(); setTimeout(render, 100); };
          weeks.onchange = render;
          options();
          render();
        </script>`;
      const context = await browser.newContext();
      await context.route('**/*', route => route.request().url() === url
        ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
      const fixturePage = await context.newPage();
      const tab = { id: 1, url, status: 'complete' };
      globalThis.chrome = {
        tabs: { query: async () => [], create: async () => tab, get: async () => tab },
        scripting: {
          executeScript: async ({ func, args }) => [{
            result: await fixturePage.evaluate(({ code, args }) => (0, eval)('(' + code + ')')(...args),
              { code: func.toString(), args })
          }]
        }
      };
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-rollover-'));
      const RealDate = Date;
      try {
        await fixturePage.goto(url);
        const weeks = await collectWeeks({
          count: 1, termId: '2', startIso: rolloverDates[1], createdTabIds: new Set(),
          onProgress() {}, onStatus() {}, showSurvey() {}
        });
        assert.equal(weeks[0].classes[0].code, '502044');
        const shift = Date.parse('2026-12-14T10:00:00+07:00') - Date.now();
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [RealDate.now() + shift])); }
          static now() { return RealDate.now() + shift; }
        };
        const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 2, collectExams: false, timeoutMs: 5000 } });
        const result = await runPortalSync({
          config, secrets: {}, openBrowser: (_options, run) => run({ newContext: async () => context })
        });
        assert.equal(result.ok, true, result.error);
        assert.deepEqual(result.store.weeks.map(week => week.from), rolloverDates.slice(0, 2));
        assert.equal(result.store.classes.find(cls => cls.exactDate === rolloverDates[1])?.code, '502044');
      } finally {
        globalThis.Date = RealDate;
        delete globalThis.chrome;
        await context.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    }
    console.log('PASS: shared delayed HK2 fixture in the extension and server');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
