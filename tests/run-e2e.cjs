// tests/run-e2e.cjs — Orchestrates schedule-parser-browser.cjs + all 4 isolated E2E suites.
const { execFile } = require('node:child_process');
const path = require('node:path');
const { DEFAULT_ARTIFACT_DIR, launchBrowser, resolveChromiumPath } = require('./helpers/browser-harness.cjs');

const SUITES = [
  { name: 'popup', load: () => require('./e2e/popup.e2e.cjs') },
  { name: 'options', load: () => require('./e2e/options.e2e.cjs') },
  { name: 'collection', load: () => require('./e2e/collection.e2e.cjs') },
  { name: 'theme-contrast', load: () => require('./e2e/theme-contrast.e2e.cjs') }
];

function runParserSuite(extraArgs) {
  return new Promise(resolve => {
    const start = Date.now();
    const script = path.join(__dirname, 'schedule-parser-browser.cjs');
    execFile(process.execPath, [script, ...extraArgs], { env: process.env }, (error, stdout, stderr) => {
      const durationMs = Date.now() - start;
      const lines = stdout.trim() ? stdout.trim().split(/\r?\n/) : [];
      const passCount = lines.filter(line => line.startsWith('PASS:')).length;
      if (stdout.trim()) process.stdout.write(stdout.trim() + '\n');
      if (stderr.trim()) process.stderr.write(stderr.trim() + '\n');
      resolve({
        name: 'schedule-parser',
        ok: !error,
        checks: passCount,
        durationMs,
        error
      });
    });
  });
}

(async () => {
  const totalStart = Date.now();
  const artifactDir = process.env.UI_ARTIFACT_DIR || DEFAULT_ARTIFACT_DIR;
  const resolvedBin = resolveChromiumPath() || '(Playwright bundled Chromium)';
  console.log(`E2E Chromium: ${resolvedBin}`);

  const results = [];
  const parserResult = await runParserSuite(process.argv.slice(2));
  results.push(parserResult);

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
  const e2eChecks = results.filter(r => r.name !== 'schedule-parser').reduce((sum, r) => sum + r.checks, 0);
  const failed = results.filter(r => !r.ok);

  console.log('\n--- E2E Summary ---');
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(16)}  ${String(r.checks).padStart(2)} checks  ${r.durationMs}ms`);
  }
  console.log(`Total E2E checks: ${e2eChecks} | Parser checks: ${parserResult.checks} | Elapsed: ${totalDurationMs}ms | Artifacts: ${artifactDir}`);

  if (failed.length) {
    process.exitCode = 1;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
