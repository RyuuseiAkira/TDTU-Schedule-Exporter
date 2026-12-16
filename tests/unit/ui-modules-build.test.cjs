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
    for (const name of ['settings', 'eye', 'eyeOff', 'search', 'sun', 'moon', 'lock']) {
      const svg = icons.uiIcon(name);
      assert.equal(svg.tagName, 'svg');
      assert.equal(svg.attrs.class, 'ui-icon');
      assert.equal(svg.attrs.viewBox, '0 0 24 24');
      assert(svg.children.length >= 1, `Expected icon shapes for "${name}"`);
    }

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
      assert.equal(manifestJson.version, version);
      if (target === 'chrome') {
        assert.equal(manifestJson.background.service_worker, 'background.js');
      } else {
        assert.equal(manifestJson.browser_specific_settings?.gecko?.id !== undefined, true);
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
  settings.applyRawSettings({ language: 'en', automaticTimetable: false });
  const saver = scheduleUi.createLocalSettingsSaver(settings.SETTINGS);
  const initialSnap = saver.getSnapshot();
  assert.equal(initialSnap, scheduleUi.snapshotSettings(settings.SETTINGS));

  mockChrome.storage.local.set = async () => {};
  await saver.save({ ...settings.SETTINGS, automaticTimetable: true });
  assert.notEqual(saver.getSnapshot(), initialSnap);
  assert.equal(JSON.parse(saver.getSnapshot()).automaticTimetable, true);

  const afterSaveSnap = saver.getSnapshot();
  mockChrome.storage.local.set = async () => { throw new Error('disk full'); };
  await assert.rejects(() => saver.save({ ...settings.SETTINGS, automaticTimetable: false }), /disk full/);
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
