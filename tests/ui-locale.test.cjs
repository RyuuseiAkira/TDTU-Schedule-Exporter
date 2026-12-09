// tests/ui-locale.test.cjs — v3 semantic i18n symmetry, placeholder parity, HTML/JS key coverage, and asset checks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const modPromise = (async () => {
  const shared = await import('../lib/shared.mjs');
  const i18n = await import('../lib/i18n.mjs');
  const exp = await import('../lib/export.mjs');
  return { shared, i18n, exp };
})();

test('en.mjs and vi.mjs have 100% key symmetry and identical {placeholder} tokens', async () => {
  const { i18n } = await modPromise;
  const enKeys = Object.keys(i18n.LOCALES.en).sort();
  const viKeys = Object.keys(i18n.LOCALES.vi).sort();
  assert.deepEqual(enKeys, viKeys, 'EN and VI locale key sets must match exactly');

  for (const requiredKey of [
    'common.ageJustNow', 'common.ageMinutes', 'common.ageHours', 'common.ageDays',
    'collection.modeGroupLabel', 'dialog.pngThemeDark', 'dialog.pngThemeLight',
    'popup.todayRemainingOne', 'popup.todayRemainingMany',
    'collection.searchPlaceholder', 'collection.searchLabel', 'collection.filterConflicts',
    'collection.jumpToday', 'collection.noFilterMatches', 'collection.inspectClose',
    'dialog.pngThemeLabel', 'settings.showPassword', 'settings.hidePassword',
    'settings.navPortal', 'settings.navBackup', 'settings.portalSectionTitle', 'settings.portalSectionHint',
    'settings.defaultViewLabel', 'settings.pngThemeLabel',
    'settings.subjectSearchPlaceholder', 'settings.subjectSearchAria',
    'settings.importCachedBtn', 'settings.importCachedDone', 'settings.importCachedNone',
    'settings.portalResumeBtn', 'settings.portalResumed', 'settings.importedSummary'
  ]) {
    assert(Object.prototype.hasOwnProperty.call(i18n.LOCALES.en, requiredKey), `Missing locale key: ${requiredKey}`);
  }

  const placeholders = str => [...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
  for (const key of enKeys) {
    assert.deepEqual(
      placeholders(i18n.LOCALES.en[key]),
      placeholders(i18n.LOCALES.vi[key]),
      `Placeholder mismatch for key: ${key}`
    );
  }
});

test('every data-i18n* attribute in HTML and tr() key in JS/MJS exists in locales and matches English defaults', async () => {
  const { i18n } = await modPromise;
  const en = i18n.LOCALES.en;
  const decodeHtml = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');

  for (const file of ['popup.html', 'collection.html', 'options.html']) {
    const html = read(file);
    for (const m of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
      const key = decodeHtml(m[1]), text = decodeHtml(m[2]);
      assert(Object.prototype.hasOwnProperty.call(en, key), `${file} missing key: ${key}`);
      assert.equal(en[key], text, `${file} default English text mismatch for ${key}`);
    }
    for (const attr of ['aria-label', 'title', 'placeholder']) {
      const re = new RegExp(`data-i18n-${attr}="([^"]+)"`, 'g');
      for (const m of html.matchAll(re)) {
        const key = decodeHtml(m[1]);
        assert(Object.prototype.hasOwnProperty.call(en, key), `${file} missing attr key (${attr}): ${key}`);
      }
    }
  }

  const jsFiles = [
    'background.js', 'popup.js', 'collection.js', 'options.js',
    'lib/dates.mjs', 'lib/templates.mjs', 'lib/export.mjs', 'lib/sync-engine.mjs', 'lib/sync-runner.mjs', 'lib/google-auth.mjs',
    'lib/collector.mjs', 'lib/bg-recheck.mjs', 'lib/schedule-cache.mjs',
    'lib/schedule-ui.mjs', 'lib/color-popover.mjs',
    'lib/popup-cards.mjs', 'lib/popup-sync.mjs',
    'lib/collection-views.mjs', 'lib/collection-grid.mjs', 'lib/collection-scope.mjs', 'lib/collection-runner.mjs',
    'lib/collection-sync.mjs', 'lib/vault-unlock-dialog.mjs',
    'lib/options-appearance.mjs', 'lib/options-subjects.mjs', 'lib/options-filters.mjs', 'lib/options-portal.mjs', 'lib/options-calendar.mjs',
    'lib/analytics.mjs', 'lib/timetable-png.mjs', 'lib/portal-vault.mjs'
  ];
  for (const file of jsFiles) {
    const src = read(file);
    for (const m of src.matchAll(/\btr\(\s*'([a-z][a-zA-Z0-9._-]+)'/g)) {
      const key = m[1];
      assert(Object.prototype.hasOwnProperty.call(en, key), `${file} references unknown i18n key: ${key}`);
    }
  }
});

test('new and legacy settings default to English; only supported languages survive sanitization', async () => {
  const { shared } = await modPromise;
  for (const source of [undefined, {}, { language: 'fr' }, { language: 42 }]) {
    assert.equal(shared.sanitizeSettings(source).language, 'en');
  }
  assert.equal(shared.sanitizeSettings({ language: 'vi' }).language, 'vi');
  assert.equal(shared.sanitizeSettings({ animateMascot: false }).animateMascot, false);
  assert.equal(shared.sanitizeSettings({}).animateMascot, true);
});

test('tr() supports interpolation and both languages', async () => {
  const { i18n } = await modPromise;
  i18n.setCurrentLanguage('en');
  assert.equal(i18n.tr('popup.weeklyTitle'), 'Get this week’s schedule');
  assert.equal(i18n.tr('collection.weekPos', { week: 2, total: 5 }), 'Week 2 of 5');
  assert.equal(i18n.classCount(1), '1 class');
  assert.equal(i18n.examCount(2), '2 exams');

  i18n.setCurrentLanguage('vi');
  assert.equal(i18n.tr('popup.weeklyTitle'), 'Lấy lịch của tuần này');
  assert.equal(i18n.tr('collection.weekPos', { week: 2, total: 5 }), 'Tuần 2/5');
  assert.equal(i18n.classCount(2), '2 lớp học');
  assert.equal(i18n.examCount(1), '1 ca thi');
  i18n.setCurrentLanguage('en');
});

test('changing UI language preserves calendar event identities and ICS UIDs', async () => {
  const { shared, exp } = await modPromise;
  const fixture = [{
    name: 'Phương pháp lập trình', code: '501042', group: 'Nhóm 5', room: 'F307',
    dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09'
  }];
  const enSettings = shared.sanitizeSettings({ language: 'en' });
  const viSettings = shared.sanitizeSettings({ language: 'vi' });
  assert.equal(
    JSON.stringify(exp.buildGoogleEvents(fixture, viSettings)),
    JSON.stringify(exp.buildGoogleEvents(fixture, enSettings))
  );
  assert.equal(
    exp.generateICS(fixture, viSettings).match(/UID:[^\r\n]+/)[0],
    exp.generateICS(fixture, enSettings).match(/UID:[^\r\n]+/)[0]
  );
});

test('UI pages use only packaged local split stylesheets, ES modules, and mascot assets', () => {
  const pageCss = {
    'popup.html': 'styles/popup.css',
    'collection.html': 'styles/collection.css',
    'options.html': 'styles/options.css'
  };
  for (const [file, css] of Object.entries(pageCss)) {
    const source = read(file);
    assert.match(source, /href="styles\/tokens\.css"/);
    assert.match(source, new RegExp(`href="${css.replace('/', '\\/')}"`));
    assert.match(source, /type="module"/);
    assert.match(source, /\bdata-mascot\b/);
    assert.doesNotMatch(source, /toggleAmbience|miku-friend|ambience\.js|https?:\/\/fonts\./);
  }
  const iconsSrc = read('lib/icons.mjs');
  assert.match(iconsSrc, /mascot-avatar/);
  assert.match(iconsSrc, /mascot-eyes/);
  assert.match(read('styles/tokens.css'), /\.format-badge\.png\b/);
  assert.match(read('options.html'), /https:\/\/github\.com\/RyuuseiAkira\/TDTU-Schedule-Exporter/);
  assert.match(read('styles/tokens.css'), /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(read('assets/miku-avatar.svg'), /<script|<foreignObject|<image/);
  assert.match(read('assets/miku-avatar.svg'), /class="mascot-eyes"/);
  assert.match(read('styles/tokens.css'), /@keyframes mascot-blink/);
  assert.equal(read('options.html').includes(' style="'), false, 'options.html must not contain inline style= attributes');
});

test('applyLanguage handles idempotent en startup and en -> vi -> en switching', async () => {
  const { i18n } = await modPromise;
  let toggleCalls = 0;
  const el = {
    dataset: { i18n: 'popup.scheduleLabel' },
    textContent: 'Schedule',
    attrs: { 'data-i18n-title': 'app.settings', title: 'Settings' },
    getAttribute(k) { return this.attrs[k]; },
    setAttribute(k, v) { this.attrs[k] = v; }
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    documentElement: { lang: 'en' },
    body: { classList: { toggle() { toggleCalls++; } } },
    querySelectorAll(sel) {
      if (sel === '[data-i18n]') return [el];
      if (sel === '[data-i18n-title]') return [el];
      return [];
    }
  };
  try {
    i18n.resetI18nCache();
    i18n.applyLanguage('en', true);
    assert.equal(el.textContent, 'Schedule');
    i18n.applyLanguage('vi', true);
    assert.equal(el.textContent, 'Lịch học');
    assert.equal(el.attrs.title, 'Cài đặt');
    i18n.applyLanguage('en', true);
    assert.equal(el.textContent, 'Schedule');
    assert.equal(el.attrs.title, 'Settings');
    assert(toggleCalls >= 3);
  } finally {
    globalThis.document = prevDoc;
  }
});
