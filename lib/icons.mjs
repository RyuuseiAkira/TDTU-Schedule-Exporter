// lib/icons.mjs — unified local 1.7px stroke SVG icon factory (zero innerHTML, strict CSP).

const ICON_DEFS = {
  trash: [['path', { d: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7' }]],
  hide: [['path', { d: 'm3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c7 0 10 7 10 7a16 16 0 0 1-3.2 4.2M6.2 6.2A17 17 0 0 0 2 12s3 7 10 7a11 11 0 0 0 5-1.2' }]],
  restore: [['path', { d: 'M3 10h5M3 10V5m0 5a9 9 0 1 1 0 5' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  minus: [['path', { d: 'M5 12h14' }]],
  info: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 11v6m0-10v.01' }]],
  filter: [['path', { d: 'M4 4h16l-6 8v7l-4 2v-9Z' }]],
  sliders: [['path', { d: 'M4 7h9m4 0h3M4 17h3m4 0h9' }], ['circle', { cx: '15', cy: '7', r: '2' }], ['circle', { cx: '9', cy: '17', r: '2' }]],
  palette: [['path', { d: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 1-2.8h2a4 4 0 0 0 4-4C21 6.4 17 3 12 3Z' }], ['path', { d: 'M7 10h.01M10 7h.01M15 7h.01M18 10h.01' }]],
  calendar: [['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }], ['path', { d: 'M7 3v4m10-4v4M3 11h18m-14 4h3m4 0h3' }]],
  reset: [['path', { d: 'M3 10h5M3 10V5m0 5a9 9 0 1 1 0 5' }]],
  chevronLeft: [['path', { d: 'm15 18-6-6 6-6' }]],
  chevronRight: [['path', { d: 'm9 18 6-6-6-6' }]],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  close: [['path', { d: 'M18 6 6 18M6 6l12 12' }]],
  refresh: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5' }]],
  external: [['path', { d: 'M14 5h5v5' }], ['path', { d: 'M10 14 19 5' }], ['path', { d: 'M19 14v5H5V5h5' }]],
  download: [['path', { d: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4' }]],
  upload: [['path', { d: 'M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4' }]],
  pin: [['path', { d: 'M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10Z' }], ['circle', { cx: '12', cy: '11', r: '2' }]],
  alert: [['path', { d: 'M12 9v4m0 4h.01' }], ['path', { d: 'M10.3 3.9 2.4 18a1.9 1.9 0 0 0 1.7 2.8h15.8a1.9 1.9 0 0 0 1.7-2.8L13.7 3.9a1.9 1.9 0 0 0-3.4 0Z' }]],
  conflict: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 8v5m0 3h.01' }]],
  sync: [['path', { d: 'M21 12a9 9 0 0 1-15.4 6.4L3 16' }], ['path', { d: 'M3 12a9 9 0 0 1 15.4-6.4L21 8' }], ['path', { d: 'M21 3v5h-5M3 21v-5h5' }]],
  exam: [['path', { d: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2' }], ['rect', { x: '9', y: '3', width: '6', height: '4', rx: '1' }], ['path', { d: 'M9 12h6M9 16h4' }]],
  grid: [['rect', { x: '3', y: '3', width: '7', height: '7', rx: '1.5' }], ['rect', { x: '14', y: '3', width: '7', height: '7', rx: '1.5' }], ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1.5' }], ['rect', { x: '14', y: '14', width: '7', height: '7', rx: '1.5' }]],
  list: [['path', { d: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01' }]],
  image: [['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }], ['circle', { cx: '8.5', cy: '9.5', r: '1.5' }], ['path', { d: 'm21 15-5-5-8 8' }]],
  sparkles: [['path', { d: 'M12 3 13.8 8.2 19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z' }], ['path', { d: 'M19 3v3m1.5-1.5h-3M5 17v3m1.5-1.5h-3' }]],
  history: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }], ['path', { d: 'M3 3v5h5M12 7v5l3 2' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5l3 2' }]]
};

export function uiIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of ICON_DEFS[name] || []) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  return svg;
}

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(el => el.replaceChildren(uiIcon(el.dataset.icon)));
}
