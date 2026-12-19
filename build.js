#!/usr/bin/env node
// build.js — builds dist/chrome and dist/firefox with zero dependencies, verifies
// every HTML, CSS, and ES-module import/asset reference + CSP compliance, and optionally
// emits store-ready .zip archives via pure Node zlib (--zip).
//
//   node build.js                  → dist/chrome and dist/firefox
//   node build.js all --zip        → dist/chrome, dist/firefox + store .zip bundles
//   node build.js chrome --zip     → dist/chrome + chrome .zip
//   node build.js firefox --zip    → dist/firefox + firefox .zip

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = process.env.TDTU_DIST_DIR ? path.resolve(process.env.TDTU_DIST_DIR) : path.join(ROOT, 'dist');

// Override via TDTU_GECKO_ID env var before registering Redirect URI in Google Cloud for Firefox.
const GECKO_ID = process.env.TDTU_GECKO_ID || 'tdtu-schedule-exporter@example.com';

const FILES = [
  'background.js',
  'collection.html',
  'collection.js',
  'options.html',
  'options.js',
  'popup.html',
  'popup.js',
  'lib',
  'styles',
  'assets',
  'icons',
  'LICENSE'
];

const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

const targets = {
  chrome: (m) => m,
  firefox: (m) => {
    const f = structuredClone(m);
    delete f.minimum_chrome_version;
    f.background = { scripts: ['background.js'], type: 'module' };
    f.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: '140.0',
        data_collection_permissions: { required: ['authenticationInfo'] }
      },
      gecko_android: { strict_min_version: '142.0' }
    };
    return f;
  }
};

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Pure-Node ZIP archive writer (deflate, forward-slash UTF-8 paths, deterministic DOS timestamp).
function writeZipArchive(sourceDir, outZipPath) {
  const files = walkFiles(sourceDir)
    .map(full => ({ full, rel: path.relative(sourceDir, full).replace(/\\/g, '/') }))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const { full, rel } of files) {
    const raw = fs.readFileSync(full);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(rel, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outZipPath, Buffer.concat([...localParts, centralBuf, eocd]));
}

const EXTERNAL_REF_RE = /^(?:https?:)?\/\//i;

function verify(out, manifest) {
  const errors = [];
  const manifestRefs = [];
  (manifest.background.scripts || []).forEach(s => manifestRefs.push(s));
  if (manifest.background.service_worker) manifestRefs.push(manifest.background.service_worker);
  if (manifest.action && manifest.action.default_popup) manifestRefs.push(manifest.action.default_popup);
  if (manifest.action && manifest.action.default_icon) {
    if (typeof manifest.action.default_icon === 'string') manifestRefs.push(manifest.action.default_icon);
    else Object.values(manifest.action.default_icon).forEach(i => manifestRefs.push(i));
  }
  if (manifest.options_ui && manifest.options_ui.page) manifestRefs.push(manifest.options_ui.page);
  Object.values(manifest.icons || {}).forEach(i => manifestRefs.push(i));
  for (const r of manifestRefs) {
    if (!fs.existsSync(path.join(out, r))) errors.push(`manifest missing file: ${r}`);
  }

  const allFiles = walkFiles(out);
  for (const file of allFiles) {
    const rel = path.relative(out, file).replace(/\\/g, '/');
    const dir = path.dirname(file);

    if (file.endsWith('.html')) {
      const html = fs.readFileSync(file, 'utf8');
      const strippedHtml = html.replace(/<!--[\s\S]*?-->/g, '');
      if (/<script\b(?![^>]*\bsrc\s*=)/i.test(strippedHtml)) {
        errors.push(`CSP violation in ${rel}: inline <script> block without src=`);
      }
      if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(strippedHtml)) {
        errors.push(`CSP violation in ${rel}: inline event handler attribute`);
      }
      const expectedVersion = 'v' + manifest.version;
      const versionMatches = [...strippedHtml.matchAll(/<span\b[^>]*\bclass=(?:"[^"]*\bversion\b[^"]*"|'[^']*\bversion\b[^']*')[^>]*>([^<]*)<\/span>/gi)];
      if ((rel === 'popup.html' || rel === 'collection.html') && versionMatches.length === 0) {
        errors.push(`missing static <span class="version"> badge in ${rel}`);
      }
      for (const m of versionMatches) {
        const badge = m[1].trim();
        if (badge !== expectedVersion) {
          errors.push(`version badge mismatch in ${rel}: found "${badge}", expected "${expectedVersion}"`);
        }
      }
      for (const m of strippedHtml.matchAll(/<(?:script|img|iframe|source)\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
        const ref = (m[1] ?? m[2]).trim();
        if (EXTERNAL_REF_RE.test(ref)) {
          errors.push(`CSP violation in ${rel}: external resource ${ref}`);
        } else if (!ref.startsWith('data:') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken HTML src in ${rel}: ${ref}`);
        }
      }
      for (const m of strippedHtml.matchAll(/<object\b[^>]*\bdata\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
        const ref = (m[1] ?? m[2]).trim();
        if (EXTERNAL_REF_RE.test(ref)) {
          errors.push(`CSP violation in ${rel}: external object data ${ref}`);
        } else if (!ref.startsWith('data:') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken HTML object data in ${rel}: ${ref}`);
        }
      }
      for (const m of strippedHtml.matchAll(/<link\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
        const ref = (m[1] ?? m[2]).trim();
        if (EXTERNAL_REF_RE.test(ref)) {
          errors.push(`CSP violation in ${rel}: external stylesheet/link ${ref}`);
        } else if (!ref.startsWith('data:') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken HTML link in ${rel}: ${ref}`);
        }
      }
    } else if (file.endsWith('.css')) {
      const css = fs.readFileSync(file, 'utf8');
      for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) {
        const ref = m[1].trim();
        if (EXTERNAL_REF_RE.test(ref)) {
          errors.push(`CSP violation in ${rel}: external CSS url(${ref})`);
        } else if (!ref.startsWith('data:') && !ref.startsWith('#') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken CSS url in ${rel}: ${ref}`);
        }
      }
      for (const m of css.matchAll(/@import\s+(?:['"]([^'"]+)['"])/gi)) {
        const ref = m[1].trim();
        if (EXTERNAL_REF_RE.test(ref)) {
          errors.push(`CSP violation in ${rel}: external CSS @import ${ref}`);
        } else if (!ref.startsWith('data:') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken CSS @import in ${rel}: ${ref}`);
        }
      }
    } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
      const js = fs.readFileSync(file, 'utf8');
      for (const m of js.matchAll(/(?:(?:import|export)\s+(?:[^'"]*?\s+from\s+)?|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (spec.startsWith('./') || spec.startsWith('../')) {
          if (!fs.existsSync(path.resolve(dir, spec))) {
            errors.push(`broken ES module import in ${rel}: ${spec}`);
          }
        }
      }
    }
  }

  if (errors.length) {
    throw new Error(`Bundle verification failed for ${path.basename(out)}:\n - ` + errors.join('\n - '));
  }
}

function build(name, { emitZip = false } = {}) {
  if (name === 'firefox' && !process.env.TDTU_GECKO_ID) {
    console.warn(`Warning: TDTU_GECKO_ID is unset; using placeholder Gecko ID "${GECKO_ID}". Set TDTU_GECKO_ID for official releases.`);
  }
  const out = path.join(DIST, name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of FILES) fs.cpSync(path.join(ROOT, f), path.join(out, f), { recursive: true });
  const manifest = targets[name](base);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  verify(out, manifest);
  console.log('✓ dist/' + name);
  if (emitZip) {
    const zipName = `tdtu-schedule-exporter-v${manifest.version}-${name}.zip`;
    const zipPath = path.join(DIST, zipName);
    writeZipArchive(out, zipPath);
    console.log('✓ dist/' + zipName);
  }
}

const cliArgs = process.argv.slice(2);
const emitZip = cliArgs.includes('--zip') || cliArgs.includes('zip');
const targetArg = cliArgs.find(a => a !== '--zip' && a !== 'zip') || 'all';
const names = targetArg === 'all' ? Object.keys(targets) : [targetArg];
for (const n of names) {
  if (!targets[n]) {
    console.error('Usage: node build.js [chrome|firefox|all] [--zip]');
    process.exit(1);
  }
  build(n, { emitZip });
}
