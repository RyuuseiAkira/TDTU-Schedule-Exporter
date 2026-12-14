// Optional private fixtures: node tests/schedule-parser-browser.cjs general.html weekly.html
// Set TDTU_MIDTERM_FIXTURE and TDTU_FINAL_FIXTURE to check saved exam pages.
// Uploaded timetable files are read locally and must not be committed.
const { launchBrowser } = require('./helpers/browser-harness.cjs');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const general = process.argv[2]
  ? fs.readFileSync(process.argv[2], 'utf8')
  : '<input id="ThoiKhoaBieu1_radXemTKBTongHop" type="radio" checked><input id="ThoiKhoaBieu1_radXemTKBTheoTuan" type="radio">';

(async () => {
  const {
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
      'Thursday (31/12)', 'Friday (01/01)', 'Saturday (02/01)', 'Sunday (03/01)'
    ];
    await page.setContent(`
      <input type="radio" id="ThoiKhoaBieu1_radXemTKBTheoTuan">
      <input id="ThoiKhoaBieu1_btnTuanHienTai" value="28/12/2026 - 03/01/2027">
      <select id="ThoiKhoaBieu1_cboTuan">
        <option value="20">Tuần 20 (28/12/2026 - 03/01/2027)</option>
        <option value="21">Tuần 21 (04/01/2027 - 10/01/2027)</option>
      </select>
      <button title="Next week">›</button>
      <table>
        <tr><th>Period</th>${dates.map(date => '<th>' + date + '</th>').join('')}</tr>
        ${[1, 2, 3, 4, 5, 6].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(7) + '</tr>').join('')}
        <tr><td>7</td><td rowspan="3"><span>Pháp luật đại cương | General Law (LAW1002345 - Nhóm|Groups: 3 - Tổ|Sub-group: 2)</span><br>Room: C305<br><b>GV báo vắng</b></td>${'<td></td>'.repeat(6)}</tr>
        <tr><td>8</td>${'<td></td>'.repeat(6)}</tr>
        <tr><td>9</td>${'<td></td>'.repeat(6)}</tr>
        ${[10, 11, 12, 13, 14, 15, 16].map(p => '<tr><td>' + p + '</td>' + '<td></td>'.repeat(7) + '</tr>').join('')}
      </table>`);

    const review = await page.evaluate(({ ctrlSrc, scrapeSrc }) => {
      const ctrl = (0, eval)('(' + ctrlSrc + ')');
      const scrape = (0, eval)('(' + scrapeSrc + ')');
      const weekly = ctrl('weekly');
      const next = ctrl('next');
      const jumped = ctrl('jump', '2027-01-04');
      const selectedVal = document.getElementById('ThoiKhoaBieu1_cboTuan').value;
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
      document.querySelector('table tr:nth-child(2) td:last-child').remove();
      return { weekly, next, jumped, selectedVal, week, partial: scrape('manual'), rejected: scrape(true) };
    }, { ctrlSrc: useTimetableControl.toString(), scrapeSrc: scrapeWeeklyCalendar.toString() });

    assert.equal(review.weekly, true);
    assert.equal(review.next, true);
    assert.equal(review.jumped, true);
    assert.equal(review.selectedVal, '21');
    assert.equal(review.week.from, '2026-12-28');
    assert.equal(review.week.last, '2027-01-03');
    assert.equal(review.week.classes.length, 1);
    assert.deepEqual(review.week.classes[0], {
      name: 'Pháp luật đại cương', engName: 'General Law', code: 'LAW1002345', dayOfWeek: 1,
      periodStart: 7, periodEnd: 9, room: 'C305', group: 'Nhóm 3 - Tổ 2',
      note: 'GV báo vắng', absent: true, exactDate: '2026-12-28'
    });
    assert.deepEqual(review.partial, { classes: review.week.classes });
    assert.equal(review.rejected, null);
    console.log('PASS: weekly, next, direct week-dropdown jump, and ISO exactDate across New Year');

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
    const december = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'];
    const secondTermStart = december[2];
    const fixture = await browser.newPage();
    const tab = { id: 1, status: 'complete', url: 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx' };
    globalThis.chrome = {
      tabs: { query: async () => [], create: async () => tab, get: async () => tab },
      scripting: {
        executeScript: async ({ func, args }) => [{
          result: await fixture.evaluate(({ source, args, readWeek }) => {
            if (readWeek) window.finishTermSwitch();
            return (0, eval)('(' + source + ')')(...args);
          }, { source: func.toString(), args, readWeek: func === scrapeWeeklyCalendar })
        }]
      }
    };

    async function collectDecember(count, { termId = null, mode = 'options-first' } = {}) {
      const firstTermDates = mode.startsWith('hk1-') ? december :
        termId && mode !== 'options-first' ? december.slice(2) : december.slice(0, 3);
      const nextTermDates = mode === 'hk2-default' ? december :
        december.slice(mode === 'later' || mode === 'hk1-more-classes' ? 3 : 2);
      const displayDate = iso => iso.split('-').reverse().join('/');
      const optionHtml = weeks => weeks.map(iso => `<option value="${iso}">${displayDate(iso)}</option>`).join('');
      const headings = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
      const tables = Object.fromEntries(december.map(from => [from, {
        range: displayDate(from) + ' - ' + displayDate(offsetCalendarDate(from, 6)),
        heading: '<th>Period</th>' + headings.map((day, i) =>
          `<th>${day} (${displayDate(offsetCalendarDate(from, i)).slice(0, 5)})</th>`).join('')
      }]));
      await fixture.goto('about:blank');
      await fixture.setContent(`
        <input id="ThoiKhoaBieu1_btnTuanHienTai">
        <select id="ThoiKhoaBieu1_cboHocKy">
          ${mode === 'unpublished' ? '' : `
            <option value="20263">HK hè/2026-2027</option>
            <option value="20262">HK2/2026-2027</option>
            <option value="audit1">HK dự thính 1/2026-2027</option>
            <option value="audit2">HK dự thính 2/2026-2027</option>`}
          <option value="20261" selected>HK1/2026-2027</option>
        </select>
        <select id="ThoiKhoaBieu1_cboTuan">${optionHtml(firstTermDates)}</select>
        <table><tr></tr>${Array.from({ length: 16 }, (_, i) =>
          `<tr><td>${i + 1}</td>${'<td></td>'.repeat(7)}</tr>`).join('')}</table>`);
      await fixture.evaluate(({ tables, nextOptions, secondTermStart, mode, termId }) => {
        const term = document.querySelector('#ThoiKhoaBieu1_cboHocKy');
        const week = document.querySelector('#ThoiKhoaBieu1_cboTuan');
        const indicator = document.querySelector('#ThoiKhoaBieu1_btnTuanHienTai');
        let table = document.querySelector('table');
        let remainingReads = 0;
        function render(from) {
          indicator.value = tables[from].range;
          table.rows[0].innerHTML = tables[from].heading;
          const hasFirstTermClass = from < secondTermStart || (mode === 'hk1-more-classes' && from > secondTermStart);
          table.rows[1].cells[1].textContent = term.value === '20262' && from >= secondTermStart
            ? 'Semester 2 fixture (502044 - Nhóm|Groups: 1)'
            : term.value === '20261' && hasFirstTermClass ? 'Semester 1 fixture (501042 - Nhóm|Groups: 1)' : '';
        }
        if (termId) week.value = secondTermStart;
        const firstOptions = week.innerHTML;
        render(week.value);
        week.addEventListener('change', () => render(week.value));
        term.addEventListener('change', () => {
          week.innerHTML = term.value === '20261' ? firstOptions : nextOptions;
          if (mode === 'hk2-default') week.value = secondTermStart;
          remainingReads = 2;
        });
        window.finishTermSwitch = () => {
          if (remainingReads <= 0 || --remainingReads > 0 || mode === 'stalled') return;
          if (mode === 'replaced') {
            const replacement = table.cloneNode(true);
            table.replaceWith(replacement);
            table = replacement;
          } else {
            render(week.value);
          }
        };
      }, { tables, nextOptions: optionHtml(nextTermDates), secondTermStart, mode, termId });

      const now = Date.now;
      const startedAt = now();
      if (mode === 'stalled') Date.now = () => startedAt + 100 * (now() - startedAt);
      try {
        const weeks = await collectWeeks({
          count, termId, startIso: mode === 'hk2-default' ? null : termId ? secondTermStart : december[0],
          createdTabIds: new Set(), onProgress() {}, onStatus() {}, showSurvey() {}
        });
        if (termId) assert.equal(await fixture.locator('#ThoiKhoaBieu1_cboHocKy').inputValue(), termId);
        return weeks.map(w => [w.range.from, ...w.classes.map(cls => cls.code)]);
      } finally {
        Date.now = now;
      }
    }

    const firstTwo = december.slice(0, 2).map(from => [from, '501042']);
    for (const count of [3, 4]) {
      assert.deepEqual(await collectDecember(count), [
        ...firstTwo, ...december.slice(2, count).map(from => [from, '502044'])
      ], `Dec 21–27 should belong to HK2 in a ${count}-week collection`);
    }
    assert.deepEqual(await collectDecember(4, { mode: 'later' }), [
      ...firstTwo, [secondTermStart], [december[3], '502044']
    ]);
    assert.deepEqual(await collectDecember(4, { mode: 'unpublished' }), [...firstTwo, [secondTermStart]]);
    assert.deepEqual(await collectDecember(4, { mode: 'stalled' }), firstTwo);
    for (const mode of ['options-first', 'identical-options', 'replaced']) {
      assert.deepEqual(await collectDecember(1, { termId: '20262', mode }), [
        mode === 'replaced' ? [secondTermStart] : [secondTermStart, '502044']
      ], mode);
    }
    console.log('PASS: Dec 21–27 overlaps, delayed semester tables, and partial results');
    assert.deepEqual(await collectDecember(3, { mode: 'hk1-continues' }), [
      ...firstTwo, [secondTermStart, '502044']
    ], 'Dec 21–27 must be read from HK2 even when HK1 still lists Dec 28');
    assert.deepEqual(await collectDecember(4, { mode: 'hk1-more-classes' }), [
      ...firstTwo, [secondTermStart], [december[3], '501042', '502044']
    ], 'A shared teaching week includes classes from both semesters');
    assert.deepEqual(await collectDecember(1, { mode: 'hk2-default', termId: '20262' }), [
      [secondTermStart, '502044']
    ], 'Selecting HK2 uses the week TDTU opens');
    console.log('PASS: HK2/2026-2027 is checked despite later HK1 dates and audit or summer terms');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
