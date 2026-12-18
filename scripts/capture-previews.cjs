// Generate documentation screenshots with sample data, not personal account access.
// Requires Playwright and Chromium. Run: node scripts/capture-previews.cjs
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { resolveChromiumPath } = require('../tests/helpers/browser-harness.cjs');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'docs/images');

const fixtures = [
  { name: 'Phương pháp lập trình', engName: 'Programming Methodology', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-09' },
  { name: 'Tổ chức máy tính', engName: 'Computer Organization', code: '502044', room: 'B204', group: 'Nhóm 2', dayOfWeek: 1, periodStart: 7, periodEnd: 9, exactDate: '2026-11-09' },
  { name: 'Tổ chức máy tính', engName: 'Computer Organization', code: '502044', room: 'B204', group: 'Nhóm 2', dayOfWeek: 2, periodStart: 4, periodEnd: 6, exactDate: '2026-11-10' },
  { name: 'Pháp luật đại cương', engName: 'General Law', code: '302053', room: 'C305', group: 'Nhóm 1', dayOfWeek: 4, periodStart: 7, periodEnd: 9, exactDate: '2026-11-12' }
];

const sampleSession = {
  mssv: '52200123',
  fullName: 'Nguyen Van A',
  email: '52200123@student.tdtu.edu.vn',
  hasSecondMajor: false,
  authenticatedAt: Date.now()
};

const collectionSnapshot = {
  ts: Date.now(),
  weeks: [
    {
      range: { from: '2026-11-09', to: '2026-11-16' },
      classes: fixtures,
      complete: true
    },
    {
      range: { from: '2026-11-16', to: '2026-11-23' },
      classes: [
        { name: 'Phương pháp lập trình', code: '501042', room: 'F307', group: 'Nhóm 5', dayOfWeek: 1, periodStart: 1, periodEnd: 3, exactDate: '2026-11-16' },
        { name: 'Tổ chức máy tính', code: '502044', room: 'B204', group: 'Nhóm 2', dayOfWeek: 3, periodStart: 4, periodEnd: 6, exactDate: '2026-11-18' }
      ],
      complete: true
    }
  ],
  examTabs: [],
  syncedClassPayloads: [],
  syncedExamPayloads: []
};

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({
    executablePath: resolveChromiumPath(),
    headless: true
  });
  try {
    for (const language of ['en', 'vi']) {
      const page = await browser.newPage({ viewport: { width: 320, height: 700 }, deviceScaleFactor: 2 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('http://preview.test/**', route => {
        const file = path.join(root, new URL(route.request().url()).pathname.slice(1));
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          return route.fulfill({ status: 404, body: '' });
        }
        const mime = file.endsWith('.css')
          ? 'text/css'
          : (file.endsWith('.js') || file.endsWith('.mjs'))
            ? 'application/javascript'
            : file.endsWith('.svg')
              ? 'image/svg+xml'
              : 'text/html';
        return route.fulfill({ body: fs.readFileSync(file), contentType: mime });
      });
      await page.addInitScript(({ language, fixtures, collectionSnapshot, sampleSession }) => {
        const settings = {
          schemaVersion: 6,
          language,
          uiTheme: 'dark',
          minimalMode: false,
          clientId: '123456789-preview.apps.googleusercontent.com',
          upcomingOnly: false,
          weeksToCollect: 2,
          showRoomHelper: true,
          freshnessDays: 7,
          autoRecheckHours: 0,
          autoRecheckNotify: false,
          defaultViewMode: 'agenda',
          pngTheme: 'dark',
          titleFormat: 'vi',
          titleTemplate: '',
          descriptionTemplate: '',
          subjects: {
            '501042': { color: 'tomato', name: 'Phương pháp lập trình' },
            '502044': { color: 'peacock', name: 'Tổ chức máy tính' },
            '302053': { color: 'basil', name: 'Pháp luật đại cương' }
          }
        };
        window.chrome = {
          storage: {
            local: { get: async () => ({ settings }), set: async () => {}, remove: async () => {} },
            session: { get: async () => ({ lastCollection: collectionSnapshot, tdtuApiSession: { token: 'preview', ...sampleSession } }), set: async () => {}, remove: async () => {} },
            onChanged: { addListener: () => {} }
          },
          tabs: {
            query: async () => [],
            create: () => {},
            getCurrent: async () => ({ id: 4 }),
            update: async () => ({})
          },
          runtime: {
            openOptionsPage: () => {},
            getURL: url => '/' + url,
            sendMessage: async msg => {
              if (msg?.type === 'tdtu:session') {
                return {
                  authenticated: true,
                  session: sampleSession,
                  vault: { configured: false, mode: 'none', unlocked: false, studentIdMask: '', failed: false, updatedAt: 0 }
                };
              }
              if (msg?.type === 'tdtu:collect-weeks') {
                return {
                  ok: true,
                  weeks: [{ range: { from: '2026-11-09', to: '2026-11-16' }, classes: fixtures, complete: true }],
                  portalOptions: { terms: [{ value: '20261', label: 'HK1/2026-2027', selected: true }], currentTermId: '20261', weeks: [] },
                  session: sampleSession
                };
              }
              return { started: true };
            }
          },
          action: { setBadgeText: () => {} },
          identity: { getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/' }
        };
      }, { language, fixtures, collectionSnapshot, sampleSession });

      const freeze = async () => {
        await page.mouse.move(0, 0);
        await page.waitForTimeout(250);
        await page.evaluate(() => document.getAnimations().forEach(animation => {
          animation.pause();
          animation.currentTime = animation.effect.target?.closest?.('.ambient-notes') ? 2500 : 1000;
        }));
      };

      // 1. Popup preview (320px)
      await page.goto('http://preview.test/popup.html');
      await page.waitForFunction(lang => document.documentElement.lang === lang && !!document.body.dataset.stage, language);
      await page.locator('#fetchBtn').click();
      await page.waitForSelector('body.schedule-ready');
      await freeze();
      await page.locator('body').screenshot({ path: path.join(output, `popup-${language}.png`) });

      // 2. Collection workspace preview (1100px)
      await page.setViewportSize({ width: 1100, height: 760 });
      await page.goto('http://preview.test/collection.html');
      await page.locator('.review-week-body:visible').waitFor();
      await freeze();
      await page.screenshot({ path: path.join(output, `collection-${language}.png`), fullPage: true });

      // 3. Settings & Calendar setup previews (1000px)
      await page.setViewportSize({ width: 1000, height: 820 });
      await page.goto('http://preview.test/options.html');
      await page.waitForFunction(() => !!document.querySelector('#redirect').value);
      if (await page.locator('#clientId').getAttribute('type') !== 'password') throw Error('Client ID must be masked');
      await freeze();
      await page.screenshot({ path: path.join(output, `settings-${language}.png`), fullPage: true });
      await page.locator('#calendar').scrollIntoViewIfNeeded();
      await freeze();
      await page.locator('#calendar').screenshot({ path: path.join(output, `calendar-setup-${language}.png`) });

      if (errors.length) throw Error(errors.join('\n'));
      console.log(`Captured ${language}: popup, collection, settings, calendar setup`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
