// tests/run-e2e.cjs — Orchestrates all 4 isolated Playwright E2E suites.
const { DEFAULT_ARTIFACT_DIR, launchBrowser, resolveChromiumPath } = require('./helpers/browser-harness.cjs');

const SUITES = [
  { name: 'popup', load: () => require('./e2e/popup.e2e.cjs') },
  { name: 'options', load: () => require('./e2e/options.e2e.cjs') },
  { name: 'collection', load: () => require('./e2e/collection.e2e.cjs') },
  { name: 'theme-contrast', load: () => require('./e2e/theme-contrast.e2e.cjs') }
];

(async () => {
  const totalStart = Date.now();
  const artifactDir = process.env.UI_ARTIFACT_DIR || DEFAULT_ARTIFACT_DIR;
  const resolvedBin = resolveChromiumPath() || '(Playwright bundled Chromium)';
  console.log(`E2E Chromium: ${resolvedBin}`);

  const results = [];
  const browser = await launchBrowser();
  try {
    for (const suite of SUITES) {
      const start = Date.now();
      try {
        const mod = suite.load();
        const { checks } = await mod.run({ browser, artifactDir });
        const durationMs = Date.now() - start;
        console.log(`PASS: ${suite.name} (${checks} checks, 0 page errors, 0 overflow) [${durationMs}ms]`);
        results.push({ name: suite.name, ok: true, checks, durationMs });
      } catch (error) {
        const durationMs = Date.now() - start;
        console.error(`FAIL: ${suite.name} [${durationMs}ms]`);
        console.error(error?.stack || error);
        results.push({ name: suite.name, ok: false, checks: 0, durationMs, error });
      }
    }
  } finally {
    await browser.close();
  }

  const totalDurationMs = Date.now() - totalStart;
  const e2eChecks = results.reduce((sum, r) => sum + r.checks, 0);
  const failed = results.filter(r => !r.ok);

  console.log('\n--- E2E Summary ---');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)}  ${String(r.checks).padStart(2)} checks  ${r.durationMs}ms`);
  }
  console.log(`Total E2E checks: ${e2eChecks} | Elapsed: ${totalDurationMs}ms | Artifacts: ${artifactDir}`);

  if (failed.length) {
    process.exitCode = 1;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
