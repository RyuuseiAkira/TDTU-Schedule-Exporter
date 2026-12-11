// eink/renderer.mjs — renders 400x300 HTML view via headless Chromium and packs to 15,000-byte 1-bit E-Ink buffer.
import { pngToEinkFrame } from './bitmap.mjs';
import { withBrowser } from './browser.mjs';
import { buildViewModel } from './schedule-logic.mjs';
import { renderHtml } from './template.mjs';

export async function renderFrame({ store, config, secrets = {}, now = new Date() }) {
  const vm = buildViewModel(store, config, now);
  const html = renderHtml(vm, config.display);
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
    mode: vm.resolvedView,
    viewModel: vm,
    renderedAt: now.toISOString()
  };
}
