// eink/browser.mjs — headless Chromium launcher for ARM64 Linux Docker & Windows dev with guaranteed teardown.
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const CANDIDATE_PATHS = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];

export function resolveChromiumExecutable(explicitPath = '') {
  const envPath = explicitPath || process.env.CHROMIUM_PATH || '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const p of CANDIDATE_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  return undefined; // fall back to playwright-managed browser if installed
}

export async function withBrowser({ executablePath = '', headless = true, timeoutMs = 45000 } = {}, fn) {
  const execPath = resolveChromiumExecutable(executablePath);
  const chromiumSandbox = process.env.CHROMIUM_SANDBOX === '1';
  const browser = await chromium.launch({
    headless,
    executablePath: execPath,
    timeout: timeoutMs,
    chromiumSandbox,
    args: [
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-extensions',
      '--font-render-hinting=full'
    ]
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close().catch(() => {});
  }
}
