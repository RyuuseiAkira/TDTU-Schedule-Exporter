// tests/unit/export-scrapers.test.cjs — ICS/CSV/Google payloads, parseClassCell, blockText, room helper, auto-login scrapers, renderTimetablePngBlob.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

installChromeMock();

const modPromise = (async () => {
  const settings = await import('../../lib/settings.mjs');
  const shared = await import('../../lib/shared.mjs');
  const exp = await import('../../lib/export.mjs');
  const scrapers = await import('../../lib/scrapers.mjs');
  const analytics = await import('../../lib/analytics.mjs');
  const png = await import('../../lib/timetable-png.mjs');
  return { settings, shared, exp, scrapers, analytics, png };
})();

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

test('parseClassCell handles 3-16 char codes, rooms, groups, absent/makeup notes', async () => {
  const { scrapers } = await modPromise;
  const cell = scrapers.parseClassCell(
    'Pháp luật đại cương | General Law (LAW1002345 - Nhóm|Groups: 3 - Tổ|Sub-group: 2)\nRoom: C305\nGV báo vắng',
    2, 7, 3
  );
  assert.equal(cell.name, 'Pháp luật đại cương');
  assert.equal(cell.engName, 'General Law');
  assert.equal(cell.code, 'LAW1002345');
  assert.equal(cell.group, 'Nhóm 3 - Tổ 2');
  assert.equal(cell.room, 'C305');
  assert.equal(cell.periodStart, 7);
  assert.equal(cell.periodEnd, 9);
  assert.equal(cell.absent, true);
  assert.equal(cell.note, 'GV báo vắng');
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

test('blockText extracts lines across <br> and nested elements without cloning', async () => {
  const { scrapers } = await modPromise;
  const t = v => ({ nodeType: 3, nodeValue: v, nextSibling: null });
  const el = (name, children) => {
    for (let i = 0; i < children.length - 1; i++) children[i].nextSibling = children[i + 1];
    return { nodeType: 1, nodeName: name, firstChild: children[0] || null, nextSibling: null };
  };
  const node = el('TD', [el('SPAN', [t('Lập trình')]), el('BR', []), t('Room: F307'), el('BR', []), el('B', [t('GV báo vắng')])]);
  assert.equal(scrapers.blockText(node), 'Lập trình\nRoom: F307\nGV báo vắng');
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
  assert.deepEqual(analytics.parseRoomInfo('F307'), { building: 'F', floor: '3', online: false, label: 'Bldg F · Fl 3' });
  assert.deepEqual(analytics.parseRoomInfo('A0702'), { building: 'A', floor: '7', online: false, label: 'Bldg A · Fl 7' });
  assert.deepEqual(analytics.parseRoomInfo('E0201'), { building: 'E', floor: '2', online: false, label: 'Bldg E · Fl 2' });
  assert.deepEqual(analytics.parseRoomInfo('Zoom Online'), { building: '', floor: '', online: true, label: 'Online' });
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

test('auto-login scrapers: origin pinning, cross-origin form rejection, CAPTCHA/OTP bail-out, safe fill & error detection', async () => {
  const { scrapers } = await modPromise;
  const prevLoc = globalThis.location;
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;

  const makeEl = (props = {}) => ({
    disabled: false,
    hidden: false,
    value: '',
    textContent: '',
    attrs: {},
    events: [],
    style: {},
    getAttribute(k) { return this.attrs[k] ?? null; },
    getClientRects() { return this.hidden ? [] : [{ width: 100, height: 24 }]; },
    dispatchEvent(ev) { this.events.push(ev.type); },
    ...props
  });

  const makeDom = ({ formAction = '/Login/Index', submitAction = null, hasCaptcha = false, hasOtp = false, errorText = '' } = {}) => {
    const eventsLog = { submitted: 0 };
    const userInput = makeEl({ id: 'txtUser', type: 'text' });
    const pwInput = makeEl({ id: 'txtPass', type: 'password', attrs: { type: 'password' } });
    const submitBtn = makeEl({ id: 'btnLogIn', type: 'submit', attrs: { formaction: submitAction }, click() { eventsLog.submitted++; } });
    const form = {
      action: formAction,
      getAttribute(k) { return k === 'action' ? formAction : null; },
      querySelectorAll(sel) {
        if (sel === '#txtUser') return [userInput];
        if (sel === '#btnLogIn') return [submitBtn];
        if (sel === 'input') return [userInput, pwInput];
        return [];
      },
      requestSubmit() { eventsLog.submitted++; }
    };
    userInput.form = pwInput.form = submitBtn.form = form;
    const captchaNode = makeEl({ id: 'captchaBox', hidden: !hasCaptcha });
    const otpNode = makeEl({ id: 'otpInput', attrs: { autocomplete: 'one-time-code' }, hidden: !hasOtp });
    const errorNode = makeEl({ textContent: errorText, hidden: !errorText });
    const doc = {
      querySelectorAll(sel) {
        if (sel.includes('iframe[src*="captcha"')) return [];
        if (sel.includes('.g-recaptcha')) return [captchaNode, otpNode].filter(n => !n.hidden);
        if (sel === 'input[type="password"]') return [pwInput];
        if (sel.includes('.validation-summary-errors')) return errorText ? [errorNode] : [];
        if (sel === '[role="alert"]') return [];
        return [];
      }
    };
    return { doc, userInput, pwInput, eventsLog };
  };

  try {
    globalThis.Event = class { constructor(type) { this.type = type; } };

    // 1) Non-TDTU origin rejected
    globalThis.location = new URL('https://evil.example/Login/Index');
    globalThis.document = makeDom().doc;
    assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'origin_mismatch' });

    // 2) Cross-origin <form action="https://evil.example/steal"> rejected
    globalThis.location = new URL('https://stdportal.tdtu.edu.vn/Login/Index');
    const evilForm = makeDom({ formAction: 'https://evil.example/steal' });
    globalThis.document = evilForm.doc;
    assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'origin_mismatch' });
    assert.equal(evilForm.userInput.value, '');
    assert.equal(evilForm.pwInput.value, '');
    assert.equal(evilForm.eventsLog.submitted, 0);

    const override = makeDom({ submitAction: 'https://example.invalid/Login' });
    globalThis.document = override.doc;
    assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'origin_mismatch' });
    assert.equal(override.pwInput.value, '');
    assert.equal(override.eventsLog.submitted, 0);

    // 3) CAPTCHA / OTP bail-out leaves inputs untouched
    for (const opts of [{ hasCaptcha: true }, { hasOtp: true }]) {
      const ch = makeDom(opts);
      globalThis.document = ch.doc;
      assert.deepEqual(scrapers.fillAndSubmitPortalLogin('52200123', 'pw'), { status: 'captcha_or_mfa' });
      assert.equal(ch.userInput.value, '');
      assert.equal(ch.pwInput.value, '');
      assert.equal(ch.eventsLog.submitted, 0);
    }

    // 4) Valid TDTU login DOM fills and submits cleanly without leaking credentials in return value
    const valid = makeDom({ formAction: '/Login/Index' });
    globalThis.document = valid.doc;
    const res = scrapers.fillAndSubmitPortalLogin('52200123', 'MySecretPw!');
    assert.deepEqual(res, { status: 'submitted' });
    assert.equal(JSON.stringify(res).includes('52200123'), false);
    assert.equal(JSON.stringify(res).includes('MySecretPw!'), false);
    assert.equal(valid.userInput.value, '52200123');
    assert.equal(valid.pwInput.value, 'MySecretPw!');
    assert.deepEqual(valid.userInput.events, ['input', 'change']);
    assert.deepEqual(valid.pwInput.events, ['input', 'change']);
    assert.equal(valid.eventsLog.submitted, 1);

    // 5) detectPortalLoginError
    globalThis.document = makeDom({ errorText: '' }).doc;
    assert.equal(scrapers.detectPortalLoginError(), false);
    globalThis.document = makeDom({ errorText: 'Sai tên đăng nhập hoặc mật khẩu' }).doc;
    assert.equal(scrapers.detectPortalLoginError(), true);
  } finally {
    globalThis.location = prevLoc;
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
  }
});

test('Task 1: scrapers.useTimetableControl("signIn") returns null when document.readyState !== "complete"', async () => {
  const { scrapers } = await modPromise;
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  globalThis.document = {
    readyState: 'loading',
    querySelectorAll: () => []
  };
  globalThis.location = { pathname: '/' };
  try {
    assert.equal(scrapers.useTimetableControl('signIn'), null);
    assert.equal(scrapers.useTimetableControl('next'), false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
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
  } finally {
    globalThis.document = prevDoc;
  }
});
