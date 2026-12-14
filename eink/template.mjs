// eink/template.mjs — 400x300 pure-B&W HTML/CSS renderer for 4.2" E-Ink (crisp Vietnamese typography, zero gray halftones).
import { formatClockTime, nowParts } from './schedule-logic.mjs';

const DAYS_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const DAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortDate(iso, lang) {
  if (!iso || iso.length < 10) return '';
  const dow = new Date(iso + 'T00:00:00Z').getUTCDay();
  const label = (lang === 'en' ? DAYS_EN : DAYS_VI)[dow] || '';
  return `${label}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function examKindLabel(kind, lang) {
  if (lang === 'en') {
    if (kind === 'midterm') return 'MID';
    if (kind === 'second-final') return 'RE';
    return 'FIN';
  }
  if (kind === 'midterm') return 'GK';
  if (kind === 'second-final') return 'L2';
  return 'CK';
}

function renderClassRow(item, lang, clock) {
  const badge = item.state === 'now'
    ? (lang === 'en' ? 'NOW' : 'ĐANG HỌC')
    : item.state === 'done'
      ? (lang === 'en' ? 'DONE' : 'XONG')
      : '';
  const rowCls = item.state === 'now' ? 'row row-now' : item.state === 'done' ? 'row row-done' : 'row';
  const periodTag = item.periodStart === item.periodEnd
    ? `T${item.periodStart}`
    : `T${item.periodStart}-${item.periodEnd}`;

  return `<div class="${rowCls}">
    <div class="col-time">
      <div class="time-main">${esc(clock(item.startTime))}</div>
      <div class="time-sub">${esc(clock(item.endTime))} · ${esc(periodTag)}</div>
    </div>
    <div class="col-main">
      <div class="subj">${esc(item.title)}</div>
      <div class="meta">
        <span class="room">${esc(item.roomShort)}</span>
        ${item.group ? `<span class="sep">·</span><span>${esc(item.group)}</span>` : ''}
        ${item.note ? `<span class="sep">·</span><span class="flag">${esc(item.note)}</span>` : ''}
      </div>
    </div>
    ${badge ? `<div class="badge">${esc(badge)}</div>` : ''}
  </div>`;
}

function renderExamRow(ex, lang, clock) {
  const countdown = ex.daysLeft === 0
    ? (lang === 'en' ? 'TODAY' : 'HÔM NAY')
    : ex.daysLeft === 1
      ? (lang === 'en' ? 'TMRW' : 'NGÀY MAI')
      : `D-${ex.daysLeft}`;
  const urgent = ex.daysLeft <= 2 ? 'row exam-row row-now' : 'row exam-row';
  return `<div class="${urgent}">
    <div class="col-time">
      <div class="time-main">${esc(countdown)}</div>
      <div class="time-sub">${esc(ex.dateIso.slice(8, 10))}/${esc(ex.dateIso.slice(5, 7))} ${esc(clock(ex.startTime))}</div>
    </div>
    <div class="col-main">
      <div class="subj">${esc(ex.title)}</div>
      <div class="meta">
        <span class="room">${esc(ex.room || '—')}</span>
        <span class="sep">·</span>
        <span>${esc(examKindLabel(ex.examKind, lang))}</span>
        ${ex.group ? `<span class="sep">·</span><span>${esc(ex.group)}</span>` : ''}
      </div>
    </div>
  </div>`;
}

function renderExamRibbon(nextExam, totalInWindow, lang, clock) {
  if (!nextExam) return '';
  const daysTxt = nextExam.daysLeft === 0
    ? (lang === 'en' ? 'TODAY' : 'HÔM NAY')
    : `D-${nextExam.daysLeft}`;
  const prefix = lang === 'en' ? 'EXAM' : 'THI';
  const extra = totalInWindow > 1 ? ` (+${totalInWindow - 1})` : '';
  return `<div class="exam-ribbon">
    <span class="ribbon-tag">${esc(prefix)} ${esc(daysTxt)}</span>
    <span class="ribbon-text">${esc(nextExam.title)} · ${esc(nextExam.dateIso.slice(8, 10))}/${esc(nextExam.dateIso.slice(5, 7))} ${esc(clock(nextExam.startTime))} · ${esc(nextExam.room || '—')}${esc(extra)}</span>
  </div>`;
}

function renderRows(items, limit, renderRow, lang, clock) {
  const overflow = items.length - limit;
  const more = overflow > 0
    ? `<div class="more">+${overflow} ${lang === 'en' ? 'more' : 'mục nữa'}</div>`
    : '';
  return items.slice(0, limit).map(item => renderRow(item, lang, clock)).join('') + more;
}

export function renderHtml(vm, display, { clockFormat = 24 } = {}) {
  const clock = time => formatClockTime(time, clockFormat);
  const lang = display.language === 'en' ? 'en' : 'vi';
  const width = display.width || 400;
  const height = display.height || 300;
  const maxRows = Math.min(display.maxRows || 5, 5);

  let sectionTitle = '';
  let bodyHtml = '';
  let showRibbon = false;

  if (vm.resolvedView === 'note') {
    sectionTitle = vm.override.noteTitle || (lang === 'en' ? 'NOTE' : 'GHI CHÚ');
    bodyHtml = `<div class="note-box">${esc(vm.override.noteBody || '—')}</div>`;
  } else if (vm.resolvedView === 'exams') {
    sectionTitle = lang === 'en'
      ? `UPCOMING EXAMS (${vm.upcomingExams.length})`
      : `LỊCH THI SẮP TỚI (${vm.upcomingExams.length})`;
    bodyHtml = vm.upcomingExams.length
      ? renderRows(vm.upcomingExams, maxRows, renderExamRow, lang, clock)
      : `<div class="empty">${lang === 'en' ? 'No upcoming exams.' : 'Không có lịch thi sắp tới.'}</div>`;
  } else {
    let targetIso = vm.todayIso;
    let items = vm.todayClasses;
    let prefix = lang === 'en' ? 'TODAY' : 'HÔM NAY';
    let secondary = '';

    if (vm.resolvedView === 'tomorrow') {
      targetIso = vm.tomorrowIso;
      items = vm.tomorrowClasses;
      prefix = lang === 'en' ? 'TOMORROW' : 'NGÀY MAI';
    } else if (vm.resolvedView === 'nextDay') {
      targetIso = vm.nextFutureIso;
      items = vm.nextFutureClasses;
      prefix = lang === 'en' ? 'NEXT CLASS' : 'BUỔI TỚI';
    } else if (vm.tomorrowClasses.length > 0 && items.length <= 3) {
      const firstTmrw = vm.tomorrowClasses[0];
      secondary = lang === 'en'
        ? `Tomorrow: ${vm.tomorrowClasses.length} class(es), first ${clock(firstTmrw.startTime)} (${firstTmrw.roomShort})`
        : `Ngày mai: ${vm.tomorrowClasses.length} môn · đầu giờ ${clock(firstTmrw.startTime)} (${firstTmrw.roomShort})`;
    }

    sectionTitle = `${prefix} · ${formatShortDate(targetIso, lang)}`;
    showRibbon = vm.windowExams.length > 0;
    const cap = showRibbon ? Math.min(4, maxRows) : maxRows;

    if (items.length) {
      bodyHtml = renderRows(items, cap, renderClassRow, lang, clock);
      if (secondary) {
        bodyHtml += `<div class="tmrw-hint">${esc(secondary)}</div>`;
      }
    } else {
      const msg = lang === 'en' ? 'No classes scheduled.' : 'Không có lịch học.';
      bodyHtml = `<div class="empty">${esc(msg)}${secondary ? `<div class="empty-sub">${esc(secondary)}</div>` : ''}</div>`;
    }
  }

  const syncWarn = vm.sync.status === 'blocked' || vm.sync.status === 'error';
  const syncDate = vm.sync.lastSuccessAt ? new Date(vm.sync.lastSuccessAt) : null;
  const syncParts = syncDate && Number.isFinite(syncDate.getTime())
    ? nowParts(syncDate, vm.tz || 'Asia/Ho_Chi_Minh')
    : null;
  const syncAge = syncParts
    ? `${syncParts.dateIso.slice(5)} ${clock(syncParts.hhmm)}`
    : (lang === 'en' ? 'unsynced' : 'chưa đồng bộ');
  const footerLeft = syncWarn
    ? `! SYNC ${vm.sync.status.toUpperCase()} · ${syncAge}`
    : `TDTU · ${syncAge}`;

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #ffffff;
    color: #000000;
    font-family: "Noto Sans", "DejaVu Sans", "Segoe UI", Arial, sans-serif;
    -webkit-font-smoothing: none;
    text-rendering: geometricPrecision;
  }
  .frame {
    width: ${width}px;
    height: ${height}px;
    display: flex;
    flex-direction: column;
    border: 2px solid #000000;
  }
  .header {
    background: #000000;
    color: #ffffff;
    padding: 6px 10px;
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    flex-shrink: 0;
  }
  .header-title {
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 0.2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .header-date {
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    margin-left: 8px;
  }
  .content {
    flex: 1;
    display: flex;
    flex-direction: column;
    padding: 5px 8px 4px;
    overflow: hidden;
    gap: 4px;
  }
  .row {
    flex: 0 0 39px;
    min-height: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    border: 1px solid #000000;
    border-left-width: 4px;
    background: #ffffff;
    color: #000000;
  }
  .row-now {
    background: #000000;
    color: #ffffff;
    border-color: #000000;
  }
  .row-done {
    border-style: dashed;
    border-left-width: 2px;
  }
  .col-time {
    width: 78px;
    flex-shrink: 0;
    border-right: 1px solid currentColor;
    padding-right: 6px;
  }
  .exam-row .col-time {
    width: 88px;
  }
  .time-main {
    font-size: 14px;
    font-weight: 800;
    line-height: 1.1;
    white-space: nowrap;
  }
  .time-sub {
    font-size: 10px;
    font-weight: 700;
    line-height: 1.2;
    margin-top: 1px;
  }
  .col-main {
    flex: 1;
    min-width: 0;
  }
  .subj {
    font-size: 13px;
    font-weight: 800;
    line-height: 1.18;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .meta {
    font-size: 11px;
    font-weight: 600;
    line-height: 1.2;
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .room {
    font-weight: 800;
  }
  .sep {
    margin: 0 3px;
  }
  .flag {
    text-decoration: underline;
    font-weight: 800;
  }
  .badge {
    font-size: 10px;
    font-weight: 800;
    padding: 2px 5px;
    border: 1.5px solid currentColor;
    flex-shrink: 0;
  }
  .exam-ribbon {
    margin: 0 8px 4px;
    padding: 4px 6px;
    border: 2px solid #000000;
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ribbon-tag {
    background: #000000;
    color: #ffffff;
    font-size: 10px;
    font-weight: 800;
    padding: 1px 5px;
    flex-shrink: 0;
  }
  .ribbon-text {
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tmrw-hint {
    margin-top: auto;
    padding: 3px 6px;
    border-top: 1px dashed #000000;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .more {
    font-size: 11px;
    font-weight: 800;
    text-align: right;
    padding-right: 4px;
  }
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    font-size: 16px;
    font-weight: 800;
    padding: 16px;
  }
  .empty-sub {
    margin-top: 8px;
    font-size: 12px;
    font-weight: 700;
  }
  .note-box {
    flex: 1;
    padding: 10px;
    border: 1.5px solid #000000;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.35;
    white-space: pre-wrap;
    overflow: hidden;
  }
  .footer {
    border-top: 2px solid #000000;
    padding: 3px 10px;
    font-size: 11px;
    font-weight: 700;
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="header">
      <div class="header-title">${esc(sectionTitle)}</div>
      ${vm.resolvedView === 'note' || vm.resolvedView === 'exams'
        ? `<div class="header-date">${esc(formatShortDate(vm.todayIso, lang))}</div>` : ''}
    </div>
    <div class="content">${bodyHtml}</div>
    ${showRibbon ? renderExamRibbon(vm.nextExam, vm.windowExams.length, lang, clock) : ''}
    <div class="footer">${esc(footerLeft)}</div>
  </div>
</body>
</html>`;
}
