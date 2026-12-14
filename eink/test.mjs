// eink/test.mjs — end-to-end verification: bitmap packer, buttonless schedule/sleep logic, config/CLI, Playwright render, and HTTP API.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { mondayOfIso, offsetCalendarDate, vietnamDate } from '../lib/dates.mjs';
import { buildEinkSnapshot } from '../lib/export.mjs';
import { computeEtag, decodePng, encodeMonoPng, packMonochrome1Bit, pngToEinkFrame } from './bitmap.mjs';
import { withBrowser } from './browser.mjs';
import { DEFAULT_CONFIG, atomicWriteJson, loadConfig, persistConfig, sanitizeConfig, setConfigKey } from './config.mjs';
import { renderFrame } from './renderer.mjs';
import { buildViewModel, computeRefreshAfterSec, formatClockTime, isHourInWindow } from './schedule-logic.mjs';
import { ensureAuthenticated, loadScheduleStore, runPortalSync, saveIngestedSchedule } from './scraper.mjs';
import { createEinkServer } from './server.mjs';
import { renderHtml } from './template.mjs';
import { agendaLayout, buildStudioPayload, renderStudio, roomyAgendaLayout } from './studio.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-eink-test-'));
}

test('bitmap: 400x300 1-bit MSB-first packing yields exact 15,000 bytes and stable ETag', () => {
  const width = 400, height = 300;
  const pixels = Buffer.alloc(width * height * 4, 255); // all white
  // Set top-left 8 pixels to alternating B,W,B,W,B,W,B,W -> with invertBits=false (1=white, 0=black): 0b01010101 = 0x55
  for (let x = 0; x < 8; x += 2) {
    pixels[x * 4] = 0;
    pixels[x * 4 + 1] = 0;
    pixels[x * 4 + 2] = 0;
  }
  const packed = packMonochrome1Bit({ width, height, channels: 4, pixels }, { threshold: 160, invertBits: false });
  assert.equal(packed.bytes, 15000);
  assert.equal(packed.buffer[0], 0x55);
  assert.equal(packed.buffer[1], 0xff);

  const inverted = packMonochrome1Bit({ width, height, channels: 4, pixels }, { threshold: 160, invertBits: true });
  assert.equal(inverted.buffer[0], 0xaa);
  assert.equal(inverted.buffer[1], 0x00);

  const png = encodeMonoPng(packed.buffer, width, height);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.match(computeEtag(packed.buffer), /^"[0-9a-f]{16}"$/);
});

test('schedule-logic: daytime today -> evening tomorrow -> exam day -> overnight sleep', () => {
  const { config } = loadConfig();
  const store = {
    classes: [
      {
        name: 'Phương pháp lập trình', code: '501042', dayOfWeek: 1,
        periodStart: 1, periodEnd: 3, room: 'A0403', group: 'Nhóm 1',
        note: '', absent: false, exactDate: '2026-12-07'
      },
      {
        name: 'Hệ điều hành', code: '503045', dayOfWeek: 2,
        periodStart: 4, periodEnd: 6, room: 'C0201', group: 'Nhóm 2',
        note: '', absent: false, exactDate: '2026-12-08'
      }
    ],
    exams: [
      {
        name: 'Cấu trúc dữ liệu', code: '502048', room: 'A0501', group: 'Nhóm 1',
        start: '2026-12-10T08:00:00', end: '2026-12-10T09:30:00', examKind: 'final'
      }
    ],
    lastSuccessAt: '2026-12-07T01:00:00.000Z',
    syncStatus: 'ok'
  };

  // 07:30 Vietnam (+07:00) on 2026-12-07 -> class 1 (06:50-09:20) is NOW, view is today, exam ribbon active (D-3)
  const morning = buildViewModel(store, config, new Date('2026-12-07T07:30:00+07:00'));
  assert.equal(morning.resolvedView, 'today');
  assert.equal(morning.todayClasses[0].state, 'now');
  assert.equal(morning.windowExams.length, 1);
  assert.equal(morning.windowExams[0].daysLeft, 3);

  // 19:00 Vietnam (+07:00) on 2026-12-07 -> switches to tomorrow prep view
  const evening = buildViewModel(store, config, new Date('2026-12-07T19:00:00+07:00'));
  assert.equal(evening.resolvedView, 'tomorrow');
  assert.equal(evening.tomorrowClasses.length, 1);

  // 07:00 Vietnam (+07:00) on exam day 2026-12-10 -> switches to exams view
  const examDay = buildViewModel(store, config, new Date('2026-12-10T07:00:00+07:00'));
  assert.equal(examDay.resolvedView, 'exams');

  // 23:30 Vietnam (+07:00) -> sleeps straight to 06:00 (~6.5h = 23460s)
  const nightSleep = computeRefreshAfterSec(new Date('2026-12-07T23:30:00+07:00'), config);
  assert.ok(nightSleep >= 23000 && nightSleep <= 24000, `expected ~23460s, got ${nightSleep}`);
  const sameDay = sanitizeConfig({ sleep: { nightStartHour: 18, nightEndHour: 20 } });
  assert.equal(computeRefreshAfterSec(new Date('2026-12-07T18:00:00+07:00'), sameDay), 7260);
  assert.deepEqual([21, 22, 0, 6, 7].map(hour => isHourInWindow(hour, 22, 7)), [false, true, true, true, false]);
});

test('a midnight-spanning exam stays active and controls refresh until it ends', () => {
  const exams = [{ name: 'Night exam', start: '2026-12-13T23:30:00', end: '2026-12-14T00:30:00' }];
  for (const [at, refresh] of [['2026-12-13T23:50:00', 2400], ['2026-12-14T00:10:00', 1200]]) {
    const vm = buildViewModel({ exams }, DEFAULT_CONFIG, new Date(at + '+07:00'));
    const { groups } = JSON.parse(buildStudioPayload(vm, 'agenda', DEFAULT_CONFIG.tz));
    assert.equal(groups[0].rows[0].title, 'Night exam');
    assert.equal(groups[0].rows[0].active, true);
    assert.equal(vm.resolvedView, 'exams');
    assert.equal(vm.nextExam.daysLeft, 0);
    assert.equal(vm.refreshAfterSec, refresh);
  }
  const ended = buildViewModel({ exams }, DEFAULT_CONFIG, new Date('2026-12-14T00:30:00+07:00'));
  assert.deepEqual(ended.upcomingExams, []);
});

test('display clock formatting preserves minutes and omits AM and PM', () => {
  const times = ['00:00', '06:05', '12:00', '15:25', '23:59', ''];
  assert.deepEqual(times.map(time => formatClockTime(time, 24)), times);
  assert.deepEqual(times.map(time => formatClockTime(time, 12)), ['12:00', '6:05', '12:00', '3:25', '11:59', '']);
});

test('config: dot-key updates persist and reload cleanly', () => {
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const { config } = loadConfig({ configPath: cfgPath });
  const updated = setConfigKey(config, 'scrape.weeksToCollect', '5');
  persistConfig(cfgPath, updated);

  const reloaded = loadConfig({ configPath: cfgPath });
  assert.equal(reloaded.config.scrape.weeksToCollect, 5);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('display: fixed frame geometry, wake at class start, and clear exam focus after it ends', () => {
  const config = sanitizeConfig({ display: { width: 600, height: 200 } });
  assert.deepEqual([config.display.width, config.display.height], [400, 300]);
  const store = {
    classes: [{ name: 'Morning class', exactDate: '2026-12-11', periodStart: 1, periodEnd: 3 }]
  };
  const upcoming = buildViewModel(store, config, new Date('2026-12-11T06:48:00+07:00'));
  assert.equal(upcoming.todayClasses[0].startTime, '06:50');
  assert.equal(upcoming.refreshAfterSec, 120);
  store.exams = [{ name: 'Morning exam', start: '2026-12-11T06:30:00', end: '2026-12-11T07:00:00' }];
  const atEnd = buildViewModel(store, config, new Date('2026-12-11T07:00:00+07:00'));
  assert.equal(atEnd.resolvedView, 'today');
  assert.deepEqual(atEnd.upcomingExams, []);
});

test('render: dense lists fit and keep their count, and a clock tick keeps the same frame hash', async () => {
  const config = sanitizeConfig({ display: { maxRows: 8, language: 'en' } });
  const at = new Date('2026-12-11T06:47:00+07:00');
  const classes = Array.from({ length: 7 }, (_, i) => ({
    name: `Class ${i + 1}`, exactDate: '2026-12-11', periodStart: i + 1, periodEnd: i + 1
  }));
  const upcomingExams = Array.from({ length: 7 }, (_, i) => ({
    name: `Exam ${i + 1}`, start: '2026-12-12T08:00:00', end: '2026-12-12T09:00:00'
  }));
  await withBrowser({}, async browser => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    for (const [store, mode, expected] of [
      [{ classes }, 'auto', 5],
      [{ classes, exams: upcomingExams }, 'auto', 4],
      [{ exams: upcomingExams }, 'exams', 5]
    ]) {
      const settings = { ...config, override: { mode } };
      await page.setContent(renderHtml(buildViewModel(store, settings, at), config.display));
      const layout = await page.locator('.content').evaluate(el => ({
        count: el.querySelectorAll('.row').length,
        more: el.querySelector('.more').textContent,
        fits: el.scrollHeight <= el.clientHeight
      }));
      assert.deepEqual(layout, { count: expected, more: `+${7 - expected} more`, fits: true });
    }
    const exams = { ...config, override: { mode: 'exams' }, display: { ...config.display, language: 'vi' } };
    await page.setContent(renderHtml(buildViewModel({ exams: upcomingExams }, exams, at), exams.display));
    assert.equal(await page.locator('.time-main').first().textContent(), 'NGÀY MAI');
    assert.equal(await page.locator('.col-time').first().evaluate(el => el.scrollWidth <= el.clientWidth), true);
  });
  const before = await renderFrame({ store: { classes }, config, now: at });
  const after = await renderFrame({ store: { classes }, config, now: new Date(at.getTime() + 60000) });
  assert.notEqual(before.refreshAfterSec, after.refreshAfterSec);
  assert.equal(before.etag, after.etag);
});

test('studio: full agenda and overlapping weekly slots fit at 400x300', async () => {
  const { tz } = DEFAULT_CONFIG;
  const at = new Date('2026-12-12T06:45:00+07:00');
  const room = 'HT_10A';
  const makeDay = (exactDate, count) => Array.from({ length: count }, (_, i) => ({
    name: 'Công nghệ phần mềm và quản lý dự án',
    ...(i === 0 ? { engName: 'Database Management Systems', lab: true, room: 'B201' } : { room }),
    exactDate,
    periodStart: i * 2 + 1,
    periodEnd: i * 2 + 2
  }));
  const today = makeDay('2026-12-12', 5);
  const tomorrow = { ...today[0], exactDate: '2026-12-13' };
  const overlap = { ...today[0], periodStart: 2, periodEnd: 3 };
  const dates = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'];
  const agendaCases = [
    [1, 1, makeDay(dates[0], 1)],
    [1, 4, makeDay(dates[0], 7)],
    [2, 4, [...makeDay(dates[0], 3), ...makeDay(dates[1], 3)]],
    [1, 4, [...makeDay(dates[0], 4), ...makeDay(dates[1], 3)]],
    [2, 4, [...makeDay(dates[0], 2), ...makeDay(dates[1], 2), ...makeDay(dates[2], 2)]],
    [3, 3, dates.flatMap(d => makeDay(d, 1))],
    [2, 2, dates.slice(0, 2).flatMap(d => makeDay(d, 1))]
  ];
  await withBrowser({}, async browser => {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    for (const [expectedDays, expectedRows, classes] of agendaCases) {
      const vm = buildViewModel({ classes }, DEFAULT_CONFIG, at);
      await page.setContent(renderStudio(vm, 'agenda', tz));
      await page.evaluate(() => document.fonts.ready);
      const layout = await page.locator('main').evaluate(el => {
        const agenda = el.querySelector('.agenda');
        const mainRight = el.getBoundingClientRect().right;
        const footerTop = el.querySelector('footer').getBoundingClientRect().top;
        const title = el.querySelector('.event .event-name');
        const groups = [...el.querySelectorAll('.agenda-group')].map(g => g.getBoundingClientRect());
        const cards = [...agenda.querySelectorAll('.event')].map(row => row.getBoundingClientRect());
        const firstPair = agenda.querySelector('.event + .event');
        return {
          days: Number(agenda.dataset.days),
          rows: el.querySelectorAll('.agenda .event').length,
          density: agenda.dataset.density,
          fits: [...el.querySelectorAll('.event, .empty, .group-label')].every(row => row.getBoundingClientRect().bottom <= footerTop),
          horizontalFit: [...el.querySelectorAll('.agenda .event')].every(row => row.getBoundingClientRect().right <= mainRight),
          roomsFit: [...el.querySelectorAll('.event-room')].every(r => r.scrollWidth <= r.clientWidth),
          timesFit: [...el.querySelectorAll('.event-time')].every(t => t.scrollWidth <= t.clientWidth),
          rowHeight: Math.min(...cards.map(card => card.height)),
          rowGap: firstPair ? firstPair.getBoundingClientRect().top - firstPair.previousElementSibling.getBoundingClientRect().bottom : null,
          titleSize: getComputedStyle(title).fontSize,
          roomSize: getComputedStyle(el.querySelector('.event .event-room')).fontSize,
          groupGap: groups.length >= 2 ? groups[1].top - groups[0].bottom : null
        };
      });
      const expected = roomyAgendaLayout(expectedDays, expectedRows);
      assert.deepEqual(layout, {
        days: expectedDays,
        rows: expectedRows,
        density: 'roomy',
        fits: true,
        horizontalFit: true,
        roomsFit: true,
        timesFit: true,
        rowHeight: expected.rowH,
        rowGap: expectedRows > expectedDays ? expected.rowGap : null,
        titleSize: '15px',
        roomSize: '14px',
        groupGap: expectedDays > 1 ? expected.groupGap : null
      }, `agenda (${expectedDays},${expectedRows})`);
      if (expectedDays === 2 && expectedRows === 2) {
        assert.ok(layout.groupGap !== null && layout.groupGap <= 18, `expected groupGap <= 18, got ${layout.groupGap}`);
      }
    }

    const activeVm = buildViewModel({
      classes: [{ ...today[0], engName: 'Algorithms, Discrete Mathematics and Software Engineering', periodEnd: 6 }],
      exams: [{ name: 'Final exam', start: '2026-12-13T08:00:00', end: '2026-12-13T09:00:00', room }]
    }, DEFAULT_CONFIG,
      new Date('2026-12-12T08:00:00+07:00'));
    await page.setContent(renderStudio(activeVm, 'agenda', tz));
    await page.evaluate(() => document.fonts.ready);
    const activeTime = page.locator('.event.active .event-time');
    assert.match(await activeTime.innerText(), /SHFT 1-2 · NOW/);
    assert.ok(await activeTime.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await page.locator('.event.active .event-name').evaluate(el => el.clientHeight), 32);
    assert.equal(await page.locator('.event [aria-label="Exam"]').count(), 1);

    const weeklyVm = buildViewModel({ classes: [...today, overlap, tomorrow] }, DEFAULT_CONFIG, at);
    await page.setContent(renderStudio(weeklyVm, 'weekly', tz));
    await page.evaluate(() => document.fonts.ready);
    const weeklyLayout = await page.locator('main').evaluate(el => {
      const footerTop = el.querySelector('footer').getBoundingClientRect().top;
      const title = el.querySelector('.event .event-name');
      const axis = el.querySelector('.axis');
      return {
        axis: axis.textContent,
        axisFits: axis.scrollWidth <= axis.clientWidth,
        fits: [...el.querySelectorAll('.event, .empty, .group-label')].every(row => row.getBoundingClientRect().bottom <= footerTop),
        roomsFit: [...el.querySelectorAll('.event-room')].every(r => r.scrollWidth <= r.clientWidth),
        timesFit: [...el.querySelectorAll('.event-time')].every(t => t.scrollWidth <= t.clientWidth),
        badgedTitlesFit: [...el.querySelectorAll('.slot-name .event-badge + .event-name')]
          .every(name => name.scrollWidth <= name.clientWidth),
        titleSize: getComputedStyle(title).fontSize,
        rows: el.querySelectorAll('.agenda .event').length,
        roomSize: getComputedStyle(el.querySelector('.event .event-room')).fontSize
      };
    });
    assert.deepEqual(weeklyLayout, {
      axis: 'SHFT', axisFits: true,
      fits: true, roomsFit: true, timesFit: true, badgedTitlesFit: true, titleSize: '10px', rows: 0, roomSize: '11px'
    });
  });
});

test('dynamic agenda prefers readable cards while legacy layouts remain supported', () => {
  assert.deepEqual(roomyAgendaLayout(2, 4), { headerH: 15, rowH: 33, rowGap: 5, groupGap: 11 });
  assert.equal(roomyAgendaLayout(1, 5), null);
  assert.equal(agendaLayout(0, 1).fits, false);
  assert.equal(agendaLayout(6, 1).fits, false);
  assert.equal(agendaLayout(1, 8).fits, false);
  assert.equal(agendaLayout(2, 1, 2).fits, false);
  assert.equal(agendaLayout(2, 1, -1).fits, false);
  assert.deepEqual(agendaLayout(1, 0), { fits: true, compact: false, headerH: 15, rowH: 36, rowGap: 3, groupGap: 0, inlineEmpty: false });
  assert.deepEqual(agendaLayout(1, 5), { fits: true, compact: false, headerH: 15, rowH: 33, rowGap: 3, groupGap: 0, inlineEmpty: false });
  assert.equal(agendaLayout(1, 6).compact, true);
  assert.equal(agendaLayout(2, 4, 1).inlineEmpty, true);
  assert.equal(agendaLayout(5, 5).compact, true);
  assert.equal(agendaLayout(5, 6).fits, false);

  const classes = [12, 12, 15, 19, 20].map((day, i) => ({
    name: 'Course ' + i, exactDate: '2026-12-' + day, periodStart: i === 1 ? 4 : 1, periodEnd: i === 1 ? 6 : 3
  }));
  const exams = [{ name: 'Final', start: '2026-12-17T08:00:00', end: '2026-12-17T09:00:00' }];
  const groupsAt = (when, opts = {}) => {
    const vm = buildViewModel({ classes, exams }, DEFAULT_CONFIG, new Date(when + '+07:00'));
    return JSON.parse(buildStudioPayload(vm, 'agenda', DEFAULT_CONFIG.tz, opts)).groups;
  };
  const dynamic = groupsAt('2026-12-12T10:00:00');
  assert.deepEqual(dynamic.map(g => g.title), ['Today . Sat 12', 'Tue . Dec 15', 'Thu . Dec 17']);
  assert.deepEqual(dynamic.flatMap(g => g.rows.map(r => r.title)), ['Course 1', 'Course 2', 'Final']);
  assert.equal(dynamic[0].rows[0].active, true);
  assert.deepEqual(dynamic.map(g => Boolean(g.next)), [false, true, false]);
  assert.deepEqual(groupsAt('2026-12-12T06:45:00').map(g => Boolean(g.next)), [true, false]);
  assert.equal(dynamic[2].rows[0].badge, 'E');

  const fourDay = groupsAt('2026-12-12T10:00:00', { agendaMode: '4' });
  assert.deepEqual(fourDay.map(g => g.title), ['Today . Sat 12', 'Tue . Dec 15', 'Thu . Dec 17', 'Sat . Dec 19']);
  assert.deepEqual(fourDay.flatMap(g => g.rows.map(r => r.title)), ['Course 1', 'Course 2', 'Final', 'Course 3']);
  assert.equal(groupsAt('2026-12-12T12:00:00', { agendaMode: '4' })[3].rows[0].title, 'Course 4');
  assert.equal(groupsAt('2026-12-12T12:00:00', { agendaMode: 'legacy' }).length, 2);
  const doneGroups = groupsAt('2026-12-20T15:00:00');
  assert.equal(doneGroups[0].empty, 'No more classes today');
  assert.deepEqual(doneGroups.map(g => Boolean(g.next)), [false, false]);
});

test('studio: only the active class is highlighted, including at class boundaries', () => {
  const classes = [
    { name: 'First', periodStart: 1, periodEnd: 2, room: 'A101' },
    { name: 'Overlap', periodStart: 2, periodEnd: 3, room: 'A102' },
    { name: 'Later', periodStart: 4, periodEnd: 5, room: 'A103' }
  ].map(event => ({ ...event, exactDate: '2026-12-12' }));

  for (const [time, room] of [
    ['06:49', null], ['06:50', 'A101'], ['07:40', 'A101'],
    ['08:30', 'A102'], ['09:20', null], ['09:30', 'A103']
  ]) {
    const at = new Date(`2026-12-12T${time}:00+07:00`);
    const vm = buildViewModel({ classes }, DEFAULT_CONFIG, at);
    for (const view of ['agenda', 'weekly']) {
      const html = renderStudio(vm, view, DEFAULT_CONFIG.tz);
      const highlighted = [...html.matchAll(/<div class="event active">[\s\S]*?<span class="event-room">([^<]+)<\/span>/g)];
      assert.deepEqual(highlighted.map(match => match[1]), room ? [room] : [], `${view} at ${time}`);
      if (time === '08:30') assert.match(html, /<footer>[\s\S]*?class="next-label">Later</);
      if (view === 'agenda' && time === '07:40') {
        assert.match(html, /<h2 class="badge next-group">Today · Sat 12<\/h2>/);
      }
    }
  }
});

test('server: a cached frame expires when the class-start minute begins', async t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const srv = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp, tz: 'Asia/Ho_Chi_Minh' }
  });
  const RealDate = Date;
  let now = Date.parse('2026-12-12T09:29:50+07:00');
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  try {
    const addr = await srv.start();
    saveIngestedSchedule(tmp, {
      classes: [{ name: 'Test Class', exactDate: '2026-12-12', dayOfWeek: 6, periodStart: 4, periodEnd: 6 }]
    });
    const pending = srv.getFreshFrame({ view: 'agenda' });
    const shared = srv.getFreshFrame({ view: 'agenda' });
    await assert.rejects(srv.getFreshFrame({ atIso: '2026-12-12T09:00:00+07:00' }), { status: 503 });
    const before = await pending;
    assert.equal(await shared, before);
    now += 5000;
    assert.equal(await srv.getFreshFrame({ view: 'agenda' }), before);
    const cached = await fetch(`http://127.0.0.1:${addr.port}/api/schedule.bin?view=agenda`, {
      headers: { 'X-Device-Token': process.env.DEVICE_TOKEN || '', 'If-None-Match': before.etag }
    });
    assert.equal(cached.status, 304);
    assert.equal(Number(cached.headers.get('x-refresh-after')), before.refreshAfterSec - 5);
    const headers = { 'X-Device-Token': process.env.DEVICE_TOKEN || '', 'If-None-Match': before.etag };
    const alternate = await fetch(`http://127.0.0.1:${addr.port}/api/schedule.bin?view=agenda&clock=12`, { headers });
    assert.equal(alternate.status, 200);
    assert.notEqual(alternate.headers.get('etag'), before.etag);
    await alternate.arrayBuffer();
    assert.equal(await srv.getFreshFrame({ view: 'agenda', clockFormat: 24 }), before);
    const base = `http://127.0.0.1:${addr.port}/api`;
    const default24 = await fetch(`${base}/schedule.bin`, { headers });
    const default12 = await fetch(`${base}/schedule.bin?clock=12`, { headers });
    const preview12 = await fetch(`${base}/preview.png?clock=12`, { headers });
    for (const response of [default24, default12, preview12]) {
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    assert.notEqual(default12.headers.get('etag'), default24.headers.get('etag'));
    assert.equal(preview12.headers.get('etag'), default12.headers.get('etag'));
    saveIngestedSchedule(tmp, { classes: [] });
    const changed = await srv.getFreshFrame({ view: 'agenda' });
    assert.notEqual(changed.etag, before.etag);
    saveIngestedSchedule(tmp, {
      classes: [{ name: 'Test Class', exactDate: '2026-12-12', dayOfWeek: 6, periodStart: 4, periodEnd: 6 }]
    });
    now += 15000;
    const after = await srv.getFreshFrame({ view: 'agenda' });
    assert.equal(before.viewModel.todayClasses[0].state, 'next');
    assert.equal(after.viewModel.todayClasses[0].state, 'now');
    assert.notEqual(before.etag, after.etag);
  } finally {
    globalThis.Date = RealDate;
    await srv.stop();
  }
});

test('server: native schedule data is authenticated and changes at a class start without Chromium', async () => {
  const tmp = makeTmpDir();
  const previous = { DEVICE_TOKEN: process.env.DEVICE_TOKEN, CHROMIUM_PATH: process.env.CHROMIUM_PATH };
  process.env.DEVICE_TOKEN = 'native-test-device';
  process.env.CHROMIUM_PATH = path.join(tmp, 'unlaunchable-browser');
  fs.writeFileSync(process.env.CHROMIUM_PATH, '');
  const realDate = Date;
  let now = Date.parse('2026-12-12T09:28:00+07:00');
  globalThis.Date = class extends realDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const srv = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp, tz: 'Asia/Ho_Chi_Minh' }
  });
  try {
    const { port } = await srv.start({ runInitialSync: false });
    const classes = [
      { name: 'Lập trình hướng đối tượng', engName: 'Object-Oriented Programming', exactDate: '2026-12-12',
        dayOfWeek: 6, periodStart: 4, periodEnd: 6, room: 'A401' },
      { name: 'Pháp luật đại cương', exactDate: '2026-12-12', dayOfWeek: 6, periodStart: 5, periodEnd: 6 }
    ];
    saveIngestedSchedule(tmp, { classes });
    const url = `http://127.0.0.1:${port}/api/schedule.json`;
    const headers = { 'X-Device-Token': process.env.DEVICE_TOKEN };
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/ready`, { headers })).status, 200);
    assert.equal((await fetch(url + '?view=agenda')).status, 401);
    assert.equal((await fetch(url + '?view=unknown', { headers })).status, 400);
    assert.equal((await fetch(url + '?view=agenda&clock=13', { headers })).status, 400);
    const twelve = await fetch(url + '?view=agenda&clock=12', { headers });
    const twelveData = await twelve.json();
    assert.equal(twelveData.next.time, '9:30');
    assert.equal(twelveData.groups[0].rows[0].start, '9:30');
    assert.equal(twelveData.sync, 'Sync 9:28');
    const weeklyTwelve = await fetch(url + '?view=weekly&clock=12', { headers });
    assert.equal((await weeklyTwelve.json()).next.time, '9:30');

    const agenda = await fetch(url + '?view=agenda', { headers });
    const tag = agenda.headers.get('etag');
    assert.equal(agenda.status, 200);
    assert.match(agenda.headers.get('content-type'), /^application\/json/);
    assert.equal(agenda.headers.get('x-display-mode'), 'agenda');
    assert.ok(agenda.headers.get('x-firmware-version'));
    const data = await agenda.json();
    assert.equal(data.version, 1);
    assert.equal(data.selectedDay, 5);
    assert.equal(data.next.title, 'Object-Oriented Programming');
    assert.deepEqual(data.groups[0].rows.map(({ title, active, session }) => [title, active, session]), [
      ['Object-Oriented Programming', false, 'SHFT 2'], ['Phap luat dai cuong', false, 'SHFT 2']
    ]);

    now += 5000;
    const conditional = { ...headers, 'If-None-Match': tag };
    const cached = await fetch(url + '?view=agenda', { headers: conditional });
    assert.equal(cached.status, 304);
    assert.equal(await cached.text(), '');
    assert.equal(cached.headers.get('etag'), tag);
    assert.equal(Number(cached.headers.get('x-refresh-after')), Number(agenda.headers.get('x-refresh-after')) - 5);
    const weekly = await fetch(url + '?view=weekly', { headers: conditional });
    assert.equal(weekly.status, 200);
    assert.deepEqual((await weekly.json()).columns[5][1], {
      title: 'OOP', room: 'A401', active: false, code: false, overflow: 1
    });

    now += 115000;
    const changed = await fetch(url + '?view=agenda', { headers: conditional });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get('etag'), tag);
    const active = await changed.json();
    assert.deepEqual(active.groups[0].rows.map(row => row.active), [true, false]);
    assert.equal(active.next.title, 'Phap luat dai cuong');

    now += 60000;
    saveIngestedSchedule(tmp, { classes });
    const refreshed = await fetch(url + '?view=agenda', {
      headers: { ...headers, 'If-None-Match': changed.headers.get('etag') }
    });
    assert.equal(refreshed.status, 200);
    const { sync, ...refreshedSchedule } = await refreshed.json();
    const { sync: previousSync, ...previousSchedule } = active;
    assert.notEqual(sync, previousSync);
    assert.deepEqual(refreshedSchedule, previousSchedule);

    saveIngestedSchedule(tmp, { classes: [12, 14, 16, 18, 20].map((day, i) => ({
      name: 'Lab', exactDate: '2026-12-' + day, dayOfWeek: [6, 1, 3, 5, 0][i],
      periodStart: 7, periodEnd: 9
    })) });
    const legacy = await fetch(url + '?view=agenda', { headers });
    assert.equal((await legacy.json()).groups.length, 2);
    const expanded = await fetch(url + '?view=agenda&days=4', {
      headers: { ...headers, 'If-None-Match': legacy.headers.get('etag') }
    });
    assert.equal(expanded.status, 200);
    assert.equal((await expanded.json()).groups.length, 4);
    const dynamicRes = await fetch(url + '?view=agenda&days=dynamic', {
      headers: { ...headers, 'If-None-Match': expanded.headers.get('etag') }
    });
    assert.equal(dynamicRes.status, 200);
    const dynamicJson = await dynamicRes.json();
    assert.equal(dynamicJson.groups.length, 3);
    assert.equal(dynamicJson.groups.reduce((sum, g) => sum + g.rows.length, 0), 3);
  } finally {
    globalThis.Date = realDate;
    await srv.stop();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server: network-facing and production binds require token or explicit LAN access', async t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const previousEnv = {};
  for (const [key, value] of Object.entries({
    NODE_ENV: 'production', DEVICE_TOKEN: '', ALLOW_UNAUTHENTICATED_DEVICE: '0'
  })) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const srv = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    envPath: path.join(tmp, '.env'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp }
  });
  await assert.rejects(srv.start(), /DEVICE_TOKEN is required/);
  process.env.NODE_ENV = 'development';
  const network = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    envPath: path.join(tmp, '.env'),
    cliOverrides: { host: '0.0.0.0', port: 0, dataDir: tmp }
  });
  t.after(() => network.stop());
  await assert.rejects(network.start(), /DEVICE_TOKEN is required/);
  assert.equal(DEFAULT_CONFIG.host, '127.0.0.1');
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_UNAUTHENTICATED_DEVICE = '1';
  try {
    const addr = await srv.start();
    assert.ok(addr.port > 0);
  } finally {
    await srv.stop();
  }
});

test('studio: English names, compact weekly labels and missing English names', () => {
  const at = new Date('2026-12-12T06:45:00+07:00');
  const classes = [
    { exactDate: '2026-12-12', periodStart: 1, name: 'Lập trình hướng đối tượng', engName: ' Object-Oriented Programming ' },
    { exactDate: '2026-12-12', periodStart: 4, name: 'Cấu trúc dữ liệu và giải thuật', engName: 'Data Structures & Algorithms', lab: true },
    { exactDate: '2026-12-12', periodStart: 7, name: 'Môn học', engName: '  ', code: '501042' },
    { exactDate: '2026-12-13', periodStart: 1, name: 'Môn học', engName: 'Calculus II' },
    { exactDate: '2026-12-13', periodStart: 4, name: 'Thực hành Pháp luật đại cương' },
    { exactDate: '2026-12-13', periodStart: 7, name: 'Môn học', engName: 'Database Management Systems' },
    { exactDate: '2026-12-13', periodStart: 10, name: 'Môn học', engName: 'C++ Programming' }
  ].map(event => ({ ...event, periodEnd: event.periodStart + 1 }));
  const exams = [{
    name: 'Tổ chức máy tính', engName: 'Computer Organisation', start: '2026-12-12T15:25:00', end: '2026-12-12T17:05:00'
  }];
  const config = sanitizeConfig({ display: { titleFormat: 'vi' } });
  const vm = buildViewModel({ classes, exams }, config, at);
  const agenda = renderStudio(vm, 'agenda', config.tz);
  assert.match(agenda, /class="event-name">Object-Oriented Programming</);
  assert.match(agenda, /aria-label="Lab">L<\/span><div class="event-name">Data Structures &amp; Algorithms</);
  assert.match(agenda, /class="event-name">501042</);
  assert.match(agenda, /class="next-label">Object-Oriented Programming</);
  assert.doesNotMatch(agenda, /Lập trình hướng đối tượng/);

  const weekly = renderStudio(vm, 'weekly', config.tz);
  const labels = [...weekly.matchAll(/class="event-name(?: course-code)?">([^<]+)/g)].map(match => match[1]);
  assert.deepEqual(labels, ['OOP', 'DSA', '501042', 'CO', 'Calc II', 'PLDC', 'DBMS', 'C++P']);
  assert.match(weekly, /aria-label="Exam">E<\/span><span class="event-name">CO</);
  assert.match(weekly, /aria-label="Lab">L<\/span><span class="event-name">PLDC</);
  const examAgenda = renderStudio(buildViewModel({ exams }, config, at), 'agenda', config.tz);
  assert.match(examAgenda, /aria-label="Exam">E<\/span><div class="event-name">Computer Organisation</);
  assert.match(examAgenda, /<footer>[\s\S]*?aria-label="Exam">E<\/span><span class="next-label">Computer Organisation</);
  const morningExam = { ...exams[0], start: '2026-12-12T06:50:00', end: '2026-12-12T08:30:00' };
  const morning = buildViewModel({ exams: [morningExam] }, config, at);
  assert.match(renderStudio(morning, 'weekly', config.tz), /aria-label="Exam">E<\/span><span class="event-name">CO</);
  const fallbackAgenda = renderStudio(buildViewModel({ classes: [classes[4]] }, config, at), 'agenda', config.tz);
  assert.match(fallbackAgenda, /class="event-name">Phap luat dai cuong</);
});

test('sync: a failed exam tab preserves exams, and an overlapping import wins', async () => {
  const dataDir = makeTmpDir();
  const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 1 } });
  const today = vietnamDate();
  const monday = mondayOfIso(today);
  const makeClass = name => ({
    name, code: '501042', dayOfWeek: 1, exactDate: monday, periodStart: 1, periodEnd: 3
  });
  const exam = { name: 'Saved exam', start: `${today}T08:00:00` };
  let canReadFinals = false;
  let finalsComplete = false;
  let activeTab;
  const page = {
    async goto(url) { this.currentUrl = url; activeTab = '0'; },
    url() { return this.currentUrl; },
    async waitForLoadState() {},
    setDefaultTimeout() {},
    async evaluate(fn, arg) {
      switch (fn.name) {
        case 'scrapeWeeklyCalendar':
          return { from: monday, last: offsetCalendarDate(monday, 6), classes: [makeClass('Portal class')] };
        case 'useExamTabControl':
          if (arg === activeTab) return 'active';
          if (!canReadFinals) return false;
          activeTab = arg;
          return 'clicked';
        case 'scrapeExamSchedule':
          return { termId: '1', termName: 'Current term', availableTabs: ['0', '1'],
            kind: activeTab === '0' ? 'midterm' : 'final', complete: activeTab === '0' || finalsComplete, exams: [] };
        default:
          assert.fail(`Unexpected browser action ${fn.name}`);
      }
    }
  };
  const openBrowser = (_options, run) => run({
    async newContext() {
      return { async newPage() { return page; }, async storageState() {}, async close() {} };
    }
  });
  try {
    const first = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(first.store.lastSuccessAt, '');
    assert.ok(Number.isFinite(Date.parse(first.store.lastSavedAt)));
    const srv = createEinkServer({
      configPath: path.join(dataDir, 'config.json'),
      cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
    });
    const { port } = await srv.start();
    const headers = {
      'X-Device-Token': process.env.DEVICE_TOKEN || '',
      'X-Api-Token': process.env.API_TOKEN || ''
    };
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/schedule.json?view=weekly`, { headers });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).view, 'weekly');
      const status = await fetch(`http://127.0.0.1:${port}/api/status`, { headers });
      assert.match((await status.json()).lastError, /final exam tab/);
    } finally {
      await srv.stop();
    }
    const original = saveIngestedSchedule(dataDir, { exams: [exam], examTerm: 'Saved term' });
    const partial = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(partial.ok, false);
    assert.match(partial.error, /final exam tab/);
    assert.equal(partial.store.classes[0].name, 'Portal class');
    assert.deepEqual(partial.store.exams, [exam]);
    assert.equal(partial.store.examTerm, 'Saved term');
    assert.equal(partial.store.lastSuccessAt, original.lastSuccessAt);

    canReadFinals = true;
    const incomplete = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(incomplete.ok, false);
    assert.deepEqual(incomplete.store.exams, [exam]);
    assert.equal(incomplete.store.lastSuccessAt, original.lastSuccessAt);

    let imported;
    const failed = await runPortalSync({ config, secrets: {}, async openBrowser() {
      imported = saveIngestedSchedule(dataDir, { classes: [makeClass('Imported class')] });
      throw new Error('Portal offline');
    } });
    assert.equal(failed.ok, false);
    assert.deepEqual(loadScheduleStore(dataDir), imported);

    finalsComplete = true;
    const superseded = await runPortalSync({ config, secrets: {}, openBrowser(options, run) {
      imported = saveIngestedSchedule(dataDir, { classes: [makeClass('Latest import')] });
      return openBrowser(options, run);
    } });
    assert.equal(superseded.status, 'superseded');
    assert.deepEqual(loadScheduleStore(dataDir), imported);

    const replaced = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(replaced.ok, true);
    assert.equal(replaced.store.examTerm, 'Current term');
    assert.deepEqual(replaced.store.exams, []);

    config.scrape.weeksToCollect = 2;
    const later = offsetCalendarDate(monday, 14);
    const originalEvaluate = page.evaluate.bind(page);
    let nextAvailable = false;
    let switched = false;
    let overlap = false;
    let unreadable = false;
    page.evaluate = async (fn, arg) => {
      if (fn.name === 'scrapePortalOptions') return arg === 'exam' ? null : {
        terms: [{ value: '1', selected: !switched, label: 'HK1/2026-2027' },
          ...(nextAvailable ? [{ value: '2', selected: switched, label: 'HK2/2026-2027' }] : [])],
        weeks: [{ fromIso: switched && !overlap ? later : monday }]
      };
      if (Array.isArray(arg) && arg[0] === 'selectTerm') {
        if (unreadable) return false;
        switched = arg[1] === '2';
        return 'changed';
      }
      if (Array.isArray(arg) && arg[0] === 'jump') return false;
      if (fn.name === 'scrapeWeeklyCalendar' && switched) {
        if (overlap) return {
          from: monday, last: offsetCalendarDate(monday, 6),
          classes: [makeClass('Portal class'), makeClass('Neighbor class')]
        };
        return { from: later, last: offsetCalendarDate(later, 6), classes: [] };
      }
      return originalEvaluate(fn, arg);
    };
    const last = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(last.ok, true);
    assert.equal(last.store.classes[0].name, 'Portal class');
    assert.equal(last.store.weeks.length, 1);
    nextAvailable = true;
    const across = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(across.ok, true);
    assert.deepEqual(across.store.weeks.map(week => week.from), [monday, later]);

    config.scrape.weeksToCollect = 1;
    overlap = true;
    switched = false;
    const merged = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(merged.ok, true);
    assert.deepEqual(merged.store.classes.map(cls => cls.name).sort(), ['Neighbor class', 'Portal class']);
    assert.equal(merged.store.weeks[0].count, 2);

    switched = false;
    unreadable = true;
    const retained = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(retained.code, 'WEEK_INCOMPLETE');
    assert.deepEqual(retained.store.classes.map(cls => cls.name).sort(), ['Neighbor class', 'Portal class']);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('sync: finds December 21–27 in HK2 before advancing beyond the transition', async t => {
  const december = ['2026-12-14', '2026-12-21', '2026-12-28'];
  const [current, transition, later] = december;
  const RealDate = Date;
  const shift = Date.parse('2026-12-14T11:00:00+07:00') - Date.now();
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [RealDate.now() + shift])); }
    static now() { return RealDate.now() + shift; }
  };
  t.after(() => { globalThis.Date = RealDate; });
  const makeClass = (code, date) => ({
    name: code, code, exactDate: date, dayOfWeek: 1, periodStart: code === 'HK2' ? 4 : 1,
    periodEnd: code === 'HK2' ? 6 : 3
  });

  for (const scenario of ['blank', 'gap', 'forward only', 'later HK2', 'HK1 continues', 'stalled']) {
    await t.test(scenario, async t => {
      const dataDir = makeTmpDir();
      t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
      const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 3, collectExams: false } });
      if (scenario === 'stalled') {
        config.scrape.timeoutMs = 25;
        saveIngestedSchedule(dataDir, { classes: [makeClass('Saved HK2', transition)] });
      }
      const dates = {
        '1': scenario === 'gap' ? [current, later] : scenario === 'forward only' ? [current, transition] : december,
        '2': scenario === 'later HK2' ? [later] : scenario === 'gap' || scenario === 'HK1 continues' ?
          [transition, offsetCalendarDate(later, 7)] : [transition, later]
      };
      let term = '1';
      let from = current;
      let stalled = false;
      const page = {
        url() { return this.currentUrl; },
        async goto(url) { this.currentUrl = url; },
        async waitForLoadState() {},
        setDefaultTimeout() {},
        async evaluate(fn, arg) {
          if (fn.name === 'scrapeWeeklyCalendar') {
            if (stalled) return null;
            const classes = term === '1' && from === transition ? [] : [makeClass('HK' + term, from)];
            return { from, last: offsetCalendarDate(from, 6), classes };
          }
          if (fn.name === 'scrapePortalOptions') {
            return {
              terms: ['1', '2'].map(id => ({ value: id, label: 'HK' + id + '/2026-2027', selected: term === id })),
              weeks: term === '2' && scenario === 'forward only' ? [] :
                dates[term].map(date => ({ fromIso: date, value: date })),
              pendingTerm: stalled ? term : ''
            };
          }
          if (Array.isArray(arg) && arg[0] === 'selectTerm') {
            term = arg[1];
            stalled = term === '2' && scenario === 'stalled';
            from = dates[term][0];
            return 'changed';
          }
          if (Array.isArray(arg) && arg[0] === 'selectWeekValue' && dates[term].includes(arg[1])) {
            from = arg[1];
            return 'changed';
          }
          if (arg === 'next' && dates[term][dates[term].indexOf(from) + 1]) {
            from = dates[term][dates[term].indexOf(from) + 1];
            return true;
          }
          return false;
        }
      };
      const openBrowser = (_options, run) => run({
        async newContext() {
          return { async newPage() { return page; }, async storageState() {}, async close() {} };
        }
      });
      const result = await runPortalSync({ config, secrets: {}, openBrowser });
      const codes = date => result.store.classes.filter(cls => cls.exactDate === date).map(cls => cls.code).sort();
      if (scenario === 'stalled') {
        assert.equal(result.code, 'WEEK_INCOMPLETE');
        assert.deepEqual(codes(transition), ['Saved HK2']);
        return;
      }
      assert.deepEqual(result.store.weeks.map(week => week.from), december);
      assert.deepEqual(codes(transition), scenario === 'later HK2' ? [] : ['HK2']);
      assert.deepEqual(codes(later), scenario === 'forward only' ? ['HK2'] :
        dates['2'].includes(later) ? ['HK1', 'HK2'] : ['HK1']);
      if (scenario !== 'forward only') assert.equal(result.ok, true, result.error);

      if (scenario === 'gap') {
        const srv = createEinkServer({
          configPath: path.join(dataDir, 'config.json'),
          cliOverrides: { host: '127.0.0.1', port: 0, dataDir, tz: 'Asia/Ho_Chi_Minh' }
        });
        t.after(() => srv.stop());
        const { port } = await srv.start({ runInitialSync: false });
        const response = await fetch(`http://127.0.0.1:${port}/api/schedule.json?view=weekly&week=1`, {
          headers: { 'X-Device-Token': process.env.DEVICE_TOKEN || '' }
        });
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.title, 'Dec 21-27');
        assert.ok(payload.columns[0].some(slot => slot?.title === 'HK2'));
      }
    });
  }
});

test('extension snapshots import only selected weeks and expose coverage in server status', async t => {
  const dataDir = makeTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const apiToken = process.env.API_TOKEN;
  process.env.API_TOKEN = 'coverage-test';
  t.after(() => {
    if (apiToken === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = apiToken;
  });
  const current = mondayOfIso(vietnamDate());
  const next = offsetCalendarDate(current, 7);
  const later = offsetCalendarDate(current, 14);
  const makeClass = (name, exactDate) => ({ name, exactDate, dayOfWeek: 1, periodStart: 1, periodEnd: 3 });
  saveIngestedSchedule(dataDir, { classes: [makeClass('Kept', current), makeClass('Old', later)] });
  const rawWeeks = [
    { range: { from: next }, classes: [makeClass('Imported', next)] },
    { range: { from: later }, classes: [] },
    { range: { from: current }, classes: [], complete: false }
  ];
  const snapshot = buildEinkSnapshot('classes', rawWeeks, []);
  assert.deepEqual(snapshot.weekStarts, [next, later]);
  assert.equal(buildEinkSnapshot('exams', [], [{ complete: false }]), null);
  assert.deepEqual(buildEinkSnapshot('exams', [], [{ complete: true, termName: 'HK2', exams: [] }]),
    { exams: [], examTerm: 'HK2' });

  const srv = createEinkServer({
    configPath: path.join(dataDir, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
  });
  t.after(() => srv.stop());
  const { port } = await srv.start({ runInitialSync: false });
  const headers = { 'X-Api-Token': 'coverage-test', 'Content-Type': 'application/json' };
  const request = route => `http://127.0.0.1:${port}/api/${route}`;
  const coverage = async () => (await (await fetch(request('status'), { headers })).json()).weeks;
  assert.deepEqual((await coverage()).slice(0, 3).map(week => week.state), ['cached', 'missing', 'cached']);
  const ingest = body => fetch(request('ingest'), { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await ingest({ ...snapshot, weekStarts: [later] })).status, 400);
  assert.equal((await ingest(snapshot)).status, 200);
  assert.deepEqual((await coverage()).slice(0, 3).map(week => [week.state, week.count]),
    [['cached', 1], ['verified', 1], ['empty', 0]]);
  assert.deepEqual(loadScheduleStore(dataDir).classes.map(cls => cls.name), ['Kept', 'Imported']);
  await runPortalSync({
    config: sanitizeConfig({ dataDir }), secrets: {},
    async openBrowser() { throw new Error('Portal unavailable'); }
  });
  assert.deepEqual((await coverage()).slice(0, 3).map(week => week.state), ['cached', 'cached', 'cached']);
});

test('ingest and native payload accept room numbers as text', t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const exam = { name: 'Algorithms', room: 101, start: '2026-12-14T09:00:00', end: '2026-12-14T10:30:00' };
  const lab = { name: 'Lab course', lab: true, dayOfWeek: 1, exactDate: '2026-12-14', periodStart: 7, periodEnd: 9 };
  const saved = saveIngestedSchedule(tmp, { classes: [lab], exams: [exam] });
  assert.equal(saved.classes[0].lab, true);
  assert.equal(saved.exams[0].room, '101');
  assert.throws(() => saveIngestedSchedule(tmp, { exams: [{ ...exam, room: {} }] }), /Exam rooms/);
  assert.throws(() => saveIngestedSchedule(tmp, { exams: [{ ...exam, start: '2026-12-14T10:30' }] }), { status: 400 });
  fs.writeFileSync(path.join(tmp, 'schedule.json'), JSON.stringify({ ...saved, exams: [exam] }));
  const vm = buildViewModel(loadScheduleStore(tmp), DEFAULT_CONFIG, new Date('2026-12-14T08:00:00+07:00'));
  const agenda = JSON.parse(buildStudioPayload(vm, 'agenda', DEFAULT_CONFIG.tz));
  assert.equal(agenda.groups[0].rows[0].room, '101');
  assert.deepEqual(agenda.groups[0].rows.map(row => row.badge), ['E', 'L']);
  const weekly = JSON.parse(buildStudioPayload(vm, 'weekly', DEFAULT_CONFIG.tz));
  assert.equal(weekly.columns[0][0].badge, 'E');
  assert.equal(weekly.columns[0][0].title, 'Algor');
});

test('end-to-end: Playwright 400x300 render + HTTP /api/schedule.bin 200 -> 304 -> override invalidation', async () => {
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const dataDir = path.join(tmp, 'data');
  const prevApi = process.env.API_TOKEN;
  const prevDev = process.env.DEVICE_TOKEN;
  process.env.API_TOKEN = 'test-admin-secret';
  process.env.DEVICE_TOKEN = 'test-device-secret';

  const srv = createEinkServer({
    configPath: cfgPath,
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
  });

  try {
    const addr = await srv.start({ runInitialSync: false });
    const base = `http://127.0.0.1:${addr.port}`;

    // Unauthorized device request must fail 401
    const unauth = await fetch(`${base}/api/schedule.bin`);
    assert.equal(unauth.status, 401);
    const deviceHeaders = { 'X-Device-Token': 'test-device-secret' };
    assert.equal((await fetch(`${base}/api/ready`, { headers: deviceHeaders })).status, 503);

    for (const endpoint of ['schedule.bin', 'schedule.json?view=agenda']) {
      const response = await fetch(`${base}/api/${endpoint}`, { headers: deviceHeaders });
      assert.equal(response.status, 503);
    }

    // Ingest schedule via Bearer API_TOKEN
    const ingestRes = await fetch(`${base}/api/ingest`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer test-admin-secret',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        classes: [{
          name: 'Phương pháp lập trình', code: '501042', dayOfWeek: 2,
          periodStart: 1, periodEnd: 3, room: 'A0403', group: 'Nhóm 04',
          exactDate: '2026-12-08'
        }],
        exams: [{
          name: 'Cấu trúc dữ liệu & Giải thuật', code: '502048', room: 'A0501',
          group: 'Nhóm 01', start: '2026-12-12T08:00:00', end: '2026-12-12T09:30:00', examKind: 'final'
        }]
      })
    });
    assert.equal(ingestRes.status, 200);
    assert.equal((await fetch(`${base}/api/ready`, { headers: deviceHeaders })).status, 200);

    const invalidImport = await fetch(`${base}/api/ingest`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ classes: [{ name: 'Missing period fields' }] })
    });
    assert.equal(invalidImport.status, 400);
    assert.equal(loadScheduleStore(dataDir).classes.length, 1);

    // First ESP32 fetch -> 200 OK, exact 15,000 bytes + ETag + X-Refresh-After
    const r1 = await fetch(`${base}/api/schedule.bin`, {
      headers: { 'X-Device-Token': 'test-device-secret' }
    });
    assert.equal(r1.status, 200);
    const bin1 = Buffer.from(await r1.arrayBuffer());
    assert.equal(bin1.length, 15000);
    const etag1 = r1.headers.get('etag');
    assert.match(etag1, /^"[0-9a-f]{16}"$/);
    const refreshSec = Number(r1.headers.get('x-refresh-after'));
    assert.ok(refreshSec >= 60 && refreshSec <= 28800);

    // Conditional ESP32 fetch -> 304 Not Modified (0-byte body)
    const r2 = await fetch(`${base}/api/schedule.bin`, {
      headers: { 'X-Device-Token': 'test-device-secret', 'If-None-Match': etag1 }
    });
    assert.equal(r2.status, 304);

    // Preview PNG check
    const rPng = await fetch(`${base}/api/preview.png`, {
      headers: { 'X-Device-Token': 'test-device-secret' }
    });
    assert.equal(rPng.status, 200);
    const pngBuf = Buffer.from(await rPng.arrayBuffer());
    assert.equal(pngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const headers = { 'X-Device-Token': 'test-device-secret' };
    const agenda = await fetch(`${base}/api/schedule.bin?view=agenda`, { headers });
    assert.equal(agenda.status, 200);
    assert.equal(agenda.headers.get('x-display-mode'), 'agenda');
    assert.equal((await agenda.arrayBuffer()).byteLength, 15000);
    const switched = { ...headers, 'If-None-Match': agenda.headers.get('etag') };
    const weekly = await fetch(`${base}/api/schedule.bin?view=weekly`, { headers: switched });
    assert.equal(weekly.status, 200);
    assert.equal(weekly.headers.get('x-display-mode'), 'weekly');
    assert.notEqual(weekly.headers.get('etag'), agenda.headers.get('etag'));
    assert.equal((await weekly.arrayBuffer()).byteLength, 15000);
    assert.equal((await fetch(`${base}/api/schedule.bin?view=agenda`, { headers: switched })).status, 304);
    assert.equal((await fetch(`${base}/api/schedule.bin?view=unknown`, { headers })).status, 400);
    const badAt = await fetch(`${base}/api/preview.png?at=not-a-date`, { headers });
    assert.equal(badAt.status, 400);
    assert.equal(badAt.headers.get('x-error-code'), 'BAD_REQUEST');

    // Remote override -> invalidates ETag
    const ov = await fetch(`${base}/api/override`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer test-admin-secret',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ mode: 'note', noteTitle: 'DESK NOTE', noteBody: 'Nộp báo cáo trước 17h!' })
    });
    assert.equal(ov.status, 200);

    const r3 = await fetch(`${base}/api/schedule.bin`, {
      headers: { 'X-Device-Token': 'test-device-secret', 'If-None-Match': etag1 }
    });
    assert.equal(r3.status, 200);
    assert.notEqual(r3.headers.get('etag'), etag1);
    assert.equal(r3.headers.get('x-display-mode'), 'note');
  } finally {
    await srv.stop();
    if (prevApi === undefined) delete process.env.API_TOKEN; else process.env.API_TOKEN = prevApi;
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function sendRawHttpRequest(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write(rawRequest);
    });
    sock.on('data', chunk => chunks.push(chunk));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    sock.on('error', reject);
  });
}

test('security: malformed Host header returns clean response without crashing server', async () => {
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const dataDir = path.join(tmp, 'data');
  const srv = createEinkServer({
    configPath: cfgPath,
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
  });

  try {
    const addr = await srv.start({ runInitialSync: false });
    const rawResp = await sendRawHttpRequest(
      addr.port,
      'GET /api/health HTTP/1.1\r\nHost: [invalid:host:header\r\nConnection: close\r\n\r\n'
    );
    assert.match(rawResp, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(rawResp, /"ok":true/);

    // Verify server stays alive and handles normal requests after malformed Host
    const followUp = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    assert.equal(followUp.status, 200);
  } finally {
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('POST /api/config preserves display settings and reschedules sync, and firmware serves an image identifier', async t => {
  const setInterval = globalThis.setInterval;
  const clearInterval = globalThis.clearInterval;
  const timers = new Map();
  t.mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
    const timer = setInterval(fn, ms, ...args);
    timers.set(timer, ms);
    return timer;
  });
  t.mock.method(globalThis, 'clearInterval', timer => {
    timers.delete(timer);
    clearInterval(timer);
  });
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const outsideBin = path.join(tmp, 'outside-secret.bin');
  fs.writeFileSync(outsideBin, Buffer.from('SECRET_OUTSIDE'));
  const validBin = path.join(dataDir, 'firmware.bin');
  fs.writeFileSync(validBin, Buffer.from('VALID_FIRMWARE_BYTES'));

  const customBlacklist = [
    { match: '000000', name: 'Lịch học Tiếng Anh dự kiến' },
    { match: '501042', name: 'Custom Blacklisted Course' }
  ];
  persistConfig(cfgPath, {
    ...DEFAULT_CONFIG,
    dataDir,
    display: { ...DEFAULT_CONFIG.display, language: 'vi', blacklist: customBlacklist }
  });

  const prevApi = process.env.API_TOKEN;
  const prevDev = process.env.DEVICE_TOKEN;
  const prevInterval = process.env.SYNC_INTERVAL_MINUTES;
  delete process.env.SYNC_INTERVAL_MINUTES;
  process.env.API_TOKEN = 'cfg-admin-secret';
  process.env.DEVICE_TOKEN = 'cfg-device-secret';

  const srv = createEinkServer({
    configPath: cfgPath,
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
  });

  try {
    const addr = await srv.start({ runInitialSync: false });
    const initialTimer = [...timers].find(([, ms]) => ms === 180 * 60000)?.[0];
    assert.ok(initialTimer);
    const base = `http://127.0.0.1:${addr.port}`;
    const apiHeaders = {
      'Authorization': 'Bearer cfg-admin-secret',
      'Content-Type': 'application/json'
    };

    // Partial display patch must deep-merge and preserve display.blacklist
    const patchRes = await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ scrape: { intervalMinutes: 30 }, display: { language: 'en' }, firmware: { version: '2.1.0' } })
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.config.display.language, 'en');
    assert.equal(patchJson.config.firmware.version, '2.1.0');
    assert.equal(timers.has(initialTimer), false);
    assert.ok([...timers.values()].includes(30 * 60000));
    assert.deepEqual(
      patchJson.config.display.blacklist.map(b => b.match),
      ['000000', '501042']
    );

    // Reject immutable keys: host, port, dataDir, firmware.binPath
    for (const forbidden of [
      { host: '0.0.0.0' },
      { port: 9999 },
      { dataDir: tmp },
      { firmware: { binPath: outsideBin } },
      { firmware: { version: '2.2.0', binPath: '../outside-secret.bin' } }
    ]) {
      const badRes = await fetch(`${base}/api/config`, {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify(forbidden)
      });
      assert.equal(badRes.status, 403, `expected 403 for ${JSON.stringify(forbidden)}`);
    }

    // Verify valid firmware.bin inside dataDir is served (200)
    const fwOk = await fetch(`${base}/api/firmware.bin`, {
      headers: { 'X-Device-Token': 'cfg-device-secret' }
    });
    assert.equal(fwOk.status, 200);
    const firmware = Buffer.from(await fwOk.arrayBuffer());
    assert.equal(firmware.toString('utf8'), 'VALID_FIRMWARE_BYTES');
    assert.equal(fwOk.headers.get('x-firmware-version'), '2.1.0');
    assert.equal(fwOk.headers.get('etag'), '"' + createHash('sha256').update(firmware).digest('hex') + '"');

    // Even if config.json on disk contains an escaping firmware.binPath, GET /api/firmware.bin must reject 403
    for (const escapePath of ['../outside-secret.bin', outsideBin]) {
      const onDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      onDisk.firmware.binPath = escapePath;
      fs.writeFileSync(cfgPath, JSON.stringify(onDisk, null, 2));

      const fwBad = await fetch(`${base}/api/firmware.bin`, {
        headers: { 'X-Device-Token': 'cfg-device-secret' }
      });
      assert.equal(fwBad.status, 403, `expected 403 for firmware.binPath=${escapePath}`);
    }
  } finally {
    await srv.stop();
    if (prevApi === undefined) delete process.env.API_TOKEN; else process.env.API_TOKEN = prevApi;
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
    if (prevInterval === undefined) delete process.env.SYNC_INTERVAL_MINUTES; else process.env.SYNC_INTERVAL_MINUTES = prevInterval;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('security: GET /api/status requires auth when DEVICE_TOKEN or API_TOKEN is set while /api/health stays open', async () => {
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const dataDir = path.join(tmp, 'data');
  const prevApi = process.env.API_TOKEN;
  const prevDev = process.env.DEVICE_TOKEN;

  try {
    // Case 1: both tokens set
    process.env.API_TOKEN = 'status-api-secret';
    process.env.DEVICE_TOKEN = 'status-dev-secret';
    const srvBoth = createEinkServer({
      configPath: cfgPath,
      cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
    });
    try {
      const addr = await srvBoth.start({ runInitialSync: false });
      const base = `http://127.0.0.1:${addr.port}`;

      assert.equal((await fetch(`${base}/api/health`)).status, 200);
      assert.equal((await fetch(`${base}/api/status`)).status, 401);
      assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-Device-Token': 'wrong' } })).status, 401);
      assert.equal((await fetch(`${base}/api/status`, { headers: { 'X-Device-Token': 'status-dev-secret' } })).status, 200);
      assert.equal((await fetch(`${base}/api/status`, { headers: { 'Authorization': 'Bearer status-api-secret' } })).status, 200);
    } finally {
      await srvBoth.stop();
    }

    // Case 2: only API_TOKEN set (DEVICE_TOKEN unset) must STILL require auth on /api/status
    process.env.API_TOKEN = 'only-api-secret';
    delete process.env.DEVICE_TOKEN;
    const srvApiOnly = createEinkServer({
      configPath: cfgPath,
      cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
    });
    try {
      const addr = await srvApiOnly.start({ runInitialSync: false });
      const base = `http://127.0.0.1:${addr.port}`;

      assert.equal((await fetch(`${base}/api/health`)).status, 200);
      assert.equal((await fetch(`${base}/api/status`)).status, 401);
      assert.equal((await fetch(`${base}/api/status`, { headers: { 'Authorization': 'Bearer only-api-secret' } })).status, 200);
    } finally {
      await srvApiOnly.stop();
    }

    // Verify docker-compose.yml defaults BIND_HOST to 127.0.0.1
    const composeSrc = fs.readFileSync(path.join(__dirname, 'docker-compose.yml'), 'utf8');
    assert.match(composeSrc, /\$\{BIND_HOST:-127\.0\.0\.1\}/);
  } finally {
    if (prevApi === undefined) delete process.env.API_TOKEN; else process.env.API_TOKEN = prevApi;
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scraper: ensureAuthenticated aborts on CAPTCHA/origin mismatch and checks detectPortalLoginError', async () => {
  const tmp = makeTmpDir();
  const debugPng = path.join(tmp, 'debug-login.png');

  function makeMockPage({ portalUrl = 'https://stdportal.tdtu.edu.vn/Login', loginStatus, loginError = false,
    stillOnLogin = false, followSignIn = false }) {
    let currentUrl = '';
    let locatorCalls = 0;
    const page = {
      async goto(target) {
        currentUrl = target.includes('stdportal') ? portalUrl : target;
      },
      async waitForLoadState() {},
      async waitForTimeout() {},
      url() { return currentUrl; },
      locator() {
        locatorCalls++;
        throw new Error('locator should not be called');
      },
      async screenshot({ path: p }) {
        fs.writeFileSync(p, Buffer.from('PNG'));
      },
      async evaluate(fn, arg) {
        const src = String(fn);
        if (src.includes('scrapeWeeklyCalendar')) return null;
        if (src.includes('useTimetableControl') && arg === 'signInLink' && followSignIn) {
          currentUrl = new URL('Login/Index', portalUrl).href;
          return true;
        }
        if (src.includes('fillAndSubmitPortalLogin')) {
          if (followSignIn) assert.match(currentUrl, /\/Login\/Index$/);
          assert.deepEqual(arg, ['52000001', 'secret-pass', DEFAULT_CONFIG.scrape.loginSelectors]);
          return { status: loginStatus };
        }
        if (src.includes('detectPortalLoginError')) return loginError;
        if (src.includes('useTimetableControl') && arg === 'signIn') {
          return page._signInChecks++ === 0 ? true : stillOnLogin;
        }
        return false;
      },
      _signInChecks: 0,
      get locatorCalls() { return locatorCalls; }
    };
    return page;
  }

  try {
    const captchaPage = makeMockPage({ loginStatus: 'captcha_or_mfa' });
    await assert.rejects(
      ensureAuthenticated({}, captchaPage, {
        user: '52000001', pass: 'secret-pass', selectors: DEFAULT_CONFIG.scrape.loginSelectors, timeoutMs: 5000, debugPng
      }),
      err => err?.code === 'CAPTCHA_BLOCKED'
    );
    assert.equal(captchaPage.locatorCalls, 0);

    const originPage = makeMockPage({ loginStatus: 'origin_mismatch' });
    await assert.rejects(
      ensureAuthenticated({}, originPage, {
        user: '52000001', pass: 'secret-pass', selectors: DEFAULT_CONFIG.scrape.loginSelectors, timeoutMs: 5000, debugPng
      }),
      err => err?.code === 'ORIGIN_MISMATCH'
    );
    assert.equal(originPage.locatorCalls, 0);

    const wrongHostFallback = makeMockPage({ portalUrl: 'https://evil.example/Login', loginStatus: 'form_not_found' });
    await assert.rejects(
      ensureAuthenticated({}, wrongHostFallback, {
        user: '52000001', pass: 'secret-pass', selectors: DEFAULT_CONFIG.scrape.loginSelectors, timeoutMs: 5000, debugPng
      }),
      err => err?.code === 'ORIGIN_MISMATCH'
    );
    assert.equal(wrongHostFallback.locatorCalls, 0);

    const root = makeMockPage({
      portalUrl: 'https://stdportal.tdtu.edu.vn/', followSignIn: true, loginStatus: 'submitted'
    });
    const afterLogin = await ensureAuthenticated({}, root, {
      user: '52000001', pass: 'secret-pass', selectors: DEFAULT_CONFIG.scrape.loginSelectors, timeoutMs: 5000, debugPng
    });
    assert.equal(afterLogin.schedulePageHandle, root);

    const badCredsPage = makeMockPage({ loginStatus: 'submitted', loginError: true, stillOnLogin: false });
    await assert.rejects(
      ensureAuthenticated({}, badCredsPage, {
        user: '52000001', pass: 'secret-pass', selectors: DEFAULT_CONFIG.scrape.loginSelectors, timeoutMs: 5000, debugPng
      }),
      err => err?.code === 'LOGIN_FAILED'
    );
    assert.ok(fs.existsSync(debugPng), 'debug-login.png should be saved on login failure');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scraper: waits for the portal menu and follows the timetable handoff', async () => {
  const portalUrl = 'https://stdportal.tdtu.edu.vn/';
  const scheduleUrl = 'https://lichhoc-lichthi.tdtu.edu.vn/tkb2.aspx';
  const surveyUrl = 'https://teaching-quality-survey.tdtu.edu.vn/';
  for (const destination of ['same tab', 'popup', 'survey']) {
    let checks = 0;
    let expanded = false;
    let clicks = 0;
    let navigationChecks = 0;
    const page = {
      url: () => destination === 'same tab' && navigationChecks >= 2 ? scheduleUrl : portalUrl,
      async goto() {},
      async waitForLoadState() {},
      async evaluate(fn, action) {
        assert.equal(fn.name, 'useTimetableControl');
        if (action === 'signIn') return ++checks === 1 ? null : false;
        if (action === 'training') return expanded = true;
        if (action === 'portal' && expanded) return ++clicks === 1;
        return false;
      }
    };
    const popup = { url: () => navigationChecks < 2 ? portalUrl : destination === 'survey' ? surveyUrl : scheduleUrl };
    const context = {
      pages() {
        if (clicks) navigationChecks++;
        return clicks && destination !== 'same tab'
          ? [page, { url: () => 'about:blank' }, popup]
          : [page];
      }
    };
    const auth = ensureAuthenticated(context, page, { user: 'test', pass: 'test', timeoutMs: 3000 });
    if (destination === 'survey') {
      await assert.rejects(auth, { code: 'SURVEY_BLOCKED' });
    } else {
      assert.equal((await auth).schedulePageHandle, destination === 'popup' ? popup : page);
    }
    assert.equal(checks, 2);
    assert.equal(clicks, 1);
  }
});

test('cli: override and config set do not bake PORT/DATA_DIR env vars or transient CLI flags into config.json', () => {
  const tmp = makeTmpDir();
  const cfgPath = path.join(tmp, 'config.json');
  const envDataDir = path.join(tmp, 'env-data-dir');
  const flagDataDir = path.join(tmp, 'flag-data-dir');
  const cliPath = path.join(__dirname, 'cli.mjs');

  try {
    const childEnv = {
      ...process.env,
      PORT: '9000',
      HOST: '10.0.0.1',
      DATA_DIR: envDataDir,
      DISPLAY_LANGUAGE: 'en'
    };

    execFileSync(
      process.execPath,
      [cliPath, '--config', cfgPath, '--port', '7777', '--data-dir', flagDataDir, '--lang', 'en', 'override', 'exams'],
      { env: childEnv, stdio: 'pipe' }
    );

    const afterOverride = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(afterOverride.override.mode, 'exams');
    assert.equal(afterOverride.port, DEFAULT_CONFIG.port);
    assert.equal(afterOverride.host, DEFAULT_CONFIG.host);
    assert.notEqual(afterOverride.dataDir, envDataDir);
    assert.notEqual(afterOverride.dataDir, flagDataDir);
    assert.equal(afterOverride.display.language, DEFAULT_CONFIG.display.language);

    execFileSync(
      process.execPath,
      [cliPath, '--config', cfgPath, '--port', '7777', '--data-dir', flagDataDir, 'config', 'set', 'display.language', 'en'],
      { env: childEnv, stdio: 'pipe' }
    );

    const afterSet = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(afterSet.display.language, 'en');
    assert.equal(afterSet.override.mode, 'exams');
    assert.equal(afterSet.port, DEFAULT_CONFIG.port);
    assert.equal(afterSet.host, DEFAULT_CONFIG.host);
    assert.notEqual(afterSet.dataDir, envDataDir);

    const damaged = '{"firmware":{"version":"2.5.0"},"display":';
    fs.writeFileSync(cfgPath, damaged);
    assert.throws(() => execFileSync(process.execPath, [cliPath, '--config', cfgPath, 'override', 'note'], {
      env: childEnv, stdio: 'pipe'
    }), /Cannot read config/);
    assert.equal(fs.readFileSync(cfgPath, 'utf8'), damaged);
    assert.notEqual(afterSet.dataDir, flagDataDir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('studio: a class spanning shifts fills both weekly slots and displays the shift range in Agenda', () => {
  const classes = [{
    name: 'Tổ chức máy tính',
    engName: 'Computer Organisation',
    exactDate: '2026-12-13',
    periodStart: 1,
    periodEnd: 6,
    room: 'E0512'
  }];
  const morning = buildViewModel({ classes }, DEFAULT_CONFIG, new Date('2026-12-13T07:30:00+07:00'));
  const transition = buildViewModel({ classes }, DEFAULT_CONFIG, new Date('2026-12-13T09:29:00+07:00'));
  assert.equal(transition.refreshAfterSec, 60);
  const morningWeekly = JSON.parse(buildStudioPayload(morning, 'weekly', DEFAULT_CONFIG.tz));
  assert.deepEqual(morningWeekly.columns[6], [
    { title: 'CO', room: 'E0512', active: true, code: false, overflow: 0 },
    { title: 'CO', room: 'E0512', active: false, code: false, overflow: 0 },
    null, null, null
  ]);

  const lateMorning = buildViewModel({ classes }, DEFAULT_CONFIG, new Date('2026-12-13T10:00:00+07:00'));
  const lateWeekly = JSON.parse(buildStudioPayload(lateMorning, 'weekly', DEFAULT_CONFIG.tz));
  assert.deepEqual(lateWeekly.columns[6].slice(0, 2).map(slot => slot.active), [false, true]);

  const agenda = JSON.parse(buildStudioPayload(morning, 'agenda', DEFAULT_CONFIG.tz));
  assert.equal(agenda.groups[0].rows[0].session, 'SHFT 1-2');
  assert.match(renderStudio(morning, 'agenda', DEFAULT_CONFIG.tz), /<span>SHFT 1-2 · NOW<\/span>/);
});

test('server: ?week=<offset> shifts weekly schedule grid, clears selectedDay, and rejects invalid offsets', async t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const prevDev = process.env.DEVICE_TOKEN;
  process.env.DEVICE_TOKEN = 'week-test-token';
  const RealDate = Date;
  let fixedNow = Date.parse('2026-12-12T08:00:00+07:00');
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
  };
  const srv = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp, tz: 'Asia/Ho_Chi_Minh' }
  });
  try {
    const { port } = await srv.start({ runInitialSync: false });
    saveIngestedSchedule(tmp, {
      classes: [
        { name: 'This Week', engName: 'This Week Class', exactDate: '2026-12-12', dayOfWeek: 6, periodStart: 1, periodEnd: 3, room: 'A101' },
        { name: 'Next Week', engName: 'Next Week Class', exactDate: '2026-12-14', dayOfWeek: 1, periodStart: 1, periodEnd: 3, room: 'E0512' }
      ]
    });
    const base = `http://127.0.0.1:${port}`;
    const headers = { 'X-Device-Token': 'week-test-token' };

    const week0 = await fetch(`${base}/api/schedule.json?view=weekly&week=0`, { headers });
    const week1 = await fetch(`${base}/api/schedule.json?view=weekly&week=1`, { headers });
    assert.equal(week0.status, 200);
    assert.equal(week1.status, 200);
    assert.notEqual(week1.headers.get('etag'), week0.headers.get('etag'));

    const week0Json = await week0.json();
    const week1Json = await week1.json();
    assert.equal(week0Json.selectedDay, 5);
    assert.equal(week1Json.selectedDay, -1);
    assert.equal(week1Json.count, 'Next Week');
    assert.equal(week1Json.title, 'Dec 14-20');
    assert.equal(week1Json.columns[0][0].room, 'E0512');
    assert.equal(week1Json.columns[0][0].active, false);

    const laterWeek = `${base}/api/schedule.json?view=weekly&week=2`;
    const unavailable = await (await fetch(laterWeek, { headers })).json();
    assert.equal(unavailable.count, 'No week data');
    const saved = loadScheduleStore(tmp);
    saved.weeks = [{ from: '2026-12-21', last: '2026-12-27', count: 0 }];
    fs.writeFileSync(path.join(tmp, 'schedule.json'), JSON.stringify(saved));
    const knownEmpty = await (await fetch(laterWeek, { headers })).json();
    assert.deepEqual(knownEmpty.columns, unavailable.columns);
    assert.equal(knownEmpty.count, '+2 Weeks');

    for (const bad of ['-1', 'abc', '12']) {
      assert.equal((await fetch(`${base}/api/schedule.json?view=weekly&week=${bad}`, { headers })).status, 400);
    }

    const bin0 = await fetch(`${base}/api/schedule.bin?view=weekly&week=0`, { headers });
    const bin1 = await fetch(`${base}/api/schedule.bin?view=weekly&week=1`, { headers });
    assert.equal(bin0.status, 200);
    assert.equal(bin1.status, 200);
    assert.equal((await bin1.arrayBuffer()).byteLength, 15000);
    assert.notEqual(bin1.headers.get('etag'), bin0.headers.get('etag'));
    fixedNow = Date.parse('2026-12-13T23:59:55+07:00');
    const beforeRollover = await fetch(`${base}/api/schedule.json?view=weekly&week=1`, { headers });
    assert.equal(beforeRollover.headers.get('x-week-rollover-after'), '5');
    await beforeRollover.json();
  } finally {
    globalThis.Date = RealDate;
    await srv.stop();
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
  }
});

test('unreadable schedules are never replaced on import or sync', async t => {
  const dataDir = makeTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'schedule.json');
  const invalidExam = { name: 'Exam', start: '2026-02-30T08:00:00' };
  for (const data of ['{', '{}', JSON.stringify({ classes: [], exams: [invalidExam] }),
    JSON.stringify({ classes: [], exams: [], weeks: [{}] }), '{"classes":[null],"exams":[]}']) {
    fs.writeFileSync(file, data);
    assert.throws(() => saveIngestedSchedule(dataDir, { classes: [] }), { status: 503 });
    await assert.rejects(runPortalSync({ config: { dataDir } }), { status: 503 });
    assert.equal(fs.readFileSync(file, 'utf8'), data);
  }
});

test('a running exam takes priority over overlapping classes in both views', () => {
  const lesson = { name: 'Class', exactDate: '2026-12-14', periodStart: 1, periodEnd: 3 };
  const exams = [{ name: 'Exam', start: '2026-12-14T07:30:00', end: '2026-12-14T08:30:00' }];
  const vm = buildViewModel({ classes: Array(4).fill(lesson), exams }, DEFAULT_CONFIG, new Date('2026-12-14T07:40:00+07:00'));
  const agenda = JSON.parse(buildStudioPayload(vm, 'agenda', DEFAULT_CONFIG.tz));
  const weekly = JSON.parse(buildStudioPayload(vm, 'weekly', DEFAULT_CONFIG.tz));
  for (const rows of [agenda.groups[0].rows, weekly.columns[0]]) {
    assert.deepEqual(rows.filter(row => row?.active).map(row => row.badge), ['E']);
  }
});

test('security: admin POST routes require API_TOKEN and reject DEVICE_TOKEN or unset API_TOKEN', async t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const prevApi = process.env.API_TOKEN;
  const prevDev = process.env.DEVICE_TOKEN;
  t.after(() => {
    if (prevApi === undefined) delete process.env.API_TOKEN; else process.env.API_TOKEN = prevApi;
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
  });

  process.env.API_TOKEN = 'admin-secret';
  process.env.DEVICE_TOKEN = 'device-secret';
  const srv = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp }
  });
  const { port } = await srv.start({ runInitialSync: false });
  t.after(() => srv.stop());
  const base = `http://127.0.0.1:${port}`;
  const endpoints = ['/api/sync', '/api/override', '/api/config', '/api/ingest'];

  for (const endpoint of endpoints) {
    for (const headers of [
      { 'Content-Type': 'application/json' },
      { 'Content-Type': 'application/json', 'Authorization': 'Bearer wrong-token' },
      { 'Content-Type': 'application/json', 'X-Device-Token': 'device-secret' }
    ]) {
      const res = await fetch(`${base}${endpoint}`, { method: 'POST', headers, body: '{}' });
      assert.equal(res.status, 401, `${endpoint} must reject ${JSON.stringify(headers)}`);
    }
  }

  delete process.env.API_TOKEN;
  const srvNoApi = createEinkServer({
    configPath: path.join(tmp, 'config.json'),
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir: tmp }
  });
  const addr2 = await srvNoApi.start({ runInitialSync: false });
  t.after(() => srvNoApi.stop());
  for (const endpoint of endpoints) {
    const res = await fetch(`http://127.0.0.1:${addr2.port}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer admin-secret' },
      body: '{}'
    });
    assert.equal(res.status, 401, `${endpoint} must reject when API_TOKEN is unset`);
  }
});

test('sync: recovers from corrupt auth-state.json and handles semester-break weeks without stepping back', async t => {
  const dataDir = makeTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const authPath = path.join(dataDir, 'auth-state.json');
  fs.writeFileSync(authPath, '{corrupt');

  const today = vietnamDate();
  const monday = mondayOfIso(today);
  const prevWeek = offsetCalendarDate(monday, -7);
  const nextTermWeek = offsetCalendarDate(monday, 7);
  const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 1, collectExams: false } });

  for (const scenario of ['from-prev-term', 'already-next-term', 'invalid-origins', 'invalid-cookie']) {
    if (scenario === 'invalid-origins') {
      fs.writeFileSync(authPath, '{"cookies":[],"origins":"bad"}');
    }
    if (scenario === 'invalid-cookie') fs.writeFileSync(authPath, '{"cookies":[{}],"origins":[]}');
    let switched = scenario !== 'from-prev-term';
    let receivedStorageState = 'unset';
    let authExistsAtLaunch = true;
    const page = {
      currentUrl: '',
      async goto(url) { this.currentUrl = url; },
      url() { return this.currentUrl; },
      async waitForLoadState() {},
      setDefaultTimeout() {},
      async evaluate(fn, arg) {
        if (fn.name === 'scrapeWeeklyCalendar') {
          const from = switched ? nextTermWeek : prevWeek;
          return {
            from,
            last: offsetCalendarDate(from, 6),
            classes: [{ name: 'Next Term Class', code: '501042', dayOfWeek: 1, exactDate: from, periodStart: 1, periodEnd: 3 }]
          };
        }
        if (fn.name === 'scrapePortalOptions') {
          return {
            terms: [
              { value: '1', selected: !switched, label: 'HK1/2026-2027' },
              { value: '2', selected: switched, label: 'HK2/2026-2027' }
            ],
            weeks: [{ fromIso: switched ? nextTermWeek : prevWeek }]
          };
        }
        if (Array.isArray(arg) && arg[0] === 'selectTerm') {
          switched = arg[1] === '2';
          return 'changed';
        }
        if (Array.isArray(arg) && arg[0] === 'jump') return false;
        assert.fail(`Unexpected evaluate call in ${scenario}: ${fn.name} ${JSON.stringify(arg)}`);
      }
    };
    const openBrowser = (_opts, run) => run({
      async newContext(ctxOpts) {
        if (scenario === 'invalid-cookie' && ctxOpts.storageState) {
          throw new Error('browser.newContext: storageState.cookies[0].name: expected string, got undefined');
        }
        receivedStorageState = ctxOpts.storageState;
        authExistsAtLaunch = fs.existsSync(authPath);
        return {
          async newPage() { return page; },
          async storageState() { return { cookies: [{ name: 'sid', value: 'ok' }], origins: [] }; },
          async close() {}
        };
      }
    });

    const res = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(res.ok, true, `${scenario}: ${res.error}`);
    assert.deepEqual(res.store.weeks.map(w => w.from), [nextTermWeek]);
    if (scenario !== 'already-next-term') {
      assert.equal(receivedStorageState, undefined, `${scenario}: auth-state.json should be ignored`);
      assert.equal(authExistsAtLaunch, false, `${scenario}: auth-state.json should be unlinked`);
      assert.deepEqual(JSON.parse(fs.readFileSync(authPath, 'utf8')).cookies[0].name, 'sid');
    } else {
      assert.equal(receivedStorageState?.cookies?.[0]?.name, 'sid');
    }
  }
});

test('sync: exam term changes wait for fresh cards and prefer upcoming exams', async t => {
  const dataDir = makeTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 1 } });
  const today = vietnamDate();
  const monday = mondayOfIso(today);
  const terms = [
    { value: '1', label: 'HK1/2026-2027' },
    { value: '2', label: 'HK2/2026-2027', selected: true },
    { value: '3', label: 'HK3/2026-2027' }
  ];
  const switched = [];
  const readTabs = [];
  let selected, rendered, pendingReads;
  let upcoming = '3';
  let unreadable = false;
  const page = {
    async goto(url) {
      this.currentUrl = url;
      selected = rendered = '2';
      pendingReads = 0;
    },
    url() { return this.currentUrl; },
    async waitForLoadState() {},
    setDefaultTimeout() {},
    async evaluate(fn, arg) {
      switch (fn.name) {
        case 'scrapeWeeklyCalendar':
          return { from: monday, last: offsetCalendarDate(monday, 6), classes: [] };
        case 'scrapePortalOptions':
          return arg === 'exam' ? { terms } : null;
        case 'useExamTermControl':
          selected = arg;
          switched.push(arg);
          pendingReads = 1;
          return 'changed';
        case 'useExamTabControl':
          readTabs.push([selected, rendered]);
          return 'active';
        case 'scrapeExamSchedule': {
          if (rendered !== selected && pendingReads-- === 0) rendered = selected;
          const examDate = offsetCalendarDate(today, rendered === upcoming ? 1 : -1);
          return {
            termId: selected, termName: terms.find(term => term.value === selected).label,
            pendingTerm: selected === rendered ? '' : selected,
            availableTabs: ['0'], kind: 'midterm', complete: !unreadable,
            exams: [{ name: 'Exam from term ' + rendered, code: '501042', start: examDate + 'T08:00:00', duration: 90 }]
          };
        }
        default:
          assert.fail('Unexpected browser action ' + fn.name);
      }
    }
  };
  const openBrowser = (_opts, run) => run({
    async newContext() {
      return { async newPage() { return page; }, async storageState() {}, async close() {} };
    }
  });
  const sync = () => runPortalSync({ config, secrets: {}, openBrowser });
  const future = await sync();
  assert.equal(future.ok, true);
  assert.deepEqual(switched, ['1', '2', '3']);
  assert.deepEqual(readTabs, [['1', '1'], ['2', '2'], ['3', '3']]);
  assert.equal(future.store.exams[0].name, 'Exam from term 3');
  assert.equal(future.store.examTerm, terms[2].label);

  upcoming = '';
  const fallback = await sync();
  assert.equal(fallback.store.exams[0].name, 'Exam from term 2');
  unreadable = true;
  const failed = await sync();
  assert.equal(failed.code, 'EXAM_FAILED');
  assert.deepEqual(failed.store.exams, fallback.store.exams);
});

test('template: footer renders lastSuccessAt in Vietnam timezone instead of UTC', () => {
  const vm = buildViewModel(
    { classes: [], exams: [], lastSuccessAt: '2026-12-12T19:00:00.000Z', syncStatus: 'ok' },
    DEFAULT_CONFIG,
    new Date('2026-12-13T03:00:00+07:00')
  );
  const html = renderHtml(vm, DEFAULT_CONFIG.display);
  assert.match(html, /TDTU · 12-13 02:00/);
  assert.doesNotMatch(html, /12-12 19:00/);
});

test('cli: override and config set honor CONFIG_PATH from --env file', () => {
  const tmp = makeTmpDir();
  try {
    const cfgPath = path.join(tmp, 'custom-config.json');
    const envPath = path.join(tmp, 'custom.env');
    fs.writeFileSync(envPath, `CONFIG_PATH=${cfgPath}\n`);
    const cliPath = path.join(__dirname, 'cli.mjs');
    const cleanEnv = { ...process.env };
    delete cleanEnv.CONFIG_PATH;
    delete cleanEnv.DATA_DIR;

    execFileSync(process.execPath, [cliPath, '--env', envPath, 'override', 'exams'], { env: cleanEnv, stdio: 'pipe' });
    execFileSync(process.execPath, [cliPath, '--env', envPath, 'config', 'set', 'display.language', 'en'], { env: cleanEnv, stdio: 'pipe' });

    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(saved.override.mode, 'exams');
    assert.equal(saved.display.language, 'en');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('server: structured error codes, Retry-After, ASCII header sanitization, and sync warning headers', async t => {
  const tmp = makeTmpDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cfgPath = path.join(tmp, 'config.json');
  const dataDir = path.join(tmp, 'data');
  const prevDev = process.env.DEVICE_TOKEN;
  const prevApi = process.env.API_TOKEN;
  process.env.DEVICE_TOKEN = 'err-device-secret';
  process.env.API_TOKEN = 'err-api-secret';
  t.after(() => {
    if (prevDev === undefined) delete process.env.DEVICE_TOKEN; else process.env.DEVICE_TOKEN = prevDev;
    if (prevApi === undefined) delete process.env.API_TOKEN; else process.env.API_TOKEN = prevApi;
  });

  const srv = createEinkServer({
    configPath: cfgPath,
    cliOverrides: { host: '127.0.0.1', port: 0, dataDir, tz: 'Asia/Ho_Chi_Minh' }
  });
  const { port } = await srv.start({ runInitialSync: false });
  t.after(() => srv.stop());

  assert.equal(srv.server.headersTimeout, 15_000);
  assert.equal(srv.server.keepAliveTimeout, 10_000);

  const base = `http://127.0.0.1:${port}`;
  const devHeaders = { 'X-Device-Token': 'err-device-secret' };
  const apiHeaders = { 'Authorization': 'Bearer err-api-secret', 'Content-Type': 'application/json' };

  // 1. 401 on /api/schedule.json sets X-Error-Code: AUTH_FAILED, X-Error-Message, and { ok: false, code, error }
  const unauth = await fetch(`${base}/api/schedule.json?view=agenda`);
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('x-error-code'), 'AUTH_FAILED');
  assert.equal(unauth.headers.get('x-error-message'), 'Unauthorized device token');
  assert.deepEqual(await unauth.json(), {
    ok: false,
    error: 'Unauthorized device token',
    code: 'AUTH_FAILED'
  });

  // 2. 503 AWAITING_SYNC before first sync with Retry-After: 30 (and /api/ready 503 AWAITING_SYNC Retry-After: 60)
  const awaiting = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(awaiting.status, 503);
  assert.equal(awaiting.headers.get('x-error-code'), 'AWAITING_SYNC');
  assert.equal(awaiting.headers.get('retry-after'), '30');
  assert.equal((await awaiting.json()).code, 'AWAITING_SYNC');

  const readyAwaiting = await fetch(`${base}/api/ready`, { headers: devHeaders });
  assert.equal(readyAwaiting.status, 503);
  assert.equal(readyAwaiting.headers.get('x-error-code'), 'AWAITING_SYNC');
  assert.equal(readyAwaiting.headers.get('retry-after'), '60');

  // 3. Blocked portal sync with no saved schedule and Vietnamese diacritics + control chars in lastError
  const scheduleFile = path.join(dataDir, 'schedule.json');
  const blockedStore = {
    ...loadScheduleStore(dataDir),
    syncStatus: 'blocked',
    lastError: 'Cổng đăng nhập yêu cầu\r\nCAPTCHA\tđặc biệt — vui lòng kiểm tra lại hệ thống TDTU ngay bây giờ!',
    lastErrorCode: 'CAPTCHA_BLOCKED',
    lastAttemptAt: new Date().toISOString()
  };
  fs.writeFileSync(scheduleFile, JSON.stringify(blockedStore));

  const blockedRes = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(blockedRes.status, 503);
  assert.equal(blockedRes.headers.get('x-error-code'), 'PORTAL_BLOCKED');
  assert.equal(blockedRes.headers.get('retry-after'), '300');
  const blockedMsg = blockedRes.headers.get('x-error-message');
  assert.ok(blockedMsg && blockedMsg.length <= 64, `expected <=64 chars, got ${blockedMsg?.length}`);
  assert.match(blockedMsg, /^[\x20-\x7E]+$/);
  assert.doesNotMatch(blockedMsg, /[\r\n]/);
  assert.equal(blockedMsg, 'Cong dang nhap yeu cau CAPTCHA dac biet vui long kiem tra lai he');
  const blockedJson = await blockedRes.json();
  assert.equal(blockedJson.ok, false);
  assert.equal(blockedJson.code, 'PORTAL_BLOCKED');

  const readyBlocked = await fetch(`${base}/api/ready`, { headers: devHeaders });
  assert.equal(readyBlocked.status, 503);
  assert.equal(readyBlocked.headers.get('x-error-code'), 'PORTAL_BLOCKED');

  // Also check /api/status exposes lastErrorCode
  const statusBlocked = await fetch(`${base}/api/status`, { headers: devHeaders });
  assert.equal(statusBlocked.status, 200);
  assert.equal((await statusBlocked.json()).lastErrorCode, 'CAPTCHA_BLOCKED');

  // Error sync with no saved schedule -> 503 SYNC_FAILED Retry-After: 120
  fs.writeFileSync(scheduleFile, JSON.stringify({
    ...loadScheduleStore(dataDir),
    syncStatus: 'error',
    lastError: 'Portal timeout',
    lastErrorCode: 'NAV_FAILED'
  }));
  const errRes = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(errRes.status, 503);
  assert.equal(errRes.headers.get('x-error-code'), 'SYNC_FAILED');
  assert.equal(errRes.headers.get('retry-after'), '120');

  // 4. Corrupt schedule.json -> 503 STORE_CORRUPT and file is NOT overwritten
  const corruptData = '{corrupt-json';
  fs.writeFileSync(scheduleFile, corruptData);
  const corruptRes = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(corruptRes.status, 503);
  assert.equal(corruptRes.headers.get('x-error-code'), 'STORE_CORRUPT');
  assert.equal((await corruptRes.json()).code, 'STORE_CORRUPT');
  assert.equal(fs.readFileSync(scheduleFile, 'utf8'), corruptData);

  // 5. Valid saved schedule whose latest sync failed serves 200 and 304 WITH X-Sync-Status: error + X-Sync-Error
  fs.unlinkSync(scheduleFile);
  saveIngestedSchedule(dataDir, {
    classes: [{
      name: 'Hệ điều hành',
      exactDate: vietnamDate(),
      dayOfWeek: 1,
      periodStart: 1,
      periodEnd: 3,
      room: 'A101'
    }]
  });
  const okRes = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('x-sync-status'), 'ok');
  assert.equal(okRes.headers.get('x-sync-error'), null);

  const savedStore = loadScheduleStore(dataDir);
  fs.writeFileSync(scheduleFile, JSON.stringify({
    ...savedStore,
    syncStatus: 'error',
    lastError: 'Đồng bộ thất bại\nĐợt thi',
    lastErrorCode: 'EXAM_FAILED'
  }));

  const stale200 = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(stale200.status, 200);
  assert.equal(stale200.headers.get('x-sync-status'), 'error');
  assert.equal(stale200.headers.get('x-sync-error'), 'Dong bo that bai Dot thi');
  const etag = stale200.headers.get('etag');
  assert.ok(etag);

  const stale304 = await fetch(`${base}/api/schedule.json?view=agenda`, {
    headers: { ...devHeaders, 'If-None-Match': etag }
  });
  assert.equal(stale304.status, 304);
  assert.equal(stale304.headers.get('x-sync-status'), 'error');
  assert.equal(stale304.headers.get('x-sync-error'), 'Dong bo that bai Dot thi');

  // Empty lastError omits X-Sync-Error; stale syncStatus==='ok' reports STALE_SCHEDULE
  fs.writeFileSync(scheduleFile, JSON.stringify({ ...savedStore, syncStatus: 'error', lastError: '' }));
  const emptyErrRes = await fetch(`${base}/api/schedule.json?view=agenda`, { headers: devHeaders });
  assert.equal(emptyErrRes.status, 200);
  assert.equal(emptyErrRes.headers.get('x-sync-status'), 'error');
  assert.equal(emptyErrRes.headers.get('x-sync-error'), null);

  fs.writeFileSync(scheduleFile, JSON.stringify({
    ...savedStore,
    syncStatus: 'ok',
    lastSuccessAt: '2020-01-01T00:00:00.000Z'
  }));
  const readyStale = await fetch(`${base}/api/ready`, { headers: devHeaders });
  assert.equal(readyStale.status, 503);
  assert.equal(readyStale.headers.get('x-error-code'), 'STALE_SCHEDULE');

  // 6. Other structured error routes: BAD_IMPORT, INVALID_JSON, NOT_FOUND, and masked 500
  const badImportRes = await fetch(`${base}/api/ingest`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({ classes: [{ name: 'Bad' }] })
  });
  assert.equal(badImportRes.status, 400);
  assert.equal(badImportRes.headers.get('x-error-code'), 'BAD_IMPORT');

  const badJsonRes = await fetch(`${base}/api/ingest`, {
    method: 'POST',
    headers: apiHeaders,
    body: '{bad'
  });
  assert.equal(badJsonRes.status, 400);
  assert.equal(badJsonRes.headers.get('x-error-code'), 'INVALID_JSON');

  const notFoundRes = await fetch(`${base}/api/nonexistent`);
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundRes.headers.get('x-error-code'), 'NOT_FOUND');

  // Unhandled 500 masks internal exception text from HTTP response while preserving INTERNAL_ERROR
  fs.mkdirSync(cfgPath, { recursive: true });
  const crashRes = await fetch(`${base}/api/override`, {
    method: 'POST',
    headers: apiHeaders,
    body: JSON.stringify({ mode: 'auto' })
  });
  assert.equal(crashRes.status, 500);
  assert.equal(crashRes.headers.get('x-error-code'), 'INTERNAL_ERROR');
  assert.equal(crashRes.headers.get('x-error-message'), 'Internal server error');
  assert.deepEqual(await crashRes.json(), {
    ok: false,
    error: 'Internal server error',
    code: 'INTERNAL_ERROR'
  });
});

test('scraper: runPortalSync persists and returns error codes on partial and fatal errors', async t => {
  const dataDir = makeTmpDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 1 } });
  const monday = mondayOfIso(vietnamDate());

  // Partial exam error -> EXAM_FAILED
  const partialRes = await runPortalSync({
    config,
    secrets: {},
    openBrowser: (_opts, run) => run({
      async newContext() {
        return {
          async newPage() {
            return {
              currentUrl: '',
              async goto(u) { this.currentUrl = u; },
              url() { return this.currentUrl; },
              async waitForLoadState() {},
              setDefaultTimeout() {},
              async evaluate(fn) {
                if (fn.name === 'scrapeWeeklyCalendar') {
                  return {
                    from: monday,
                    last: offsetCalendarDate(monday, 6),
                    classes: [{ name: 'Class', code: '501042', dayOfWeek: 1, exactDate: monday, periodStart: 1, periodEnd: 3 }]
                  };
                }
                if (fn.name === 'useExamTabControl') return false;
                if (fn.name === 'scrapeExamSchedule') {
                  return { termId: '1', termName: 'Current term', availableTabs: ['0'], kind: 'midterm', complete: false, exams: [] };
                }
                return false;
              }
            };
          },
          async storageState() {},
          async close() {}
        };
      }
    })
  });
  assert.equal(partialRes.ok, false);
  assert.equal(partialRes.code, 'EXAM_FAILED');
  assert.equal(partialRes.store.lastErrorCode, 'EXAM_FAILED');

  // Partial week error -> WEEK_INCOMPLETE
  const weekConfig = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 2, collectExams: false } });
  const weekPartialRes = await runPortalSync({
    config: weekConfig,
    secrets: {},
    openBrowser: (_opts, run) => run({
      async newContext() {
        return {
          async newPage() {
            return {
              currentUrl: '',
              async goto(u) { this.currentUrl = u; },
              url() { return this.currentUrl; },
              async waitForLoadState() {},
              setDefaultTimeout() {},
              async evaluate(fn, arg) {
                if (fn.name === 'scrapeWeeklyCalendar') {
                  return {
                    from: monday,
                    last: offsetCalendarDate(monday, 6),
                    classes: [{ name: 'Class', code: '501042', dayOfWeek: 1, exactDate: monday, periodStart: 1, periodEnd: 3 }]
                  };
                }
                if (fn.name === 'scrapePortalOptions') {
                  return { terms: [{ value: '1', selected: true, label: 'HK1/2026-2027' }], weeks: [{ fromIso: monday }, { fromIso: offsetCalendarDate(monday, 7) }] };
                }
                if (Array.isArray(arg) && arg[0] === 'next') return false;
                return false;
              }
            };
          },
          async storageState() {},
          async close() {}
        };
      }
    })
  });
  assert.equal(weekPartialRes.ok, false);
  assert.equal(weekPartialRes.code, 'WEEK_INCOMPLETE');
  assert.equal(weekPartialRes.store.lastErrorCode, 'WEEK_INCOMPLETE');

  // Fatal blocked error -> CAPTCHA_BLOCKED
  const blockedRes = await runPortalSync({
    config,
    secrets: {},
    async openBrowser() {
      throw Object.assign(new Error('Captcha gate'), { code: 'CAPTCHA_BLOCKED' });
    }
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, 'blocked');
  assert.equal(blockedRes.code, 'CAPTCHA_BLOCKED');
  assert.equal(blockedRes.store.lastErrorCode, 'CAPTCHA_BLOCKED');

  // Fatal generic error -> SCRAPE_ERROR
  const genericRes = await runPortalSync({
    config,
    secrets: {},
    async openBrowser() {
      throw new Error('Network dropped');
    }
  });
  assert.equal(genericRes.ok, false);
  assert.equal(genericRes.status, 'error');
  assert.equal(genericRes.code, 'SCRAPE_ERROR');
  assert.equal(genericRes.store.lastErrorCode, 'SCRAPE_ERROR');
});

test('sync: retries transient exam tab failure and keeps midterm/final when second-final fails', async () => {
  const dataDir = makeTmpDir();
  const config = sanitizeConfig({ dataDir, scrape: { weeksToCollect: 1 } });
  const today = vietnamDate();
  const monday = mondayOfIso(today);
  const savedRetake = {
    name: 'Retake Exam',
    code: '501099',
    group: '01',
    start: `${today}T13:30:00`,
    end: `${today}T15:00:00`,
    examKind: 'second-final',
    key: '1|second-final|501099|01|1'
  };
  saveIngestedSchedule(dataDir, { exams: [savedRetake], examTerm: 'Current term' });

  let activeTab = '0';
  let finalClicks = 0;
  const page = {
    currentUrl: '',
    async goto(url) { this.currentUrl = url; activeTab = '0'; },
    url() { return this.currentUrl; },
    async waitForLoadState() {},
    setDefaultTimeout() {},
    async evaluate(fn, arg) {
      if (fn.name === 'scrapeWeeklyCalendar') {
        return {
          from: monday,
          last: offsetCalendarDate(monday, 6),
          classes: [{ name: 'Portal class', code: '501042', dayOfWeek: 1, exactDate: monday, periodStart: 1, periodEnd: 3 }]
        };
      }
      if (fn.name === 'useExamTabControl') {
        if (arg === '1') finalClicks++;
        if (arg === '2') return false; // second-final tab stays unreadable on both attempts
        if (arg === activeTab) return 'active';
        activeTab = arg;
        return 'clicked';
      }
      if (fn.name === 'scrapeExamSchedule') {
        const kind = activeTab === '0' ? 'midterm' : 'final';
        if (kind === 'final' && finalClicks === 1) {
          return { termId: '1', termName: 'Current term', availableTabs: ['0', '1', '2'], kind: 'final', complete: false, exams: [] };
        }
        return {
          termId: '1',
          termName: 'Current term',
          availableTabs: ['0', '1', '2'],
          kind,
          complete: true,
          exams: [{
            name: kind === 'midterm' ? 'Midterm Exam' : 'Final Exam',
            code: kind === 'midterm' ? '501001' : '501002',
            group: '01',
            start: `${today}T08:00:00`,
            duration: 90
          }]
        };
      }
      assert.fail(`Unexpected browser action ${fn.name}`);
    }
  };
  const openBrowser = (_opts, run) => run({
    async newContext() {
      return { async newPage() { return page; }, async storageState() {}, async close() {} };
    }
  });

  try {
    const res = await runPortalSync({ config, secrets: {}, openBrowser });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'ok');
    assert.equal(finalClicks, 2);
    assert.deepEqual(res.store.exams.map(e => e.examKind).sort(), ['final', 'midterm', 'second-final']);

    const srv = createEinkServer({
      configPath: path.join(dataDir, 'config.json'),
      cliOverrides: { host: '127.0.0.1', port: 0, dataDir }
    });
    const { port } = await srv.start();
    try {
      const ready = await fetch(`http://127.0.0.1:${port}/api/ready`, {
        headers: { 'X-Device-Token': process.env.DEVICE_TOKEN || '', 'X-Api-Token': process.env.API_TOKEN || '' }
      });
      assert.equal(ready.status, 200);
    } finally {
      await srv.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('config & cli: atomicWriteJson cleans temp files and cli render supports --view', () => {
  const tmp = makeTmpDir();
  try {
    const file = path.join(tmp, 'state.json');
    atomicWriteJson(file, { step: 1 });
    atomicWriteJson(file, { step: 2 });
    assert.deepEqual(fs.readdirSync(tmp), ['state.json']);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { step: 2 });

    const outPng = path.join(tmp, 'out.png');
    const outBin = path.join(tmp, 'out.bin');
    const stdout = execFileSync(process.execPath, [
      path.join(__dirname, 'cli.mjs'),
      'render', '--sample', '--view', 'agenda',
      '--out', outPng, '--bin', outBin
    ], { encoding: 'utf8' });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.mode, 'agenda');
    assert.equal(fs.statSync(outBin).size, 15000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
