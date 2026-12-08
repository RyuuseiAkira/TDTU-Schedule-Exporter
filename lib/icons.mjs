// lib/icons.mjs — unified local 1.7px stroke SVG icon factory & mascot hydration (zero innerHTML, strict CSP).

const SVG_NS = 'http://www.w3.org/2000/svg';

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
  clock: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5l3 2' }]],
  settings: [['path', { d: 'M9.5 3h5l.6 2.4 1.6.9 2.4-.7 2.5 4.3-1.8 1.7v1.8l1.8 1.7-2.5 4.3-2.4-.7-1.6.9-.6 2.4h-5l-.6-2.4-1.6-.9-2.4.7-2.5-4.3 1.8-1.7v-1.8L2.4 9.9l2.5-4.3 2.4.7 1.6-.9Z' }], ['circle', { cx: '12', cy: '12.5', r: '3' }]],
  eye: [['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z' }], ['circle', { cx: '12', cy: '12', r: '3' }]],
  eyeOff: [['path', { d: 'm3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c7 0 10 7 10 7a16 16 0 0 1-3.2 4.2M6.2 6.2A17 17 0 0 0 2 12s3 7 10 7a11 11 0 0 0 5-1.2' }]],
  search: [['circle', { cx: '11', cy: '11', r: '7' }], ['path', { d: 'm21 21-4.3-4.3' }]],
  sun: [['circle', { cx: '12', cy: '12', r: '4' }], ['path', { d: 'M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4' }]],
  moon: [['path', { d: 'M20.3 14.3A8.5 8.5 0 0 1 9.7 3.7a8.5 8.5 0 1 0 10.6 10.6Z' }]],
  lock: [['rect', { x: '4', y: '11', width: '16', height: '10', rx: '2' }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]],
  shield: [['path', { d: 'M12 2.5 4.5 5.5v6c0 5 3.2 8.7 7.5 10 4.3-1.3 7.5-5 7.5-10v-6L12 2.5Z' }]]
};

const MASCOT_PRE_EYES = [
  ['path', { d: 'M14 26 Q-2 34 3 62 Q14 58 19 42 Z', fill: '#39c5bb' }],
  ['path', { d: 'M50 26 Q66 34 61 62 Q50 58 45 42 Z', fill: '#39c5bb' }],
  ['path', { d: 'M9 52 Q8 58 5 60', stroke: '#7fe9e0', 'stroke-width': '1.6', fill: 'none', 'stroke-linecap': 'round' }],
  ['path', { d: 'M55 52 Q56 58 59 60', stroke: '#7fe9e0', 'stroke-width': '1.6', fill: 'none', 'stroke-linecap': 'round' }],
  ['circle', { cx: '12', cy: '29', r: '3.2', fill: '#e12885' }],
  ['circle', { cx: '52', cy: '29', r: '3.2', fill: '#e12885' }],
  ['circle', { cx: '32', cy: '33', r: '22', fill: '#39c5bb' }],
  ['ellipse', { cx: '32', cy: '40', rx: '18.5', ry: '16.5', fill: '#fff1e6' }],
  ['path', { d: 'M13 35 Q16 11 32 11 Q48 11 51 35 Q44 23 38 28 Q33 20 29 28 Q21 21 13 35Z', fill: '#39c5bb' }],
  ['path', { d: 'M22 16 Q27 13 31 17', stroke: '#7fe9e0', 'stroke-width': '1.6', fill: 'none', 'stroke-linecap': 'round' }],
  ['path', { d: 'M9.5 31 Q9 7 32 7 Q55 7 54.5 31', stroke: '#1f2a30', 'stroke-width': '3.2', fill: 'none', 'stroke-linecap': 'round' }],
  ['rect', { x: '5', y: '26', width: '7', height: '13', rx: '3.2', fill: '#2b3a42', stroke: '#39c5bb', 'stroke-width': '1.2' }],
  ['rect', { x: '52', y: '26', width: '7', height: '13', rx: '3.2', fill: '#2b3a42', stroke: '#39c5bb', 'stroke-width': '1.2' }]
];

const MASCOT_EYES = [
  ['ellipse', { cx: '23.5', cy: '42', rx: '4.2', ry: '5.6', fill: '#0f3d3a' }],
  ['ellipse', { cx: '40.5', cy: '42', rx: '4.2', ry: '5.6', fill: '#0f3d3a' }],
  ['ellipse', { cx: '23.5', cy: '44.6', rx: '3', ry: '2', fill: '#39c5bb' }],
  ['ellipse', { cx: '40.5', cy: '44.6', rx: '3', ry: '2', fill: '#39c5bb' }],
  ['circle', { cx: '25.1', cy: '39.8', r: '1.7', fill: '#fff' }],
  ['circle', { cx: '42.1', cy: '39.8', r: '1.7', fill: '#fff' }]
];

const MASCOT_POST_EYES = [
  ['ellipse', { cx: '16', cy: '49', rx: '3.4', ry: '2', fill: '#fb7185', opacity: '.5' }],
  ['ellipse', { cx: '48', cy: '49', rx: '3.4', ry: '2', fill: '#fb7185', opacity: '.5' }],
  ['path', { d: 'M29 50 Q30.5 52.2 32 50 Q33.5 52.2 35 50', stroke: '#9f1239', fill: 'none', 'stroke-width': '1.4', 'stroke-linecap': 'round' }],
  ['path', { class: 'sweat', d: 'M56 22 Q60.5 29 56 32 Q51.5 29 56 22Z', fill: '#7fe9e0', stroke: '#fff', 'stroke-width': '.8' }]
];

function createSvgNode(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const child of children) node.appendChild(child);
  return node;
}

export function uiIcon(name) {
  return createSvgNode(
    'svg',
    { viewBox: '0 0 24 24', class: 'ui-icon', 'aria-hidden': 'true', focusable: 'false' },
    (ICON_DEFS[name] || []).map(([tag, attrs]) => createSvgNode(tag, attrs))
  );
}

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(el => el.replaceChildren(uiIcon(el.dataset.icon)));
}

export function createMascotSvg() {
  return createSvgNode(
    'svg',
    { class: 'mascot-avatar', viewBox: '0 0 64 64', role: 'img', 'aria-label': 'Hatsune Miku' },
    [
      ...MASCOT_PRE_EYES.map(([tag, attrs]) => createSvgNode(tag, attrs)),
      createSvgNode('g', { class: 'mascot-eyes' }, MASCOT_EYES.map(([tag, attrs]) => createSvgNode(tag, attrs))),
      ...MASCOT_POST_EYES.map(([tag, attrs]) => createSvgNode(tag, attrs))
    ]
  );
}

export function hydrateMascot(root = document) {
  root.querySelectorAll('[data-mascot]').forEach(el => el.replaceChildren(createMascotSvg()));
}
