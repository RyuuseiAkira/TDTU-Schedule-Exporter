#!/usr/bin/env node
// build.js — builds dist/chrome and dist/firefox with zero dependencies and verifies
// every HTML, CSS, and ES-module import/asset reference + CSP compliance inside each bundle.
//
//   node build.js            → dist/chrome và dist/firefox
//   node build.js firefox    → chỉ dist/firefox
//   node build.js chrome     → chỉ dist/chrome

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');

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
    const f = JSON.parse(JSON.stringify(m));
    delete f.minimum_chrome_version;
    f.background = { scripts: ['background.js'], type: 'module' };
    f.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: '140.0',
        data_collection_permissions: { required: ['websiteContent'] }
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

function verify(out, manifest) {
  const errors = [];
  const manifestRefs = [];
  (manifest.background.scripts || []).forEach(s => manifestRefs.push(s));
  if (manifest.background.service_worker) manifestRefs.push(manifest.background.service_worker);
  if (manifest.action && manifest.action.default_popup) manifestRefs.push(manifest.action.default_popup);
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
      if (/<script\b(?![^>]*\bsrc=)/i.test(html)) {
        errors.push(`CSP violation in ${rel}: inline <script> block without src=`);
      }
      if (/\son[a-z]+\s*=/i.test(html)) {
        errors.push(`CSP violation in ${rel}: inline event handler attribute`);
      }
      const expectedVersion = 'v' + manifest.version;
      for (const m of html.matchAll(/<span\b[^>]*\bclass="[^"]*\bversion\b[^"]*"[^>]*>([^<]*)<\/span>/gi)) {
        const badge = m[1].trim();
        if (badge !== expectedVersion) {
          errors.push(`version badge mismatch in ${rel}: found "${badge}", expected "${expectedVersion}"`);
        }
      }
      for (const m of html.matchAll(/<(?:script|img)\b[^>]*\bsrc="([^"]+)"/gi)) {
        const ref = m[1];
        if (/^https?:\/\//i.test(ref)) {
          errors.push(`CSP violation in ${rel}: external resource ${ref}`);
        } else if (!ref.startsWith('data:') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken HTML src in ${rel}: ${ref}`);
        }
      }
      for (const m of html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/gi)) {
        const ref = m[1];
        if (/^https?:\/\//i.test(ref)) {
          errors.push(`CSP violation in ${rel}: external stylesheet/link ${ref}`);
        } else if (!fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken HTML link in ${rel}: ${ref}`);
        }
      }
    } else if (file.endsWith('.css')) {
      const css = fs.readFileSync(file, 'utf8');
      for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) {
        const ref = m[1].trim();
        if (/^https?:\/\//i.test(ref)) {
          errors.push(`CSP violation in ${rel}: external CSS url(${ref})`);
        } else if (!ref.startsWith('data:') && !ref.startsWith('#') && !fs.existsSync(path.resolve(dir, ref))) {
          errors.push(`broken CSS url in ${rel}: ${ref}`);
        }
      }
    } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
      const js = fs.readFileSync(file, 'utf8');
      for (const m of js.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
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

function build(name) {
  const out = path.join(DIST, name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of FILES) fs.cpSync(path.join(ROOT, f), path.join(out, f), { recursive: true });
  const manifest = targets[name](base);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  verify(out, manifest);
  console.log('✓ dist/' + name);
}

const arg = process.argv[2] || 'all';
const names = arg === 'all' ? Object.keys(targets) : [arg];
for (const n of names) {
  if (!targets[n]) { console.error('Usage: node build.js [chrome|firefox|all]'); process.exit(1); }
  build(n);
}
