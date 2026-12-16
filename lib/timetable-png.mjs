// lib/timetable-png.mjs — pure grid layout solver (overlap sub-columns) and HiDPI Canvas 2D PNG timetable exporter.
import { PERIOD_TIMES } from './config.mjs';
import { isValidIsoDate, mondayOfIso, offsetCalendarDate, vietnamDate } from './dates.mjs';
import { classDateIso, colorForClass, formatEventTitle, parseRoomInfo, SETTINGS } from './shared.mjs';

export { downloadBlob } from './export.mjs';

const FONT_STACK = "'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, sans-serif";
const MONO_STACK = "ui-monospace, 'Cascadia Mono', 'Segoe UI Mono', Consolas, monospace";

const DEFAULT_DAY_LABELS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_DAY_LABELS_VI = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'CN'];

const THEMES = {
  dark: {
    bgTop: '#0b1e24',
    bgBottom: '#0f2930',
    glowTop: 'rgba(113, 217, 207, 0.10)',
    glowEnd: 'rgba(113, 217, 207, 0)',
    panelBg: '#132e35',
    panelBorder: '#31565e',
    headerBg: '#173840',
    rowAlt: 'rgba(113, 217, 207, 0.03)',
    gridLine: 'rgba(113, 217, 207, 0.13)',
    sessionLine: 'rgba(113, 217, 207, 0.34)',
    colLine: 'rgba(113, 217, 207, 0.15)',
    todayHeaderBg: 'rgba(113, 217, 207, 0.12)',
    todayColBg: 'rgba(113, 217, 207, 0.035)',
    accent: '#71d9cf',
    accentBright: '#c1f3e9',
    accentPink: '#f1b2d0',
    text: '#e8f8f4',
    textDim: '#abcec4',
    textMuted: '#7ea7a0',
    pillBg: '#1d444d',
    pillBorder: '#386f78',
    darkInk: '#091b20',
    darkInkSub: 'rgba(9, 27, 32, 0.78)',
    lightInk: '#ffffff',
    lightInkSub: 'rgba(255, 255, 255, 0.88)'
  },
  light: {
    bgTop: '#f8fafc',
    bgBottom: '#ffffff',
    glowTop: 'rgba(13, 148, 136, 0.06)',
    glowEnd: 'rgba(13, 148, 136, 0)',
    panelBg: '#ffffff',
    panelBorder: '#cbd5e1',
    headerBg: '#f1f5f9',
    rowAlt: 'rgba(15, 23, 42, 0.025)',
    gridLine: 'rgba(148, 163, 184, 0.28)',
    sessionLine: 'rgba(100, 116, 139, 0.45)',
    colLine: 'rgba(148, 163, 184, 0.30)',
    todayHeaderBg: 'rgba(13, 148, 136, 0.12)',
    todayColBg: 'rgba(13, 148, 136, 0.04)',
    accent: '#0d9488',
    accentBright: '#0f766e',
    accentPink: '#db2777',
    text: '#0f172a',
    textDim: '#475569',
    textMuted: '#64748b',
    pillBg: '#e2e8f0',
    pillBorder: '#cbd5e1',
    darkInk: '#091b20',
    darkInkSub: 'rgba(9, 27, 32, 0.78)',
    lightInk: '#ffffff',
    lightInkSub: 'rgba(255, 255, 255, 0.90)'
  }
};

function clampPeriod(value, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(16, n));
}

function resolveWeekDays(classes, range) {
  let startIso = '';
  if (range && typeof range.from === 'string' && isValidIsoDate(range.from)) {
    startIso = range.from;
  } else if (Array.isArray(classes) && classes.length > 0) {
    const dated = classes
      .map(cls => (cls ? classDateIso(cls) : ''))
      .filter(isValidIsoDate)
      .sort();
    startIso = dated.length ? mondayOfIso(dated[0]) : mondayOfIso(vietnamDate());
  } else {
    startIso = mondayOfIso(vietnamDate());
  }
  const days = [];
  for (let i = 0; i < 7; i++) {
    days.push(offsetCalendarDate(startIso, i));
  }
  return days;
}

function assignSubColumns(dayBlocks) {
  dayBlocks.sort((a, b) => (
    a.periodStart - b.periodStart ||
    b.periodEnd - a.periodEnd ||
    String(a.cls?.code || '').localeCompare(String(b.cls?.code || '')) ||
    String(a.cls?.name || '').localeCompare(String(b.cls?.name || ''))
  ));

  const clusters = [];
  let current = [];
  let clusterEnd = -1;

  for (const block of dayBlocks) {
    if (current.length === 0 || block.periodStart <= clusterEnd) {
      current.push(block);
      if (block.periodEnd > clusterEnd) clusterEnd = block.periodEnd;
    } else {
      clusters.push(current);
      current = [block];
      clusterEnd = block.periodEnd;
    }
  }
  if (current.length) clusters.push(current);

  for (const cluster of clusters) {
    const colEnds = [];
    for (const block of cluster) {
      let placed = -1;
      for (let c = 0; c < colEnds.length; c++) {
        if (colEnds[c] < block.periodStart) {
          placed = c;
          break;
        }
      }
      if (placed === -1) {
        placed = colEnds.length;
        colEnds.push(block.periodEnd);
      } else {
        colEnds[placed] = block.periodEnd;
      }
      block.subCol = placed;
    }
    const subCols = Math.max(1, colEnds.length);
    for (const block of cluster) {
      block.subCols = subCols;
    }
  }
}

/**
 * Pure timetable grid layout helper (zero DOM dependencies).
 * Maps classes onto Mon–Sun columns (0..6) and Period 1..16 rows, splitting
 * overlapping classes on the same day into side-by-side sub-columns.
 */
export function computeGridBlocks(classes, range) {
  const list = Array.isArray(classes) ? classes : [];
  const days = resolveWeekDays(list, range);
  const dayIndexByIso = new Map(days.map((iso, idx) => [iso, idx]));
  const buckets = Array.from({ length: 7 }, () => []);

  let highestEnd = 0;

  for (const cls of list) {
    if (!cls || typeof cls !== 'object') continue;
    let dayIndex = -1;
    let dateIso = '';

    if (cls.exactDate) {
      const iso = classDateIso(cls);
      const mapped = dayIndexByIso.get(iso);
      if (mapped === undefined) continue;
      dayIndex = mapped;
      dateIso = iso;
    } else if (Number.isInteger(cls.dayOfWeek) && cls.dayOfWeek >= 0 && cls.dayOfWeek <= 6) {
      dayIndex = (cls.dayOfWeek + 6) % 7;
      dateIso = days[dayIndex];
    } else {
      continue;
    }

    const periodStart = clampPeriod(cls.periodStart, 1);
    const periodEnd = Math.max(periodStart, clampPeriod(cls.periodEnd, periodStart));
    if (periodEnd > highestEnd) highestEnd = periodEnd;

    buckets[dayIndex].push({
      cls,
      dayIndex,
      dateIso,
      periodStart,
      periodEnd,
      subCol: 0,
      subCols: 1
    });
  }

  const blocks = [];
  for (let d = 0; d < 7; d++) {
    if (!buckets[d].length) continue;
    assignSubColumns(buckets[d]);
    for (const block of buckets[d]) blocks.push(block);
  }

  blocks.sort((a, b) => (
    a.dayIndex - b.dayIndex ||
    a.periodStart - b.periodStart ||
    a.subCol - b.subCol
  ));

  return {
    days,
    minPeriod: 1,
    maxPeriod: Math.max(12, highestEnd || 12),
    blocks
  };
}

// ─── Color contrast & Canvas drawing helpers ─────────────────────────────────

function parseHexRgb(hex) {
  const raw = String(hex || '').replace(/^#/, '').trim();
  const full = raw.length === 3
    ? raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2]
    : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { r: 97, g: 97, b: 97 };
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16)
  };
}

function relativeLuminance({ r, g, b }) {
  const linear = [r, g, b].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function pickContrastPalette(hex, palette) {
  const lum = relativeLuminance(parseHexRgb(hex));
  const darkLum = relativeLuminance(parseHexRgb(palette.darkInk));
  const contrastWithWhite = (1.0 + 0.05) / (lum + 0.05);
  const contrastWithDark = (lum + 0.05) / (darkLum + 0.05);
  if (contrastWithDark >= contrastWithWhite) {
    return {
      fg: palette.darkInk,
      fgSub: palette.darkInkSub,
      badgeBg: 'rgba(9, 27, 32, 0.14)',
      border: 'rgba(9, 27, 32, 0.24)'
    };
  }
  return {
    fg: palette.lightInk,
    fgSub: palette.lightInkSub,
    badgeBg: 'rgba(0, 0, 0, 0.22)',
    border: 'rgba(255, 255, 255, 0.22)'
  };
}

function truncateLine(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ell).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo).trimEnd() + ell : ell;
}

function wrapText(ctx, text, maxWidth, maxLines) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean || maxLines <= 0 || maxWidth <= 8) return [];

  const words = clean.split(' ');
  const lines = [];
  let cur = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = cur ? cur + ' ' + word : word;

    if (ctx.measureText(candidate).width <= maxWidth) {
      cur = candidate;
      continue;
    }

    if (cur) {
      if (lines.length === maxLines - 1) {
        const rest = cur + ' ' + words.slice(i).join(' ');
        lines.push(truncateLine(ctx, rest, maxWidth));
        return lines;
      }
      lines.push(cur);
      cur = '';
    }

    // Word itself is wider than maxWidth
    if (ctx.measureText(word).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(' ');
        lines.push(truncateLine(ctx, rest, maxWidth));
        return lines;
      }
      let sliceEnd = word.length;
      while (sliceEnd > 1 && ctx.measureText(word.slice(0, sliceEnd)).width > maxWidth) {
        sliceEnd--;
      }
      lines.push(word.slice(0, sliceEnd));
      const remainder = word.slice(sliceEnd);
      if (remainder) words.splice(i + 1, 0, remainder);
    } else {
      cur = word;
    }
  }

  if (cur) {
    if (lines.length < maxLines) lines.push(cur);
    else lines[maxLines - 1] = truncateLine(ctx, lines[maxLines - 1] + ' ' + cur, maxWidth);
  }

  return lines.slice(0, maxLines);
}

function formatDayMonth(iso) {
  if (!iso || iso.length < 10) return '';
  return iso.slice(8, 10) + '/' + iso.slice(5, 7);
}

function formatFullDate(iso) {
  if (!iso || iso.length < 10) return '';
  return iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
}

/**
 * Renders a crisp 1440×960 (2x HiDPI) dark or light weekly timetable PNG Blob with dynamic P1–P12/P1–P16 rows.
 * Strict CSP compliant: pure HTML5 Canvas 2D with zero external fonts or images.
 */
export async function renderTimetablePngBlob({
  classes = [],
  range = null,
  title = '',
  subtitle = '',
  dayLabels = null,
  settings = SETTINGS,
  theme = settings?.pngTheme || 'dark'
} = {}) {
  const WIDTH = 1440;
  const HEIGHT = 960;
  const SCALE = 2;

  const useOffscreen = typeof OffscreenCanvas === 'function';
  const canvas = useOffscreen
    ? new OffscreenCanvas(WIDTH * SCALE, HEIGHT * SCALE)
    : document.createElement('canvas');
  if (!useOffscreen) {
    canvas.width = WIDTH * SCALE;
    canvas.height = HEIGHT * SCALE;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable');
  }
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'top';

  const resolvedTheme = theme === 'light'
    ? 'light'
    : theme === 'dark'
      ? 'dark'
      : (settings?.pngTheme === 'light' ? 'light' : 'dark');
  const palette = THEMES[resolvedTheme];

  const layout = computeGridBlocks(classes, range);
  const { days, blocks } = layout;
  const totalPeriods = layout.maxPeriod > 12 ? 16 : 12;
  const lang = settings?.language === 'vi' ? 'vi' : 'en';
  const resolvedDayLabels = (Array.isArray(dayLabels) && dayLabels.length === 7)
    ? dayLabels
    : (lang === 'vi' ? DEFAULT_DAY_LABELS_VI : DEFAULT_DAY_LABELS_EN);

  // 1. Background gradient + subtle radial glow
  const bgGrad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  bgGrad.addColorStop(0, palette.bgTop);
  bgGrad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const glow = ctx.createRadialGradient(220, 40, 10, 220, 40, 560);
  glow.addColorStop(0, palette.glowTop);
  glow.addColorStop(1, palette.glowEnd);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // 2. Header
  const padX = 28;
  const headerTop = 22;
  const headingText = String(title || '').trim() ||
    (lang === 'vi'
      ? `Thời khóa biểu tuần ${formatFullDate(days[0])} – ${formatFullDate(days[6])}`
      : `Weekly Timetable · ${formatFullDate(days[0])} – ${formatFullDate(days[6])}`);
  const subText = String(subtitle || '').trim() ||
    `${formatFullDate(days[0])} – ${formatFullDate(days[6])}`;

  // Miku accent bar
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(padX, headerTop + 4, 5, 48, 3);
  else ctx.rect?.(padX, headerTop + 4, 5, 48);
  ctx.fillStyle = palette.accent;
  ctx.fill();

  ctx.fillStyle = palette.text;
  ctx.font = `700 24px ${FONT_STACK}`;
  ctx.fillText(truncateLine(ctx, headingText, WIDTH - padX * 2 - 250), padX + 16, headerTop + 2);

  ctx.fillStyle = palette.textDim;
  ctx.font = `500 13.5px ${FONT_STACK}`;
  ctx.fillText(truncateLine(ctx, subText, WIDTH - padX * 2 - 250), padX + 16, headerTop + 34);

  // Right summary pill
  const countLabel = lang === 'vi'
    ? `${blocks.length} buổi học`
    : `${blocks.length} ${blocks.length === 1 ? 'class' : 'classes'}`;
  const pillText = `${formatDayMonth(days[0])}–${formatDayMonth(days[6])}  ·  ${countLabel}`;
  ctx.font = `600 13px ${FONT_STACK}`;
  const pillW = Math.ceil(ctx.measureText(pillText).width) + 28;
  const pillH = 32;
  const pillX = WIDTH - padX - pillW;
  const pillY = headerTop + 12;

  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(pillX, pillY, pillW, pillH, 16);
  else ctx.rect?.(pillX, pillY, pillW, pillH);
  ctx.fillStyle = palette.pillBg;
  ctx.fill();
  ctx.strokeStyle = palette.pillBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.accentBright;
  ctx.fillText(pillText, pillX + 14, pillY + 8);

  // 3. Main timetable grid panel
  const gridX = padX;
  const gridY = 92;
  const gridW = WIDTH - padX * 2; // 1384
  const gridH = 824;
  const headerH = 48;
  const axisW = 104;
  const bodyY = gridY + headerH;
  const bodyH = gridH - headerH; // 776
  const rowH = bodyH / totalPeriods;
  const dayW = (gridW - axisW) / 7; // ~182.86

  ctx.save();
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(gridX, gridY, gridW, gridH, 14);
  else ctx.rect?.(gridX, gridY, gridW, gridH);
  ctx.fillStyle = palette.panelBg;
  ctx.fill();
  ctx.clip();

  // Column header band
  ctx.fillStyle = palette.headerBg;
  ctx.fillRect(gridX, gridY, gridW, headerH);

  // Alternating period row tint
  for (let p = 1; p <= totalPeriods; p++) {
    if (p % 2 === 0) {
      ctx.fillStyle = palette.rowAlt;
      ctx.fillRect(gridX, bodyY + (p - 1) * rowH, gridW, rowH);
    }
  }

  // Time axis header corner
  ctx.fillStyle = palette.textMuted;
  ctx.font = `600 11.5px ${FONT_STACK}`;
  const axisTitle = lang === 'vi' ? 'TIẾT · GIỜ' : 'PERIOD · TIME';
  ctx.fillText(axisTitle, gridX + 14, gridY + 17);

  // Day column headers + vertical separators
  const todayIso = vietnamDate();
  for (let d = 0; d < 7; d++) {
    const colX = gridX + axisW + d * dayW;
    const isToday = days[d] === todayIso;

    if (isToday) {
      ctx.fillStyle = palette.todayHeaderBg;
      ctx.fillRect(colX, gridY, dayW, headerH);
      ctx.fillStyle = palette.todayColBg;
      ctx.fillRect(colX, bodyY, dayW, bodyH);
    }

    ctx.strokeStyle = palette.colLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(colX, gridY);
    ctx.lineTo(colX, gridY + gridH);
    ctx.stroke();

    const dayName = String(resolvedDayLabels[d] || '');
    const dateShort = formatDayMonth(days[d]);

    ctx.textAlign = 'center';
    ctx.fillStyle = isToday ? palette.accentBright : palette.text;
    ctx.font = `700 13.5px ${FONT_STACK}`;
    ctx.fillText(dayName, colX + dayW / 2, gridY + 9);

    ctx.fillStyle = isToday ? palette.accent : palette.textMuted;
    ctx.font = `500 11.5px ${MONO_STACK}`;
    ctx.fillText(dateShort, colX + dayW / 2, gridY + 27);
    ctx.textAlign = 'left';
  }

  // Horizontal grid lines + Period 1..12/16 time axis
  ctx.strokeStyle = palette.panelBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gridX, bodyY);
  ctx.lineTo(gridX + gridW, bodyY);
  ctx.stroke();

  for (let p = 1; p <= totalPeriods; p++) {
    const rowTop = bodyY + (p - 1) * rowH;
    const pt = PERIOD_TIMES[p] || { s: '', e: '' };

    if (p > 1) {
      const isSessionBreak = p === 7 || p === 13;
      ctx.strokeStyle = isSessionBreak ? palette.sessionLine : palette.gridLine;
      ctx.lineWidth = isSessionBreak ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(gridX, rowTop);
      ctx.lineTo(gridX + gridW, rowTop);
      ctx.stroke();
    }

    const pTag = (lang === 'vi' ? 'T' : 'P') + p;
    ctx.fillStyle = palette.accentBright;
    ctx.font = `700 11.5px ${MONO_STACK}`;
    ctx.fillText(pTag, gridX + 12, rowTop + 9);

    ctx.fillStyle = palette.textMuted;
    ctx.font = `500 10.5px ${MONO_STACK}`;
    ctx.fillText(`${pt.s}–${pt.e}`, gridX + 12, rowTop + 26);
  }

  // 4. Class cards
  const cardInsetX = 4;
  const cardInsetY = 2.5;
  const subGap = 4;

  for (const block of blocks) {
    const { cls, dayIndex, periodStart, periodEnd, subCol, subCols } = block;
    const colX = gridX + axisW + dayIndex * dayW;
    const usableW = dayW - cardInsetX * 2;
    const cardW = (usableW - subGap * (subCols - 1)) / subCols;
    const cardX = colX + cardInsetX + subCol * (cardW + subGap);
    const cardY = bodyY + (periodStart - 1) * rowH + cardInsetY;
    const cardH = (periodEnd - periodStart + 1) * rowH - cardInsetY * 2;

    const colorObj = colorForClass(cls, settings);
    const fillHex = colorObj?.hex || '#616161';
    const ink = pickContrastPalette(fillHex, palette);

    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(cardX, cardY, cardW, cardH, 8);
    else ctx.rect?.(cardX, cardY, cardW, cardH);
    ctx.fillStyle = fillHex;
    if (cls.absent) ctx.globalAlpha = 0.62;
    ctx.fill();

    // Subtle crisp border
    ctx.globalAlpha = 1;
    ctx.strokeStyle = ink.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Clip card internals
    ctx.clip();

    const innerPadX = cardW < 85 ? 5 : 8;
    const innerPadY = cardH < 52 ? 4 : 7;
    const textW = Math.max(10, cardW - innerPadX * 2);
    const titleStr = formatEventTitle(cls, settings, false) || cls.name || '';
    const roomStr = String(cls.room || '').trim();
    const startHM = PERIOD_TIMES[periodStart]?.s || '';
    const endHM = PERIOD_TIMES[periodEnd]?.e || '';
    const timeStr = startHM && endHM ? `${startHM}–${endHM}` : '';

    const compact = cardH < 58 || cardW < 95;
    const titleSize = compact ? 11 : 12.5;
    const titleLineH = compact ? 14 : 16.5;
    const metaSize = compact ? 10 : 11;
    const metaLineH = compact ? 13 : 15;

    const showRoom = Boolean(roomStr);
    const showTime = Boolean(timeStr) && cardH >= 84 && cardW >= 105;
    let roomDisplay = roomStr;
    if (showRoom && settings?.showRoomHelper) {
      const info = parseRoomInfo(roomStr);
      if (info?.label && !roomStr.toLowerCase().includes(info.label.toLowerCase()) && cardW >= 120 && cardH >= 58) {
        const candidate = `${roomStr} · ${info.label}`;
        ctx.font = `600 ${metaSize}px ${FONT_STACK}`;
        if (ctx.measureText(candidate).width <= textW) {
          roomDisplay = candidate;
        }
      }
    }
    const reservedBottom = (showRoom ? metaLineH + 2 : 0) + (showTime ? metaLineH : 0);
    const availTitleH = Math.max(titleLineH, cardH - innerPadY * 2 - reservedBottom - 2);
    const maxTitleLines = Math.max(1, Math.floor(availTitleH / titleLineH));

    ctx.fillStyle = ink.fg;
    ctx.font = `700 ${titleSize}px ${FONT_STACK}`;
    const titleLines = wrapText(ctx, titleStr, textW, maxTitleLines);

    let cursorY = cardY + innerPadY;
    for (const line of titleLines) {
      ctx.fillText(line, cardX + innerPadX, cursorY);
      cursorY += titleLineH;
    }

    // Room & time metadata
    let metaY = Math.max(cursorY + 2, cardY + cardH - innerPadY - reservedBottom);
    if (showRoom) {
      ctx.fillStyle = ink.fgSub;
      ctx.font = `600 ${metaSize}px ${FONT_STACK}`;
      ctx.fillText(truncateLine(ctx, roomDisplay, textW), cardX + innerPadX, metaY);
      metaY += metaLineH + 2;
    }
    if (showTime && metaY + metaLineH <= cardY + cardH - 2) {
      ctx.fillStyle = ink.fgSub;
      ctx.font = `500 ${metaSize - 0.5}px ${MONO_STACK}`;
      ctx.fillText(truncateLine(ctx, timeStr, textW), cardX + innerPadX, metaY);
    }

    ctx.restore();
  }

  ctx.restore();

  // Outer panel border
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(gridX, gridY, gridW, gridH, 14);
  else ctx.rect?.(gridX, gridY, gridW, gridH);
  ctx.strokeStyle = palette.panelBorder;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 5. Footer
  const footerY = gridY + gridH + 13;
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(padX + 5, footerY + 7, 3.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.textMuted;
  ctx.font = `600 12px ${FONT_STACK}`;
  ctx.fillText('Miku The Helper · TDTU Schedule Exporter', padX + 16, footerY);

  const endTime = PERIOD_TIMES[totalPeriods]?.e || '21:25';
  ctx.textAlign = 'right';
  ctx.fillStyle = palette.textMuted;
  ctx.font = `500 11.5px ${MONO_STACK}`;
  ctx.fillText(`P1–P${totalPeriods} · ${PERIOD_TIMES[1].s}–${endTime}`, WIDTH - padX, footerY + 0.5);
  ctx.textAlign = 'left';

  if (useOffscreen && typeof canvas.convertToBlob === 'function') {
    return await canvas.convertToBlob({ type: 'image/png' });
  }
  return await new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to render timetable PNG blob'));
    }, 'image/png');
  });
}
