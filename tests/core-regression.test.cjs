const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
function setup() {
  const chrome = {runtime: {onInstalled: {addListener() {}}, onMessage: {addListener() {}}}, storage: {local: {get: async () => ({settings: {clientId:'12345-test.apps.googleusercontent.com', upcomingOnly: false}})}}};
  const ctx = vm.createContext({chrome, Date, TextEncoder});
  for (const name of ['config.js', 'shared.js', 'i18n.js', 'background.js']) vm.runInContext(read(name), ctx);
  return ctx;
}
test('color lookup rejects inherited object properties and safely stores special subject codes', () => {
  const ctx = setup();
  for (const key of ['constructor', '__proto__', 'toString']) assert.equal(vm.runInContext(`lookupColor(${JSON.stringify(key)})`, ctx), null);
  assert.equal(vm.runInContext("lookupColor('11').id", ctx), '11');
  assert.equal(vm.runInContext(`sanitizeSettings(JSON.parse('{"subjectColors":{"__proto__":"tomato"}}')).subjectColors.__proto__`,ctx), 'tomato');
});
test('sync validation rejects rollover dates and accepts leap days', () => {
  const ctx = setup();
  for (const date of ['2026-02-29T06:50:00', '2026-04-31T06:50:00', '2026-11-12T24:00:00']) assert.equal(vm.runInContext(`validDateTime('${date}')`,ctx),false);
  assert.equal(vm.runInContext("validDateTime('2028-02-29T06:50:00')",ctx),true);
  assert.equal(vm.runInContext("validRange({from:'2026-02-30',to:'2026-03-05'})",ctx),null);
});
test('out-of-range events are rejected before requesting OAuth or changing calendars', async () => {
  const ctx = setup();
  await assert.rejects(vm.runInContext(`syncToGoogle([{key:'test',body:{summary:'Class',colorId:'1',start:{dateTime:'2026-11-16T06:50:00'},end:{dateTime:'2026-11-16T09:20:00'}}}],{from:'2026-11-09',to:'2026-11-16'})`,ctx), /Invalid sync date range/);
});
test('date-less Monday belongs to the preceding Monday when today is Sunday', () => {
  const ctx = setup();
  vm.runInContext(`Date = class extends Date { constructor(...args) { super(...(args.length ? args : [2026,10,15,12])); } }`,ctx);
  assert.equal(vm.runInContext("localDateTime(classBaseDate({dayOfWeek:1}), '06:50')",ctx),'2026-11-09T06:50:00');
});
test('ICS uses the same period times as Google exports, with valid UTF-8 line folding', () => {
  const ctx = setup(), source = read('popup.js');
  vm.runInContext(source.slice(source.indexOf('const PERIOD_TIMES ='),source.indexOf('// ─── DOM refs')) + source.slice(source.indexOf('function icsEscape('),source.indexOf('// ─── Đồng bộ Google Calendar')),ctx);
  const output = vm.runInContext(`generateICS([{name:'Lập trình '.repeat(30),code:'501042',periodStart:13,periodEnd:16,exactDate:new Date(2026,10,9).getTime()}])`,ctx);
  assert.match(output,/DTSTART;TZID=Asia\/Ho_Chi_Minh:20261109T180500/);
  assert.match(output,/DTEND;TZID=Asia\/Ho_Chi_Minh:20261109T212500/);
  assert(output.endsWith('\r\n'));
  for (const line of output.split('\r\n')) assert(Buffer.byteLength(line)<=75);
});
test('typed filters distinguish exact codes from name keywords and preserve legacy rules', () => {
  const ctx = setup();
  vm.runInContext(`const cls={code:'TTSH01',name:'Sinh hoạt TTSH01 - Nhóm 5'};`,ctx);
  assert.equal(vm.runInContext(`matchesFilter(cls,{type:'code',match:'ttsh01'})`,ctx),true);
  assert.equal(vm.runInContext(`matchesFilter(cls,{type:'code',match:'sinh hoạt'})`,ctx),false);
  assert.equal(vm.runInContext(`matchesFilter(cls,{type:'name',match:'NHÓM 5'})`,ctx),true);
  assert.equal(vm.runInContext(`matchesFilter(cls,{match:'sinh hoạt'})`,ctx),true);
  assert.equal(vm.runInContext(`matchesFilter(cls,{match:'01'})`,ctx),false);
  const types=vm.runInContext(`sanitizeSettings({blacklist:[{match:'TTSH01',type:'code'},{match:'Nhóm 5',type:'name'},{match:'legacy'},{match:'bad',type:'invalid'}]}).blacklist.map(b=>b.type).join(',')`,ctx);
  assert.equal(types,'code,name,,');
});

test('syncToGoogle runs concurrent pool <= 5, retries 429, reuses in-memory token, and recovers on 401', async () => {
  const nodeCrypto = require('node:crypto');
  const storageData = { settings: { clientId: '12345-test.apps.googleusercontent.com', calendarId: 'primary', upcomingOnly: false } };
  let authCalls = 0, currentToken = 'tok_1';
  let inFlight = 0, maxInFlight = 0, retried429 = false, invalidatedOnce = false;
  const deletedIds = [];

  const chrome = {
    runtime: { id: 'ext1', getURL: p => 'chrome-extension://ext1/' + p, onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
    action: { setBadgeText() {} },
    identity: {
      getRedirectURL: () => 'https://demo.chromiumapp.org/',
      launchWebAuthFlow: async ({ url }) => {
        authCalls++;
        currentToken = 'tok_' + authCalls;
        const state = new URL(url).searchParams.get('state');
        return `https://demo.chromiumapp.org/#access_token=${currentToken}&token_type=Bearer&expires_in=3600&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events&state=${state}`;
      }
    },
    storage: {
      local: {
        get: async key => ({ [key]: storageData[key] }),
        set: async obj => Object.assign(storageData, obj)
      }
    }
  };

  function makeId(key) {
    return 'tdtu' + nodeCrypto.createHash('sha1').update('tdtu|' + key).digest('hex');
  }

  const events = Array.from({ length: 12 }, (_, i) => ({
    key: `50104${i}|Mon ${i}|Nhóm 1|2026-11-09T06:50:00|2026-11-09T09:20:00`,
    body: {
      summary: `Môn ${i}`,
      location: `F30${i % 5}`,
      colorId: '1',
      start: { dateTime: '2026-11-09T06:50:00' },
      end: { dateTime: '2026-11-09T09:20:00' }
    }
  }));
  const id0 = makeId(events[0].key);
  const id1 = makeId(events[1].key);
  const staleA = 'tdtu' + 'a'.repeat(40);
  const staleB = 'tdtu' + 'b'.repeat(40);
  const examId = 'tdtue' + 'a'.repeat(40);

  const fetchMock = async (url, opts) => {
    inFlight++;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    await new Promise(r => setTimeout(r, 15));
    inFlight--;

    const auth = opts.headers.Authorization;
    if (invalidatedOnce && auth === 'Bearer tok_1') {
      return { ok: false, status: 401, headers: new Map(), json: async () => ({ error: { message: 'Expired' } }) };
    }
    if (opts.method === 'GET') {
      return {
        ok: true, status: 200, headers: new Map(),
        json: async () => ({
          items: [
            { id: id0, status: 'confirmed', summary: 'Môn 0', location: 'F300', description: '', colorId: '1', start: { dateTime: '2026-11-09T06:50:00+07:00' }, end: { dateTime: '2026-11-09T09:20:00+07:00' } },
            { id: id1, status: 'confirmed', summary: 'Môn 1', location: 'OLD', description: '', colorId: '1', start: { dateTime: '2026-11-09T06:50:00+07:00' }, end: { dateTime: '2026-11-09T09:20:00+07:00' } },
            { id: staleA, status: 'confirmed', summary: 'Old A' },
            { id: staleB, status: 'confirmed', summary: 'Old B' },
            { id: examId, status: 'confirmed', summary: 'Exam in the same week' },
            { id: 'user_custom_1', status: 'confirmed', summary: 'Personal' }
          ]
        })
      };
    }
    if (opts.method === 'POST' && !retried429) {
      retried429 = true;
      return { ok: false, status: 429, headers: new Map([['Retry-After', '0']]), json: async () => ({ error: { message: 'Rate limit' } }) };
    }
    if (opts.method === 'DELETE') deletedIds.push(url.split('/').pop());
    return { ok: opts.method === 'DELETE' ? 204 : 200, status: opts.method === 'DELETE' ? 204 : 200, headers: new Map(), json: async () => ({}) };
  };

  const ctx = vm.createContext({
    chrome, Date, TextEncoder, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: fetchMock,
    crypto: {
      getRandomValues: arr => nodeCrypto.randomFillSync(arr),
      subtle: { digest: async (_alg, buf) => nodeCrypto.createHash('sha1').update(Buffer.from(buf)).digest() }
    }
  });
  for (const name of ['config.js', 'shared.js', 'i18n.js', 'background.js']) vm.runInContext(read(name), ctx);
  ctx.__testEvents = events;

  await vm.runInContext(`syncToGoogle(__testEvents, { from: '2026-11-09', to: '2026-11-16' })`, ctx);
  assert.equal(authCalls, 1);
  assert(maxInFlight > 1 && maxInFlight <= 5, `Expected concurrency in (1, 5], got ${maxInFlight}`);
  assert.equal(retried429, true);
  assert.deepEqual(deletedIds.sort(), [staleA, staleB]);
  assert.match(storageData.syncStatus.msg, /Created 10, updated 1, unchanged 1, deleted 2/);
  assert.equal(JSON.stringify(storageData).includes('tok_1'), false);

  // Second sync reuses cached in-memory token
  await vm.runInContext(`syncToGoogle(__testEvents, { from: '2026-11-09', to: '2026-11-16' })`, ctx);
  assert.equal(authCalls, 1);

  // Third sync with stale token returning 401 clears cache and re-authenticates once
  invalidatedOnce = true;
  await vm.runInContext(`syncToGoogle(__testEvents, { from: '2026-11-09', to: '2026-11-16' })`, ctx);
  assert.equal(authCalls, 2);
});

test('exam sync validates times, updates rescheduled exams, and leaves other events alone', async () => {
  const ctx = setup();
  vm.runInContext(read('exam.js'), ctx);
  Object.assign(ctx, {
    crypto: require('node:crypto').webcrypto, AbortController, setTimeout, clearTimeout
  });
  ctx.chrome.storage.local.set = async () => {};
  vm.runInContext("getToken = async () => 'mock-token'", ctx);

  const stored = new Map();
  const calls = [];
  ctx.fetch = async (url, { method, body }) => {
    calls.push(method);
    const id = new URL(url).pathname.split('/').pop();
    const data = method === 'GET' ? stored.get(id) : JSON.parse(body);
    assert.match(method === 'POST' ? data.id : id, /^[0-9a-v]{5,1024}$/);
    if (!data) return { ok: false, status: 404, json: async () => ({}) };
    if (method !== 'GET') {
      data.status = 'confirmed';
      for (const key of ['start', 'end']) data[key].dateTime += '+07:00';
      stored.set(data.id, data);
    }
    return { ok: true, status: 200, json: async () => data };
  };
  ctx.raw = {
    termId: '136', kind: 'final',
    exams: [
      { name: 'Example', code: 'D02031', group: 'Nhóm 5', room: 'A707', start: '2026-12-31T23:30:00', duration: 60 },
      { name: 'Invalid date', code: '123456', start: '2026-02-29T11:00:00', duration: 60 },
      { name: 'Invalid time', code: '123456', start: '2026-12-12T24:00:00', duration: 60 }
    ]
  };
  const events = () => vm.runInContext('buildGoogleExamEvents(sanitizeExamSchedule(raw).exams)', ctx);
  const first = events();
  assert.equal(first.length, 1);
  assert.equal(first[0].body.end.dateTime, '2027-01-01T00:30:00');
  assert.equal(first[0].body.location, 'A707');
  ctx.events = first;
  await vm.runInContext('syncToGoogle(events, null, true)', ctx);
  await vm.runInContext('syncToGoogle(events, null, true)', ctx);
  assert.deepEqual(calls, ['GET', 'POST', 'GET']);

  ctx.raw.exams[0].start = '2026-09-01T15:30:00';
  ctx.events = events();
  assert.equal(ctx.events[0].key, first[0].key);
  await vm.runInContext('syncToGoogle(events, null, true)', ctx);
  assert.deepEqual(calls, ['GET', 'POST', 'GET', 'GET', 'PUT']);
  assert.equal(stored.size, 1);
  const [event] = stored.values();
  assert.match(event.id, /^tdtue[0-9a-f]{40}$/);
  assert.equal(event.start.dateTime, '2026-09-01T15:30:00+07:00');
});

test('upcoming sync uses Vietnam midnight and protects past Calendar events', async () => {
  const ctx = setup();
  ctx.chrome.storage.local.get = async () => ({ settings: { clientId: '12345-test.apps.googleusercontent.com' } });
  ctx.chrome.storage.local.set = async () => {};
  vm.runInContext(`
    const now = new Date('2026-12-02T17:00:00Z');
    Date = class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } };
    getToken = async () => 'test-token';
  `, ctx);
  assert.equal(vm.runInContext('vietnamDate()', ctx), '2026-12-03');
  assert.equal(vm.runInContext("eligibleDate('2026-12-02')", ctx), false);
  assert.equal(vm.runInContext("eligibleDate('2026-12-03')", ctx), true);
  const requests = [];
  const old = 'tdtu' + 'a'.repeat(40);
  const upcoming = 'tdtu' + 'b'.repeat(40);
  ctx.fetch = async (url, options) => {
    requests.push([options.method, new URL(url)]);
    return options.method === 'GET'
      ? { ok: true, status: 200, json: async () => ({ items: [
        { id: old, start: { dateTime: '2026-12-02T23:30:00+07:00' } },
        { id: upcoming, start: { dateTime: '2026-12-03T06:50:00+07:00' } }
      ] }) }
      : { ok: true, status: 204 };
  };
  Object.assign(ctx, { URLSearchParams, AbortController, setTimeout, clearTimeout });
  await vm.runInContext("syncToGoogle([], {from:'2026-11-23',to:'2026-11-30'})", ctx);
  assert.equal(requests.length, 0);
  await vm.runInContext("syncToGoogle([], {from:'2026-11-30',to:'2026-12-07'})", ctx);
  assert.deepEqual(requests.map(([method]) => method), ['GET', 'DELETE']);
  assert.equal(requests[0][1].searchParams.get('timeMin'), '2026-12-03T00:00:00+07:00');
  assert(requests[1][1].pathname.endsWith(upcoming));
});

test('blockText extracts lines across <br> and nested elements without cloning', () => {
  const source = read('popup.js');
  const scraper = source.slice(source.indexOf('function scrapeWeeklyCalendar('), source.indexOf('// ─── Export ICS'));
  const blockFn = scraper.slice(scraper.indexOf('function blockText('), scraper.indexOf('function parseClassCell('));
  const ctx = vm.createContext({});
  vm.runInContext(blockFn, ctx);
  const t = v => ({ nodeType: 3, nodeValue: v, nextSibling: null });
  const el = (name, children) => {
    for (let i = 0; i < children.length - 1; i++) children[i].nextSibling = children[i + 1];
    return { nodeType: 1, nodeName: name, firstChild: children[0] || null, nextSibling: null };
  };
  ctx.__node = el('TD', [
    el('SPAN', [t('Lập trình')]),
    el('BR', []),
    t('Room: F307'),
    el('BR', []),
    el('B', [t('GV báo vắng')])
  ]);
  assert.equal(vm.runInContext('blockText(__node)', ctx), 'Lập trình\nRoom: F307\nGV báo vắng');
});

test('icsFold handles 4-byte emoji and multi-byte Vietnamese strictly within 75 UTF-8 bytes', () => {
  const ctx = setup(), source = read('popup.js');
  vm.runInContext(source.slice(source.indexOf('function icsEscape('), source.indexOf('// ─── Đồng bộ Google Calendar')), ctx);
  const input = 'SUMMARY:' + 'Tiếng Việt 🚀 '.repeat(15);
  ctx.__line = input;
  const folded = vm.runInContext('icsFold(__line)', ctx);
  const lines = folded.split('\r\n');
  assert(lines.length > 1);
  for (const line of lines) assert(Buffer.byteLength(line, 'utf8') <= 75);
  assert.equal(folded.includes('\uFFFD'), false);
  assert.equal(folded.replace(/\r\n /g, ''), input);
});
