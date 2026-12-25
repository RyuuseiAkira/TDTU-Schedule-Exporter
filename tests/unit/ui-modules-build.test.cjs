// tests/unit/ui-modules-build.test.cjs — lib/icons.mjs, lib/schedule-ui.mjs, lib/color-popover.mjs, build.js all --zip.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installChromeMock } = require('../helpers/chrome-mock.cjs');

const mockApi = installChromeMock();
const { mockChrome } = mockApi;

const modPromise = (async () => {
  const icons = await import('../../lib/icons.mjs');
  const scheduleUi = await import('../../lib/schedule-ui.mjs');
  const colorPopover = await import('../../lib/color-popover.mjs');
  const i18n = await import('../../lib/i18n.mjs');
  const settings = await import('../../lib/settings.mjs');
  const popupSync = await import('../../lib/popup-sync.mjs');
  return { icons, scheduleUi, colorPopover, i18n, settings, popupSync };
})();

beforeEach(async () => {
  mockApi.reset();
  const { i18n, settings } = await modPromise;
  settings.applyRawSettings(null);
  i18n.setCurrentLanguage('en');
});

afterEach(async () => {
  mockApi.reset();
  const { i18n, settings } = await modPromise;
  settings.applyRawSettings(null);
  i18n.setCurrentLanguage('en');
});

test('Task 4: lib/icons.mjs exports createMascotSvg, hydrateMascot, and 7 active 1.7px icons', async () => {
  const { icons } = await modPromise;
  assert.equal(typeof icons.createMascotSvg, 'function');
  assert.equal(typeof icons.hydrateMascot, 'function');

  function makeMockNode(tag, ns = '') {
    const node = {
      tagName: tag,
      namespaceURI: ns,
      attrs: Object.create(null),
      children: [],
      style: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { for (const c of items) this.children.push(c); },
      replaceChildren(...items) { this.children = [...items]; },
      hasClass(cls) { return String(this.attrs.class || '').split(/\s+/).includes(cls); },
      findByClass(cls) {
        if (this.hasClass(cls)) return this;
        for (const c of this.children) {
          const found = c.findByClass?.(cls);
          if (found) return found;
        }
        return null;
      }
    };
    return node;
  }

  const slot = makeMockNode('div');
  slot.attrs['data-mascot'] = '';
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(ns, tag) { return makeMockNode(tag, ns); },
    querySelectorAll(sel) { return sel === '[data-mascot]' ? [slot] : []; }
  };

  try {
    for (const name of ['settings', 'eye', 'eyeOff', 'search', 'sun', 'moon', 'lock', 'user', 'logOut']) {
      const svg = icons.uiIcon(name);
      assert.equal(svg.tagName, 'svg');
      assert.equal(svg.attrs.class, 'ui-icon');
      assert.equal(svg.attrs.viewBox, '0 0 24 24');
      assert(svg.children.length >= 1, `Expected icon shapes for "${name}"`);
    }
    assert.equal(icons.uiIcon('external').children.length, 0, 'unused external icon must be removed from ICON_DEFS');

    const mascot = icons.createMascotSvg();
    assert.equal(mascot.tagName, 'svg');
    assert.equal(mascot.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(mascot.attrs.class, 'mascot-avatar');
    assert.equal(mascot.attrs.viewBox, '0 0 64 64');
    assert.equal(mascot.attrs.role, 'img');
    assert.equal(mascot.attrs['aria-label'], 'Hatsune Miku');
    assert.ok(mascot.findByClass('mascot-eyes'), 'mascot-eyes group must exist');
    assert.ok(mascot.findByClass('sweat'), 'sweat path must exist');

    icons.hydrateMascot();
    assert.equal(slot.children.length, 1);
    assert.equal(slot.children[0].attrs.class, 'mascot-avatar');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Task 4: schedule-ui formatters, color dot, export binder, version badges, segmented keys, and dialog tab trap', async () => {
  const { scheduleUi, i18n, settings } = await modPromise;
  const now = Date.UTC(2026, 10, 10, 12, 0, 0);

  i18n.setCurrentLanguage('en');
  assert.equal(scheduleUi.formatAge(now - 10_000, now), 'just now');
  assert.equal(scheduleUi.formatAge(now - 3 * 60_000, now), '3m ago');
  assert.equal(scheduleUi.formatAge(now - 2 * 3600_000, now), '2h ago');
  assert.equal(scheduleUi.formatAge(now - 2 * 86400_000, now), '2d ago');

  assert.equal(scheduleUi.formatCountdown(0), 'Today');
  assert.equal(scheduleUi.formatCountdown(1), 'Tomorrow');
  assert.equal(scheduleUi.formatCountdown(5), 'D-5');

  i18n.setCurrentLanguage('vi');
  assert.equal(scheduleUi.formatAge(now - 10_000, now), 'vừa xong');
  assert.equal(scheduleUi.formatAge(now - 3 * 60_000, now), '3 phút trước');
  assert.equal(scheduleUi.formatAge(now - 2 * 3600_000, now), '2 giờ trước');
  assert.equal(scheduleUi.formatAge(now - 2 * 86400_000, now), '2 ngày trước');
  i18n.setCurrentLanguage('en');

  assert.deepEqual(scheduleUi.formatRoomText('Zoom Online', true), { text: 'Zoom Online', hint: '' });
  assert.deepEqual(scheduleUi.formatRoomText('F307', true), { text: 'F307', hint: 'Bldg F · Fl 3' });
  assert.deepEqual(scheduleUi.formatRoomText('F307', false), { text: 'F307', hint: '' });
  assert.deepEqual(scheduleUi.formatRoomText('', true), { text: '', hint: '' });

  // Mini DOM test bed for createColorDotButton, bindExportActions, hydrateVersionBadges, wireSegmentedKeys, wireExportDialog
  const prevDoc = globalThis.document;
  const prevUrl = globalThis.URL;
  const prevBlob = globalThis.Blob;
  const prevGetManifest = mockChrome.runtime.getManifest;

  function makeEl(tag) {
    const listeners = Object.create(null);
    return {
      tagName: tag,
      attrs: Object.create(null),
      children: [],
      style: {},
      disabled: false,
      hidden: false,
      textContent: '',
      href: '',
      download: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { this.children.push(...items); },
      remove() {},
      click() { this.dispatch('click', { target: this, stopPropagation() {} }); },
      focus() { doc.activeElement = this; this.focusCount = (this.focusCount || 0) + 1; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...evt };
        for (const fn of listeners[type] || []) fn(event);
        return event;
      }
    };
  }

  const versionBadge = makeEl('span');
  versionBadge.textContent = 'v0.0.0';
  const downloads = [];
  const doc = {
    activeElement: null,
    body: { appendChild() {} },
    createElement(tag) {
      if (tag === 'canvas') {
        const ctx = {
          scale() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arcTo() {},
          arc() {}, closePath() {}, stroke() {}, clip() {}, fill() {}, fillRect() {}, fillText() {},
          createLinearGradient() { return { addColorStop() {} }; },
          createRadialGradient() { return { addColorStop() {} }; },
          measureText: s => ({ width: String(s).length * 6 })
        };
        return { width: 0, height: 0, getContext: () => ctx, toBlob: (cb, type) => cb({ type, size: 12 }) };
      }
      const el = makeEl(tag);
      if (tag === 'a') {
        el.click = () => { downloads.push({ name: el.download, href: el.href }); };
      }
      return el;
    },
    querySelectorAll(sel) { return sel === '.version' ? [versionBadge] : []; }
  };
  globalThis.document = doc;
  globalThis.Blob = class MockBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } };
  let blobSeq = 0;
  globalThis.URL = {
    createObjectURL(blob) { const u = 'blob:mock/' + (++blobSeq); downloads.push({ blob, url: u }); return u; },
    revokeObjectURL() {}
  };

  try {
    // createColorDotButton
    let picked = null;
    const dotBtn = scheduleUi.createColorDotButton({ code: '501042', name: 'PPLT' }, {
      className: 'popup-color-btn',
      dotClassName: 'popup-subject-dot',
      onPick: (item, btn) => { picked = { item, btn }; }
    });
    assert.equal(dotBtn.disabled, false);
    assert.equal(dotBtn.attrs.class, 'popup-color-btn');
    assert.equal(dotBtn.children[0].attrs.class, 'popup-subject-dot');
    assert.match(dotBtn.attrs['aria-label'], /501042/);
    dotBtn.click();
    assert.equal(picked?.item.code, '501042');
    assert.equal(picked?.btn, dotBtn);

    const noCodeBtn = scheduleUi.createColorDotButton({ name: 'Misc' }, {
      className: 'agenda-color-btn',
      dotClassName: 'agenda-subject-dot',
      onPick: () => { throw new Error('must not fire'); }
    });
    assert.equal(noCodeBtn.disabled, true);

    // wireExportDialog opens modal, focuses primaryBtn, and restores trigger focus on close
    const triggerBtn = makeEl('button');
    const icsBtn = makeEl('button');
    const csvBtn = makeEl('button');
    const pngBtn = makeEl('button');
    pngBtn.hidden = true; // exam mode hides PNG even without disabled
    const dialog = makeEl('dialog');
    dialog.showModal = () => {};
    dialog.close = () => { dialog.dispatch('close'); };
    dialog.getBoundingClientRect = () => ({ left: 100, right: 300, top: 100, bottom: 300 });
    const modal = scheduleUi.wireExportDialog({ dialog, trigger: triggerBtn, primaryBtn: icsBtn });
    modal.open();
    assert.equal(doc.activeElement, icsBtn);
    dialog.close();
    assert.equal(doc.activeElement, triggerBtn);

    // bindExportActions
    const statusCalls = [];
    let currentCtx = {
      isExam: false,
      items: [{ name: 'PPLT', code: '501042', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09', room: 'F307' }],
      range: { from: '2026-11-09', to: '2026-11-16' },
      title: 'Week 09/11',
      subtitle: '1 class',
      settings: settings.sanitizeSettings({ language: 'en' }),
      pngTheme: 'light'
    };
    scheduleUi.bindExportActions({
      dialog,
      icsBtn,
      csvBtn,
      pngBtn,
      getContext: () => currentCtx,
      onStatus: (type, msg) => statusCalls.push({ type, msg })
    });

    icsBtn.click();
    assert.equal(downloads.some(d => d.name === 'tdtu-lichhoc.ics'), true);
    assert.equal(statusCalls[0].type, 'success');

    await pngBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(downloads.some(d => d.name === 'tdtu-week-2026-11-09.png'), true);
    assert.equal(statusCalls.some(s => s.msg.includes('PNG')), true);

    currentCtx = {
      isExam: true,
      items: [{ name: 'Giải thuật', code: 'D02031', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final', room: 'A707' }],
      settings: settings.sanitizeSettings({ language: 'en' })
    };
    csvBtn.click();
    assert.equal(downloads.some(d => d.name === 'tdtu-lichthi.csv'), true);

    // hydrateVersionBadges
    mockChrome.runtime.getManifest = () => ({ version: '1.10.0' });
    scheduleUi.hydrateVersionBadges();
    assert.equal(versionBadge.textContent, 'v1.10.0');

    // wireSegmentedKeys wraps ArrowLeft/ArrowRight
    const segA = makeEl('button');
    const segB = makeEl('button');
    const segDisabled = makeEl('button');
    segDisabled.disabled = true;
    scheduleUi.wireSegmentedKeys([segA, segB, segDisabled]);
    doc.activeElement = segA;
    segA.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, segB);
    segB.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(doc.activeElement, segA);
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL = prevUrl;
    globalThis.Blob = prevBlob;
    mockChrome.runtime.getManifest = prevGetManifest;
  }
});

test('Task 4: color-popover preserves focus on DOM rebuild, auto-closes on scroll/resize, and navigates swatches with arrow keys', async () => {
  const { colorPopover, settings } = await modPromise;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  const docListeners = Object.create(null);
  const winListeners = Object.create(null);
  function makeMockNode(tag) {
    const listeners = Object.create(null);
    const node = {
      tagName: tag,
      attrs: Object.create(null),
      children: [],
      style: { setProperty(k, v) { this[k] = String(v); } },
      hidden: false,
      isConnected: true,
      offsetWidth: 260,
      offsetHeight: 110,
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      append(...items) {
        for (const c of items) {
          c.parentNode = this;
          this.children.push(c);
        }
      },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      replaceChildren(...items) {
        this.children = [...items];
        for (const c of this.children) c.parentNode = this;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains?.(target));
      },
      querySelector(sel) {
        if (sel === '[aria-pressed="true"]') return this.children.find(c => c.attrs['aria-pressed'] === 'true') || null;
        if (sel === 'button') return this.children.find(c => c.tagName === 'button') || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes('button')) return this.children.filter(c => c.tagName === 'button');
        return [];
      },
      getBoundingClientRect: () => ({ left: 40, top: 40, right: 60, bottom: 60 }),
      focus() { doc.activeElement = this; },
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        (listeners[type] ||= []).push(fn);
        if (signal) signal.addEventListener('abort', () => { listeners[type] = (listeners[type] || []).filter(f => f !== fn); }, { once: true });
      },
      removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...evt };
        let cur = this;
        while (cur) {
          const curListeners = cur === this ? listeners[type] : cur._getListeners?.(type);
          for (const fn of curListeners || []) fn(event);
          cur = cur.parentNode;
        }
        return event;
      },
      _getListeners: type => listeners[type]
    };
    return node;
  }

  const doc = {
    activeElement: null,
    createElement: tag => makeMockNode(tag),
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const signal = typeof opts === 'object' ? opts?.signal : undefined;
      if (signal?.aborted) return;
      const entry = { fn, capture };
      (docListeners[type] ||= []).push(entry);
      if (signal) signal.addEventListener('abort', () => { docListeners[type] = (docListeners[type] || []).filter(e => e !== entry); }, { once: true });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      docListeners[type] = (docListeners[type] || []).filter(entry => entry.fn !== fn || entry.capture !== capture);
    },
    dispatch(type, evt = {}) {
      for (const entry of [...(docListeners[type] || [])]) entry.fn(evt);
    }
  };
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener(type, fn, opts) {
      const signal = typeof opts === 'object' ? opts?.signal : undefined;
      if (signal?.aborted) return;
      (winListeners[type] ||= []).push(fn);
      if (signal) signal.addEventListener('abort', () => { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); }, { once: true });
    },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); },
    dispatch(type, evt = {}) {
      for (const fn of [...(winListeners[type] || [])]) fn(evt);
    }
  };

  globalThis.document = doc;
  globalThis.window = win;
  mockChrome.storage.local.set = async () => {};

  try {
    const popover = makeMockNode('div');
    popover.hidden = true;
    const grid = makeMockNode('div');
    const titleEl = makeMockNode('span');
    const closeBtn = makeMockNode('button');
    popover.append(titleEl, closeBtn, grid);

    let oldTrigger = makeMockNode('button');
    let rebuiltTrigger = null;
    const item = { code: '501042', name: 'PPLT' };
    settings.applyRawSettings({ subjects: {} });

    const cp = colorPopover.createColorPopover({
      popover,
      grid,
      titleEl,
      closeBtn,
      getRestoreFocus: () => rebuiltTrigger,
      onSaved: () => {
        oldTrigger.isConnected = false;
        rebuiltTrigger = makeMockNode('button');
      }
    });

    // 1) Arrow key navigation across 11 swatches
    cp.open(item, oldTrigger);
    const swatches = grid.children;
    assert.equal(swatches.length, 11);
    assert.equal(doc.activeElement, swatches[0]);

    swatches[0].dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(doc.activeElement, swatches[1]);
    swatches[1].dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, swatches[0]);
    swatches[0].dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(doc.activeElement, swatches[10]);
    swatches[0].dispatch('keydown', { key: 'ArrowDown' });
    assert.notEqual(doc.activeElement, swatches[0]);
    const downIdx = swatches.indexOf(doc.activeElement);
    assert(downIdx >= 4 && downIdx <= 10, `Expected ArrowDown to move to row 2, got ${downIdx}`);
    swatches[downIdx].dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(doc.activeElement, swatches[0]);

    // 2) Focus preserved onto rebuiltTrigger after async saveSettings + onSaved rebuild
    await swatches[2].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(popover.hidden, true);
    assert.equal(doc.activeElement, rebuiltTrigger);

    // 3) Auto-closes on outside capture-phase scroll (ignores inside scroll) and window resize
    cp.open(item, rebuiltTrigger);
    assert.equal(popover.hidden, false);
    assert.equal(docListeners.scroll?.some(e => e.capture === true), true);
    doc.dispatch('scroll', { target: grid });
    assert.equal(popover.hidden, false);
    doc.dispatch('scroll', { target: makeMockNode('div') });
    assert.equal(popover.hidden, true);

    cp.open(item, rebuiltTrigger);
    assert.equal(popover.hidden, false);
    win.dispatch('resize');
    assert.equal(popover.hidden, true);

    cp.destroy();
    assert.equal((winListeners.resize || []).length, 0);
    assert.equal((docListeners.scroll || []).length, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('Chrome and Firefox ZIP archives use the manifest version, forward-slash paths, and valid CRC32 for every entry', () => {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const zlib = require('node:zlib');
  const root = path.resolve(__dirname, '..', '..');
  const { version } = require('../../manifest.json');
  assert.equal(require('../../package.json').version, version);

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-build-test-'));
  try {
    execFileSync(process.execPath, [path.join(root, 'build.js'), 'all', '--zip'], {
      cwd: root,
      env: { ...process.env, TDTU_DIST_DIR: tmpDist },
      stdio: 'pipe'
    });

    for (const target of ['chrome', 'firefox']) {
      const zipPath = path.join(tmpDist, `tdtu-schedule-exporter-v${version}-${target}.zip`);
      assert(fs.existsSync(zipPath), `Expected zip archive at ${zipPath}`);
      const buf = fs.readFileSync(zipPath);
      assert.equal(buf.readUInt32LE(0), 0x04034b50, 'ZIP must start with local file header');

      // Locate EOCD signature 0x06054b50
      let eocdOffset = -1;
      for (let i = buf.length - 22; i >= Math.max(0, buf.length - 1024); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
      }
      assert(eocdOffset >= 0, 'ZIP must end with EOCD record');
      const entryCount = buf.readUInt16LE(eocdOffset + 10);
      const cdOffset = buf.readUInt32LE(eocdOffset + 16);
      assert(entryCount >= 30, `Expected >= 30 entries in ${target} zip, got ${entryCount}`);

      // Walk central directory and verify forward-slash paths, full inflation, and CRC32 for ALL entries
      const names = [];
      let manifestJson = null;
      let ptr = cdOffset;
      for (let i = 0; i < entryCount; i++) {
        assert.equal(buf.readUInt32LE(ptr), 0x02014b50, 'Invalid central directory header');
        const method = buf.readUInt16LE(ptr + 10);
        const expectedCrc = buf.readUInt32LE(ptr + 16);
        const compSize = buf.readUInt32LE(ptr + 20);
        const uncompSize = buf.readUInt32LE(ptr + 24);
        const nameLen = buf.readUInt16LE(ptr + 28);
        const extraLen = buf.readUInt16LE(ptr + 30);
        const commentLen = buf.readUInt16LE(ptr + 32);
        const localOffset = buf.readUInt32LE(ptr + 42);
        const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
        assert(!name.includes('\\'), `ZIP entry must use forward slashes only: ${name}`);
        names.push(name);

        assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `Invalid local header for ${name}`);
        const lNameLen = buf.readUInt16LE(localOffset + 26);
        const lExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const compressed = buf.subarray(dataStart, dataStart + compSize);
        assert(method === 0 || method === 8, `Unsupported compression method ${method} for ${name}`);
        const raw = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
        assert.equal(raw.length, uncompSize, `Size mismatch for ${name}`);
        assert.equal(crc32(raw), expectedCrc, `CRC32 mismatch for ${name}`);

        if (name === 'manifest.json') {
          manifestJson = JSON.parse(raw.toString('utf8'));
        }
        ptr += 46 + nameLen + extraLen + commentLen;
      }

      assert(names.includes('manifest.json'), `${target} zip missing manifest.json`);
      assert(names.includes('lib/templates.mjs'), `${target} zip missing lib/templates.mjs`);
      assert(names.includes('lib/bg-recheck.mjs'), `${target} zip missing lib/bg-recheck.mjs`);
      assert(names.includes('lib/tdtu-api.mjs'), `${target} zip missing lib/tdtu-api.mjs`);
      assert(names.includes('lib/tdtu-session.mjs'), `${target} zip missing lib/tdtu-session.mjs`);
      assert(names.includes('lib/tdtu-parser.mjs'), `${target} zip missing lib/tdtu-parser.mjs`);
      assert(names.includes('lib/tdtu-auth-dialog.mjs'), `${target} zip missing lib/tdtu-auth-dialog.mjs`);
      assert(names.includes('lib/term-picker.mjs'), `${target} zip missing lib/term-picker.mjs`);
      assert.equal(names.includes('lib/scrapers.mjs'), false, `${target} zip must not include legacy lib/scrapers.mjs`);
      assert.equal(manifestJson.version, version);
      assert.equal(manifestJson.permissions.includes('activeTab'), false, `${target} permissions must not include activeTab`);
      assert.equal(manifestJson.permissions.includes('scripting'), false, `${target} permissions must not include scripting`);
      assert(manifestJson.host_permissions.includes('https://mobile-api.tdtu.edu.vn/*'), `${target} host_permissions missing mobile-api`);
      assert(manifestJson.host_permissions.includes('https://www.googleapis.com/*'), `${target} host_permissions missing googleapis`);
      for (const legacyHost of ['stdportal.tdtu.edu.vn', 'lichhoc-lichthi.tdtu.edu.vn', 'teaching-quality-survey.tdtu.edu.vn']) {
        assert.equal(
          manifestJson.host_permissions.some(h => h.includes(legacyHost)),
          false,
          `${target} host_permissions must exclude legacy host ${legacyHost}`
        );
      }
      assert(
        manifestJson.content_security_policy?.extension_pages?.includes('connect-src https://www.googleapis.com https://mobile-api.tdtu.edu.vn'),
        `${target} CSP must allow connect-src https://www.googleapis.com https://mobile-api.tdtu.edu.vn`
      );
      if (target === 'chrome') {
        assert.equal(manifestJson.background.service_worker, 'background.js');
      } else {
        assert.equal(manifestJson.browser_specific_settings?.gecko?.id !== undefined, true);
        assert.deepEqual(
          manifestJson.browser_specific_settings?.gecko?.data_collection_permissions?.required,
          ['authenticationInfo']
        );
      }
    }
  } finally {
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
});

test('v8 Task 2: attachFloatingPopover clamps bottom viewport (top + height <= vh - 10) and cleans up listeners', async () => {
  const { scheduleUi } = await modPromise;
  assert.equal(typeof scheduleUi.attachFloatingPopover, 'function', 'schedule-ui.mjs must export attachFloatingPopover');
  assert.equal(typeof scheduleUi.recoverExpiredSyncJob, 'function', 'schedule-ui.mjs must export recoverExpiredSyncJob');
  assert.equal(typeof scheduleUi.newJobId, 'function', 'schedule-ui.mjs must export newJobId');

  const id1 = scheduleUi.newJobId('job');
  const id2 = scheduleUi.newJobId('job');
  assert.match(id1, /^job-/);
  assert.notEqual(id1, id2, 'newJobId must produce unique IDs even within the same millisecond');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const docListeners = {};
  const winListeners = {};
  globalThis.document = {
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const signal = typeof opts === 'object' ? opts?.signal : undefined;
      if (signal?.aborted) return;
      const entry = { fn, capture };
      (docListeners[type] ||= []).push(entry);
      if (signal) signal.addEventListener('abort', () => { docListeners[type] = (docListeners[type] || []).filter(e => e !== entry); }, { once: true });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      docListeners[type] = (docListeners[type] || []).filter(e => e.fn !== fn || e.capture !== capture);
    }
  };
  globalThis.window = {
    innerWidth: 400,
    innerHeight: 500,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, fn, opts) {
      const signal = typeof opts === 'object' ? opts?.signal : undefined;
      if (signal?.aborted) return;
      (winListeners[type] ||= []).push(fn);
      if (signal) signal.addEventListener('abort', () => { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); }, { once: true });
    },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); }
  };

  try {
    let closedCount = 0;
    const popover = {
      hidden: false,
      offsetWidth: 260,
      offsetHeight: 160,
      style: { left: '', top: '' },
      contains: () => false
    };
    const fp = scheduleUi.attachFloatingPopover({
      popover,
      onClose: () => { closedCount++; popover.hidden = true; }
    });

    // Anchor near bottom where neither below nor flipped above would fit without clamping
    const anchorBelow = {
      getBoundingClientRect: () => ({ left: 300, top: 480, bottom: 520, right: 360 }),
      contains: () => false
    };
    fp.arm();
    fp.position(anchorBelow);
    const top1 = Number.parseFloat(popover.style.top);
    const left1 = Number.parseFloat(popover.style.left);
    assert(top1 >= 10, `Expected top >= 10, got ${top1}`);
    assert(top1 + popover.offsetHeight <= 500 - 10, `Expected top (${top1}) + height (${popover.offsetHeight}) <= 490`);
    assert(left1 + popover.offsetWidth <= 400 - 10, `Expected left (${left1}) + width (${popover.offsetWidth}) <= 390`);

    // Anchor far off bottom (rect.top = 700 > vh) — must still clamp top + height <= vh - 10
    const anchorOffscreen = {
      getBoundingClientRect: () => ({ left: 20, top: 700, bottom: 730, right: 80 }),
      contains: () => false
    };
    fp.position(anchorOffscreen);
    const top2 = Number.parseFloat(popover.style.top);
    assert(top2 >= 10 && top2 + popover.offsetHeight <= 500 - 10, `Expected clamped top (${top2}) + height <= 490`);

    // Escape closes popover
    for (const { fn } of (docListeners.keydown || [])) fn({ key: 'Escape', preventDefault() {} });
    assert.equal(closedCount, 1);

    fp.destroy();
    assert.equal((docListeners.click || []).length, 0);
    assert.equal((docListeners.keydown || []).length, 0);
    assert.equal((docListeners.scroll || []).length, 0);
    assert.equal((winListeners.resize || []).length, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('v8 Task 2: recoverExpiredSyncJob returns boolean, collection-scope resets startWeek on term change & syncs weeksToCollect', async () => {
  const { scheduleUi } = await modPromise;
  const { createCollectionScopeController } = await import('../../lib/collection-scope.mjs');
  const prevSet = mockChrome.storage.local.set;
  const written = [];
  try {
    mockChrome.storage.local.set = async obj => { written.push(obj); };
    assert.equal(scheduleUi.recoverExpiredSyncJob(null), false);
    assert.equal(scheduleUi.recoverExpiredSyncJob({ state: 'running', leaseUntil: Date.now() + 60000 }), false);
    assert.equal(scheduleUi.recoverExpiredSyncJob({ jobId: 'j1', state: 'running', leaseUntil: Date.now() - 1000 }), true);
    assert.equal(written.length, 1);
    assert.equal(written[0].syncJob.state, 'error');
    assert.equal(written[0].syncJob.leaseUntil, 0);
  } finally {
    mockChrome.storage.local.set = prevSet;
  }

  const listeners = {};
  const makeSelect = value => ({
    value,
    dataset: {},
    disabled: false,
    hidden: false,
    addEventListener(type, fn) { (listeners[type] ||= []).push({ target: this, fn }); },
    replaceChildren() {}
  });
  const termSelect = makeSelect('20261');
  const startWeekSelect = makeSelect('2026-11-16');
  const scopeWeeksInput = { value: '2', disabled: false, hidden: false };
  const settingsObj = { weeksToCollect: 3 };
  const scopeCtrl = createCollectionScopeController({
    els: { termSelect, startWeekSelect, scopeWeeksInput },
    getMode: () => 'classes',
    getSettings: () => settingsObj,
    isBusy: () => false
  });
  assert.equal(scopeWeeksInput.value, '3');

  scopeCtrl.hydrateSnapshot({ selectedTermId: { classes: '20261', exams: '' }, selectedStartIso: '2026-11-16', scopeWeeksCount: 5 });
  assert.equal(scopeWeeksInput.value, '5');

  // Changing termSelect immediately clears startWeekSelect.value to ''
  termSelect.value = '20262';
  for (const l of (listeners.change || [])) {
    if (l.target === termSelect) l.fn();
  }
  assert.equal(startWeekSelect.value, '');
  assert.equal(scopeCtrl.getRequestScope('classes').startIso, null);
  assert.equal(scopeCtrl.getRequestScope('classes').termId, '20262');

  // syncWeeksFromSettings updates input from SETTINGS.weeksToCollect
  settingsObj.weeksToCollect = 8;
  scopeCtrl.syncWeeksFromSettings();
  assert.equal(scopeWeeksInput.value, '8');

  // preferredTerm derivation for exams: priority selectedTermId.classes -> selected -> currentTermId; null when explicit exam term chosen
  scopeCtrl.hydrateSnapshot({
    portalOptions: { classes: { terms: [], weeks: [] }, exams: { terms: [] } },
    selectedTermId: { classes: '', exams: '' },
    requestedExamTermId: '',
    selectedStartIso: ''
  });
  scopeCtrl.applyPortalOptions('classes', {
    terms: [
      { value: '501', id: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027', selected: true },
      { value: '502', id: '502', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027', selected: false }
    ],
    currentTermId: '501',
    weeks: []
  });
  assert.deepEqual(scopeCtrl.getRequestScope('exams'), {
    termId: null,
    preferredTerm: { id: '501', value: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027' }
  });

  // selectedTermId.classes takes precedence over selected: true
  termSelect.value = '502';
  for (const l of (listeners.change || [])) {
    if (l.target === termSelect) l.fn();
  }
  assert.deepEqual(scopeCtrl.getRequestScope('exams'), {
    termId: null,
    preferredTerm: { id: '502', value: '502', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027' }
  });

  // currentTermId fallback when neither selectedTermId.classes nor selected is set
  scopeCtrl.hydrateSnapshot({
    portalOptions: {
      classes: {
        terms: [
          { value: '501', id: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027', selected: false },
          { value: '502', id: '502', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027', selected: false }
        ],
        currentTermId: '502',
        weeks: []
      },
      exams: { terms: [] }
    },
    selectedTermId: { classes: '', exams: '' },
    requestedExamTermId: '',
    selectedStartIso: ''
  });
  assert.deepEqual(scopeCtrl.getRequestScope('exams'), {
    termId: null,
    preferredTerm: { id: '502', value: '502', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027' }
  });

  // Explicit exam term returns preferredTerm: null
  scopeCtrl.hydrateSnapshot({
    portalOptions: {
      classes: {
        terms: [{ value: '501', id: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027', selected: true }],
        currentTermId: '501',
        weeks: []
      },
      exams: { terms: [{ value: '901', label: 'HK1/2026-2027', selected: true }], currentTermId: '901' }
    },
    selectedTermId: { classes: '501', exams: '901' },
    requestedExamTermId: '901',
    selectedStartIso: ''
  });
  assert.deepEqual(scopeCtrl.getRequestScope('exams'), {
    termId: '901',
    preferredTerm: null
  });

  // Sign-out hydrateSnapshot reset clears selectedTermId, selectedStartIso, exam currentTermId, and preferredTerm
  scopeCtrl.applyPortalOptions('exams', { terms: [{ value: '20261', label: 'HK1', selected: true }], currentTermId: '20261' });
  scopeCtrl.hydrateSnapshot({
    portalOptions: { classes: { terms: [], weeks: [] }, exams: { terms: [] } },
    selectedTermId: { classes: '', exams: '' },
    requestedExamTermId: '',
    selectedStartIso: ''
  });
  assert.equal(scopeCtrl.getRequestScope('classes').termId, null);
  assert.equal(scopeCtrl.getRequestScope('classes').startIso, null);
  assert.deepEqual(scopeCtrl.getRequestScope('exams'), { termId: null, preferredTerm: null });
});

test('popup-sync handles undefined sendMessage, busy started:false, cancel, and storage status transitions without soft-locking', async () => {
  const { popupSync, settings, i18n } = await modPromise;
  const prevDoc = globalThis.document;

  function makeEl(tag) {
    const listeners = Object.create(null);
    return {
      tagName: tag,
      dataset: {},
      className: '',
      classList: { toggle() {} },
      attrs: Object.create(null),
      children: [],
      disabled: false,
      hidden: false,
      textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) {
        this.children = [...items];
        this.textContent = items.map(c => c?.textContent ?? '').join('');
      },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      async click() {
        for (const fn of listeners.click || []) await fn({ target: this });
      }
    };
  }

  globalThis.document = {
    documentElement: { lang: 'en' },
    body: { classList: { toggle() {} } },
    querySelectorAll: () => [],
    createElement: tag => makeEl(tag),
    createTextNode: text => ({ textContent: String(text) })
  };

  try {
    const storedSettings = {
      schemaVersion: 6,
      language: 'en',
      clientId: '123456-demo.apps.googleusercontent.com',
      animateMascot: false
    };
    settings.applyRawSettings(storedSettings);
    mockChrome.storage.local.get = async key => {
      if (key === 'settings') return { settings: storedSettings };
      if (key === 'syncJob') return { syncJob: { jobId: 'active-job-1', state: 'running', ts: Date.now() } };
      return {};
    };

    const els = {
      syncStatusEl: makeEl('div'),
      syncGoogleBtn: makeEl('button'),
      cancelSyncBtn: makeEl('button'),
      fetchBtn: makeEl('button'),
      staleCacheRefreshBtn: makeEl('button'),
      exportBtns: makeEl('div')
    };
    els.syncStatusEl.hidden = true;
    els.cancelSyncBtn.hidden = true;
    els.exportBtns.hidden = false;

    const statusEvents = [];
    const runningTransitions = [];
    const sampleClass = {
      name: 'Algorithms', code: '502044', room: 'F307', group: 'Nhóm 1',
      dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2099-11-09'
    };

    const ctrl = popupSync.createPopupSyncController({
      els,
      getState: () => ({
        examSchedule: null,
        scheduleData: [sampleClass],
        scheduleRange: { from: '2099-11-09', to: '2099-11-16' },
        visibleData: () => [sampleClass],
        visibleExams: () => [],
        settings: settings.SETTINGS
      }),
      onSyncRunningChange: running => runningTransitions.push(running),
      setStatus: (type, msg) => statusEvents.push({ type, msg })
    });

    // 1. sendMessage returning undefined must set error UI and re-enable #syncGoogle
    let calls = 0;
    mockChrome.runtime.sendMessage = async () => { calls++; return undefined; };
    await els.syncGoogleBtn.click();
    assert.equal(calls, 1);
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'error');
    assert.match(els.syncStatusEl.textContent, new RegExp(i18n.tr('sync.cannotStart').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(els.syncGoogleBtn.disabled, false);
    assert.equal(els.cancelSyncBtn.hidden, true);

    // 2. started: false without reason:'busy' also sets error UI cleanly
    mockChrome.runtime.sendMessage = async () => { calls++; return { started: false, reason: 'other' }; };
    await els.syncGoogleBtn.click();
    assert.equal(calls, 2);
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'error');
    assert.equal(els.syncGoogleBtn.disabled, false);

    // 3. started: false with reason:'busy' adopts active jobId and shows running UI; cancel sends active jobId
    const sentMessages = [];
    mockChrome.runtime.sendMessage = async msg => {
      sentMessages.push(msg);
      if (msg.type === 'sync:start') return { started: false, reason: 'busy' };
      return { cancelled: true };
    };
    await els.syncGoogleBtn.click();
    assert.equal(ctrl.isRunning(), true);
    assert.match(els.syncStatusEl.textContent, new RegExp(i18n.tr('sync.alreadyRunning').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(els.cancelSyncBtn.hidden, false);
    await els.cancelSyncBtn.click();
    assert.deepEqual(sentMessages.at(-1), { type: 'sync:cancel', jobId: 'active-job-1' });

    // 4. storage.onChanged transitions running -> done / cancelled / error
    ctrl.handleStorageChange({
      syncJob: { newValue: { jobId: 'active-job-1', state: 'done', ts: Date.now(), summary: 'Done ✓ Created 1, updated 0, deleted 0 events' } }
    });
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'done');
    assert.equal(els.syncGoogleBtn.disabled, false);
    assert.equal(els.cancelSyncBtn.hidden, true);

    ctrl.handleStorageChange({
      syncJob: { newValue: { jobId: 'active-job-2', state: 'running', ts: Date.now(), leaseUntil: Date.now() + 60000, msg: 'Syncing 1/2…' } }
    });
    assert.equal(ctrl.isRunning(), true);
    ctrl.handleStorageChange({
      syncJob: { newValue: { jobId: 'active-job-2', state: 'cancelled', ts: Date.now() } }
    });
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'cancelled');
    assert.equal(runningTransitions.at(-1), false);
    assert.equal(statusEvents.length, 0);

    // 5. Stale 'busy' response when syncJob already finished ('done') must NOT trap popup in 'running'
    mockChrome.storage.local.get = async key => {
      if (key === 'settings') return { settings: storedSettings };
      if (key === 'syncJob') {
        return { syncJob: { jobId: 'active-job-3', state: 'done', ts: Date.now(), summary: 'Synced 3 events' } };
      }
      return {};
    };
    mockChrome.runtime.sendMessage = async () => ({ started: false, reason: 'busy' });
    await els.syncGoogleBtn.click();
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'done');
    assert.equal(els.syncStatusEl.textContent.includes('Synced 3 events'), true);
    assert.equal(els.cancelSyncBtn.hidden, true);
    assert.equal(els.syncGoogleBtn.disabled, false);

    // 6. Stale 'busy' response when syncJob has an expired lease falls back to error ('sync.cannotStart')
    mockChrome.storage.local.get = async key => {
      if (key === 'settings') return { settings: storedSettings };
      if (key === 'syncJob') {
        return { syncJob: { jobId: 'active-job-4', state: 'running', ts: Date.now() - 1000, leaseUntil: Date.now() - 100 } };
      }
      return {};
    };
    await els.syncGoogleBtn.click();
    assert.equal(ctrl.isRunning(), false);
    assert.equal(els.syncStatusEl.dataset.syncState, 'error');
    assert.match(els.syncStatusEl.textContent, new RegExp(i18n.tr('sync.cannotStart').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(els.cancelSyncBtn.hidden, true);
    assert.equal(els.syncGoogleBtn.disabled, false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('schedule-ui createLocalSettingsSaver tracks snapshot and rolls back on write error', async () => {
  const { scheduleUi, settings } = await modPromise;
  settings.applyRawSettings({ language: 'en', showPastSemesters: false });
  const saver = scheduleUi.createLocalSettingsSaver(settings.SETTINGS);
  const initialSnap = saver.getSnapshot();
  assert.equal(initialSnap, scheduleUi.snapshotSettings(settings.SETTINGS));

  mockChrome.storage.local.set = async () => {};
  await saver.save({ ...settings.SETTINGS, showPastSemesters: true });
  assert.notEqual(saver.getSnapshot(), initialSnap);
  assert.equal(JSON.parse(saver.getSnapshot()).showPastSemesters, true);

  const afterSaveSnap = saver.getSnapshot();
  mockChrome.storage.local.set = async () => { throw new Error('disk full'); };
  await assert.rejects(() => saver.save({ ...settings.SETTINGS, showPastSemesters: false }), /disk full/);
  assert.equal(saver.getSnapshot(), afterSaveSnap);
});

test('v9 Task 2: wireExportDialog uses drag-safe light dismiss fallback and removes manual Tab trap', async () => {
  const { scheduleUi } = await modPromise;
  const prevDoc = globalThis.document;

  function makeSignalTarget() {
    const listeners = new Map();
    return {
      listeners,
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...evt };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
        return event;
      }
    };
  }

  const doc = { activeElement: null };
  globalThis.document = doc;
  try {
    const trigger = { disabled: false, hidden: false, focusCount: 0, focus() { this.focusCount++; doc.activeElement = this; } };
    const primaryBtn = { focusCount: 0, focus() { this.focusCount++; doc.activeElement = this; } };
    let closeCount = 0;
    const dialog = Object.assign(makeSignalTarget(), {
      open: false,
      showModal() { this.open = true; },
      close() { closeCount++; this.open = false; this.dispatch('close'); },
      getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 300 })
    });

    const modal = scheduleUi.wireExportDialog({ dialog, trigger, primaryBtn });
    modal.open();
    assert.equal(dialog.open, true);
    assert.equal(doc.activeElement, primaryBtn);

    // Drag-out protection: pointerdown inside -> pointerup outside -> click outside must NOT close
    dialog.dispatch('pointerdown', { target: dialog, clientX: 150, clientY: 150 });
    dialog.dispatch('pointerup', { target: dialog, clientX: 20, clientY: 150 });
    dialog.dispatch('click', { target: dialog, clientX: 20, clientY: 150 });
    assert.equal(closeCount, 0, 'drag-out from inside dialog to backdrop must not close');
    assert.equal(dialog.open, true);

    // True outside pointerdown + outside pointerup MUST close and restore focus to trigger
    dialog.dispatch('pointerdown', { target: dialog, clientX: 20, clientY: 150 });
    dialog.dispatch('pointerup', { target: dialog, clientX: 20, clientY: 150 });
    assert.equal(closeCount, 1, 'backdrop click (pointerdown + pointerup outside) must close dialog');
    assert.equal(dialog.open, false);
    assert.equal(trigger.focusCount, 1);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('v9 Task 2: createConfirmDialog resolves confirm/cancel/Escape, resets returnValue, and focuses Cancel', async () => {
  const { scheduleUi } = await modPromise;
  assert.equal(typeof scheduleUi.createConfirmDialog, 'function', 'schedule-ui.mjs must export createConfirmDialog');

  const prevDoc = globalThis.document;
  const doc = { activeElement: null };
  globalThis.document = doc;

  function makeDialog() {
    const listeners = new Map();
    return {
      open: false,
      returnValue: '',
      listeners,
      showModal() { this.open = true; },
      close(val) {
        if (val !== undefined) this.returnValue = String(val);
        this.open = false;
        this.dispatch('close');
      },
      getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 300 }),
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      dispatch(type, evt = {}) {
        const event = { target: this, ...evt };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
        return event;
      }
    };
  }

  try {
    const dialog = makeDialog();
    const titleEl = { textContent: '' };
    const messageEl = { textContent: '' };
    const confirmClasses = new Set();
    const confirmBtn = {
      textContent: '',
      classList: {
        toggle(cls, force) { if (force) confirmClasses.add(cls); else confirmClasses.delete(cls); }
      }
    };
    const cancelBtn = { focusCount: 0, focus() { this.focusCount++; doc.activeElement = this; } };

    const modal = scheduleUi.createConfirmDialog({ dialog, titleEl, messageEl, confirmBtn, cancelBtn });

    // 1) Confirm resolves true and resets returnValue
    const p1 = modal.confirm({ title: 'Reset', message: 'Reset all?', confirmLabel: 'Restore defaults' });
    assert.equal(dialog.open, true);
    assert.equal(titleEl.textContent, 'Reset');
    assert.equal(messageEl.textContent, 'Reset all?');
    assert.equal(confirmBtn.textContent, 'Restore defaults');
    assert.equal(doc.activeElement, cancelBtn);
    dialog.returnValue = 'confirm';
    dialog.close();
    assert.equal(await p1, true);
    assert.equal(dialog.returnValue, '');

    // 2) Cancel resolves false, resets returnValue, and restores default confirmBtn label when confirmLabel is omitted
    const p2 = modal.confirm({ title: 'Delete', message: 'Delete login?' });
    assert.equal(confirmBtn.textContent, 'Confirm', 'omitting confirmLabel must restore default tr("common.confirm")');
    assert.equal(doc.activeElement, cancelBtn);
    dialog.returnValue = 'cancel';
    dialog.close();
    assert.equal(await p2, false);
    assert.equal(dialog.returnValue, '');

    // 3) Escape (empty returnValue) resolves false
    const p3 = modal.confirm({ title: 'Purge', message: 'Delete events?' });
    dialog.dispatch('cancel');
    dialog.returnValue = '';
    dialog.close();
    assert.equal(await p3, false);
    assert.equal(dialog.returnValue, '');
    assert.equal(dialog.listeners.get('close')?.size || 0, 0, 'AbortController must remove listeners after close');

    // 4) Re-entrant confirm() ignores stale async close event queued from prior pendingFinish(false)
    const queuedCloses = [];
    const origClose = dialog.close.bind(dialog);
    dialog.close = val => {
      if (val !== undefined) dialog.returnValue = String(val);
      dialog.open = false;
      queuedCloses.push(() => dialog.dispatch('close'));
    };
    let p5Settled = false;
    const p4 = modal.confirm({ title: 'First', message: 'First?', confirmLabel: 'First OK' });
    const p5 = modal.confirm({ title: 'Second', message: 'Second?' });
    p5.then(() => { p5Settled = true; });
    assert.equal(await p4, false, 'prior confirm() must resolve false when superseded');
    assert.equal(dialog.open, true);
    assert.equal(confirmBtn.textContent, 'Confirm');
    assert.equal(queuedCloses.length, 1);
    // Deliver queued close from p4 while p5 still has dialog.open === true
    queuedCloses.shift()();
    await Promise.resolve();
    assert.equal(p5Settled, false, 'stale queued close from prior confirm() must not settle active dialog');
    dialog.close = origClose;
    dialog.returnValue = 'confirm';
    dialog.close();
    assert.equal(await p5, true);
    assert.equal(dialog.returnValue, '');
    assert.equal(dialog.listeners.get('close')?.size || 0, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('v9 Task 2: attachFloatingPopover drives native Popover API and cleans up scroll/resize via AbortController', async () => {
  const { scheduleUi } = await modPromise;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  const docListeners = new Map();
  const winListeners = new Map();
  function bindWithSignal(map, type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const signal = typeof opts === 'object' ? opts?.signal : undefined;
    if (signal?.aborted) return;
    const entry = { fn, capture };
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(entry);
    if (signal) signal.addEventListener('abort', () => map.get(type)?.delete(entry), { once: true });
  }

  globalThis.document = {
    addEventListener(type, fn, opts) { bindWithSignal(docListeners, type, fn, opts); },
    removeEventListener(type, fn) {
      for (const e of docListeners.get(type) || []) if (e.fn === fn) docListeners.get(type).delete(e);
    }
  };
  globalThis.window = {
    innerWidth: 800,
    innerHeight: 600,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, fn, opts) { bindWithSignal(winListeners, type, fn, opts); },
    removeEventListener(type, fn) {
      for (const e of winListeners.get(type) || []) if (e.fn === fn) winListeners.get(type).delete(e);
    }
  };

  try {
    let popoverOpen = false;
    let showCalls = 0;
    let hideCalls = 0;
    const popListeners = new Map();
    const popover = {
      offsetWidth: 260,
      offsetHeight: 110,
      style: { left: '', top: '' },
      showPopover() { showCalls++; popoverOpen = true; },
      hidePopover() { hideCalls++; popoverOpen = false; },
      matches(sel) { return sel === ':popover-open' ? popoverOpen : false; },
      contains: () => false,
      addEventListener(type, fn, opts) { bindWithSignal(popListeners, type, fn, opts); },
      dispatch(type, evt = {}) {
        for (const e of [...(popListeners.get(type) || [])]) e.fn(evt);
      }
    };

    const closeArgs = [];
    const fp = scheduleUi.attachFloatingPopover({
      popover,
      onClose: restoreFocus => closeArgs.push(restoreFocus)
    });
    assert.equal(typeof fp.open, 'function', 'attachFloatingPopover must return open()');
    assert.equal(typeof fp.close, 'function', 'attachFloatingPopover must return close()');
    assert.equal(typeof fp.isOpen, 'function', 'attachFloatingPopover must return isOpen()');

    const anchor = { getBoundingClientRect: () => ({ left: 40, top: 40, right: 80, bottom: 70 }) };
    fp.open(anchor);
    assert.equal(showCalls, 1);
    assert.equal(fp.isOpen(), true);
    assert.equal(docListeners.get('click')?.size || 0, 0, 'native popover must not attach document click listener');
    assert.equal(docListeners.get('scroll')?.size || 0, 1);
    assert.equal(winListeners.get('resize')?.size || 0, 1);

    // Native toggle close (e.g. Escape) invokes onClose(true) and aborts scroll/resize listeners
    for (const e of [...(docListeners.get('keydown') || [])]) e.fn({ key: 'Escape', defaultPrevented: false });
    popoverOpen = false;
    popover.dispatch('toggle', { oldState: 'open', newState: 'closed' });
    assert.deepEqual(closeArgs, [true]);
    assert.equal(fp.isOpen(), false);
    assert.equal(docListeners.get('scroll')?.size || 0, 0, 'scroll listener must be removed on toggle close');
    assert.equal(winListeners.get('resize')?.size || 0, 0, 'resize listener must be removed on toggle close');

    // Programmatic open -> close calls hidePopover() and ignores subsequent queued toggle event
    fp.open(anchor);
    assert.equal(showCalls, 2);
    fp.close();
    assert.equal(hideCalls, 1);
    popover.dispatch('toggle', { oldState: 'open', newState: 'closed' });
    assert.equal(closeArgs.length, 1, 'programmatic close must not re-fire onClose on queued toggle');

    fp.destroy();
    assert.equal(popListeners.get('toggle')?.size || 0, 0, 'destroy must remove toggle listener');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('createTdtuAuthDialog validates inputs/PIN, sends tdtu:login, wipes secrets immediately, and surfaces errors', async () => {
  const { createTdtuAuthDialog } = await import('../../lib/tdtu-auth-dialog.mjs');
  const { i18n } = await modPromise;
  const prevDoc = globalThis.document;

  function makeEventNode(tag) {
    const listeners = new Map();
    const attrs = Object.create(null);
    return {
      tagName: tag,
      type: tag === 'input' ? 'password' : '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      textContent: '',
      title: '',
      dataset: {},
      attrs,
      children: [],
      focusCount: 0,
      listeners,
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      querySelector() { return null; },
      replaceChildren(...items) { this.children = [...items]; },
      focus() { this.focusCount++; doc.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch('close'); },
      getBoundingClientRect: () => ({ left: 100, right: 360, top: 100, bottom: 360 }),
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      async dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...evt };
        for (const fn of [...(listeners.get(type) || [])]) await fn(event);
        return event;
      }
    };
  }

  const doc = {
    activeElement: null,
    createElementNS: (_ns, tag) => makeEventNode(tag)
  };
  globalThis.document = doc;

  try {
    const dialog = makeEventNode('dialog');
    const form = makeEventNode('form');
    const studentIdInput = makeEventNode('input');
    studentIdInput.type = 'text';
    const passwordInput = makeEventNode('input');
    passwordInput.type = 'password';
    const togglePasswordBtn = makeEventNode('button');
    const saveVaultCheckbox = makeEventNode('input');
    saveVaultCheckbox.type = 'checkbox';
    const pinWrap = makeEventNode('div');
    pinWrap.hidden = true;
    const pinInput = makeEventNode('input');
    pinInput.type = 'password';
    const errorEl = makeEventNode('p');
    errorEl.hidden = true;
    const submitBtn = makeEventNode('button');
    const cancelBtn = makeEventNode('button');

    const sent = [];
    let nextResponse = { ok: true, session: { mssv: '52200123', fullName: 'Nguyen Van A', hasSecondMajor: false } };
    let passwordValueDuringSend = null;
    let pinValueDuringSend = null;
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      sent.push(msg);
      passwordValueDuringSend = passwordInput.value;
      pinValueDuringSend = pinInput.value;
      return nextResponse;
    };

    const authDialog = createTdtuAuthDialog({
      dialog, form, studentIdInput, passwordInput, togglePasswordBtn,
      saveVaultCheckbox, pinWrap, pinInput, errorEl, submitBtn, cancelBtn
    });

    // 1) Empty fields fail client-side validation without sending tdtu:login
    const p1 = authDialog.requestSignIn();
    assert.equal(dialog.open, true);
    studentIdInput.value = '   ';
    passwordInput.value = '';
    await form.dispatch('submit');
    assert.equal(sent.length, 0);
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, i18n.tr('auth.errEmpty'));

    // 2) Short PIN fails client-side validation before sending tdtu:login
    studentIdInput.value = '52200123';
    passwordInput.value = 'secret-pass';
    saveVaultCheckbox.checked = true;
    await saveVaultCheckbox.dispatch('change');
    assert.equal(pinWrap.hidden, false, 'checking saveVault must reveal pinWrap');
    pinInput.value = '123';
    await form.dispatch('submit');
    assert.equal(sent.length, 0, 'invalid PIN must block tdtu:login before network call');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, i18n.tr('settings.portalErrPinShort'));
    assert.equal(passwordInput.value, '', 'password input must be wiped on submit');
    assert.equal(pinInput.value, '', 'PIN input must be wiped on submit');

    // 2b) Vault bounds check rejects short MSSV when saveToVault is checked with auth.errInvalid
    studentIdInput.value = 'ab';
    passwordInput.value = 'secret-pass';
    saveVaultCheckbox.checked = true;
    pinInput.value = '';
    await form.dispatch('submit');
    assert.equal(sent.length, 0);
    assert.equal(errorEl.textContent, i18n.tr('auth.errInvalid'));

    // 2c) Undefined sendMessage response maps to auth.errNetwork and disables togglePasswordBtn while busy
    let toggleDisabledDuringSend = null;
    const prevSend = mockChrome.runtime.sendMessage;
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      toggleDisabledDuringSend = togglePasswordBtn.disabled;
      return undefined;
    };
    studentIdInput.value = '52200123';
    passwordInput.value = 'secret-pass';
    saveVaultCheckbox.checked = false;
    await form.dispatch('submit');
    assert.equal(toggleDisabledDuringSend, true, 'togglePasswordBtn must be disabled while submitting');
    assert.equal(togglePasswordBtn.disabled, false, 'togglePasswordBtn must re-enable after failure');
    assert.equal(errorEl.textContent, i18n.tr('auth.errNetwork'));
    mockChrome.runtime.sendMessage = prevSend;

    // 3) Server failure surfaces error message and keeps modal open
    nextResponse = { ok: false, code: 'INVALID_CREDENTIALS', error: 'Sai mật khẩu' };
    studentIdInput.value = '52200123';
    passwordInput.value = 'wrong-pass';
    saveVaultCheckbox.checked = true;
    pinInput.value = '1234';
    await form.dispatch('submit');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      type: 'tdtu:login',
      username: '52200123',
      password: 'wrong-pass',
      saveToVault: true,
      pin: '1234'
    });
    assert.equal(passwordValueDuringSend, '', 'passwordInput.value must be cleared before awaiting login response');
    assert.equal(pinValueDuringSend, '', 'pinInput.value must be cleared before awaiting login response');
    assert.equal(dialog.open, true, 'dialog stays open after server rejection');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Sai mật khẩu');

    // 4) Success resolves { ok: true, session } and closes dialog
    nextResponse = { ok: true, session: { mssv: '52200123', fullName: 'Nguyen Van A', hasSecondMajor: true } };
    studentIdInput.value = '52200123';
    passwordInput.value = 'correct-pass';
    saveVaultCheckbox.checked = false;
    await saveVaultCheckbox.dispatch('change');
    assert.equal(pinWrap.hidden, true);
    await form.dispatch('submit');
    const res1 = await p1;
    assert.deepEqual(res1, { ok: true, session: nextResponse.session });
    assert.equal(dialog.open, false);
    assert.equal(passwordInput.value, '');
    assert.equal(pinInput.value, '');
    assert.equal(form.listeners.get('submit')?.size || 0, 0, 'AbortController must clean up form listeners');

    // 5) Abort immediately wipes secrets and resolves { ok: false, session: null }
    const ac = new AbortController();
    const p2 = authDialog.requestSignIn(ac.signal);
    passwordInput.value = 'in-progress-secret';
    pinInput.value = '9999';
    ac.abort();
    const res2 = await p2;
    assert.deepEqual(res2, { ok: false, session: null });
    assert.equal(dialog.open, false);
    assert.equal(passwordInput.value, '');
    assert.equal(pinInput.value, '');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('createCollectionRunner handles VAULT_LOCKED, AUTH_REQUIRED, and cancel via tdtu:* messages with zero chrome.tabs.remove', async () => {
  const { createCollectionRunner } = await import('../../lib/collection-runner.mjs');
  const prevDoc = globalThis.document;

  function makeNode(tag = 'div') {
    const node = {
      tagName: tag,
      hidden: false,
      disabled: false,
      textContent: '',
      attrs: Object.create(null),
      children: [],
      get childNodes() { return this.children; },
      dataset: {},
      classList: { toggle() {}, add() {}, remove() {} },
      style: { setProperty() {} },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      focus() {}
    };
    return node;
  }

  globalThis.document = {
    hasFocus: () => false,
    createElement: tag => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createDocumentFragment: () => makeNode('fragment'),
    createTextNode: text => ({ textContent: String(text) })
  };

  try {
    let tabRemoveCalls = 0;
    mockChrome.tabs.remove = async () => { tabRemoveCalls++; };

    const sampleWeeks = [{
      complete: true,
      range: { from: '2026-11-09', to: '2026-11-16' },
      classes: [{
        name: 'PPLT', code: '501042', room: 'F307', group: 'Nhóm 1',
        dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09'
      }]
    }];
    const sampleSession = { mssv: '52200123', fullName: 'Nguyen Van A', hasSecondMajor: false };

    function makeRunnerHarness({ vaultDialog, authDialog, onSessionChange, examScope = null }) {
      let mode = 'classes';
      let weeks = [];
      let previews = [];
      let examTabs = [];
      let examPreviews = [];
      let activeIndex = 0;
      const statuses = [];
      const stepsSeen = [];
      const portalOptsApplied = [];
      const els = {
        agendaEl: makeNode('div'),
        retryBtn: makeNode('button'),
        syncBtn: makeNode('button'),
        downloadAllBtn: makeNode('button')
      };
      const runner = createCollectionRunner({
        els,
        getMode: () => mode,
        setMode: m => { mode = m; },
        getSettings: () => ({ upcomingOnly: false, language: 'en', subjects: {}, blacklist: [], skippedSessions: [] }),
        setCachedSchedule: () => {},
        getWeeks: () => weeks,
        setWeeks: w => { weeks = w; },
        getPreviews: () => previews,
        setPreviews: p => { previews = p; },
        getExamTabs: () => examTabs,
        setExamTabs: t => { examTabs = t; },
        getExamPreviews: () => examPreviews,
        setExamPreviews: p => { examPreviews = p; },
        setActiveIndex: i => { activeIndex = i; },
        clearPreviewDiffMap: () => {},
        scopeCtrl: {
          getRequestScope: reqMode => reqMode === 'exams' && examScope
            ? examScope
            : { count: 2, termId: '20261', startIso: null },
          applyPortalOptions: (m, opts) => portalOptsApplied.push({ m, opts })
        },
        syncCtrl: {
          isBusy: () => false,
          clearSyncedPayloads: () => {},
          persistSession: () => {},
          isWeekSynced: () => false,
          isExamTabSynced: () => false
        },
        vaultDialog,
        authDialog,
        onSessionChange,
        viewCtx: {
          getSettings: () => ({ upcomingOnly: false, language: 'en', subjects: {}, blacklist: [], skippedSessions: [] }),
          getViewMode: () => 'agenda',
          getColorPopover: () => ({ open() {}, close() {} }),
          onCloseGridInspect: () => {},
          getPreviewDiffMap: () => Object.create(null),
          getExamClassClashByClass: () => new Map(),
          getExamClassClashByExam: () => new Map(),
          getFilterState: () => ({ query: '', conflictsOnly: false }),
          onSkipSession: () => {},
          onInspectGridBlock: () => {}
        },
        setStatus: (type, msg) => statuses.push({ type, msg }),
        setCollectProgress: () => {},
        closeFloatingPopovers: () => {},
        resetFilter: () => {},
        recomputeCrossOverlaps: () => {},
        refreshCurrentPreviews: () => {},
        render: () => { stepsSeen.push(runner.getStep()); }
      });
      return { runner, getWeeks: () => weeks, getPreviews: () => previews, statuses, stepsSeen, portalOptsApplied, els };
    }

    // 1) VAULT_LOCKED -> vaultDialog.requestUnlock() -> retry tdtu:collect-weeks -> renders weeks
    let collectAttempts = 0;
    let vaultUnlockCalls = 0;
    const sentMessages1 = [];
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'schedule:cache-save') return { saved: true, cache: { classes: sampleWeeks[0].classes, exams: [] } };
      sentMessages1.push(msg);
      if (msg?.type === 'tdtu:collect-weeks') {
        collectAttempts++;
        if (collectAttempts === 1) return { ok: false, code: 'VAULT_LOCKED', error: 'Vault locked' };
        return { ok: true, weeks: sampleWeeks, portalOptions: { terms: [{ value: '20261', label: 'HK1', selected: true }], weeks: [] }, session: sampleSession };
      }
      return { ok: true };
    };
    const sessionUpdates1 = [];
    const h1 = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { vaultUnlockCalls++; return true; } },
      authDialog: { async requestSignIn() { throw new Error('authDialog must not open when vault unlocks'); } },
      onSessionChange: s => sessionUpdates1.push(s)
    });
    await h1.runner.collect();
    assert.equal(h1.runner.hasError(), false, `Unexpected collect error: ${JSON.stringify(h1.statuses)}`);
    assert.equal(vaultUnlockCalls, 1);
    assert.equal(collectAttempts, 2);
    assert.equal(h1.getWeeks().length, 1);
    assert.equal(h1.getPreviews().length, 1);
    assert.equal(h1.runner.getStep(), 2);
    assert.equal(h1.portalOptsApplied.length, 1);
    assert.deepEqual(sessionUpdates1.at(-1), sampleSession);
    assert.equal(tabRemoveCalls, 0);

    // 2) AUTH_REQUIRED -> authDialog.requestSignIn() -> onSessionChange -> retry tdtu:collect-weeks
    let collectAttempts2 = 0;
    let signInCalls = 0;
    const sessionUpdates2 = [];
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'schedule:cache-save') return { saved: true, cache: { classes: sampleWeeks[0].classes, exams: [] } };
      if (msg?.type === 'tdtu:collect-weeks') {
        collectAttempts2++;
        if (collectAttempts2 === 1) return { ok: false, code: 'AUTH_REQUIRED', error: 'Authentication required' };
        return { ok: true, weeks: sampleWeeks, portalOptions: null, session: sampleSession };
      }
      return { ok: true };
    };
    const h2 = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { return false; } },
      authDialog: { async requestSignIn() { signInCalls++; return { ok: true, session: sampleSession }; } },
      onSessionChange: s => sessionUpdates2.push(s)
    });
    await h2.runner.collect();
    assert.equal(h2.runner.hasError(), false, `Unexpected collect error: ${JSON.stringify(h2.statuses)}`);
    assert.equal(signInCalls, 1);
    assert.equal(collectAttempts2, 2);
    assert.equal(h2.getWeeks().length, 1);
    assert.deepEqual(sessionUpdates2[0], sampleSession);
    assert.equal(h2.runner.getStep(), 2);
    assert.equal(tabRemoveCalls, 0);

    // 2b) VAULT_LOCKED -> user clicks "Sign in manually" (vaultDialog returns false) -> falls back to authDialog.requestSignIn()
    let collectAttempts2b = 0;
    let vaultCalls2b = 0;
    let signInCalls2b = 0;
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'schedule:cache-save') return { saved: true, cache: { classes: sampleWeeks[0].classes, exams: [] } };
      if (msg?.type === 'tdtu:collect-weeks') {
        collectAttempts2b++;
        if (collectAttempts2b === 1) return { ok: false, code: 'VAULT_LOCKED', error: 'Vault locked' };
        return { ok: true, weeks: sampleWeeks, portalOptions: null, session: sampleSession };
      }
      return { ok: true };
    };
    const h2b = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { vaultCalls2b++; return false; } },
      authDialog: { async requestSignIn() { signInCalls2b++; return { ok: true, session: sampleSession }; } },
      onSessionChange: () => {}
    });
    await h2b.runner.collect();
    assert.equal(h2b.runner.hasError(), false);
    assert.equal(vaultCalls2b, 1);
    assert.equal(signInCalls2b, 1);
    assert.equal(collectAttempts2b, 2);
    assert.equal(h2b.runner.getStep(), 2);

    // 3) cancel() sends { type: 'tdtu:cancel', requestId } with zero chrome.tabs.remove calls
    let startedRequestId = null;
    const cancelMessages = [];
    let releaseCollect = null;
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'tdtu:collect-weeks') {
        startedRequestId = msg.requestId;
        return new Promise(resolve => { releaseCollect = resolve; });
      }
      if (msg?.type === 'tdtu:cancel') {
        cancelMessages.push(msg);
        releaseCollect?.({ ok: false, code: 'ABORTED', error: 'Collection cancelled.' });
        return { cancelled: true };
      }
      return { ok: true };
    };
    const h3 = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { return false; } },
      authDialog: { async requestSignIn() { return { ok: false, session: null }; } },
      onSessionChange: null
    });
    const pendingCollect = h3.runner.collect();
    await new Promise(r => setTimeout(r, 10));
    assert.ok(startedRequestId, 'tdtu:collect-weeks must include requestId');
    h3.runner.cancel();
    await pendingCollect;
    assert.equal(cancelMessages.length, 1);
    assert.deepEqual(cancelMessages[0], { type: 'tdtu:cancel', requestId: startedRequestId });
    assert.equal(tabRemoveCalls, 0, 'cancel() must never call chrome.tabs.remove');

    // 4) Exams mode + VAULT_FAILED passes autoLoginFailed message to authDialog.requestSignIn() and forwards preferredTerm verbatim
    const { i18n } = await modPromise;
    let examAttempts = 0;
    let authOptsSeen = null;
    const examPreferredTermsSeen = [];
    const samplePreferredTerm = { id: '501', value: '501', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027' };
    const sampleExamTabs = [{
      complete: true,
      termId: '20261',
      termName: 'HK1',
      kind: 'final',
      exams: [{ name: 'Algorithms', code: '502044', room: 'A707', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00', examKind: 'final' }]
    }];
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'schedule:cache-save') return { saved: true, cache: { classes: [], exams: sampleExamTabs[0].exams } };
      if (msg?.type === 'tdtu:collect-exams') {
        examAttempts++;
        examPreferredTermsSeen.push(msg.preferredTerm);
        if (examAttempts === 1) return { ok: false, code: 'VAULT_FAILED', error: 'Saved vault credentials failed' };
        return { ok: true, examTabs: sampleExamTabs, portalOptions: { terms: [{ value: '20261', label: 'HK1', selected: true }] }, session: sampleSession };
      }
      return { ok: true };
    };
    const h4 = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { return false; } },
      authDialog: {
        async requestSignIn(_sig, opts) {
          authOptsSeen = opts;
          return { ok: true, session: sampleSession };
        }
      },
      onSessionChange: () => {},
      examScope: { termId: null, preferredTerm: samplePreferredTerm }
    });
    await h4.runner.switchMode('exams');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(examAttempts, 2);
    assert.deepEqual(examPreferredTermsSeen, [samplePreferredTerm, samplePreferredTerm]);
    assert.equal(authOptsSeen?.message, i18n.tr('collection.autoLoginFailed'));
    assert.equal(h4.runner.hasError(), false);
    assert.equal(h4.runner.getStep(), 2);

    // 5) markSignedOut() aborts in-flight collect via tdtu:cancel and resets step to 0 without error
    let signOutReqId = null;
    const signOutCancels = [];
    let releaseSignOutCollect = null;
    mockChrome.runtime.sendMessage = async msg => {
      if (msg?.type === 'diagnostics:record') return { saved: true };
      if (msg?.type === 'tdtu:collect-weeks') {
        signOutReqId = msg.requestId;
        return new Promise(resolve => { releaseSignOutCollect = resolve; });
      }
      if (msg?.type === 'tdtu:cancel') {
        signOutCancels.push(msg);
        releaseSignOutCollect?.({ ok: false, code: 'ABORTED', error: 'Collection cancelled.' });
        return { cancelled: true };
      }
      return { ok: true };
    };
    const h5 = makeRunnerHarness({
      vaultDialog: { async requestUnlock() { return false; } },
      authDialog: { async requestSignIn() { return { ok: false, session: null }; } },
      onSessionChange: null
    });
    const pendingSignOutCollect = h5.runner.collect();
    await new Promise(r => setTimeout(r, 10));
    h5.runner.markSignedOut();
    await pendingSignOutCollect;
    assert.deepEqual(signOutCancels, [{ type: 'tdtu:cancel', requestId: signOutReqId }]);
    assert.equal(h5.runner.isCollecting(), false);
    assert.equal(h5.runner.hasError(), false);
    assert.equal(h5.runner.getStep(), 0);
    assert.equal(h5.els.retryBtn.hidden, false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Task 3: submitTdtuLogin validates inputs/PIN, maps errors canonically, and returns { ok, session, vault }', async () => {
  const authMod = await import('../../lib/tdtu-auth-dialog.mjs');
  const { i18n } = await modPromise;
  assert.equal(typeof authMod.submitTdtuLogin, 'function', 'tdtu-auth-dialog.mjs must export submitTdtuLogin');

  const sent = [];
  let nextResponse = { ok: true, session: { mssv: '52200123', fullName: 'Nguyen Van A' }, vault: { configured: true, mode: 'device', unlocked: true, studentIdMask: '522•••23', failed: false, updatedAt: 1 } };
  let shouldThrow = false;
  const prevSendMessage = mockChrome.runtime.sendMessage;
  mockChrome.runtime.sendMessage = async msg => {
    if (msg?.type === 'diagnostics:record') return { saved: true };
    sent.push(msg);
    if (shouldThrow) throw new Error('disconnected');
    return nextResponse;
  };

  try {
    // 1) Empty fields fail without IPC
    const emptyRes = await authMod.submitTdtuLogin({ username: '   ', password: '' });
    assert.deepEqual(emptyRes, { ok: false, code: 'EMPTY_FIELDS', error: i18n.tr('auth.errEmpty') });
    assert.equal(sent.length, 0);

    // 2) saveToVault credential bounds fail without IPC
    const shortUser = await authMod.submitTdtuLogin({ username: 'ab', password: 'secret', saveToVault: true });
    assert.deepEqual(shortUser, { ok: false, code: 'INVALID_CREDENTIALS', error: i18n.tr('auth.errInvalid') });
    const ctrlPass = await authMod.submitTdtuLogin({ username: '52200123', password: 'bad\npass', saveToVault: true });
    assert.deepEqual(ctrlPass, { ok: false, code: 'INVALID_CREDENTIALS', error: i18n.tr('auth.errInvalid') });
    assert.equal(sent.length, 0);

    // 3) saveToVault PIN bounds fail without IPC (when PIN is non-empty)
    const shortPin = await authMod.submitTdtuLogin({ username: '52200123', password: 'secret', saveToVault: true, pin: '123' });
    assert.deepEqual(shortPin, { ok: false, code: 'INVALID_PIN', error: i18n.tr('settings.portalErrPinShort') });
    const longPin = await authMod.submitTdtuLogin({ username: '52200123', password: 'secret', saveToVault: true, pin: 'x'.repeat(65) });
    assert.deepEqual(longPin, { ok: false, code: 'INVALID_PIN', error: i18n.tr('settings.portalErrPinShort') });
    assert.equal(sent.length, 0);

    // 4) INVALID_CREDENTIALS preserves server message or falls back to auth.errInvalid
    nextResponse = { ok: false, code: 'INVALID_CREDENTIALS', error: 'Sai mật khẩu' };
    const badCreds = await authMod.submitTdtuLogin({ username: '52200123', password: 'wrong' });
    assert.deepEqual(badCreds, { ok: false, code: 'INVALID_CREDENTIALS', error: 'Sai mật khẩu' });
    nextResponse = { ok: false, code: 'INVALID_CREDENTIALS', error: '' };
    const badCredsFallback = await authMod.submitTdtuLogin({ username: '52200123', password: 'wrong' });
    assert.deepEqual(badCredsFallback, { ok: false, code: 'INVALID_CREDENTIALS', error: i18n.tr('auth.errInvalid') });

    // 5) NETWORK_ERROR, ABORTED, null response, and IPC throw all map to auth.errNetwork
    nextResponse = { ok: false, code: 'NETWORK_ERROR', error: 'Mobile API network request failed' };
    assert.deepEqual(await authMod.submitTdtuLogin({ username: '52200123', password: 'secret' }), {
      ok: false, code: 'NETWORK_ERROR', error: i18n.tr('auth.errNetwork')
    });
    nextResponse = { ok: false, code: 'ABORTED', error: 'Request aborted' };
    assert.deepEqual(await authMod.submitTdtuLogin({ username: '52200123', password: 'secret' }), {
      ok: false, code: 'ABORTED', error: i18n.tr('auth.errNetwork')
    });
    nextResponse = null;
    assert.deepEqual(await authMod.submitTdtuLogin({ username: '52200123', password: 'secret' }), {
      ok: false, code: 'NETWORK_ERROR', error: i18n.tr('auth.errNetwork')
    });
    shouldThrow = true;
    assert.deepEqual(await authMod.submitTdtuLogin({ username: '52200123', password: 'secret' }), {
      ok: false, code: 'NETWORK_ERROR', error: i18n.tr('auth.errNetwork')
    });
    shouldThrow = false;

    // 6) Server INVALID_PIN maps to settings.portalErrPinShort
    nextResponse = { ok: false, code: 'INVALID_PIN', error: 'Bad pin' };
    assert.deepEqual(await authMod.submitTdtuLogin({ username: '52200123', password: 'secret', saveToVault: true, pin: '1234' }), {
      ok: false, code: 'INVALID_PIN', error: i18n.tr('settings.portalErrPinShort')
    });

    // 7) Happy path returns { ok: true, session, vault }
    const expectedSession = { mssv: '52200123', fullName: 'Nguyen Van A', hasSecondMajor: false };
    const expectedVault = { configured: true, mode: 'device', unlocked: true, studentIdMask: '522•••23', failed: false, updatedAt: 42 };
    nextResponse = { ok: true, session: expectedSession, vault: expectedVault };
    const okRes = await authMod.submitTdtuLogin({ username: ' 52200123 ', password: 'secret', saveToVault: true, pin: '' });
    assert.deepEqual(okRes, { ok: true, session: expectedSession, vault: expectedVault });
    assert.deepEqual(sent.at(-1), { type: 'tdtu:login', username: '52200123', password: 'secret', saveToVault: true, pin: '' });
  } finally {
    mockChrome.runtime.sendMessage = prevSendMessage;
  }
});

test('Task 3: createTdtuAuthDialog clears secrets on visibilitychange and pagehide, and options-portal drops bindSecretReveal shim', async () => {
  const { createTdtuAuthDialog } = await import('../../lib/tdtu-auth-dialog.mjs');
  const optionsPortal = await import('../../lib/options-portal.mjs');
  assert.equal(optionsPortal.bindSecretReveal, undefined, 'lib/options-portal.mjs must not re-export bindSecretReveal');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  function makeSignalTarget() {
    const listeners = new Map();
    return {
      listeners,
      addEventListener(type, fn, opts) {
        const signal = typeof opts === 'object' ? opts?.signal : undefined;
        if (signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
        if (signal) signal.addEventListener('abort', () => listeners.get(type)?.delete(fn), { once: true });
      },
      dispatch(type, evt = {}) {
        const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...evt };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
        return event;
      }
    };
  }

  function makeNode(tag) {
    const attrs = Object.create(null);
    return Object.assign(makeSignalTarget(), {
      tagName: tag,
      type: tag === 'input' ? 'password' : '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      textContent: '',
      title: '',
      dataset: {},
      attrs,
      children: [],
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      querySelector() { return null; },
      replaceChildren(...items) { this.children = [...items]; },
      focus() { doc.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch('close'); },
      getBoundingClientRect: () => ({ left: 100, right: 360, top: 100, bottom: 360 })
    });
  }

  const doc = Object.assign(makeSignalTarget(), {
    hidden: false,
    activeElement: null,
    createElementNS: (_ns, tag) => makeNode(tag)
  });
  const win = makeSignalTarget();
  globalThis.document = doc;
  globalThis.window = win;

  try {
    const dialog = makeNode('dialog');
    const form = makeNode('form');
    const studentIdInput = makeNode('input');
    studentIdInput.type = 'text';
    const passwordInput = makeNode('input');
    passwordInput.type = 'password';
    const togglePasswordBtn = makeNode('button');
    const saveVaultCheckbox = makeNode('input');
    saveVaultCheckbox.type = 'checkbox';
    const pinWrap = makeNode('div');
    const pinInput = makeNode('input');
    pinInput.type = 'password';
    const errorEl = makeNode('p');
    const submitBtn = makeNode('button');
    const cancelBtn = makeNode('button');

    const authDialog = createTdtuAuthDialog({
      dialog, form, studentIdInput, passwordInput, togglePasswordBtn,
      saveVaultCheckbox, pinWrap, pinInput, errorEl, submitBtn, cancelBtn
    });

    const p = authDialog.requestSignIn();
    // Reveal password and type secrets, then hide tab (visibilitychange)
    togglePasswordBtn.dispatch('click');
    assert.equal(passwordInput.type, 'text');
    passwordInput.value = 'top-secret';
    pinInput.value = '4829';
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    assert.equal(passwordInput.value, '', 'visibilitychange(hidden) must clear passwordInput');
    assert.equal(pinInput.value, '', 'visibilitychange(hidden) must clear pinInput');
    assert.equal(passwordInput.type, 'password', 'visibilitychange(hidden) must mask passwordInput');

    // Reveal again, type secrets, then fire pagehide
    doc.hidden = false;
    togglePasswordBtn.dispatch('click');
    assert.equal(passwordInput.type, 'text');
    passwordInput.value = 'another-secret';
    pinInput.value = '9999';
    win.dispatch('pagehide');
    assert.equal(passwordInput.value, '', 'pagehide must clear passwordInput');
    assert.equal(pinInput.value, '', 'pagehide must clear pinInput');
    assert.equal(passwordInput.type, 'password', 'pagehide must mask passwordInput');

    // Cancel closes dialog and cleans up visibilitychange/pagehide listeners via AbortController
    cancelBtn.dispatch('click');
    assert.deepEqual(await p, { ok: false, session: null });
    assert.equal(doc.listeners.get('visibilitychange')?.size || 0, 0, 'visibilitychange listener must be removed on close');
    assert.equal(win.listeners.get('pagehide')?.size || 0, 0, 'pagehide listener must be removed on close');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('lib/term-picker.mjs filters past semesters, formats Auto labels, builds preferredTerm, and collection-scope renders Auto value="" option', async () => {
  const picker = await import('../../lib/term-picker.mjs');
  const { createCollectionScopeController } = await import('../../lib/collection-scope.mjs');
  const { i18n } = await modPromise;

  const terms = [
    { value: '20251', label: 'HK1/2025-2026', selected: false },
    { value: '20259', label: 'HK2 dự thính/2025-2026', selected: false },
    { value: '20261', label: 'HK1/2026-2027', selected: true },
    { value: '20262', label: 'HK2/2026-2027', selected: false },
    { value: '20263', label: 'HK hè/2026-2027', selected: false }
  ];

  // Classes past filter hides 20251, 20259 (audit), and 20261 when currentTermId is 20262; clamps hidden explicit selection to currentTermId
  const hiddenRes = picker.filterVisibleTerms(terms, {
    mode: 'classes', currentTermId: '20262', selectedTermId: '20261', showPastSemesters: false
  });
  assert.deepEqual(hiddenRes.terms.map(t => t.value), ['20262', '20263']);
  assert.equal(hiddenRes.effectiveSelectedId, '20262');

  // Empty terms list (no cutoff) preserves explicit selectedTermId without clearing it
  assert.equal(
    picker.filterVisibleTerms([], { mode: 'classes', currentTermId: '', selectedTermId: '20262', showPastSemesters: false }).effectiveSelectedId,
    '20262'
  );

  // Auto selection ('') stays '' even when showPastSemesters is false
  const autoRes = picker.filterVisibleTerms(terms, {
    mode: 'classes', currentTermId: '20262', selectedTermId: '', showPastSemesters: false
  });
  assert.equal(autoRes.effectiveSelectedId, '');

  // Exams mode retains immediate previous regular semester (20261), excludes audit term (20259)
  const examRes = picker.filterVisibleTerms(terms, {
    mode: 'exams', currentTermId: '20262', selectedTermId: '', showPastSemesters: false
  });
  assert.deepEqual(examRes.terms.map(t => t.value), ['20261', '20262', '20263']);

  // Exams mode skips audit term when choosing immediate previous regular semester
  const examAuditTerms = [
    { value: '20251', label: 'HK1/2025-2026', selected: false },
    { value: '20261a', label: 'HK1 dự thính/2026-2027', selected: false },
    { value: '20262', label: 'HK2/2026-2027', selected: true }
  ];
  const examAuditRes = picker.filterVisibleTerms(examAuditTerms, {
    mode: 'exams', currentTermId: '20262', selectedTermId: '', showPastSemesters: false
  });
  assert.deepEqual(examAuditRes.terms.map(t => t.value), ['20262']);

  // Structured-only term (semester + strYear) is ordered properly by termSemesterOrder
  const structuredTerms = [
    { value: 's1', label: 'Semester 1', semester: '1', strYear: '2025-2026', selected: false },
    { value: 's2', label: 'Semester 2', semester: '2', strYear: '2026-2027', selected: true }
  ];
  const structuredRes = picker.filterVisibleTerms(structuredTerms, {
    mode: 'classes', currentTermId: 's2', selectedTermId: 's1', showPastSemesters: false
  });
  assert.deepEqual(structuredRes.terms.map(t => t.value), ['s2']);
  assert.equal(structuredRes.effectiveSelectedId, 's2');

  // Format Auto labels in EN and VI
  i18n.setCurrentLanguage('en');
  assert.equal(picker.formatAutoTermLabel([], ''), 'Auto');
  assert.equal(picker.formatAutoTermLabel(terms, '20262'), 'Auto · HK2/2026-2027');
  i18n.setCurrentLanguage('vi');
  assert.equal(picker.formatAutoTermLabel([], ''), 'Tự động');
  assert.equal(picker.formatAutoTermLabel(terms, '20262'), 'Tự động · HK2/2026-2027');
  i18n.setCurrentLanguage('en');

  // buildPreferredTermSummary matches selectedClassTermId -> selected -> currentTermId
  assert.deepEqual(
    picker.buildPreferredTermSummary({
      terms: [
        { value: '20261', id: '20261', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027', selected: true },
        { value: '20262', id: '20262', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027', selected: false }
      ],
      currentTermId: '20262'
    }, '20262'),
    { id: '20262', value: '20262', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027' }
  );
  assert.equal(picker.buildPreferredTermSummary({ terms: [] }, ''), null);

  // Collection scope controller prepends <option value=""> Auto and switches back to Auto (termId: null)
  const prevDoc = globalThis.document;
  const createdOpts = [];
  const listeners = {};
  const makeSelect = value => ({
    value,
    dataset: {},
    disabled: false,
    hidden: false,
    children: [],
    addEventListener(type, fn) { (listeners[type] ||= []).push({ target: this, fn }); },
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); return child; }
  });
  globalThis.document = {
    createElement: tag => {
      const node = { tagName: tag, value: '', textContent: '' };
      if (tag === 'option') createdOpts.push(node);
      return node;
    }
  };
  try {
    const scopeControls = { hidden: false };
    const termSelectWrap = { hidden: false };
    const termSelect = makeSelect('');
    const startWeekWrap = { hidden: false };
    const startWeekSelect = makeSelect('');
    const ctrl = createCollectionScopeController({
      els: { scopeControls, termSelectWrap, termSelect, startWeekWrap, startWeekSelect },
      getMode: () => 'classes',
      getSettings: () => ({ weeksToCollect: 2, showPastSemesters: false }),
      isBusy: () => false,
      isCollecting: () => false,
      hasData: () => true
    });
    ctrl.applyPortalOptions('classes', {
      terms: [
        { value: '20261', label: 'HK1/2026-2027', selected: true },
        { value: '20262', label: 'HK2/2026-2027', selected: false }
      ],
      currentTermId: '20261',
      weeks: [{ value: '1', label: 'Week 1', fromIso: '2026-08-17', selected: true }]
    });
    ctrl.render();
    assert.deepEqual(termSelect.children.map(o => o.value), ['', '20261', '20262']);
    assert.equal(termSelect.children[0].textContent, 'Auto · HK1/2026-2027');
    assert.equal(termSelect.value, '');
    assert.equal(startWeekWrap.hidden, false, 'Auto mode must keep #startWeekSelect visible for auto-resolved term');
    assert.equal(ctrl.getRequestScope('classes').termId, null);

    // Auto mode with explicit startWeekSelect pins loadedTerm.value so start week stays bound to loaded term
    startWeekSelect.value = '2026-08-17';
    for (const l of (listeners.change || [])) if (l.target === startWeekSelect) l.fn();
    assert.deepEqual(ctrl.getRequestScope('classes'), { count: 2, termId: '20261', startIso: '2026-08-17' });

    // Select explicit term, then return to Auto ('')
    termSelect.value = '20262';
    for (const l of (listeners.change || [])) if (l.target === termSelect) l.fn();
    assert.equal(ctrl.getRequestScope('classes').termId, '20262');
    termSelect.value = '';
    for (const l of (listeners.change || [])) if (l.target === termSelect) l.fn();
    assert.equal(ctrl.getRequestScope('classes').termId, null);
    assert.equal(termSelect.value, '');

    // Auto-promoted currentTermId in classes mode MUST NOT regress on explicit term fetch with un-promoted opts.currentTermId
    const promotedTerms = [
      { value: '501', label: 'HK1/2026-2027', selected: false },
      { value: '502', label: 'HK2/2026-2027', selected: true },
      { value: '503', label: 'HK hè/2026-2027', selected: false }
    ];
    ctrl.applyPortalOptions('classes', {
      terms: promotedTerms,
      currentTermId: '502',
      weeks: [{ value: '1', label: 'Week 1', fromIso: '2027-01-11', selected: true }]
    });
    ctrl.render();
    assert.equal(termSelect.children[0].textContent, 'Auto · HK2/2026-2027');
    assert.deepEqual(termSelect.children.map(o => o.value), ['', '502', '503']);

    // Explicitly select HK hè ('503') and apply manual-mode portalOptions whose un-promoted currentTermId is '501'
    termSelect.value = '503';
    for (const l of (listeners.change || [])) if (l.target === termSelect) l.fn();
    ctrl.applyPortalOptions('classes', {
      terms: [
        { value: '501', label: 'HK1/2026-2027', selected: false },
        { value: '502', label: 'HK2/2026-2027', selected: false },
        { value: '503', label: 'HK hè/2026-2027', selected: true }
      ],
      currentTermId: '501',
      weeks: [{ value: '1', label: 'Summer W1', fromIso: '2027-06-14', selected: true }]
    });
    ctrl.render();
    assert.equal(ctrl.getSnapshot().portalOptions.classes.currentTermId, '502', 'explicit classes fetch must retain auto-promoted currentTermId');
    assert.equal(termSelect.children[0].textContent, 'Auto · HK2/2026-2027');
    assert.deepEqual(termSelect.children.map(o => o.value), ['', '502', '503'], 'ended HK1 must stay hidden');

    // If previously retained currentTermId disappears from portal terms, fall back cleanly to incoming currentTermId
    ctrl.applyPortalOptions('classes', {
      terms: [
        { value: '501', label: 'HK1/2026-2027', selected: false },
        { value: '503', label: 'HK hè/2026-2027', selected: true }
      ],
      currentTermId: '501',
      weeks: []
    });
    assert.equal(ctrl.getSnapshot().portalOptions.classes.currentTermId, '501');

    // Hidden past class term must never leak into preferredTerm for exams when showPastSemesters is false
    ctrl.hydrateSnapshot({
      portalOptions: {
        classes: {
          terms: [
            { value: '20261', id: '20261', intTermId: '136', strYear: '2026', label: 'HK1/2026-2027', selected: true },
            { value: '20262', id: '20262', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027', selected: false }
          ],
          currentTermId: '20262',
          weeks: []
        },
        exams: { terms: [] }
      },
      selectedTermId: { classes: '20261', exams: '' },
      requestedExamTermId: '',
      selectedStartIso: ''
    });
    assert.deepEqual(ctrl.getRequestScope('exams'), {
      termId: null,
      preferredTerm: { id: '20262', value: '20262', intTermId: '137', strYear: '2026', label: 'HK2/2026-2027' }
    });
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Popup semester picker exports POPUP_TERM_STATE_KEY, wires #popupTermSelect in popup.html, and clears popupTermState on tdtu:logout', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const cfg = await import('../../lib/config.mjs');
  const bgSource = fs.readFileSync(path.resolve(__dirname, '../../background.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.resolve(__dirname, '../../popup.html'), 'utf8');

  assert.equal(cfg.POPUP_TERM_STATE_KEY, 'popupTermState');
  assert.match(popupHtml, /id="popupTermRow"[^>]*class="popup-term-row"[^>]*hidden/);
  assert.match(popupHtml, /<label for="popupTermSelect" data-i18n="collection\.termLabel">Semester<\/label>/);
  assert.match(popupHtml, /<select id="popupTermSelect" class="popup-term-select"><\/select>/);
  assert.match(bgSource, /POPUP_TERM_STATE_KEY/);
  assert.match(bgSource, /remove\?\.\(\['lastCollection',\s*POPUP_TERM_STATE_KEY\]\)/);
});

test('documentation current-version references match manifest.json version', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..', '..');
  const { version } = require('../../manifest.json');
  const expected = 'v' + version;
  for (const doc of ['README.md', 'README.vn.md', 'PRODUCT.md', 'DESIGN.md', 'docs/ARCHITECTURE.md']) {
    const text = fs.readFileSync(path.join(root, doc), 'utf8');
    assert(text.includes(expected), `${doc} must reference ${expected}`);
  }
});

test('build.js verifies default_icon, single-quoted/protocol-relative refs, HTML comments, CSS @import, and warns when TDTU_GECKO_ID is unset', () => {
  const { spawnSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..', '..');
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtu-build-warn-'));
  try {
    const res = spawnSync(process.execPath, [path.join(root, 'build.js'), 'firefox'], {
      cwd: root,
      env: { ...process.env, TDTU_DIST_DIR: tmpDist, TDTU_GECKO_ID: '' },
      encoding: 'utf8'
    });
    assert.equal(res.status, 0);
    assert.match(res.stderr, /TDTU_GECKO_ID is unset/);

    const buildSrc = fs.readFileSync(path.join(root, 'build.js'), 'utf8');
    assert.match(buildSrc, /manifest\.action\.default_icon/);
    assert.match(buildSrc, /replace\(\/<!--\[\\s\\S\]\*\?-->\/g,\s*''\)/);
    assert.match(buildSrc, /@\s*import|@import/);
    assert.match(buildSrc, /\(\?:https\?:\)\?\\\/\\\//);
  } finally {
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
});

test('Task 5: collection-grid createGridInspectPopover omits shift/period rows and hides skipBtn for exams', async () => {
  const { createGridInspectPopover, renderExamTimeGrid } = await import('../../lib/collection-grid.mjs');
  const prevDoc = globalThis.document;
  const makeNode = tag => {
    const node = {
      tagName: tag,
      attrs: Object.create(null),
      dataset: {},
      children: [],
      get childNodes() { return this.children; },
      style: { setProperty(k, v) { this[k] = String(v); } },
      hidden: false,
      disabled: false,
      textContent: '',
      isConnected: true,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      contains: () => false,
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 120, bottom: 80 })
    };
    return node;
  };
  const collectText = node => {
    if (!node) return '';
    if (typeof node === 'string') return node;
    return [node.textContent || '', ...(node.children || []).map(collectText)].join(' ');
  };
  const collectClasses = node => {
    if (!node || typeof node !== 'object') return [];
    const cls = String(node.attrs?.class || '').split(/\s+/).filter(Boolean);
    return [...cls, ...(node.children || []).flatMap(collectClasses)];
  };
  const findByClass = (node, cls) => {
    if (!node || typeof node !== 'object') return [];
    const tokens = String(node.className || node.attrs?.class || '').split(/\s+/);
    const hits = tokens.includes(cls) ? [node] : [];
    return [...hits, ...(node.children || []).flatMap(c => findByClass(c, cls))];
  };
  globalThis.document = {
    createElement: makeNode,
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: text => ({ textContent: String(text), children: [] }),
    addEventListener() {},
    removeEventListener() {}
  };
  try {
    const popover = makeNode('dialog');
    const dotEl = makeNode('span');
    const titleEl = makeNode('strong');
    const codeEl = makeNode('span');
    const detailsEl = makeNode('div');
    const colorBtn = makeNode('button');
    const skipBtn = makeNode('button');
    const closeBtn = makeNode('button');
    const inspector = createGridInspectPopover(
      { popover, dotEl, titleEl, codeEl, detailsEl, colorBtn, skipBtn, closeBtn },
      { getSettings: () => ({ showRoomHelper: true, subjects: {} }), onSkipSession: () => {} }
    );
    inspector.open(
      { key: 't|final|502044||1', name: 'Algorithms', code: '502044', room: 'A707', seat: '12', note: 'Open book', start: '2026-12-20T08:00:00', end: '2026-12-20T09:30:00' },
      makeNode('article'),
      { kind: 'exam', examOverlap: true, daysUntil: 2 }
    );
    const allClasses = collectClasses(detailsEl);
    const allText = collectText(detailsEl);
    assert.equal(skipBtn.hidden, true, 'Skip button must be hidden for exams');
    assert.equal(colorBtn.disabled, false, 'Color button must stay enabled when exam has code');
    assert.equal(allClasses.includes('shift'), false, 'Exam inspect popover must omit .badge.shift');
    assert.doesNotMatch(allText, /Periods|\bTiết\b/i, 'Exam inspect popover must omit period rows');
    assert.match(allText, /08:00–09:30/);
    assert.match(allText, /Seat 12/);
    assert.match(allText, /Open book/);
    assert.match(allText, /D-2/);
    inspector.destroy();

    // Late exam starting after 22:00 cap (22:15–23:30) must clamp cleanly with positive height inside 0..100%
    // and CSS caps rendered top to calc(100% - var(--exam-block-min-height)) inside an isolated day lane
    const fs = require('node:fs');
    const path = require('node:path');
    const lateGrid = renderExamTimeGrid(
      [{ key: 'late', name: 'Late Exam', code: '502044', room: 'A707', start: '2026-12-20T22:15:00', end: '2026-12-20T23:30:00' }],
      { getSettings: () => ({ showRoomHelper: true, subjects: {} }) }
    );
    const lateBlocks = findByClass(lateGrid, 'exam-time-block');
    assert.equal(lateBlocks.length, 1);
    const topPct = Number.parseFloat(lateBlocks[0].style['--exam-block-top']);
    const heightPct = Number.parseFloat(lateBlocks[0].style.height);
    assert(Number.isFinite(topPct) && topPct >= 0 && topPct < 100, `Expected 0 <= --exam-block-top < 100, got ${lateBlocks[0].style['--exam-block-top']}`);
    assert(Number.isFinite(heightPct) && heightPct > 0, `Expected height > 0, got ${lateBlocks[0].style.height}`);
    assert(topPct + heightPct <= 100.001, `Expected top + height <= 100%, got ${topPct + heightPct}%`);
    const collectionCss = fs.readFileSync(path.join(__dirname, '../../styles/collection.css'), 'utf8');
    assert.match(collectionCss, /\.exam-time-day-lane\s*\{[^}]*isolation:\s*isolate;/);
    assert.match(collectionCss, /\.exam-time-block\s*\{[^}]*top:\s*max\(0px,\s*min\(var\(--exam-block-top,\s*0%\),\s*calc\(100%\s*-\s*var\(--exam-block-min-height\)\)\)\);/);
  } finally {
    globalThis.document = prevDoc;
  }
});
