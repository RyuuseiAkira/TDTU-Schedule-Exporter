// eink/renderer.mjs — renders 400x300 HTML view via headless Chromium and packs to 15,000-byte 1-bit E-Ink buffer.
import { pngToEinkFrame } from './bitmap.mjs';
import { withBrowser } from './browser.mjs';
import { buildViewModel } from './schedule-logic.mjs';
import { renderHtml } from './template.mjs';
import { renderStudio } from './studio.mjs';

export async function renderFrame({ store, config, secrets = {}, now = new Date(), view = '', weekOffset = 0, clockFormat = 24 }) {
  const vm = buildViewModel(store, config, now);
  const html = view
    ? renderStudio(vm, view, config.tz, { weekOffset, clockFormat })
    : renderHtml(vm, config.display, { clockFormat });
  const { width, height, threshold, invertBits } = config.display;

  const rawPng = await withBrowser({
    executablePath: secrets.chromiumPath,
    headless: true,
    timeoutMs: 25000
  }, async browser => {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: 'light'
    });
    try {
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      return await page.screenshot({
        type: 'png',
        clip: { x: 0, y: 0, width, height }
      });
    } finally {
      await context.close().catch(() => {});
    }
  });

  const frame = pngToEinkFrame(rawPng, {
    expectedWidth: width,
    expectedHeight: height,
    threshold,
    invertBits
  });

  return {
    ...frame,
    refreshAfterSec: vm.refreshAfterSec,
    mode: view || vm.resolvedView,
    viewModel: vm,
    renderedAt: now.toISOString()
  };
}
