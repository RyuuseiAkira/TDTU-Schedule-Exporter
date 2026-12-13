// lib/scrapers.mjs — self-contained injectable DOM scrapers/controls for TDTU portal pages + pure parsers & sanitizers.
// IMPORTANT: scrapeWeeklyCalendar, scrapeExamSchedule, useTimetableControl, useExamTabControl,
// fillAndSubmitPortalLogin, and detectPortalLoginError run inside TDTU tabs via scripting.executeScript,
// so they must stay completely self-contained.
import { cleanStr } from './settings.mjs';

export function blockText(el) {
  let out = '';
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) out += n.nodeValue;
    else if (n.nodeType === 1) out += n.nodeName === 'BR' ? '\n' : blockText(n);
  }
  return out;
}

// Directly testable pure parser matching the inlined logic inside scrapeWeeklyCalendar.
export function parseClassCell(rawText, dayOfWeek, periodStart, rowspan = 1) {
  const raw = String(rawText || '');
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text || text.length < 3) return null;
  if (/^\d{1,2}$/.test(text)) return null;

  const parts = text.split('|');
  let namePart = parts[0].trim();
  namePart = namePart.replace(/\s*\([A-Za-z0-9]{3,16}\s*[-–].*/, '').trim();
  if (!namePart || namePart.length < 2) return null;

  let engName = '';
  if (parts.length > 1) {
    engName = parts[1].replace(/\(.*/, '').trim();
  }

  const codeM = text.match(/\(([A-Za-z0-9]{3,16})\s*[-–]/);
  const code = codeM ? codeM[1] : '';

  const roomM = raw.match(/Room:[ \t]*([^\n\r|]+)/i);
  let room = roomM ? roomM[1].replace(/\s*GV\s.*$/i, '').trim() : '';
  if (!room) {
    const roomM2 = text.match(/Room:\s*([^\s|)]+?)(?=GV|\s|\||\)|$)/i);
    room = roomM2 ? roomM2[1].trim() : '';
  }

  const nhomM = text.match(/Nh[oó]m\|Groups:\s*(\d+)/i);
  const toM   = text.match(/T[oổ]\|Sub-group:\s*(\d+)/i);
  let group = '';
  if (nhomM) group = 'Nhóm ' + nhomM[1];
  if (toM)   group += (group ? ' - ' : '') + 'Tổ ' + toM[1];

  let absent = false;
  let note = '';
  if (/gv/i.test(text)) {
    const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
    absent = /gv\s+bao\s+vang/.test(plain);
    const notes = [];
    if (absent)                      notes.push('GV báo vắng');
    if (/gv\s+day\s+bu/.test(plain)) notes.push('GV dạy bù');
    note = notes.join(', ');
  }

  return {
    name: namePart,
    engName,
    code,
    dayOfWeek,
    periodStart,
    periodEnd: periodStart + rowspan - 1,
    room,
    group,
    note,
    absent
  };
}

export function scrapeWeeklyCalendar(verified = false) {
  var generalView = document.getElementById('ThoiKhoaBieu1_radXemTKBTongHop');
  if (generalView && generalView.checked) return { view: 'general' };

  var schedTable = null;
  var tables = document.querySelectorAll('table');
  for (var t = 0; t < tables.length; t++) {
    var firstRowText = (tables[t].rows[0] ? tables[t].rows[0].textContent : '').toLowerCase();
    if ((firstRowText.indexOf('tiết') >= 0 || firstRowText.indexOf('period') >= 0) &&
        (firstRowText.indexOf('thứ')  >= 0 || firstRowText.indexOf('monday') >= 0)) {
      schedTable = tables[t];
      break;
    }
  }
  if (!schedTable) return verified ? null : [];

  function toIso(yr, mon, day) {
    return String(yr) + '-' + String(mon).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }

  var colDay  = {};
  var colIso  = {};
  var headerCells = schedTable.rows[0].cells;
  var now = new Date();
  var baseYear = null, firstMonth = null;
  var weekBtn = typeof document.getElementById === 'function' ? document.getElementById('ThoiKhoaBieu1_btnTuanHienTai') : null;
  var wm = weekBtn && String(weekBtn.value || weekBtn.textContent || '').match(/(\d{1,2})\/(\d{2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{2})\/(\d{4})/);
  if (wm) {
    firstMonth = parseInt(wm[2], 10);
    baseYear = parseInt(wm[3], 10);
  }
  for (var c = 0; c < headerCells.length; c++) {
    var ht  = headerCells[c].textContent;
    var htl = ht.toLowerCase();
    if      (/monday|th.{0,3}2/i.test(htl))      colDay[c] = 1;
    else if (/tuesday|th.{0,3}3/i.test(htl))     colDay[c] = 2;
    else if (/wednesday|th.{0,3}4/i.test(htl))   colDay[c] = 3;
    else if (/thursday|th.{0,3}5/i.test(htl))    colDay[c] = 4;
    else if (/friday|th.{0,3}6/i.test(htl))      colDay[c] = 5;
    else if (/saturday|th.{0,3}7/i.test(htl))    colDay[c] = 6;
    else if (/sunday|ch.{1,5}nh.{1,3}t/i.test(htl)) colDay[c] = 0;

    var dm = ht.match(/\((\d{1,2})\/(\d{2})(?:\/(\d{4}))?\)/);
    if (dm && colDay[c] !== undefined) {
      var dayNum = parseInt(dm[1], 10);
      var monNum = parseInt(dm[2], 10);
      var yr;
      if (dm[3]) {
        yr = parseInt(dm[3], 10);
      } else {
        if (baseYear === null) {
          var curY = now.getFullYear();
          var cand = Date.UTC(curY, monNum - 1, dayNum);
          var nowUtc = now.getTime() + 7 * 3600000;
          if (cand - nowUtc > 180 * 86400000) curY--;
          else if (nowUtc - cand > 180 * 86400000) curY++;
          baseYear = curY;
          firstMonth = monNum;
        }
        yr = (firstMonth === 12 && monNum === 1) ? baseYear + 1 : baseYear;
      }
      colIso[c] = toIso(yr, monNum, dayNum);
    }
  }

  var ROWS = schedTable.rows.length;
  var COLS = headerCells.length;
  var grid = [];
  for (var i = 0; i < ROWS; i++) grid.push({});

  for (var r = 1; r < ROWS; r++) {
    var physCells = schedTable.rows[r].cells;
    var physIdx = 0;
    for (var c2 = 0; c2 < COLS; c2++) {
      if (grid[r][c2] !== undefined) continue;
      if (physIdx >= physCells.length) break;
      var cell = physCells[physIdx++];
      var rs = parseInt(cell.getAttribute('rowspan') || '1', 10) || 1;
      var txt = cell.textContent.trim();
      grid[r][c2] = { text: txt, rowspan: rs, isOrigin: true, element: cell };
      for (var dr = 1; dr < rs; dr++) {
        if (r + dr < ROWS) {
          grid[r + dr][c2] = { text: txt, rowspan: rs, isOrigin: false };
        }
      }
    }
  }

  var rowToPeriod = {};
  for (var r2 = 1; r2 < ROWS; r2++) {
    var cell0 = grid[r2][0];
    if (cell0 && cell0.isOrigin) {
      var pNum = parseInt(cell0.text, 10);
      if (!isNaN(pNum) && pNum >= 1 && pNum <= 16) {
        rowToPeriod[r2] = pNum;
      }
    }
  }

  function extractText(el) {
    var out = '';
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1) out += n.nodeName === 'BR' ? '\n' : extractText(n);
    }
    return out;
  }

  function parseCell(rawText, dayOfWeek, periodStart, rowspan) {
    var raw = rawText;
    var text = rawText.replace(/\s+/g, ' ').trim();
    if (!text || text.length < 3) return null;
    if (/^\d{1,2}$/.test(text)) return null;

    var parts = text.split('|');
    var namePart = parts[0].trim();
    namePart = namePart.replace(/\s*\([A-Za-z0-9]{3,16}\s*[-–].*/, '').trim();
    if (!namePart || namePart.length < 2) return null;

    var engName = '';
    if (parts.length > 1) {
      engName = parts[1].replace(/\(.*/, '').trim();
    }

    var codeM = text.match(/\(([A-Za-z0-9]{3,16})\s*[-–]/);
    var code = codeM ? codeM[1] : '';

    var roomM = raw.match(/Room:[ \t]*([^\n\r|]+)/i);
    var room = roomM ? roomM[1].replace(/\s*GV\s.*$/i, '').trim() : '';
    if (!room) {
      var roomM2 = text.match(/Room:\s*([^\s|)]+?)(?=GV|\s|\||\)|$)/i);
      room = roomM2 ? roomM2[1].trim() : '';
    }

    var nhomM = text.match(/Nh[oó]m\|Groups:\s*(\d+)/i);
    var toM   = text.match(/T[oổ]\|Sub-group:\s*(\d+)/i);
    var group = '';
    if (nhomM) group = 'Nhóm ' + nhomM[1];
    if (toM)   group += (group ? ' - ' : '') + 'Tổ ' + toM[1];

    var absent = false;
    var note = '';
    if (/gv/i.test(text)) {
      var plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
      absent = /gv\s+bao\s+vang/.test(plain);
      var notes = [];
      if (absent)                      notes.push('GV báo vắng');
      if (/gv\s+day\s+bu/.test(plain)) notes.push('GV dạy bù');
      note = notes.join(', ');
    }

    return {
      name: namePart,
      engName: engName,
      code: code,
      dayOfWeek: dayOfWeek,
      periodStart: periodStart,
      periodEnd: periodStart + rowspan - 1,
      room: room,
      group: group,
      note: note,
      absent: absent
    };
  }

  var results = [];
  for (var r3 = 1; r3 < ROWS; r3++) {
    var period = rowToPeriod[r3];
    if (period === undefined) continue;
    for (var c3 = 1; c3 < COLS; c3++) {
      var day = colDay[c3];
      if (day === undefined) continue;
      var cell3 = grid[r3][c3];
      if (!cell3 || !cell3.isOrigin) continue;

      var exactDate = colIso[c3] || null;
      var subs = cell3.element.querySelectorAll('table td');
      var blocks = subs.length > 1 ? Array.prototype.slice.call(subs) : [cell3.element];
      for (var bi = 0; bi < blocks.length; bi++) {
        var parsed = parseCell(extractText(blocks[bi]), day, period, cell3.rowspan);
        if (parsed) {
          parsed.exactDate = exactDate;
          results.push(parsed);
        }
      }
    }
  }

  results.sort(function(a, b) {
    if (a.exactDate && b.exactDate && a.exactDate !== b.exactDate) return a.exactDate.localeCompare(b.exactDate);
    var da = (a.dayOfWeek + 6) % 7, db = (b.dayOfWeek + 6) % 7;
    if (da !== db) return da - db;
    return a.periodStart - b.periodStart;
  });

  if (!verified) return results;
  const partial = verified === 'manual' ? { classes: results } : null;
  var periodRows = Object.keys(rowToPeriod);
  if (!wm || periodRows.length !== 16 || periodRows.some(function(row, index) {
    if (rowToPeriod[row] !== index + 1) return true;
    return Object.keys(colDay).some(function(column) { return !grid[row][column]; });
  })) return partial;
  var from = toIso(wm[3], wm[2], wm[1]);
  var last = toIso(wm[6], wm[5], wm[4]);
  var columns = Object.keys(colIso);
  var firstDay = Date.parse(from + 'T00:00:00Z');
  if (columns.length !== 7 || new Date(firstDay).getUTCDay() !== 1 || colIso[columns[6]] !== last ||
      columns.some(function(column, index) {
    return colDay[column] !== (index + 1) % 7 ||
      Date.parse(colIso[column] + 'T00:00:00Z') !== firstDay + index * 86400000;
  }) || results.some(function(cls) { return cls.exactDate === null; })) return partial;
  return { from: from, last: last, classes: results };
}

export function scrapeExamSchedule() {
  const term = document.getElementById('LichThi1_cboHocKy');
  const midterm = document.getElementById('LichThi1_GiuaKyTable');
  const final = document.getElementById('LichThi1_CuoiKyTable');
  const secondFinal = document.getElementById('LichThi1_CuoiKyLan2Table') || document.getElementById('LichThi1_SecondFinalTable');
  const activeTab = document.querySelector('#LichThi1_Menu1 a.selectedtab');
  const tabIndex = activeTab?.getAttribute('href')?.match(/,\s*['"]([012])['"]\s*\)/)?.[1];
  const kind = ['midterm', 'final', 'second-final'][tabIndex] || (midterm ? 'midterm' : secondFinal ? 'second-final' : 'final');
  const knownTable = { midterm, final, 'second-final': secondFinal }[kind];
  const rowTable = document.getElementById('LichThi1_row2')?.closest('table');
  const table = knownTable || (kind === 'second-final' && !midterm && !final ? rowTable : null);
  const cards = table?.querySelectorAll('td.cell p') || [];
  const exams = [];
  let complete = Boolean(knownTable && cards.length);

  for (const card of cards) {
    const lines = card.textContent.trim();
    const names = card.querySelector('b')?.textContent.split('|') || [];
    const code = lines.match(/\(([A-Za-z0-9]{1,16})\)/)?.[1];
    const date = lines.match(/Date:\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    const time = lines.match(/Time:\s*(\d{1,2}):(\d{2})/i);
    const group = lines.match(/\|\s*Group:\s*(\d+)/i)?.[1];
    const subgroup = lines.match(/\bSub-group:\s*(\d+)/i)?.[1];
    const room = lines.match(/Room:\s*(.*?)\s*Thời lượng\s*\|\s*Duration:/i)?.[1];
    const duration = lines.match(/Duration:\s*(\d+)/i)?.[1];
    if (!code || !date || !time || !duration) {
      complete = false;
      continue;
    }
    const pad = value => value.padStart(2, '0');
    exams.push({
      name: names[0],
      engName: names[1],
      code,
      room,
      group: [group && 'Nhóm ' + group, subgroup && 'Tổ ' + subgroup].filter(Boolean).join(' - '),
      start: date[3] + '-' + pad(date[2]) + '-' + pad(date[1]) + 'T' + pad(time[1]) + ':' + time[2] + ':00',
      duration: Number(duration)
    });
  }
  const availableTabs = Array.from(document.querySelectorAll('#LichThi1_Menu1 a'))
    .map(a => a.getAttribute('href')?.match(/,\s*['"]([012])['"]\s*\)/)?.[1])
    .filter(v => v !== undefined);
  return {
    termId: term?.value,
    termName: term?.selectedOptions[0]?.textContent,
    pendingTerm: typeof document !== 'undefined' && document.__tdtuExamTermPending ? String(document.__tdtuExamTermPending) : '',
    kind,
    exams,
    complete,
    tablePending: !table && Boolean(midterm || final || secondFinal),
    availableTabs
  };
}

export function sanitizeExamSchedule(raw) {
  const termId = cleanStr(raw?.termId, 16);
  if (!/^\d+$/.test(termId) || !['midterm', 'final', 'second-final'].includes(raw.kind) || !Array.isArray(raw.exams)) return null;
  const exams = [];
  const seen = new Set();
  let complete = raw.complete === true && raw.exams.length <= 300;
  for (const entry of raw.exams.slice(0, 300)) {
    const name = cleanStr(entry?.name, 195);
    const code = cleanStr(entry?.code, 16);
    const group = cleanStr(entry?.group, 60);
    const { start, duration } = entry || {};
    if (!name || !/^[A-Za-z0-9]{1,16}$/.test(code) || typeof start !== 'string' ||
        !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(start) ||
        !Number.isInteger(duration) || duration <= 0 || duration > 1440) {
      complete = false;
      continue;
    }
    const startMs = Date.parse(start + 'Z');
    if (!Number.isFinite(startMs) || new Date(startMs).toISOString().slice(0, 19) !== start) {
      complete = false;
      continue;
    }
    const end = new Date(startMs + duration * 60000).toISOString().slice(0, 19);
    const subject = [code, group].join('|');
    const slot = subject + '|' + start + '|' + end;
    if (seen.has(slot)) continue;
    seen.add(slot);
    exams.push({
      name, code, group,
      engName: cleanStr(entry.engName, 200),
      room: cleanStr(entry.room, 100),
      start, end, subject,
      examKind: raw.kind
    });
  }
  exams.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const occurrences = new Map();
  for (const exam of exams) {
    const occurrence = (occurrences.get(exam.subject) || 0) + 1;
    occurrences.set(exam.subject, occurrence);
    exam.key = [termId, raw.kind, exam.subject, occurrence].join('|');
    delete exam.subject;
  }
  return { termId, termName: cleanStr(raw.termName, 80), kind: raw.kind, exams, complete };
}

export function useTimetableControl(action, targetIso) {
  if (document.readyState !== 'complete') return action === 'signIn' ? null : false;
  const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/đ/g, 'd').replace(/\s+/g, ' ').trim();
  const controls = Array.from(document.querySelectorAll('a,button,input[type=button],input[type=submit],input[type=image]'));
  const label = node => normalize([node.textContent, node.value, node.title, node.alt,
    node.querySelector('img')?.alt, node.getAttribute('aria-label')]
    .filter(Boolean).join(' '));
  const visible = node => !node.disabled && node.getClientRects().length > 0;
  if (action === 'signIn') {
    return /\/login(?:\/|$)/i.test(location.pathname) ||
      Array.from(document.querySelectorAll('input[type=password]')).some(visible);
  }
  if (action === 'selectTerm' && typeof targetIso === 'string' && targetIso.trim()) {
    const selects = Array.from(document.querySelectorAll('#ThoiKhoaBieu1_cboHocKy, select[id*="HocKy" i], select[name*="HocKy" i]'));
    for (const select of selects) {
      if (!visible(select)) continue;
      const option = Array.from(select.options || []).find(opt => opt.value === targetIso);
      if (option) {
        if (select.value === option.value) return 'active';
        document.__tdtuTermSwitchPending = option.value;
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return 'changed';
      }
    }
    return false;
  }
  if (action === 'selectWeekValue' && typeof targetIso === 'string' && targetIso.trim()) {
    const selects = Array.from(document.querySelectorAll('select[id*="Tuan" i], select[name*="Tuan" i]'));
    for (const select of selects) {
      if (!visible(select)) continue;
      const option = Array.from(select.options || []).find(opt => opt.value === targetIso);
      if (option) {
        if (select.value === option.value) return 'active';
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return 'changed';
      }
    }
    return false;
  }
  if (action === 'jump' && typeof targetIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetIso)) {
    const [yr, mo, da] = targetIso.split('-');
    const dInt = String(parseInt(da, 10));
    const re = new RegExp('(?:^|\\D)(?:' + da + '|' + dInt + ')\\/' + mo + '\\/' + yr + '(?:\\D|$)');
    const selects = Array.from(document.querySelectorAll('select[id*="Tuan" i], select[name*="Tuan" i], select'));
    for (const select of selects) {
      if (!visible(select)) continue;
      const option = Array.from(select.options || []).find(opt => re.test(opt.textContent || '') || re.test(opt.value || ''));
      if (option) {
        if (select.value === option.value) return false;
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
    return false;
  }
  let control;
  const isPortalArticle = node => /^https:\/\/stdportal\.tdtu\.edu\.vn\/main\/post(?:\/|[?#]|$)/i.test(node.href || '');
  if (action === 'portal') {
    control = controls.find(node => visible(node) &&
      /^https:\/\/(?:lichhoc-lichthi|stdportal)\.tdtu\.edu\.vn\/(?:[^?#]*\/)?(?:tkb2|xemtkb)\.aspx(?:[?#]|$)/i.test(node.href || '') &&
      !isPortalArticle(node)) ||
      controls.find(node => visible(node) && !isPortalArticle(node) &&
        /^(?:thoi khoa bieu|xem thoi khoa bieu|(?:see|view|check) (?:the )?timetable|timetable)(?:\s|$)/.test(label(node)));
  } else if (action === 'training') {
    control = controls.find(node => visible(node) && !isPortalArticle(node) && /^(?:dao tao|training)(?:\s|$)/.test(label(node)));
  } else if (action === 'weekly') {
    control = document.getElementById('ThoiKhoaBieu1_radXemTKBTheoTuan');
    if (control?.checked) return false;
  } else {
    const id = action === 'next' ? /btnTuan(?:Sau|Ke|Tiep)|btnNext/i : /btnTuan(?:Truoc|Lui)|btnPrev/i;
    const title = action === 'next' ? /tuan (?:sau|tiep|ke)|next week|week (?:after|next)/ :
      /tuan truoc|previous week|prev week/;
    control = controls.find(node => visible(node) && (id.test(node.id) || title.test(label(node))));
  }
  if (!control || control.disabled) return false;
  control.click();
  return true;
}

export function useExamTabControl(tabIndex) {
  if (document.readyState !== 'complete') return false;
  const idx = String(tabIndex);
  const links = Array.from(document.querySelectorAll('#LichThi1_Menu1 a'));
  const target = links.find(a => new RegExp(',\\s*[\'"]' + idx + '[\'"]\\s*\\)').test(a.getAttribute('href') || ''));
  if (!target) return false;
  if (target.classList.contains('selectedtab')) return 'active';
  target.click();
  return 'clicked';
}

export function useExamTermControl(termValue) {
  if (document.readyState !== 'complete') return false;
  const val = String(termValue || '').trim();
  if (!val) return false;
  const select = document.getElementById('LichThi1_cboHocKy') ||
    document.querySelector('select[id*="HocKy" i], select[name*="HocKy" i]');
  if (!select || select.disabled) return false;
  const option = Array.from(select.options || []).find(opt => opt.value === val);
  if (!option) return false;
  if (select.value === option.value) return 'active';
  document.__tdtuExamTermPending = option.value;
  select.value = option.value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return 'changed';
}

export function scrapePortalOptions(kind = 'schedule') {
  if (document.readyState !== 'complete') return null;
  const visible = el => !!el && !el.disabled && el.getClientRects().length > 0;
  const termSel = kind === 'exam'
    ? (document.getElementById('LichThi1_cboHocKy') || document.querySelector('select[id*="HocKy" i], select[name*="HocKy" i]'))
    : (document.getElementById('ThoiKhoaBieu1_cboHocKy') || document.querySelector('select[id*="HocKy" i], select[name*="HocKy" i]'));
  const terms = termSel && visible(termSel)
    ? Array.from(termSel.options || [])
      .filter(opt => String(opt.value || '').trim())
      .slice(0, 40)
      .map(opt => ({
        value: String(opt.value).trim(),
        label: String(opt.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        selected: opt.selected || termSel.value === opt.value
      }))
    : [];

  let weeks = [];
  if (kind !== 'exam') {
    const weekSel = document.querySelector('select[id*="Tuan" i], select[name*="Tuan" i]');
    if (weekSel && visible(weekSel)) {
      weeks = Array.from(weekSel.options || [])
        .filter(opt => String(opt.value || '').trim())
        .slice(0, 60)
        .map(opt => {
          const label = String(opt.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);
          const m = (label + ' ' + opt.value).match(/(\d{1,2})\/(\d{2})\/(\d{4})/);
          const fromIso = m ? `${m[3]}-${m[2]}-${m[1].padStart(2, '0')}` : '';
          return {
            value: String(opt.value).trim(),
            label,
            fromIso,
            selected: opt.selected || weekSel.value === opt.value
          };
        });
    }
  }
  const pendingTerm = kind === 'exam'
    ? (document.__tdtuExamTermPending ? String(document.__tdtuExamTermPending) : '')
    : (document.__tdtuTermSwitchPending ? String(document.__tdtuTermSwitchPending) : '');
  return { terms, weeks, pendingTerm };
}

export function fillAndSubmitPortalLogin(studentId, password, selectors = {}) {
  // Step 1: Strict origin pinning to https://stdportal.tdtu.edu.vn
  const portalOrigin = 'https://stdportal.tdtu.edu.vn';
  if (typeof location === 'undefined' || location.origin !== portalOrigin) {
    return { status: 'origin_mismatch' };
  }

  const isVisible = el => {
    if (!el || el.disabled || el.hidden) return false;
    if (typeof el.getAttribute === 'function') {
      const typeAttr = String(el.getAttribute('type') || '').toLowerCase();
      if (typeAttr === 'hidden') return false;
      if (el.getAttribute('aria-hidden') === 'true') return false;
    }
    if (typeof getComputedStyle === 'function') {
      try {
        const st = getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
      } catch {}
    }
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
    if (typeof el.getClientRects === 'function') {
      const rects = el.getClientRects();
      if (!rects || rects.length === 0) return false;
    }
    return true;
  };

  // Step 2: Strict CAPTCHA / 2FA bail-out (never fill or click if any challenge exists)
  const captchaIframes = Array.from(document.querySelectorAll(
    'iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i]'
  ));
  if (captchaIframes.length > 0) return { status: 'captcha_or_mfa' };

  const challengeNodes = Array.from(document.querySelectorAll(
    '.g-recaptcha, .h-captcha, .cf-turnstile, img[src*="captcha" i], input[name*="captcha" i], input[id*="captcha" i], input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]'
  ));
  if (challengeNodes.some(isVisible)) return { status: 'captcha_or_mfa' };

  // Step 3: Form & field discovery + form action origin pinning
  const findControl = (root, selector, accept) => {
    if (!selector) return null;
    try {
      return Array.from(root.querySelectorAll(selector)).find(accept);
    } catch (err) {
      if (err.name !== 'SyntaxError') throw err;
      return null;
    }
  };
  const isPassword = el => el.type === 'password' && isVisible(el);
  const pwInput = findControl(document, selectors.pass, isPassword) ||
    findControl(document, 'input[type="password"]', isPassword);
  if (!pwInput) return { status: 'form_not_found' };

  const form = pwInput.form;
  if (!form) return { status: 'form_not_found' };

  const userSelectors = [
    '#txtUser',
    selectors.user,
    'input[id*="user" i]',
    'input[name*="user" i]',
    'input[name*="mssv" i]',
    'input[autocomplete="username"]'
  ];
  let userInput = null;
  for (const sel of userSelectors) {
    const candidate = findControl(form, sel, el => el !== pwInput && el.form === form && isVisible(el));
    if (candidate) { userInput = candidate; break; }
  }
  if (!userInput) {
    const allInputs = Array.from(form.querySelectorAll('input'));
    const pwIdx = allInputs.indexOf(pwInput);
    const preceding = pwIdx >= 0 ? allInputs.slice(0, pwIdx) : allInputs;
    userInput = preceding.find(el => {
      if (el === pwInput || el.form !== form || !isVisible(el)) return false;
      const t = String(el.type || (typeof el.getAttribute === 'function' ? el.getAttribute('type') : '') || 'text').toLowerCase();
      return t === 'text' || t === 'email' || t === '';
    }) || null;
  }
  if (!userInput) return { status: 'form_not_found' };

  const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
  const directSelectors = ['#btnLogIn', selectors.submit, 'input[type="submit"]', 'button[type="submit"]'];
  const isSubmitControl = el => el.form === form && typeof el.click === 'function' && isVisible(el);
  let submitBtn = null;
  for (const sel of directSelectors) {
    const candidate = findControl(form, sel, isSubmitControl);
    if (candidate) { submitBtn = candidate; break; }
  }
  if (!submitBtn) {
    const buttons = Array.from(form.querySelectorAll('button, input[type="button"], input[type="submit"]'));
    submitBtn = buttons.find(el => isSubmitControl(el) && /\b(?:dang nhap|sign in|log in)\b/.test(normalize(el.textContent || el.value || ''))) || null;
  }
  if (!submitBtn && typeof form.requestSubmit !== 'function') return { status: 'form_not_found' };

  const hasSafeDestination = () => {
    try {
      const action = form.getAttribute('action');
      const override = submitBtn?.getAttribute('formaction');
      const isPortalUrl = url => new URL(url || location.href, document.baseURI || location.href).origin === portalOrigin;
      return location.origin === portalOrigin && pwInput.form === form && userInput.form === form &&
        (!submitBtn || submitBtn.form === form) &&
        isPortalUrl(action) && (override == null || isPortalUrl(override));
    } catch {
      return false;
    }
  };
  if (!hasSafeDestination()) return { status: 'origin_mismatch' };

  // Step 4: Native input fill + event dispatch + submit
  const nativeSetter = typeof HTMLInputElement !== 'undefined'
    ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    : null;
  const setVal = (el, val) => {
    if (nativeSetter && typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) {
      nativeSetter.call(el, val);
    } else {
      el.value = val;
    }
    if (typeof el.dispatchEvent === 'function' && typeof Event === 'function') {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  setVal(userInput, String(studentId ?? ''));
  setVal(pwInput, String(password ?? ''));
  if (!hasSafeDestination()) {
    userInput.value = '';
    pwInput.value = '';
    return { status: 'origin_mismatch' };
  }
  if (submitBtn) submitBtn.click();
  else form.requestSubmit();
  return { status: 'submitted' };
}

export function detectPortalLoginError() {
  const isVisible = el => {
    if (!el || el.hidden) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof getComputedStyle === 'function') {
      try {
        const st = getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return false;
      } catch {}
    }
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
    if (typeof el.getClientRects === 'function') {
      const rects = el.getClientRects();
      if (!rects || rects.length === 0) return false;
    }
    return true;
  };

  const errorNodes = Array.from(document.querySelectorAll(
    '.validation-summary-errors, .field-validation-error, .alert-danger, #lblError, #lblThongBao'
  ));
  for (const el of errorNodes) {
    if (!isVisible(el)) continue;
    if (String(el.textContent || '').trim().length > 0) return true;
  }

  const alertNodes = Array.from(document.querySelectorAll('[role="alert"]'));
  const errRe = /sai|khong dung|khong hop le|that bai|loi|invalid|incorrect|failed|error|wrong|locked|khoa|khong ton tai|tai khoan|mat khau|password|username/i;
  for (const el of alertNodes) {
    if (!isVisible(el)) continue;
    const plain = String(el.textContent || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').trim();
    if (plain && errRe.test(plain)) return true;
  }
  return false;
}
